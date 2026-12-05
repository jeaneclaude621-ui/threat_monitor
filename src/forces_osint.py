"""
The forces map's open sources beyond Wikipedia and ISW (Version 3.65):
what non-Russian open sources say about each base. No model calls.

Per base, kept in the forces state as base["osint"]:
  - Wikidata: the units stationed there (P466 occupant), who runs it
    (P137 operator) and since when (P571 inception), in Swedish or English.
  - Satellite imagery: news articles on satellite images of the base
    (AviVector, AMK Mapping, Maxar and others as the media carry them).
  - Strikes: Militarnyi's reports naming the base (Ukrainian: partisan).
  - Analysis: OSW, RUSI, IISS, CSIS, FOI and ISW pages naming the base.
  - Nuclear: Federation of American Scientists (FAS) pages naming the base.
And for the whole map, state["oryx"]: Russian equipment losses per category
from Oryx (photo-confirmed, so a floor, not the total).

Russian state media and Telegram never come in (blocklist.py). Ukrainian
outlets are marked partisan ("partsinlaga").

    python3 src/forces_osint.py full       # every base, all sources (the first big read)
    python3 src/forces_osint.py nightly    # Oryx, the newest feeds, and the bases read longest ago
    python3 src/forces_osint.py check      # one base, every source, saving nothing
"""
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

UA = "Mozilla/5.0 (compatible; threat-monitor/1; +https://github.com/jeaneclaude621-ui/threat_monitor)"
GAP = 1.0                 # seconds between requests to one site
GAPS = {"news.google.com": 2.5}   # Google News refuses fast series
GIVE_UP = 8               # a site that failed this many times running is left for the night
NUCLEAR = re.compile(r"Tu-?95|Tu-?160|Tu-?22|Iskander|Kinzhal|Yars|Topol|Sarmat|Bulava|Borei|Borej|12 ?GUMO|kärnvap|nukle|nuclear", re.I)
NIGHTLY_BASES = 40        # bases read again each night (all of them in about 11 nights)
REFRESH_DAYS = 14
KEEP = 6                  # items kept per kind and base
KINDS = ("satellit", "anfall", "analys", "karnvapen")
PARTISAN = re.compile(r"militarnyi|мілітарний|mil\.in\.ua|kyiv ?post|kyivpost|ukranews|ukrainska|українськ|укрінформ|"
                      r"ukrinform|kyiv ?independent|kyivindependent|defen[cs]e ?express|pravda\.com\.ua|ukrainska pravda|"
                      r"unian|nv\.ua|rbc\.ua|censor|focus\.ua|gur\.gov\.ua|mil\.gov\.ua|armyinform|ukrainian|general staff|"
                      r"hromadske|suspilne|euromaidan|united24|espreso", re.I)
THINK_TANKS = "site:osw.waw.pl OR site:rusi.org OR site:iiss.org OR site:csis.org OR site:foi.se OR site:understandingwar.org"
ORYX_URL = "https://www.oryxspioenkop.com/2022/02/attack-on-europe-documenting-equipment.html"
ORYX_SV = {
    "Tanks": "Stridsvagnar", "Armoured Fighting Vehicles": "Stridsfordon", "Infantry Fighting Vehicles": "Stridsfordon (infanteri)",
    "Armoured Personnel Carriers": "Pansarterrängbilar", "Self-Propelled Artillery": "Självgående artilleri", "Towed Artillery": "Bogserat artilleri",
    "Multiple Rocket Launchers": "Raketartilleri", "Anti-Aircraft Guns": "Luftvärnskanoner", "Self-Propelled Anti-Aircraft Guns": "Självgående luftvärn",
    "Surface-To-Air Missile Systems": "Luftvärnsrobotsystem", "Radars": "Radarstationer", "Aircraft": "Flygplan", "Helicopters": "Helikoptrar",
    "Unmanned Aerial Vehicles": "Drönare", "Naval Ships and Submarines": "Fartyg och ubåtar", "Trucks, Vehicles, and Jeeps": "Lastbilar och fordon",
    "Command Posts And Communications Stations": "Lednings- och sambandsplatser", "Engineering Vehicles And Equipment": "Ingenjörsfordon",
    "Jammers And Deception Systems": "Störsändare",
}

_last = {}


def _get(url: str, accept: str = "*/*", timeout: int = 30) -> bytes:
    host = urllib.parse.urlsplit(url).hostname or ""
    wait = GAPS.get(host, GAP) - (time.time() - _last.get(host, 0))
    if wait > 0:
        time.sleep(wait)
    _last[host] = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


class SourceDown(Exception):
    """A source that stopped answering this run: the base is read again another night."""


