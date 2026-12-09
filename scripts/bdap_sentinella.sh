#!/bin/bash
# Cruscotto Italia - Sentinella giornaliera BDAP-MOP (MEF-RGS, opere pubbliche)
#
# Gira TUTTI I GIORNI e costa una sola HEAD sul dump CSV del portale
# OpenBDAP. Avvia l'ETL (etl.sources.bdap --no-cache) solo se:
#   1. il dump remoto ha una dimensione diversa da quella in produzione
#      (il MEF ha pubblicato: cadenza trimestrale senza data fissa), oppure
#   2. l'ultimo download riuscito ha piu' di RINNOVO_GG giorni (rinnovo
#      mensile, come il vecchio cron del giorno 5), oppure
#   3. non c'e' ancora uno stato (primo giro).
# Stessa logica di omi_semestrale.sh e catasto_semestrale.sh.
#
# Perche': il portale OpenBDAP va giu' per giorni (503 il 05/09/2026,
# "manutenzione straordinaria" con pagina HTML servita in 200 dal 05/12/2026).
# Con il solo cron mensile un fermo nel giorno 5 lasciava il dato fermo un
# mese intero. Il dump non espone Last-Modified ne' Range: la dimensione
# (Content-Length della HEAD) e' l'unico indizio di un rilascio nuovo.
#
# Fonte disponibile = HTTP 200, Content-Type text/csv, dimensione >= 1 MB.
# Altrimenti esito "fonte_non_disponibile" e l'ETL NON parte: la produzione
# resta quella dell'ultimo download riuscito.
#
# Stato: data/_diagnostics/bdap_release.json (NON servito da nginx: un esito
# di errore non deve essere leggibile dall'esterno). Lo legge
# scripts/etl/freshness_check.py (_check_bdap).
#
# Errori mai silenziosi: ogni condizione anomala scrive ERRORE o ATTENZIONE
# nel log, registra l'esito nello stato ed esce con codice 1.
#
# CHECK_ONLY=1: solo controllo, senza ETL.
set -euo pipefail

REPO="${BDAP_REPO:-/home/ubuntu/cruscotto-italia}"
DATA="${BDAP_DATA:-/var/www/cruscotto-italia/data}"
DIAGDIR="${DATA}/_diagnostics"
STATE="${DIAGDIR}/bdap_release.json"
LOGDIR="${BDAP_LOGDIR:-/var/log/cruscotto-etl}"
LOGFILE="${LOGDIR}/bdap-sentinella.log"
LOCK="${BDAP_LOCK:-/var/lock/cruscotto-bdap.lock}"
URL="${BDAP_URL:-https://bdap-opendata.rgs.mef.gov.it/SpodCkanApi/api/3/datastore/dump/c76e90f7-eea5-4f32-8767-6b60e3505a1d.csv}"
UA="CruscottoItalia-ETL/1.0 (+https://cruscotto-italia.dati.gov.it; AgID)"
RINNOVO_GG=30
MIN_BYTES=1000000

mkdir -p "$LOGDIR" "$DIAGDIR"

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOGFILE"
}

# ── lock: se un ETL precedente e' ancora vivo, non si parte ───────────────
exec 9>"$LOCK"
if ! flock -n 9; then
  log "ETL gia' in corso (lock attivo): esco"
  exit 0
fi

# Scrive lo stato. Variabili d'ambiente lette dal blocco Python:
# ESITO, R_HTTP, R_CT, R_SZ, ERR, e (solo dopo un ETL riuscito) P_SZ, P_PRG.
scrivi_stato() {
  ESITO="$1" STATE="$STATE" python3 - <<'PY' || log "ERRORE: scrittura stato fallita"
import datetime, json, os

state_path = os.environ["STATE"]
now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")

def num(x):
    x = (x or "").strip()
    return int(x) if x.isdigit() else None

try:
    prev = json.load(open(state_path))
except Exception:
    prev = {}

esito = os.environ["ESITO"]
prod = prev.get("in_produzione")
if esito == "aggiornato":
    prod = {"dimensione": num(os.environ.get("P_SZ")),
            "progetti": num(os.environ.get("P_PRG")),
            "download": now}

# primo giorno di indisponibilita' della fonte, azzerato quando torna
nd = prev.get("non_disponibile_dal")
if esito == "fonte_non_disponibile":
    nd = nd or now
elif esito in ("invariato", "aggiornato", "check_only"):
    nd = None

out = {
    "fonte": "MEF-RGS OpenBDAP - MOP Progetti Opere Pubbliche Totale (dump CSV)",
    "ultimo_controllo": now,
    "esito": esito,
    "remoto": {"http": num(os.environ.get("R_HTTP")),
               "content_type": os.environ.get("R_CT") or None,
               "dimensione": num(os.environ.get("R_SZ"))},
    "non_disponibile_dal": nd,
    "in_produzione": prod,
    "ultimo_errore": os.environ.get("ERR") or None,
}
tmp = state_path + ".tmp"
with open(tmp, "w") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
os.chmod(tmp, 0o644)
os.replace(tmp, state_path)
PY
}

