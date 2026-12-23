"""
Fire seen by satellite at attacked bases: NASA FIRMS fire detections.

This is "fire seen", never confirmation of an attack: refineries and
industry flare day and night, so a detection near one proves nothing by
itself. For each attack on a base in the last ATTACK_DAYS days that has
not been checked, ask FIRMS's area API (VIIRS, near real time) for fire
detections within RADIUS_KM of the base in the WINDOW_DAYS after the
attack, and for the normal level: the BASELINE_DAYS before the attack,
same radius. Only a count clearly above that normal level (fire_seen)
marks the event with firms: {date, count, confidence, radius_km,
baseline}, and the app shows "brand sedd av satellit (NASA FIRMS)". No
model calls.

Needs FIRMS_MAP_KEY (a free key from NASA FIRMS, set as a repository
secret by the owner). Without it the module logs a line and does nothing.

    python3 src/forces_firms.py --dry-run    # which attacks would be checked
    python3 src/forces_firms.py check        # is the key valid, and does a query work (no state change)
"""
import csv
import io
import math
import os
import sys
import urllib.request
from datetime import date, timedelta

API = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/{source}/{area}/{days}/{date}"
SOURCES = ["VIIRS_SNPP_NRT", "VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT"]
ATTACK_DAYS = 3
WINDOW_DAYS = 2          # the attack day and the next: 48 hours
RADIUS_KM = 3.0
BASELINE_DAYS = 7        # the normal level: the week before the attack, same radius
API_MAX_DAYS = 5         # the area API's longest day range per request
# Fire is "seen" when the detections after the attack reach
# 1 + EXCESS_FACTOR x what the baseline rate predicts for the window: any
# detection where there are none normally, several times the usual at a
# site that flares every day.
EXCESS_FACTOR = 3.0
MAX_CHECKS = 20          # requests are cheap, but stay polite
UA = "threat-monitor/1 (https://github.com/jeaneclaude621-ui/threat_monitor)"
CONFIDENCE = {"l": "låg", "n": "normal", "h": "hög", "low": "låg", "nominal": "normal", "high": "hög"}


def km(lat1, lon1, lat2, lon2) -> float:
    la1, la2 = math.radians(lat1), math.radians(lat2)
    d = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(d))


def area(lat: float, lon: float, radius_km: float = RADIUS_KM) -> str:
    """west,south,east,north around the point, a little wider than the radius."""
    dlat = radius_km / 111.0 * 1.2
    dlon = dlat / max(math.cos(math.radians(lat)), 0.1)
    return f"{lon - dlon:.4f},{lat - dlat:.4f},{lon + dlon:.4f},{lat + dlat:.4f}"


def parse(text: str) -> list:
    """FIRMS CSV rows as dicts; an error message (not CSV) gives []."""
    if not text or not text.lstrip().startswith("latitude"):
        return []
    return list(csv.DictReader(io.StringIO(text)))


def match(rows: list, lat: float, lon: float, start: date, radius_km: float = RADIUS_KM,
          end: date = None) -> dict:
    """{date, count, confidence} for the detections within RADIUS_KM of the
    base on the attack day or the WINDOW_DAYS - 1 days after (or up to
    `end`), else None."""
    end = end or start + timedelta(days=WINDOW_DAYS - 1)
    hits, seen = [], set()
    for r in rows:
        k = (r.get("latitude"), r.get("longitude"), r.get("acq_date"), r.get("acq_time"))
        if k in seen:
            continue
        seen.add(k)
        try:
            d = date.fromisoformat(r["acq_date"])
            dist = km(lat, lon, float(r["latitude"]), float(r["longitude"]))
        except (KeyError, ValueError):
            continue
        if start <= d <= end and dist <= radius_km:
            hits.append((d, CONFIDENCE.get(str(r.get("confidence", "")).strip().lower(), str(r.get("confidence", "")))))
    if not hits:
        return None
    order = ["låg", "normal", "hög"]
    best = max((c for _, c in hits), key=lambda c: order.index(c) if c in order else -1)
    return {"date": min(d for d, _ in hits).isoformat(), "count": len(hits), "confidence": best, "radius_km": radius_km}


