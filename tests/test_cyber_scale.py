"""Version 3.71: cyberattacks are scored by their effect, like physical acts."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
import daily_report  # noqa: E402


def _band(cond, band=7, idx=7.2):
    r = {"index_band": band, "threat_index": idx, "band_conditions_met": [cond], "next_band_partial": []}
    daily_report.check_band_condition(r)
    return r["index_band"]


def test_cyberattack_with_physical_effect_holds_band_7():
    assert _band("Attributed FSB cyberattack caused a regional power outage in the UK") == 7
    assert _band("Cyberangrepp gav strömavbrott i Litauen") == 7


def test_cyberattack_without_effect_does_not_hold_band_7():
    assert _band("Attributed FSB intrusion into the UK energy network") == 6


def test_cyber_that_kills_holds_band_8():
    assert _band("Cyberattack on a hospital killed two patients", band=8, idx=8.0) == 8


def test_methodology_has_cyber_rows_and_rules():
    m = json.loads((ROOT / "config" / "methodology.json").read_text())
    assert all("Cyber:" in m["index_anchors"][k] for k in ("2", "4", "5", "6", "7", "8", "9"))
    note = m["index_scoring_note"]
    assert "hacktivist" in note and "attributed" in note and "lower band" in note
