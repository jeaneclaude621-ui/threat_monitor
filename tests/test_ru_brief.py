"""The Russian-side summary (Version 3.60): examples must name a Russian
post we have and quote it word for word."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from trends import ru_brief  # noqa: E402

ITEMS = {
    "a": {"id": "a", "side": "ru", "title": "Запад готовит провокацию", "detail": "НАТО стягивает войска к границе.",
          "where": "Kanal A", "url": "https://t.me/a/1", "published": "2026-12-03T06:00:00Z"},
    "b": {"id": "b", "side": "open", "title": "Open item", "detail": ""},
}


def test_needs_summary():
    assert ru_brief({"themes": []}, ITEMS) is None
    assert ru_brief("x", ITEMS) is None


def test_examples_checked():
    out = ru_brief({"summary_sv": "S", "themes": [{"title_sv": "Hot från Nato", "text_sv": "T", "examples": [
        {"id": "a", "quote": "НАТО стягивает войска", "quote_sv": "Nato drar ihop trupper"},
        {"id": "b", "quote": "x", "quote_sv": "y"},          # not Russian
        {"id": "zz", "quote": "x", "quote_sv": "y"},         # unknown
    ]}]}, ITEMS)
    ex = out["themes"][0]["examples"]
    assert len(ex) == 1
    assert ex[0]["where"] == "Kanal A" and ex[0]["url"] == "https://t.me/a/1"
    assert ex[0]["quote"] == "НАТО стягивает войска"


def test_invented_quote_dropped():
    out = ru_brief({"summary_sv": "S", "themes": [{"title_sv": "T", "examples": [
        {"id": "a", "quote": "Этого нет в посте", "quote_sv": "Det här finns inte"}]}]}, ITEMS)
    ex = out["themes"][0]["examples"][0]
    assert ex["quote"] == "" and ex["quote_sv"] == "Det här finns inte"
