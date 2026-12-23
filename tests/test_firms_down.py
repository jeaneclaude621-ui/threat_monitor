"""Version 3.73: FIRMS down stops after three failed requests, not after 90 minutes."""
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import forces_firms  # noqa: E402


def _state(n):
    return {"bases": [{"name": f"B{i}", "lat": 50.0 + i, "lon": 40.0,
                       "events": [{"kind": "anfallen", "date": "2026-12-18"}]} for i in range(n)]}


def test_gives_up_after_three_failures():
    calls = []

    def down(url):
        calls.append(url)
        raise OSError("timed out")
    st = _state(5)
    assert forces_firms.run(st, today=date(2026, 12, 19), key="k", get=down) == 0
    assert len(calls) == forces_firms.FAIL_LIMIT
    # nothing is marked checked: the next run tries again
    assert all("firms" not in e for b in st["bases"] for e in b["events"])


def test_a_success_resets_the_count():
    n = [0]

    def flaky(url):
        n[0] += 1
        if n[0] % 2:
            raise OSError("timed out")
        return "latitude,longitude,acq_date\n"
    forces_firms.run(_state(2), today=date(2026, 12, 19), key="k", get=flaky)
    assert n[0] > forces_firms.FAIL_LIMIT