class Reads:
    """Each source's reads this run, for the app's reliability figures."""

    def __init__(self):
        self.by = {}
        self.streak = {}

    def down(self, source) -> bool:
        """The source failed GIVE_UP times running: not asked again this run."""
        return self.streak.get(source, 0) >= GIVE_UP

    def note(self, source, ok, items=0, error=None):
        self.streak[source] = 0 if ok else self.streak.get(source, 0) + 1
        r = self.by.setdefault(source, {"source": source, "kind": "web", "ok": True, "items": 0, "error": None, "n": 0, "failed": 0})
        r["n"] += 1
        r["items"] += items
        if not ok:
            r["failed"] += 1
            r["error"] = error

    def push(self):
        out = []
        for r in self.by.values():
            # one read per source and run; it failed when most of its requests did
            out.append({"source": r["source"], "kind": "web", "ok": r["failed"] * 2 <= r["n"], "items": r["items"],
                        "error": r["error"] if r["failed"] * 2 > r["n"] else None})
        try:
            from app_sync import push_reads
            push_reads(out)
        except Exception:
            pass


# ------------------------------------------------------------------ names
def search_name(b: dict) -> str:
    """The place as English-language reporting spells it: forces.py's romanised
    Russian name ("Akhtubinsk"), else Wikidata's English label without
    "Air Base" and the like."""
    import forces
    en = forces.search_name(b)
    if not en or len(en) < 4:
        en = ((b.get("osint") or {}).get("wikidata") or {}).get("label_en") or b["name"]
        en = re.sub(r"\b(air ?base|airfield|airport|naval base|base)\b", "", en, flags=re.I)
    return re.split(r"[(,]", en)[0].strip()


# ------------------------------------------------------------------ sources
def wikidata(bases: list, reads: Reads) -> dict:
    """{Qid: {label_en, occupants, operators, inception}} for the bases with a Wikidata id."""
    ids = [b["id"] for b in bases if re.fullmatch(r"Q\d+", b["id"])]
    facts, refs = {}, set()
    for i in range(0, len(ids), 50):
        chunk = ids[i:i + 50]
        url = "https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode(
            {"action": "wbgetentities", "ids": "|".join(chunk), "props": "claims|labels", "languages": "en|sv", "format": "json"})
        try:
            ents = json.loads(_get(url, "application/json"))["entities"]
            reads.note("Wikidata", True, len(ents))
        except Exception as e:
            reads.note("Wikidata", False, 0, f"{type(e).__name__}: {str(e)[:100]}")
            continue
        for q, e in ents.items():
            claims = e.get("claims") or {}

            def ids_of(p):
                return [c["mainsnak"]["datavalue"]["value"]["id"] for c in claims.get(p, [])
                        if c.get("mainsnak", {}).get("datavalue", {}).get("type") == "wikibase-entityid"
                        and not any(qq for qq in (c.get("qualifiers") or {}).get("P582", []))][:8]   # P582: end time
            occ, op = ids_of("P466"), ids_of("P137")
            inc = None
            for c in claims.get("P571", []):
                v = c.get("mainsnak", {}).get("datavalue", {}).get("value") or {}
                m = re.match(r"[+-](\d{4})", v.get("time", ""))
                if m:
                    inc = m[1]
            refs.update(occ + op)
            facts[q] = {"label_en": (e.get("labels", {}).get("en") or {}).get("value"), "occupants": occ, "operators": op, "inception": inc}
    names = {}
    refs = sorted(refs)
    for i in range(0, len(refs), 50):
        url = "https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode(
            {"action": "wbgetentities", "ids": "|".join(refs[i:i + 50]), "props": "labels", "languages": "sv|en", "format": "json"})
        try:
            for q, e in json.loads(_get(url, "application/json"))["entities"].items():
                lab = e.get("labels") or {}
                names[q] = (lab.get("sv") or lab.get("en") or {}).get("value")
        except Exception:
            pass
    for f in facts.values():
        f["occupants"] = [n for n in (names.get(q) for q in f["occupants"]) if n]
        f["operators"] = [n for n in (names.get(q) for q in f["operators"]) if n]
    return facts


def _item(kind, outlet, title, url, when):
    from blocklist import blocked
    if not url or not title or blocked(url, outlet):
        return None
    return {"kind": kind, "outlet": (outlet or "").strip()[:80], "title": html.unescape(re.sub(r"<[^>]+>", "", title)).strip()[:220],
            "url": url[:500], "date": (when or "")[:10] or None, "partisan": bool(PARTISAN.search(f"{outlet} {url}"))}


