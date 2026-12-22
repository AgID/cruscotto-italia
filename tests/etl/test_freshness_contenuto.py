"""Test dei controlli di contenuto del freshness check (05/10/2026).

Il guasto tipico trovato nell'audit: status ok, ETL che gira, dato fermo.
Questi controlli guardano il PERIODO DEL DATO e devono scattare.
"""
import importlib.util
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

_P = Path(__file__).resolve().parents[2] / "scripts" / "etl" / "freshness_check.py"


@pytest.fixture
def fc(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("freshness_check", _P)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    return mod


def _scrivi(base, rel, dati):
    f = base / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(dati))


def _ora(s):
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc)


def test_agcom_soglia_170(fc, tmp_path):
    _scrivi(tmp_path, "agcom_bbmap/077014.json", {"_data_period": "31/12/2025"})
    assert fc.controlli_contenuto("agcom_bbmap", _ora("2026-06-19")) == []
    assert fc.controlli_contenuto("agcom_bbmap", _ora("2026-06-20"))


def test_anac_finestra_corta(fc, tmp_path):
    _scrivi(tmp_path, "lookup/anac-aggregato.json", {"_period_files": ["2026-03-awards"]})
    assert fc.controlli_contenuto("anac", _ora("2026-10-05"))
    # finestra BDNCP (dal 19/10/2026): 12 mesi fino al mese prima dell'ultimo file
    mesi = [f"2025-{m:02d}" for m in range(10, 13)] + [f"2026-{m:02d}" for m in range(1, 10)]
    _scrivi(tmp_path, "lookup/anac-aggregato.json", {"_period_files": mesi})
    _scrivi(tmp_path, "_diagnostics/anac_archivio.json", _archivio("2026-10-19T01:40:00+00:00"))
    assert fc.controlli_contenuto("anac", _ora("2026-10-19")) == []
    # archivio fermo: stessa finestra quattro mesi dopo
    assert fc.controlli_contenuto("anac", _ora("2027-01-19"))


def _archivio(controllato_il, ultimo="20261001", esito="ok"):
    return {"controllato_il": controllato_il, "esito": esito,
            "dataset": {n: {"esito": esito, "ultimo_mese": ultimo, "n_mesi": 7}
                        for n in ("cig", "aggiudicazioni", "aggiudicatari")}}


def test_anac_archivio_bdncp(fc, tmp_path):
    mesi = [f"2025-{m:02d}" for m in range(10, 13)] + [f"2026-{m:02d}" for m in range(1, 10)]
    _scrivi(tmp_path, "lookup/anac-aggregato.json", {"_period_files": mesi})
    assert "assente" in fc.controlli_contenuto("anac", _ora("2026-10-19"))[0]
    _scrivi(tmp_path, "_diagnostics/anac_archivio.json", _archivio("2026-10-15T01:40:00+00:00"))
    assert "non controllato" in fc.controlli_contenuto("anac", _ora("2026-10-19"))[0]
    _scrivi(tmp_path, "_diagnostics/anac_archivio.json",
            _archivio("2026-10-19T01:40:00+00:00", esito="errore"))
    assert "esito errore" in fc.controlli_contenuto("anac", _ora("2026-10-19"))[0]
    # 20261101 mai arrivato: il 25/11 l'ultimo file e del 1/10 (55 giorni)
    _scrivi(tmp_path, "_diagnostics/anac_archivio.json", _archivio("2026-11-25T01:40:00+00:00"))
    assert "ultimo file mensile" in fc.controlli_contenuto("anac", _ora("2026-11-25"))[0]


def test_bdap_eta_download(fc, tmp_path):
    def sentinella(giorno):
        _scrivi(tmp_path, "_diagnostics/bdap_release.json",
                {"ultimo_controllo": f"{giorno}T00:00:00+00:00", "esito": "ok"})

    _scrivi(tmp_path, "bdap/dettaglio/077014.json", {"_data_download": "2026-10-05"})
    assert "sentinella" in fc.controlli_contenuto("bdap", _ora("2026-11-10"))[0]
    sentinella("2026-11-10")
    assert fc.controlli_contenuto("bdap", _ora("2026-11-10")) == []
    sentinella("2026-11-20")
    assert "download BDAP" in fc.controlli_contenuto("bdap", _ora("2026-11-20"))[0]


