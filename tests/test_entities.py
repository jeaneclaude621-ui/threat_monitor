import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import entities as E  # noqa: E402

ITEM = {"id": "inc:x1", "date": "2026-11-20", "kind": "incident", "title": "Kabel skadad i Finska viken",
        "text": "Tankern Eagle S drog ankaret; Finnish police detained the crew of the Eagle S, owned by Caravella LLC FZ",
        "sources": [{"outlet": "Yle", "title": "Police seize Eagle S", "url": "https://yle.fi/a"}] * 4}


def test_key_folds_spelling_and_suffixes():
    assert E.key("MV Eagle S") == E.key("Eagle S") == "eagle s"
    assert E.key("Caravella LLC") == E.key("caravella") == "caravella"
    assert E.key("Jürgen Müller") == "jurgen muller"


def test_clean_keeps_named_actor_with_sources():
    m = E.clean({"item": "I1", "name": "Eagle S", "type": "fartyg", "role": "misstänkt", "nationality": "ck", "basis_sv": "x"}, {"I1": ITEM})
    assert m["key"] == "eagle s" and m["nationality"] == "CK" and len(m["sources"]) == 3 and m["date"] == "2026-11-20"


def test_clean_drops_invented_names_countries_and_unknown_items():
    by = {"I1": ITEM}
    assert E.clean({"item": "I1", "name": "Vladimir Ivanov", "type": "person", "role": "misstänkt"}, by) is None
    assert E.clean({"item": "I1", "name": "Russia", "type": "organisation", "role": "misstänkt"}, by) is None
    assert E.clean({"item": "I9", "name": "Eagle S", "type": "fartyg", "role": "misstänkt"}, by) is None


def test_clean_defaults_unknown_type_and_role():
    m = E.clean({"item": "I1", "name": "Caravella LLC FZ", "type": "ship?", "role": "boss"}, {"I1": ITEM})
    assert m["type"] == "organisation" and m["role"] == "kopplad"


def test_read_dedupes_and_marks_done(monkeypatch, tmp_path):
    import common
    monkeypatch.setattr(E, "items", lambda: [ITEM])
    monkeypatch.setattr(common, "lite_model", lambda: "lite")
    answers = {"actors": [{"item": "I1", "name": "Eagle S", "type": "fartyg", "role": "misstänkt"},
                          {"item": "I1", "name": "MV Eagle S", "type": "fartyg", "role": "kopplad"}]}
    monkeypatch.setattr(common, "ask_model_json", lambda *a, **k: answers)
    st = {"done": {}, "mentions": []}
    r = E.read(st, 4)
    assert r == {"calls": 1, "found": 1, "left": 0} and st["done"] == {"inc:x1": st["done"]["inc:x1"]}
    assert E.read(st, 4)["calls"] == 0


def test_generic_descriptions_are_not_names():
    for g in ("Russian intelligence", "rysk underrättelsetjänst", "unknown hackers", "Russian military intelligence", "saboteurs"):
        assert E.generic(g), g
    for n in ("GRU", "GRU Unit 29155", "FSB", "Alfa Watan", "Eagle S", "Oleg Levushkin"):
        assert not E.generic(n), n