def google(kind: str, query: str, reads: Reads, label: str) -> list:
    import feed_prefilter
    if reads.down(label):
        raise SourceDown(label)
    url = "https://news.google.com/rss/search?" + urllib.parse.urlencode({"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"})
    try:
        items = feed_prefilter.parse_feed(_get(url, "application/rss+xml"))
        reads.note(label, True, len(items))
    except Exception as e:
        reads.note(label, False, 0, f"{type(e).__name__}: {str(e)[:100]}")
        return []
    out = []
    for it in items[:10]:
        title, _, outlet = it["title"].rpartition(" - ")
        when = it.get("published")
        if isinstance(when, datetime):
            when = when.date().isoformat()
        x = _item(kind, outlet or "Google News", title or it["title"], it.get("link"), str(when or ""))
        if x:
            out.append(x)
    return out


def wordpress(kind: str, site: str, outlet: str, term: str, reads: Reads, search_api: bool = False) -> list:
    """A WordPress site's own search (Militarnyi, FAS)."""
    if reads.down(outlet):
        raise SourceDown(outlet)
    if search_api:
        url = f"https://{site}/wp-json/wp/v2/search?" + urllib.parse.urlencode({"search": term, "per_page": 5})
    else:
        url = f"https://{site}/wp-json/wp/v2/posts?" + urllib.parse.urlencode({"search": term, "per_page": 5, "_fields": "link,title,date"})
    try:
        rows = json.loads(_get(url, "application/json"))
        reads.note(outlet, True, len(rows))
    except Exception as e:
        reads.note(outlet, False, 0, f"{type(e).__name__}: {str(e)[:100]}")
        return []
    out = []
    for r in rows if isinstance(rows, list) else []:
        title = r.get("title")
        title = title.get("rendered") if isinstance(title, dict) else title
        x = _item(kind, outlet, title, r.get("link") or r.get("url"), r.get("date"))
        if x:
            out.append(x)
    return out


def read_base(b: dict, reads: Reads) -> list:
    name = search_name(b)
    if len(name) < 4:
        return []
    q = f'"{name}"'
    found = []
    found += google("satellit", f'{q} (satellite OR "satellite images" OR "satellite imagery")', reads, "Satellitbilder (Google News)")
    # Militarnyi (mil.in.ua, militarnyi.com): its own search finds little in English, Google News finds it.
    found += google("anfall", f"{q} (site:mil.in.ua OR site:militarnyi.com)", reads, "Militarnyi (Google News)")
    found += google("analys", f"{q} ({THINK_TANKS})", reads, "Analysinstitut (Google News)")
    if b.get("branch") in ("robot", "marin") or NUCLEAR.search(json.dumps([b.get("equipment"), b.get("original"), b.get("survey")], ensure_ascii=False)):
        found += wordpress("karnvapen", "fas.org", "Federation of American Scientists", name, reads, search_api=True)
    # the name must be in the headline: a search matches too loosely otherwise
    key = name.lower()[: max(5, len(name) - 2)]
    return [x for x in found if key in x["title"].lower()]


def merge_items(old: list, new: list) -> list:
    seen, out = set(), []
    for x in sorted(new + old, key=lambda x: x.get("date") or "", reverse=True):
        k = x["url"]
        if k in seen:
            continue
        seen.add(k)
        out.append(x)
    per = {}
    kept = []
    for x in out:
        per[x["kind"]] = per.get(x["kind"], 0) + 1
        if per[x["kind"]] <= KEEP:
            kept.append(x)
    return kept


