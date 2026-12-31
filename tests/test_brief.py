"""The weekly brief's job (src/brief.py, Version 3.59): references, the
fallback without a model, the model's answer cleaned, and the pages."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import brief  # noqa: E402

SPEC = json.loads((Path(__file__).parent / "fixtures" / "brief_sample.json").read_text())


def test_refs_numbered_once_in_order():
    r = brief.Refs()
    a = {"outlet": "Reuters", "title": "A", "url": "https://r/a"}
    b = {"outlet": "AP", "title": "B", "url": "https://ap/b"}
    assert r.cite([a, b], 2) == ' <span class="cite">[1,2]</span>'
    assert r.cite([b], 1) == ' <span class="cite">[2]</span>'
    assert r.cite([], 3) == ""
    assert len(r.items) == 2


def test_fallback_uses_material():
    keyed = brief.keyed_items(SPEC)
    syn = brief.fallback_synthesis(SPEC, keyed)
    assert syn["model"] is None and syn["bluf"]
    assert len(syn["judgments"]) == 3 and all(j["items"] for j in syn["judgments"])


def test_model_answer_cleaned():
    keys = {"p1", "p2"}
    out = brief.clean_synthesis({"title": "T", "bluf": "B", "judgments": [
        {"text": "J1", "likelihood": "sannolikt", "items": ["p1", "p9", 3]},
        {"text": "J2", "likelihood": "troligt", "items": []}], "known": [{"text": "K", "items": ["p2"]}],
        "unknown": ["U", 5], "indicators": ["I"]}, keys, "m")
    assert out["judgments"][0] == {"text": "J1", "likelihood": "Sannolikt", "items": ["p1"]}
    assert out["judgments"][1]["likelihood"] is None    # not a word from the scale
    assert out["unknown"] == ["U"]
    assert brief.clean_synthesis({"bluf": "", "judgments": []}, keys, "m") is None


def test_render_has_every_page_and_original_links():
    keyed = brief.keyed_items(SPEC)
    syn = brief.fallback_synthesis(SPEC, keyed)
    doc, title = brief.render(SPEC, keyed, syn, brief.P1[0], brief.P2[0], brief.P3[0], {"made": "2026-12-03 08:00", "model": None})
    assert doc.count('<section class="page">') == 3
    assert "https://www.reuters.com/world/europe/article-0-2026-12-01/" in doc
    assert "Källor" in doc and "Huvudbedömningar" in doc and "Indikatorer" in doc
    assert "<script>alert" not in doc


def test_text_is_escaped():
    spec = json.loads(json.dumps(SPEC))
    spec["title"] = "<img src=x onerror=alert(1)>"
    keyed = brief.keyed_items(spec)
    doc, _ = brief.render(spec, keyed, brief.fallback_synthesis(spec, keyed), brief.P1[0], brief.P2[0], brief.P3[0], {"made": "x"})
    assert "<img src=x" not in doc


def test_presentation_from_sample(tmp_path, monkeypatch):
    """Version 3.62: the same choices as a .pptx; sources numbered, Russian posts not among them."""
    import json
    import zipfile
    import io
    import shutil
    import pytest
    import brief
    try:
        brief.chrome()
    except RuntimeError:
        pytest.skip("no Chrome for the map")
    monkeypatch.setenv("BRIEF_NO_MODEL", "1")
    spec = json.loads((brief.ROOT / "tests" / "fixtures" / "brief_sample.json").read_text())
    spec["format"] = "pptx"
    data, slides, title, _ = brief.build(spec, tmp_path)
    assert data[:4] == b"PK\x03\x04" and 6 <= slides <= 9
    z = zipfile.ZipFile(io.BytesIO(data))
    xml = "".join(z.read(n).decode("utf-8", "ignore") for n in z.namelist() if n.startswith("ppt/slides/slide"))
    rels = "".join(z.read(n).decode("utf-8", "ignore") for n in z.namelist() if n.startswith("ppt/slides/_rels/"))
    assert "Källor" in xml and "[1]" in xml
    assert "t.me/example" in rels           # the quoted post is linked ...
    assert "t.me" not in xml.split("Källor")[-1].split("Ryska inlägg")[0]   # ... but not listed as a source


CYBER = {"mode": "med", "image": False, "articles": True, "items": [
    {"id": "cy-1", "date": "2026-12-14", "title": "Storbritannien pekar ut FSB för angrepp på elnätet", "text": "Strömavbrott i Wales.",
     "value": 7, "score": 9.1, "tags": ["Cybernivå 7: fysisk verkan, utpekad aktör"],
     "refs": [{"outlet": "Reuters", "title": "UK blames FSB", "url": "https://www.reuters.com/cyber-1", "date": "2026-12-14"}]}]}


def test_cyber_section_in_the_pdf():
    """Version 3.72: Cyberbedömning on page 2, each item with its level."""
    spec = json.loads(json.dumps(SPEC))
    spec["sections"]["cyber"] = CYBER
    keyed = brief.keyed_items(spec)
    assert any(sec == "cyber" for _, sec, _ in keyed)
    assert "Cybernivå 7" in brief.model_prompt(spec, keyed)
    doc, _ = brief.render(spec, keyed, brief.fallback_synthesis(spec, keyed), brief.P1[0], brief.P2[0], brief.P3[0], {"made": "x"})
    assert "Cyberbedömning" in doc and "Cybernivå 7: fysisk verkan, utpekad aktör" in doc
    assert "https://www.reuters.com/cyber-1" in doc


def test_cyber_slide_in_the_presentation(tmp_path, monkeypatch):
    import io
    import zipfile
    import pytest
    try:
        brief.chrome()
    except RuntimeError:
        pytest.skip("no Chrome for the map")
    monkeypatch.setenv("BRIEF_NO_MODEL", "1")
    spec = json.loads(json.dumps(SPEC))
    spec["sections"]["cyber"] = CYBER
    spec["format"] = "pptx"
    data, slides, _, _ = brief.build(spec, tmp_path)
    z = zipfile.ZipFile(io.BytesIO(data))
    xml = "".join(z.read(n).decode("utf-8", "ignore") for n in z.namelist() if n.startswith("ppt/slides/slide"))
    assert "Cyberbedömning" in xml and "Cybernivå 7" in xml


STATEMENTS = {"mode": "med", "image": False, "articles": True, "items": [
    {"id": "st-2026-12-28-e1-0", "date": "2026-12-27", "title": "Władysław Kosiniak-Kamysz, Polens försvarsminister",
     "text": "Every such incident is a test of our readiness.", "tags": ["Varning", "Drönare i Polen"], "score": 8,
     "refs": [{"outlet": "Notes from Poland", "title": "Drone", "url": "https://notesfrompoland.com/st-1", "date": "2026-12-27"}]}]}


def test_statements_and_facts_in_the_pdf():
    """Version 3.75: Uttalanden on page 2, quoted; an event's facts under its title."""
    spec = json.loads(json.dumps(SPEC))
    spec["sections"]["statements"] = STATEMENTS
    first = spec["sections"]["events"]["items"][0]
    first["facts"] = "utpekad: Ryssland (bekräftad); vapen: Geran-5"
    keyed = brief.keyed_items(spec)
    prompt = brief.model_prompt(spec, keyed)
    assert "Uppgifter: utpekad: Ryssland" in prompt and "inte fakta" in prompt
    doc, _ = brief.render(spec, keyed, brief.fallback_synthesis(spec, keyed), brief.P1[0], brief.P2[0], brief.P3[0], {"made": "x"})
    assert "Uttalanden" in doc and "test of our readiness" in doc and "Varning" in doc
    assert "vapen: Geran-5" in doc and "https://notesfrompoland.com/st-1" in doc


def test_statements_slide_in_the_presentation(tmp_path, monkeypatch):
    import io
    import zipfile
    import pytest
    try:
        brief.chrome()
    except RuntimeError:
        pytest.skip("no Chrome for the map")
    monkeypatch.setenv("BRIEF_NO_MODEL", "1")
    spec = json.loads(json.dumps(SPEC))
    spec["sections"]["statements"] = STATEMENTS
    spec["format"] = "pptx"
    data, slides, _, _ = brief.build(spec, tmp_path)
    z = zipfile.ZipFile(io.BytesIO(data))
    xml = "".join(z.read(n).decode("utf-8", "ignore") for n in z.namelist() if n.startswith("ppt/slides/slide"))
    assert "Uttalanden" in xml and "test of our readiness" in xml