def baseline(rows: list, lat: float, lon: float, start: date, radius_km: float = RADIUS_KM) -> dict:
    """The normal level before the attack: detections within the radius in
    the BASELINE_DAYS before `start`."""
    first = start - timedelta(days=BASELINE_DAYS)
    hit = match(rows, lat, lon, first, radius_km, end=start - timedelta(days=1))
    return {"days": BASELINE_DAYS, "from": first.isoformat(),
            "to": (start - timedelta(days=1)).isoformat(), "count": hit["count"] if hit else 0}


def expected(base: dict) -> float:
    """Detections the baseline rate predicts for the window after the attack."""
    return base["count"] * WINDOW_DAYS / base["days"]


def fire_seen(count: int, base: dict) -> bool:
    """True when `count` detections after the attack clearly exceed the
    normal level."""
    return count >= 1 + EXCESS_FACTOR * expected(base)


def _ranges(start: date, days: int):
    """(first day, days) requests covering `days` days from `start`,
    each within the API's API_MAX_DAYS."""
    while days > 0:
        n = min(days, API_MAX_DAYS)
        yield start, n
        start, days = start + timedelta(days=n), days - n


def _get(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


TOWN_RADIUS_KM = 10.0   # an "other" strike placed only at its town (forces.locate_other)


def pending(state: dict, today: date) -> list:
    """(place, event, radius) for the recent attacks not yet checked: the
    listed bases' and, since Version 3.18, the other strikes the night
    placed on the map (refineries, depots, ports ...)."""
    since = (today - timedelta(days=ATTACK_DAYS)).isoformat()
    out = []
    for b in state.get("bases", []):
        for e in b.get("events", []):
            if e.get("kind") == "anfallen" and e.get("date", "") >= since and "firms" not in e:
                out.append((b, e, RADIUS_KM))
    for n in state.get("nights", []):
        for o in n.get("other", []):
            if o.get("lat") is not None and (o.get("date") or n["date"]) >= since and "firms" not in o:
                o.setdefault("date", n["date"])
                out.append(({"name": o["place"], "lat": o["lat"], "lon": o["lon"]}, o,
                            RADIUS_KM if o.get("precision") == "site" else TOWN_RADIUS_KM))
    return out[:MAX_CHECKS]


class KeyRefused(Exception):
    pass


class FirmsDown(Exception):
    """Version 3.73: FAIL_LIMIT requests in a row failed. On 19 Dec 2026 FIRMS
    answered nothing and each request waited a minute, until GitHub stopped
    the morning run after 90 minutes; now the rest waits for the next run."""


FAIL_LIMIT = 3
_fails = [0]


def _fetch(get, key, lat, lon, radius, first: date, days: int):
    """FIRMS rows for `days` days from `first`, all sources; None when
    every request failed."""
    rows, ok = [], False
    for source in SOURCES:
        for d0, n in _ranges(first, days):
            url = API.format(key=key, source=source, area=area(lat, lon, radius), days=n, date=d0.isoformat())
            try:
                text = get(url)
                if text.lstrip().lower().startswith("invalid"):
                    raise KeyRefused(text.strip()[:60])
                rows += parse(text)
                ok = True
                _fails[0] = 0
            except KeyRefused:
                raise
            except Exception as ex:
                _fails[0] += 1
                print(f"  ! FIRMS {source}: {type(ex).__name__}")
                if _fails[0] >= FAIL_LIMIT:
                    raise FirmsDown(f"{_fails[0]} requests in a row failed") from ex
    return rows if ok else None


def run(state: dict, today: date = None, key: str = None, get=None, dry_run: bool = False) -> int:
    """Checks the recent attacks; returns how many had fire seen clearly
    above the normal level before the attack."""
    today = today or date.today()
    key = key if key is not None else os.environ.get("FIRMS_MAP_KEY", "")
    todo = pending(state, today)
    if not key:
        print(f"  FIRMS: FIRMS_MAP_KEY not set; {len(todo)} recent attacks not checked")
        return 0
    get = get or _get
    found = 0
    _fails[0] = 0
    for b, e, radius in todo:
        start = date.fromisoformat(e["date"][:10])
        if dry_run:
            print(f"  FIRMS: would check {b.get('name')} {e['date']}")
            continue
        try:
            rows = _fetch(get, key, b["lat"], b["lon"], radius, start, WINDOW_DAYS) or []
            before = _fetch(get, key, b["lat"], b["lon"], radius, start - timedelta(days=BASELINE_DAYS), BASELINE_DAYS)
        except KeyRefused as ex:
            print(f"  ! FIRMS: the key was refused ({ex})")
            return found
        except FirmsDown as ex:
            print(f"  ! FIRMS unreachable ({ex}) - off for the rest of this run; "
                  f"the unchecked attacks wait for the next run")
            return found
        if before is None:
            # Without the normal level a detection means nothing: checked
            # again next night.
            print(f"  ! FIRMS: no baseline for {b.get('name')} {e['date']}; checked again next run")
            continue
        base = baseline(before, b["lat"], b["lon"], start, radius)
        hit = match(rows, b["lat"], b["lon"], start, radius)
        final = start + timedelta(days=WINDOW_DAYS) <= today
        # A check is final once the whole window is in the past; until then
        # a miss is checked again the next night.
        if hit and fire_seen(hit["count"], base):
            e["firms"] = dict(hit, baseline=base, fire_seen=True)
            found += 1
        elif final:
            e["firms"] = None
            if hit:
                # Fire there, but no more than usual: kept for the record,
                # not shown as fire seen.
                e["firms_normal"] = dict(hit, baseline=base, fire_seen=False)
                print(f"  FIRMS: {b.get('name')} {e['date']}: {hit['count']} detections, "
                      f"normal level {base['count']} in {BASELINE_DAYS} days - not counted as fire seen")
    print(f"  FIRMS: {len(todo)} recent attacks checked, {found} with fire seen by satellite above the normal level")
    return found


STATUS = "https://firms.modaps.eosdis.nasa.gov/mapserver/mapkey_status/?MAP_KEY={key}"
# A box over eastern Ukraine and the Russian border regions: there are fire
# detections there on almost any day, so an empty answer means something.
TEST_AREA = "30,44,42,52"


def check(key: str = None, get=None) -> bool:
    """The key's status at NASA and one real query for yesterday; prints, changes nothing."""
    import json
    key = key if key is not None else os.environ.get("FIRMS_MAP_KEY", "")
    get = get or _get
    if not key:
        print("  FIRMS check: FIRMS_MAP_KEY is not set")
        return False
    try:
        raw = get(STATUS.format(key=key))
    except Exception as ex:
        code = getattr(ex, "code", None)
        if code in (400, 401, 403):
            print(f"  ! FIRMS check: NASA refuses the key (HTTP {code}) - make a new one and update the FIRMS_MAP_KEY secret")
        else:
            print(f"  ! FIRMS check: the key status could not be read ({type(ex).__name__}: {str(ex)[:80]})")
        return False
    try:
        st = json.loads(raw)
    except ValueError:
        st = raw.strip()   # NASA answers in plain text when it does not know the key
    if not isinstance(st, dict) or "transaction_limit" not in st:
        print(f"  ! FIRMS check: NASA does not know the key ({str(st)[:80]})")
        return False
    print(f"  FIRMS check: the key is valid; {st.get('current_transactions')} of {st.get('transaction_limit')} "
          f"requests used in the current {st.get('transaction_interval', '10 minutes')}")
    day = (date.today() - timedelta(days=1)).isoformat()
    good = True
    for source in SOURCES:
        try:
            text = get(API.format(key=key, source=source, area=TEST_AREA, days=1, date=day))
        except Exception as ex:
            print(f"  ! FIRMS check {source}: {type(ex).__name__}: {str(ex)[:80]}")
            good = False
            continue
        if text.lstrip().lower().startswith("invalid"):
            print(f"  ! FIRMS check {source}: refused ({text.strip()[:60]})")
            good = False
            continue
        print(f"  FIRMS check {source}: {len(parse(text))} fire detections over eastern Ukraine on {day}")
    return good


if __name__ == "__main__":
    if sys.argv[1:2] == ["check"]:
        sys.exit(0 if check() else 1)
    sys.path.insert(0, os.path.dirname(__file__))
    import forces
    st = forces.load()
    run(st, dry_run="--dry-run" in sys.argv)
