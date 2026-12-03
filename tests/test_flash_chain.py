import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import common  # noqa: E402


class Resp:
    def __init__(self, text):
        self.text = text
        self.candidates = []


def setup(monkeypatch, answers):
    calls = []

    def gen(client, prompt, config, model):
        calls.append(model)
        a = answers.get(model)
        if a is None:
            raise common.ModelUnavailable(f"{model} 503")
        return Resp(a)
    monkeypatch.setattr(common, "_generate_with_retry", gen)
    monkeypatch.setattr(common, "get_client", lambda: None)
    monkeypatch.setattr(common, "_chain", [["gemini-3.7-flash", "gemini-3.6-flash", "gemini-4-hydrogen"]])
    monkeypatch.setattr(common, "_chain_down", set())
    monkeypatch.setattr(common, "_lite", ["gemini-3.5-flash-lite"])
    monkeypatch.setattr(common, "_third", [None])
    return calls


def test_chain_before_lite_and_not_counted_as_reserve(monkeypatch):
    calls = setup(monkeypatch, {"gemini-3.6-flash": "ok"})
    assert common.ask_model("x") == "ok"
    assert calls == [common.MODEL, "gemini-3.7-flash", "gemini-3.6-flash"]
    assert common.MODEL_CALLS[-1] == {"model": "gemini-3.6-flash", "requested": common.MODEL, "fallback": False}
    # 3.7 failed once: the next call skips it
    calls.clear()
    common.ask_model("y")
    assert calls == [common.MODEL, "gemini-3.6-flash"]


def test_chain_spent_goes_to_lite(monkeypatch):
    calls = setup(monkeypatch, {"gemini-3.5-flash-lite": "lite"})
    assert common.ask_model("x") == "lite"
    assert calls[-1] == "gemini-3.5-flash-lite" and common.MODEL_CALLS[-1]["fallback"] is True


def test_no_fallback_still_walks_chain_then_raises(monkeypatch):
    calls = setup(monkeypatch, {})
    try:
        common.ask_model("x", model=common.MODEL, fallback=False)
        raise AssertionError
    except common.NoModelAvailable:
        pass
    assert calls == [common.MODEL, "gemini-3.7-flash", "gemini-3.6-flash", "gemini-4-hydrogen"]


def test_light_model_call_has_no_chain(monkeypatch):
    calls = setup(monkeypatch, {})
    try:
        common.ask_model("x", model="gemini-3.5-flash-lite", fallback=False)
    except common.NoModelAvailable:
        pass
    assert calls == ["gemini-3.5-flash-lite"]
