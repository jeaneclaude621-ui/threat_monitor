"""Version 3.74: external noise that every morning run met (Google News
rate limits, ACLED's empty answer, an OpenStreetMap lookup) is a note, so it
no longer makes the run "partial"."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "schedule"))
import acled  # noqa: E402
import news_sources  # noqa: E402
import run_job  # noqa: E402


def _warnings(out: str) -> list:
    return [l.strip() for l in out.splitlines() if l.lstrip().startswith("!")]


def test_google_news_failure_is_a_note(monkeypatch, capsys):
    import urllib.error

    def busy(url, headers=None):
        raise urllib.error.HTTPError(url, 429, "Too Many Requests", {}, None)
    monkeypatch.setattr(news_sources, "_get", busy)
    monkeypatch.setattr(news_sources.time, "sleep", lambda s: None)
    monkeypatch.setattr(news_sources, "_google_off", False)
    monkeypatch.setattr(news_sources, "_google_fails", 0)
    for q in ("a", "b", "c", "d"):
        assert news_sources.google_news(q) == []
    out = capsys.readouterr().out
    assert "Google News off" in out
    assert _warnings(out) == []
    assert run_job.run_status(0, _warnings(out)) == "ok"


def test_acled_empty_answer_is_a_note(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(acled, "STATE", tmp_path / "acled.json")

    def empty(*a, **k):
        return json.loads("")
    monkeypatch.setattr(acled, "read", empty)
    rec = acled.fetch("2026-12-22", "2026-12-23", "daily", get=lambda *a: None, tok="t")
    out = capsys.readouterr().out
    assert rec["status"] == "no_data"
    assert _warnings(out) == []


def test_real_failures_still_count():
    assert run_job.run_status(0, ["! Survey call failed (NoModelAvailable: 503); the rest waits"]) == "partial"
    assert run_job.run_status(0, ["! MCF: feed failed (TimeoutError)"]) == "partial"
