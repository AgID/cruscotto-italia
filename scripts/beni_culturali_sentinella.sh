#!/bin/bash
# Cruscotto Italia - Sentinella giornaliera beni culturali (MiC ArCo + Cultural-ON)
#
# Gira TUTTI I GIORNI al posto delle due righe mensili del cron (giorno 5:
# cultural_on alle 08:05, beni_culturali alle 08:10). La cadenza del dato
# resta mensile: l'aggiornamento e' "dovuto" dal giorno 5 di ogni mese. Se lo
# snapshot ArCo in produzione e' anteriore alla scadenza corrente la
# sentinella:
#   1. sonda l'endpoint SPARQL MiC con una query da 1 riga; se non risponde
#      200 esce (esito fonte_non_disponibile) senza avviare 40 minuti di ETL;
#   2. rigenera la cache Cultural-ON se e' anteriore alla scadenza;
#   3. lancia beni_culturali --full-shards.
# Se lo snapshot e' gia' aggiornato esce subito. Stessa logica di
# bdap_sentinella.sh.
#
# Perche': il 05/12/2026 l'endpoint dati.beniculturali.it ha alternato 502 e
# timeout, l'ETL e' morto a pagina 147 su ~150 e con il solo cron mensile il
# dato sarebbe rimasto fermo fino al 5 gennaio.
#
# Stato: data/_diagnostics/beni_culturali_release.json (NON servito da nginx).
# Lo legge scripts/etl/freshness_check.py (_check_beni_culturali).
#
# CHECK_ONLY=1: solo controllo, senza ETL.
set -euo pipefail

REPO="${BC_REPO:-/home/ubuntu/cruscotto-italia}"
DATA="${BC_DATA:-/var/www/cruscotto-italia/data}"
DIAGDIR="${DATA}/_diagnostics"
STATE="${DIAGDIR}/beni_culturali_release.json"
SHARD="${DATA}/beni_culturali/077014.json"          # Matera, comune di controllo
CO_CACHE="${BC_CO_CACHE:-/tmp/cruscotto_cultural_on/cultural_on_raw.json}"
LOGDIR="${BC_LOGDIR:-/var/log/cruscotto-etl}"
LOGFILE="${LOGDIR}/beni_culturali-sentinella.log"
LOCK="${BC_LOCK:-/var/lock/cruscotto-beni-culturali.lock}"
ENDPOINT="${BC_ENDPOINT:-https://dati.beniculturali.it/sparql}"
UA="CruscottoItalia-ETL/1.0 (+https://cruscotto-italia.dati.gov.it; AgID)"
GIORNO_SCADENZA=5

mkdir -p "$LOGDIR" "$DIAGDIR"

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOGFILE"
}

exec 9>"$LOCK"
if ! flock -n 9; then
  log "ETL gia' in corso (lock attivo): esco"
  exit 0
fi

# Variabili lette dal blocco Python: ESITO, SCADENZA, SNAP, PROBE, ERR.
scrivi_stato() {
  ESITO="$1" STATE="$STATE" python3 - <<'PY' || log "ERRORE: scrittura stato fallita"
import datetime, json, os
p = os.environ["STATE"]
now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
try:
    prev = json.load(open(p))
except Exception:
    prev = {}
esito = os.environ["ESITO"]
nd = prev.get("non_disponibile_dal")
if esito == "fonte_non_disponibile":
    nd = nd or now
elif esito in ("invariato", "aggiornato", "check_only"):
    nd = None
out = {
    "fonte": "MiC ArCo (beni immobili tutelati) + Cultural-ON DBUnico 2.0, SPARQL dati.beniculturali.it",
    "ultimo_controllo": now,
    "esito": esito,
    "scadenza": os.environ.get("SCADENZA") or None,
    "snapshot_in_produzione": os.environ.get("SNAP") or None,
    "sonda_endpoint": os.environ.get("PROBE") or None,
    "non_disponibile_dal": nd,
    "ultimo_errore": os.environ.get("ERR") or None,
}
tmp = p + ".tmp"
with open(tmp, "w") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
os.chmod(tmp, 0o644)
os.replace(tmp, p)
PY
}

export SCADENZA="" SNAP="" PROBE="" ERR=""

log "==== beni_culturali sentinella start ===="