def test_turismo_anno_minimo(fc, tmp_path):
    _scrivi(tmp_path, "turismo/077014.json", {"capacita_comune": {"anno": 2024}})
    assert fc.controlli_contenuto("istat_turismo", _ora("2026-10-05")) == []
    assert fc.controlli_contenuto("istat_turismo", _ora("2027-01-15"))


def test_campo_mancante_non_rompe(fc, tmp_path):
    _scrivi(tmp_path, "turismo/077014.json", {"altro": 1})
    out = fc.controlli_contenuto("istat_turismo", _ora("2026-10-05"))
    assert out and "fallito" in out[0]


def test_aria_anno_minimo(fc, tmp_path):
    _scrivi(tmp_path, "aria/075035.json", {"_anno_dati": 2022})
    assert fc.controlli_contenuto("aria", _ora("2026-10-05"))          # il guasto di oggi
    _scrivi(tmp_path, "aria/075035.json", {"_anno_dati": 2024})
    assert fc.controlli_contenuto("aria", _ora("2026-10-05")) == []


# --- elenco comuni ISTAT (08/10/2026) ----------------------------------------

def _anag(base, del_bundle="2026-02-26", del_var="2026-02-26", n=3, n_var=3):
    b = {"comuni": {f"{i:06d}": {} for i in range(1, n + 1)}}
    if del_bundle:
        b["_elenco_istat_del"] = del_bundle
    _scrivi(base, "lookup/comuni-bundle.json", b)
    _scrivi(base, "lookup/variazioni_istat.json",
            {"_elenco_vigente_istat_del": del_var, "_n_comuni_vigenti": n_var, "variazioni": {}})


def test_anagrafica_ok(fc, tmp_path, monkeypatch):
    _anag(tmp_path)
    monkeypatch.setattr(fc, "_data_elenco_istat_remoto", lambda: "2026-02-26")
    assert fc._check_anagrafica(datetime.now(timezone.utc)) is None


def test_anagrafica_rete_assente_non_scatta(fc, tmp_path, monkeypatch):
    _anag(tmp_path)
    monkeypatch.setattr(fc, "_data_elenco_istat_remoto", lambda: None)
    assert fc._check_anagrafica(datetime.now(timezone.utc)) is None


def test_anagrafica_elenco_istat_piu_recente(fc, tmp_path, monkeypatch):
    _anag(tmp_path)
    monkeypatch.setattr(fc, "_data_elenco_istat_remoto", lambda: "2026-11-30")
    assert "2026-11-30" in fc._check_anagrafica(datetime.now(timezone.utc))


def test_anagrafica_senza_data(fc, tmp_path, monkeypatch):
    _anag(tmp_path, del_bundle=None)
    monkeypatch.setattr(fc, "_data_elenco_istat_remoto", lambda: "2026-02-26")
    assert "_elenco_istat_del" in fc._check_anagrafica(datetime.now(timezone.utc))


def test_anagrafica_variazioni_disallineate(fc, tmp_path, monkeypatch):
    _anag(tmp_path, del_var="2025-06-30")
    monkeypatch.setattr(fc, "_data_elenco_istat_remoto", lambda: "2026-02-26")
    assert "tabella variazioni" in fc._check_anagrafica(datetime.now(timezone.utc))


def test_anagrafica_conteggio_diverso(fc, tmp_path, monkeypatch):
    _anag(tmp_path, n=3, n_var=4)
    monkeypatch.setattr(fc, "_data_elenco_istat_remoto", lambda: "2026-02-26")
    assert "3 comuni" in fc._check_anagrafica(datetime.now(timezone.utc))
