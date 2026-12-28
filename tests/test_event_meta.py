"""Version 3.75: structured metadata on each event, kept every run."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import app_data  # noqa: E402
import entities  # noqa: E402
import event_meta  # noqa: E402

HAY = ("Polish prosecutors said a Russian Geran-5 drone crashed near Hrubieszow. "
       "The tanker Eventin (IMO 9308065) is linked to the GRU officer Ivan Petrov.")


def _ev(**kw):
    ev = {"occurred": "2026-12-26",
          "attribution": {"attributed_to": "GRU", "by": "åklagare", "by_name": "Polish prosecutors", "confidence": "bekräftad"},
          "weapons": ["Geran-5", "Ch-101", "Geran-5"],
          "casualties": {"killed": "2", "injured": None},
          "statements": [{"who": "Donald Tusk", "role": "Polens premiärminister", "country": "pl", "date": "2026-12-27",
                          "kind": "varning", "quote": "This was no accident.", "refs": ["A1"]},
                         {"who": "Nobody", "quote": "no source", "refs": ["A9"]}],
          "actors": [{"name": "Ivan Petrov", "type": "person", "role": "misstänkt", "nationality": "ru", "organisation": "GRU",
                      "aliases": ["I. Petrov", "Ivan Petrov"]},
                     {"name": "Eventin", "type": "fartyg", "role": "sanktionerad", "imo": "IMO 9308065", "flag": "pa",
                      "sanctioned_by": ["eu", "UK", "XX"]},
                     {"name": "Invented Person", "type": "person"}]}
    ev.update(kw)
    return ev


def test_clean_keeps_checked_fields():
    ev = event_meta.clean(_ev(), "2026-12-28", {"A1": "art-1"}, HAY)
    assert ev["occurred"] == "2026-12-26"
    assert ev["attribution"]["attributed_to"] == "GRU" and ev["attribution"]["confidence"] == "bekräftad"
    assert ev["weapons"] == ["Geran-5", "Kh-101"]
    assert ev["casualties"] == {"killed": 2, "injured": None}
    assert [s["who"] for s in ev["statements"]] == ["Donald Tusk"]
    assert ev["statements"][0]["refs"] == ["art-1"] and ev["statements"][0]["country"] == "PL"
    names = [a["name"] for a in ev["actors"]]
    assert names == ["Ivan Petrov", "Eventin"]          # an invented name is dropped
    ship = ev["actors"][1]
    assert ship["imo"] == "9308065" and ship["flag"] == "PA" and ship["sanctioned_by"] == ["EU", "UK"]
    assert ev["actors"][0]["aliases"] == ["I. Petrov"]


def test_clean_rejects_bad_dates_and_empty():
    ev = event_meta.clean({"occurred": "2027-01-05", "attribution": {}, "casualties": {}, "weapons": "x"},
                          "2026-12-28", {}, "")
    assert ev["occurred"] is None and ev["attribution"] is None and ev["casualties"] is None
    assert ev["weapons"] == [] and ev["statements"] == [] and ev["actors"] == []
    assert event_meta.clean({"occurred": "2026-09-01"}, "2026-12-28", {}, "")["occurred"] is None


def test_prompt_asks_for_the_fields():
    for k in event_meta.KEYS:
        assert f'"{k}"' in app_data.SWEEP_EVENT_FIELDS
        assert f'"{k}"' in app_data.SWEEP_EVENT_JSON


def test_attribution_key_is_not_dropped_for_guests():
    # The worker's pseudonymize() drops keys named "actor" for guests.
    assert '"actor"' not in event_meta.FIELDS_JSON


def _report(tmp_path):
    ev = event_meta.clean(_ev(), "2026-12-28", {"A1": "art-1"}, HAY)
    ev.update({"id": "2026-12-28-e1", "title_sv": "Drönare i Polen", "score": 8,
               "articles": [{"id": "art-1", "outlet": "Notes from Poland", "title": "Drone", "url": "https://notesfrompoland.com/x"}]})
    old = {"id": "2026-12-01-e1", "title": "old", "articles": []}
    (tmp_path / "2026-12-28_report_data.json").write_text(json.dumps({"date": "2026-12-28", "events": [ev]}), encoding="utf-8")
    (tmp_path / "2026-12-01_report_data.json").write_text(json.dumps({"date": "2026-12-01", "events": [old]}), encoding="utf-8")


def test_build_collects_events_and_statements(tmp_path):
    _report(tmp_path)
    data = event_meta.build(tmp_path)
    assert [e["id"] for e in data["events"]] == ["2026-12-28-e1"]   # older reports have no fields
    assert data["events"][0]["weapons"] == ["Geran-5", "Kh-101"]
    st = data["statements"][0]
    assert st["who"] == "Donald Tusk" and st["sources"][0]["url"] == "https://notesfrompoland.com/x"
    assert event_meta.stats(data)["statements"] == 1


def test_entities_taken_from_the_report(tmp_path, monkeypatch):
    _report(tmp_path)
    monkeypatch.setattr(entities, "OUTPUT_DIR", tmp_path)
    state = {"done": {}, "mentions": []}
    assert entities.from_events(state) == 2
    assert "ev:2026-12-28-e1" in state["done"] and "ev:2026-12-01-e1" not in state["done"]
    ship = [m for m in state["mentions"] if m["type"] == "fartyg"][0]
    assert ship["imo"] == "9308065" and ship["sources"][0]["outlet"] == "Notes from Poland"
    assert entities.from_events(state) == 0          # read once


def test_aliases_join_one_actor():
    ms = [{"key": "kh 101", "aliases": ["Ch-101"]}, {"key": "ch 101"}, {"key": "kh 101"}, {"key": "other"}]
    canon = entities.canonical_keys(ms)
    assert canon["ch 101"] == canon["kh 101"] == "kh 101" and canon["other"] == "other"