# ── 1. Scadenza corrente e snapshot in produzione ─────────────────────────
SCADENZA=$(GIORNO="$GIORNO_SCADENZA" python3 -c '
import datetime, os
g = int(os.environ["GIORNO"]); t = datetime.date.today()
s = t.replace(day=g) if t.day >= g else (t.replace(day=1) - datetime.timedelta(days=1)).replace(day=g)
print(s.isoformat())')
SNAP=$(python3 -c '
import json, sys
try:
    print(json.load(open(sys.argv[1])).get("_snapshot_date") or "")
except Exception:
    print("")' "$SHARD")

log "scadenza corrente: ${SCADENZA} | snapshot in produzione: ${SNAP:-assente}"

if [ -n "$SNAP" ] && [[ ! "$SNAP" < "$SCADENZA" ]]; then
  log "snapshot aggiornato: esco"
  scrivi_stato "invariato"
  log "==== beni_culturali sentinella end ===="
  exit 0
fi

# ── 2. Sonda endpoint SPARQL (1 riga) ─────────────────────────────────────
PROBE=$(curl -s -o /dev/null -w '%{http_code} %{time_total}s' --max-time 60 -A "$UA" \
  --get --data-urlencode 'query=SELECT * WHERE { ?s ?p ?o } LIMIT 1' \
  --data-urlencode 'format=application/json' "$ENDPOINT" || true)
log "sonda endpoint: HTTP ${PROBE:-nessuna risposta}"
if [[ "$PROBE" != 200* ]]; then
  ERR="endpoint SPARQL MiC non disponibile (HTTP ${PROBE:-nessuna risposta})"
  log "ATTENZIONE: ${ERR}. ETL non avviato, si riprova domani"
  scrivi_stato "fonte_non_disponibile"
  log "==== beni_culturali sentinella end (FONTE NON DISPONIBILE) ===="
  exit 1
fi

if [ "${CHECK_ONLY:-0}" = "1" ]; then
  scrivi_stato "check_only"
  log "CHECK_ONLY=1: aggiornamento dovuto, stop prima dell'ETL"
  exit 0
fi
scrivi_stato "aggiornamento_in_corso"
cd "$REPO"
TAG=$(date +%Y%m%d)

# ── 3. Cache Cultural-ON, se anteriore alla scadenza ──────────────────────
CO_DATA=""
if [ -f "$CO_CACHE" ]; then CO_DATA=$(date -r "$CO_CACHE" +%F); fi
if [ -z "$CO_DATA" ] || [[ "$CO_DATA" < "$SCADENZA" ]]; then
  log "cache Cultural-ON del ${CO_DATA:-assente}: rigenero"
  if ! python3 -u -m etl.sources.cultural_on 2>&1 | tee -a "$LOGFILE" "${LOGDIR}/cultural_on-${TAG}-sentinella.log"; then
    ERR="cultural_on terminato con errore"
    log "ERRORE: ${ERR}"
    scrivi_stato "errore"
    log "==== beni_culturali sentinella end (ERRORE) ===="
    exit 1
  fi
else
  log "cache Cultural-ON del ${CO_DATA}: valida"
fi

# ── 4. ETL beni culturali ─────────────────────────────────────────────────
RL="${LOGDIR}/beni_culturali-${TAG}-sentinella.log"
if ! python3 -u -m etl.sources.beni_culturali --full-shards 2>&1 | tee -a "$LOGFILE" "$RL"; then
  ERR="beni_culturali terminato con errore (log ${RL})"
  log "ERRORE: ${ERR}"
  scrivi_stato "errore"
  log "==== beni_culturali sentinella end (ERRORE) ===="
  exit 1
fi

SNAP=$(python3 -c '
import json, sys
try:
    print(json.load(open(sys.argv[1])).get("_snapshot_date") or "")
except Exception:
    print("")' "$SHARD")
if [ -z "$SNAP" ] || [[ "$SNAP" < "$SCADENZA" ]]; then
  ERR="ETL concluso ma snapshot ancora a ${SNAP:-assente}"
  log "ERRORE: ${ERR}"
  scrivi_stato "errore"
  log "==== beni_culturali sentinella end (ERRORE) ===="
  exit 1
fi
scrivi_stato "aggiornato"
log "==== beni_culturali sentinella end (snapshot ${SNAP}) ===="
