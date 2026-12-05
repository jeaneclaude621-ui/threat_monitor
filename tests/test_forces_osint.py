import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import forces_osint as F  # noqa: E402


def test_item_blocks_russian_state_media_and_marks_ukrainian():
    assert F._item("anfall", "TASS", "Akhtubinsk", "https://tass.ru/x", "2026-11-01") is None
    assert F._item("anfall", "Telegram", "Akhtubinsk", "https://t.me/x/1", "") is None
    x = F._item("anfall", "Militarnyi", "Drones hit <b>Akhtubinsk</b>", "https://militarnyi.com/en/a", "2026-11-02T10:00:00")
    assert x["partisan"] and x["title"] == "Drones hit Akhtubinsk" and x["date"] == "2026-11-02"
    y = F._item("analys", "RUSI", "Akhtubinsk", "https://rusi.org/a", "2026-11-02")
    assert not y["partisan"]


def test_merge_items_dedupes_and_caps_per_kind():
    old = [{"kind": "satellit", "url": f"u{i}", "date": f"2026-10-{i + 10}"} for i in range(5)]
    new = [{"kind": "satellit", "url": "u1", "date": "2026-10-11"}] + [{"kind": "satellit", "url": f"n{i}", "date": f"2026-11-0{i + 1}"} for i in range(3)]
    out = F.merge_items(old, new)
    assert len(out) == F.KEEP and len({x["url"] for x in out}) == F.KEEP
    assert out[0]["url"] == "n2"


def test_due_rolls_oldest_first():
    today = date(2026, 12, 3)
    bases = [{"id": "a", "osint": {"date": "2026-12-01"}}, {"id": "b"}, {"id": "c", "osint": {"date": "2026-11-01"}}]
    assert [b["id"] for b in F.due(bases, today)] == ["b", "c"]


def test_oryx_parse(monkeypatch):
    page = ("<h3>Russia - 21,000, of which: destroyed: 16,000, damaged: 900, abandoned: 1,100, captured: 3,000</h3>"
            "<h3>Tanks (4,200, of which destroyed: 3,100, damaged: 200, abandoned: 400, captured: 500)</h3>"
            "<h3>Aircraft (130, of which destroyed: 110, damaged: 20)</h3>"
            "<h3>Ukraine - 7,000, of which: destroyed: 5,000</h3><h3>Tanks (1,000, of which destroyed: 700)</h3>")
    monkeypatch.setattr(F, "_get", lambda url, accept="*/*", timeout=30: page.encode())
    o = F.oryx(F.Reads())
    assert o["total"] == 21000
    tanks = o["categories"][0]
    assert tanks["name_sv"] == "Stridsvagnar" and tanks["total"] == 4200 and tanks["captured"] == 500
    assert [c["name"] for c in o["categories"]] == ["Tanks", "Aircraft"]


def test_source_down_stops_asking(monkeypatch):
    calls = []

    def boom(url, accept="*/*", timeout=30):
        calls.append(url)
        raise OSError("refused")
    monkeypatch.setattr(F, "_get", boom)
    r = F.Reads()
    for _ in range(F.GIVE_UP):
        assert F.wordpress("anfall", "militarnyi.com", "Militarnyi", "Akhtubinsk", r) == []
    try:
        F.wordpress("anfall", "militarnyi.com", "Militarnyi", "Akhtubinsk", r)
        raise AssertionError("expected SourceDown")
    except F.SourceDown:
        pass
    assert len(calls) == F.GIVE_UP


def test_oryx_parse_with_spans(monkeypatch):
    page = ("<title>Documenting Russian Equipment Losses During The Russian Invasion Of Ukraine - Oryx</title>"
            "<h3>Russia - 24341, of which: destroyed: 19294, damaged: 1012</h3>"
            "<h3>Losses of Armoured Combat Vehicles [Tanks, AFVs] - 14219, of which: destroyed: 11238</h3>"
            "<h3>Tanks (<span>4123</span>, of which destroyed: <span>3172</span>, damaged: 159, captured: 477)</h3>"
            "<h3>Ukraine - 9000, of which: destroyed: 7000</h3>")
    monkeypatch.setattr(F, "_get", lambda url, accept="*/*", timeout=30: page.encode())
    o = F.oryx(F.Reads())
    assert o["total"] == 24341
    assert o["categories"] == [{"name": "Tanks", "name_sv": "Stridsvagnar", "total": 4123, "destroyed": 3172, "damaged": 159, "captured": 477}]


def test_oryx_refusal_is_a_note_not_a_warning(monkeypatch, capsys):
    import urllib.error

    def refuse(url, accept="*/*", timeout=30):
        raise urllib.error.HTTPError(url, 429, "Too Many Requests", {}, None)
    monkeypatch.setattr(F, "_get", refuse)
    assert F.oryx(F.Reads()) is None
    out = capsys.readouterr().out
    assert "Oryx not read" in out and "!" not in out

    def broken(url, accept="*/*", timeout=30):
        raise OSError("connection reset")
    monkeypatch.setattr(F, "_get", broken)
    F.oryx(F.Reads())
    assert "! OSINT: Oryx not read" in capsys.readouterr().out
