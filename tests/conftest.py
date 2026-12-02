"""Tests never reach a real model: the reserve providers outside Gemini
(src/model_providers.py) read their keys from the environment, so these are
cleared for every test."""
import os

import pytest

# The morning sweep waits minutes for an overloaded main model (Version 3.57): not in tests.
os.environ["SWEEP_MAIN_WAITS"] = ""


@pytest.fixture(autouse=True)
def _no_reserve_keys(monkeypatch):
    for k in ("MISTRAL_API_KEY", "GITHUB_MODELS_TOKEN", "GITHUB_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    # Workers AI goes through the app's Worker (Version 3.38): off in tests.
    monkeypatch.setenv("CLOUDFLARE_AI", "0")