export R_HTTP="" R_CT="" R_SZ="" ERR=""

log "==== bdap sentinella start ===="

# ── 1. HEAD sul dump ──────────────────────────────────────────────────────
HDR=$(curl -s -I -L --max-time 300 -A "$UA" -H "Accept: text/csv" "$URL" || true)
R_HTTP=$(printf '%s\n' "$HDR" | grep '^HTTP' | tail -1 | awk '{print $2}' | tr -d '\r' || true)
R_CT=$(printf '%s\n' "$HDR" | grep -i '^content-type:' | tail -1 \
  | cut -d' ' -f2- | tr -d '\r' || true)
R_SZ=$(printf '%s\n' "$HDR" | grep -i '^content-length:' | tail -1 \
  | awk '{print $2}' | tr -d '\r' || true)

log "remoto: HTTP ${R_HTTP:-nessuna risposta} | ${R_CT:-?} | ${R_SZ:-?} byte"

if [ "${R_HTTP}" != "200" ] || [[ "${R_CT,,}" != text/csv* ]] \
   || ! [[ "$R_SZ" =~ ^[0-9]+$ ]] || [ "$R_SZ" -lt "$MIN_BYTES" ]; then
  ERR="fonte non disponibile: HTTP ${R_HTTP:-?}, ${R_CT:-?}, ${R_SZ:-?} byte"
  log "ATTENZIONE: ${ERR}. ETL non avviato, la produzione resta invariata"
  scrivi_stato "fonte_non_disponibile"
  log "==== bdap sentinella end (FONTE NON DISPONIBILE) ===="
  exit 1
fi

# ── 2. Serve un ETL? ──────────────────────────────────────────────────────
MOTIVO=$(STATE="$STATE" R_SZ="$R_SZ" RINNOVO_GG="$RINNOVO_GG" python3 - <<'PY'
import datetime, json, os
try:
    p = (json.load(open(os.environ["STATE"])).get("in_produzione") or {})
except Exception:
    p = {}
if not p.get("download"):
    print("primo giro (stato assente)")
    raise SystemExit
if p.get("dimensione") != int(os.environ["R_SZ"]):
    print(f"dimensione cambiata ({p.get('dimensione')} -> {os.environ['R_SZ']}): rilascio nuovo")
    raise SystemExit
eta = (datetime.datetime.now(datetime.timezone.utc)
       - datetime.datetime.fromisoformat(p["download"])).days
if eta >= int(os.environ["RINNOVO_GG"]):
    print(f"ultimo download di {eta} giorni fa: rinnovo periodico")
PY
)

if [ -z "$MOTIVO" ]; then
  log "dimensione invariata e download recente: esco"
  scrivi_stato "invariato"
  log "==== bdap sentinella end ===="
  exit 0
fi

log "ETL necessario: ${MOTIVO}"
if [ "${CHECK_ONLY:-0}" = "1" ]; then
  scrivi_stato "check_only"
  log "CHECK_ONLY=1: stop prima dell'ETL"
  exit 0
fi
scrivi_stato "aggiornamento_in_corso"

# ── 3. ETL ────────────────────────────────────────────────────────────────
RL="${LOGDIR}/bdap-$(date +%Y%m%d)-sentinella.log"
cd "$REPO"
if ! python3 -u -m etl.sources.bdap --no-cache 2>&1 | tee -a "$LOGFILE" "$RL"; then
  ERR="ETL terminato con errore (log ${RL})"
  log "ERRORE: ${ERR}"
  scrivi_stato "errore"
  log "==== bdap sentinella end (ERRORE) ===="
  exit 1
fi

P_SZ=$(grep -oE 'bdap_csv_saved.*bytes=[0-9]+' "$RL" | tail -1 \
  | grep -oE 'bytes=[0-9]+' | cut -d= -f2 || true)
P_PRG=$(grep -oE 'projects=[0-9]+' "$RL" | tail -1 | cut -d= -f2 || true)
if ! [[ "$P_SZ" =~ ^[0-9]+$ ]] || ! [[ "$P_PRG" =~ ^[0-9]+$ ]]; then
  ERR="ETL senza bdap_csv_saved/bdap_loaded nel log (${RL})"
  log "ERRORE: ${ERR}"
  scrivi_stato "errore"
  log "==== bdap sentinella end (ERRORE) ===="
  exit 1
fi
if [ "$P_SZ" != "$R_SZ" ]; then
  log "ATTENZIONE: scaricati ${P_SZ} byte, la HEAD ne dichiarava ${R_SZ} (dump cambiato nel frattempo?)"
fi
export P_SZ P_PRG
scrivi_stato "aggiornato"
log "==== bdap sentinella end (aggiornato: ${P_PRG} progetti, ${P_SZ} byte) ===="