def oryx(reads: Reads):
    """Russia's photo-confirmed equipment losses per category (Oryx)."""
    try:
        text = _get(ORYX_URL, "text/html", timeout=60).decode("utf-8", "replace")
    except Exception as e:
        reads.note("Oryx", False, 0, f"{type(e).__name__}: {str(e)[:100]}")
        # Version 3.68: Oryx (Blogspot) mostly refuses GitHub's runners (429, 403): a
        # note, not a warning, so the night is not "partial" for it. Other errors warn.
        refused = re.search(r"HTTP Error (429|403)", str(e))
        print(f"  {'' if refused else '! '}OSINT: Oryx not read ({type(e).__name__}: {str(e)[:100]})"
              + ("; tried again next night" if refused else ""))
        return None
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(re.sub(r"\s+", " ", text))
    # The page lists Russia first, then Ukraine: read only up to Ukraine's part.
    # (the page title says "... Of Ukraine - Oryx": cut at Ukraine's total, a number)
    start = text.find("Russia - ")
    ru = re.split(r"Ukraine - \d", text[max(start, 0):], maxsplit=1)[0]
    cats = []
    for m in re.finditer(r"([A-Z][A-Za-z ,-]{2,60}?) \(\s*(\d[\d,]*)\s*,\s*of which:?\s*(destroyed:\s*[\d,]+[^)]*)\)", ru):
        name = m[1].strip(" -")
        parts = dict((k.strip(), int(v.replace(",", ""))) for k, v in re.findall(r"(destroyed|damaged|abandoned|captured):\s*([\d,]+)", m[3]))
        if name.startswith("Russia") or name.lower() in {c["name"].lower() for c in cats}:
            continue
        cats.append({"name": name, "name_sv": ORYX_SV.get(name), "total": int(m[2].replace(",", "")), **parts})
    total = re.search(r"Russia - (\d[\d,]*), of which:? (destroyed: [\d,]+[^)]*)", ru)
    if not cats:
        reads.note("Oryx", False, 0, "the page's lists were not found")
        i = text.find("Russia -")
        print(f"  ! OSINT: Oryx read but not understood ({len(text)} characters; near 'Russia -': {text[max(i, 0):max(i, 0) + 300]!r}; near 'Tanks': {text[max(ru.find("Tanks ("), 0):max(ru.find("Tanks ("), 0) + 300]!r})")
        return None
    reads.note("Oryx", True, len(cats))
    out = {"date": date.today().isoformat(), "url": ORYX_URL, "categories": cats[:25]}
    if total:
        out["total"] = int(total[1].replace(",", ""))
    return out


# ------------------------------------------------------------------ runs
def due(bases: list, today: date) -> list:
    cutoff = (today - timedelta(days=REFRESH_DAYS)).isoformat()
    todo = [b for b in bases if not b.get("osint") or (b["osint"].get("date") or "") <= cutoff]
    return sorted(todo, key=lambda b: (b.get("osint") or {}).get("date", ""))


def run(state: dict, full: bool = False, limit: int = None) -> dict:
    """Reads the sources into the state. Returns counts. Never raises on one source."""
    today = date.today()
    reads = Reads()
    bases = state["bases"] if full else due(state["bases"], today)[: limit or NIGHTLY_BASES]
    facts = wikidata(bases, reads)
    n_items = 0
    for i, b in enumerate(bases):
        o = b.setdefault("osint", {})
        if b["id"] in facts:
            o["wikidata"] = facts[b["id"]]
        failed = sum(r["failed"] for r in reads.by.values())
        try:
            new = read_base(b, reads)
        except SourceDown as e:
            print(f"  ! OSINT: {e} stopped answering; the rest of the bases are read another night")
            break
        o["items"] = merge_items(o.get("items") or [], new)
        # A base whose sources all answered waits REFRESH_DAYS; one that met an error is due again tomorrow.
        if sum(r["failed"] for r in reads.by.values()) == failed:
            o["date"] = today.isoformat()
        n_items += len(new)
        if (i + 1) % 25 == 0:
            print(f"  OSINT: {i + 1} of {len(bases)} bases read, {n_items} items so far")
    lo = oryx(reads)
    if lo:
        state["oryx"] = lo
    reads.push()
    left = len(due(state["bases"], today))
    print(f"  OSINT: {len(bases)} bases read ({len(facts)} with Wikidata facts), {n_items} items; "
          f"Oryx {'read' if lo else 'not read'}; {left} bases due later")
    return {"bases": len(bases), "items": n_items, "oryx": bool(lo)}


def main():
    import forces
    cmd = sys.argv[1] if len(sys.argv) > 1 else "nightly"
    state = forces.load()
    forces.merge(state, forces.listed_bases(state))
    if cmd == "check":
        # An air base and a missile base (FAS is asked about the second).
        want = sys.argv[2:] or ["Q4073198"]
        picks = [x for x in state["bases"] if x["id"] in want] + [next(x for x in state["bases"] if x.get("branch") == "robot")]
        reads = Reads()
        for b in picks:
            print(json.dumps({"name": search_name(b), "wikidata": wikidata([b], reads).get(b["id"]),
                              "items": [{k: x[k] for k in ("kind", "outlet", "title", "date", "partisan")} for x in read_base(b, reads)]},
                             ensure_ascii=False, indent=1))
        lo = oryx(reads)
        print(json.dumps(lo, ensure_ascii=False)[:1500] if lo else "Oryx: not read")
        print(json.dumps(list(reads.by.values()), ensure_ascii=False))
        return 0
    run(state, full=(cmd == "full"))
    with open(forces.STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
    from app_sync import push_forces
    push_forces(forces.payload(state))
    return 0


if __name__ == "__main__":
    sys.exit(main())
