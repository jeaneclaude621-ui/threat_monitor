"""
Structured metadata on each morning-report event (Version 3.75), kept for
later use - search, export to another system, statistics over time:

  occurred     the date it happened, apart from the date it was reported
               (Finland's shoot-down on 23 Dec 2026 was reported on 26-27 Dec)
  attribution  who is pointed out, who points them out, and how firmly
  weapons      named weapon systems and munitions (Geran-5, Kh-101 ...)
  casualties   killed and injured, as numbers
  statements   who said what, when, as a short quote, with the article
  actors       named people, companies, organisations and vessels involved
               in the suspected activity - with organisation, aliases, and
               for vessels IMO, MMSI, flag and sanctions

The fields come from the morning report's own model call (no extra calls).
clean() checks them in app_data.enrich_events; build() collects them from
every report into data/event_meta.json after each morning run:

    python3 src/event_meta.py build    # rebuild data/event_meta.json from the reports
    python3 src/event_meta.py stats    # counts: statements, weapons, attributions
"""
import json
import re
import sys
from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
OCCURRED_MAX_DAYS = 60
ATTRIBUTED_BY = ("regering", "underrättelsetjänst", "åklagare", "polis", "militär",
                 "internationell organisation", "medier", "självtillskrivet", "ingen")
CONFIDENCE = ("bekräftad", "sannolik", "misstänkt", "påstådd", "ingen")
STATEMENT_KINDS = ("hot", "anklagelse", "attribution", "förnekelse", "besked", "varning", "krav")
SANCTIONERS = ("EU", "UK", "US", "CA", "AU", "CH", "NO", "JP", "NZ", "UA")
TYPES = ("person", "foretag", "organisation", "fartyg")
ROLES = ("misstänkt", "gripen", "åtalad", "dömd", "sanktionerad", "kopplad")
KEYS = ("occurred", "attribution", "weapons", "casualties", "statements", "actors")
MAX_STATEMENTS = 4
MAX_ACTORS = 8
MAX_WEAPONS = 6

# One spelling per weapon: Swedish and Ukrainian transliterations to the
# usual English one ("Ch-101" -> "Kh-101").
WEAPON_PREFIX = [(re.compile(r"^(Ch|X|Х)[-\s]?(\d{2,3})", re.I), r"Kh-\2")]


def _s(v, n: int):
    """A trimmed string of at most n characters, or None."""
    if not isinstance(v, str):
        return None
    v = re.sub(r"\s+", " ", v).strip(" .,;\"'")
    return v[:n] if v and v.lower() not in ("null", "none", "unknown", "okänd", "-") else None


def _cc(v):
    return v.strip().upper() if isinstance(v, str) and re.fullmatch(r"\s*[A-Za-z]{2}\s*", v) else None


def _day(v, report_date: str, max_days: int = OCCURRED_MAX_DAYS):
    """A date on or before the report and at most max_days before it."""
    if not isinstance(v, str) or not DATE_RE.match(v.strip()):
        return None
    try:
        d = date.fromisoformat(v.strip())
        r = date.fromisoformat(report_date)
    except ValueError:
        return None
    return d.isoformat() if r - timedelta(days=max_days) <= d <= r else None


def _int(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)) and v >= 0:
        return int(v)
    if isinstance(v, str) and re.fullmatch(r"\s*\d{1,6}\s*", v):
        return int(v)
    return None


def weapon(name: str):
    w = _s(name, 40)
    if not w:
        return None
    for rx, rep in WEAPON_PREFIX:
        w = rx.sub(rep, w)
    return w


def _refs(refs, ref_ids: dict) -> list:
    refs = [refs] if isinstance(refs, str) else refs if isinstance(refs, list) else []
    return list(dict.fromkeys(ref_ids[r] for r in (str(x).strip("[] ") for x in refs) if r in ref_ids))


def _key(name: str) -> str:
    from entities import key
    return key(name)


def clean(ev: dict, report_date: str, ref_ids: dict, hay: str = "") -> dict:
    """Checks the event's metadata fields in place. ref_ids maps the
    article list's refs to the event's verified article ids; a statement
    without a verified ref is left out, as is an actor whose name is in
    none of the event's texts (`hay`)."""
    ev["occurred"] = _day(ev.get("occurred"), report_date)

    a = ev.get("attribution") if isinstance(ev.get("attribution"), dict) else {}
    att = {"attributed_to": _s(a.get("attributed_to") or a.get("actor"), 80),
           "by": a.get("by") if a.get("by") in ATTRIBUTED_BY else None,
           "by_name": _s(a.get("by_name"), 80),
           "confidence": a.get("confidence") if a.get("confidence") in CONFIDENCE else None}
    if att["attributed_to"] and not att["confidence"]:
        att["confidence"] = "påstådd"
    ev["attribution"] = att if att["attributed_to"] or att["by"] or att["confidence"] not in (None, "ingen") else None

    ws = ev.get("weapons") if isinstance(ev.get("weapons"), list) else []
    ev["weapons"] = list(dict.fromkeys(w for w in (weapon(x) for x in ws) if w))[:MAX_WEAPONS]

    c = ev.get("casualties") if isinstance(ev.get("casualties"), dict) else {}
    cas = {"killed": _int(c.get("killed")), "injured": _int(c.get("injured"))}
    ev["casualties"] = cas if cas["killed"] is not None or cas["injured"] is not None else None

    out = []
    for s in ev.get("statements") if isinstance(ev.get("statements"), list) else []:
        if not isinstance(s, dict):
            continue
        who, quote = _s(s.get("who"), 80), _s(s.get("quote"), 300)
        refs = _refs(s.get("refs") or s.get("ref"), ref_ids)
        if not who or not quote or not refs:
            continue
        out.append({"who": who, "role": _s(s.get("role"), 80), "country": _cc(s.get("country")),
                    "date": _day(s.get("date"), report_date) or report_date,
                    "kind": s.get("kind") if s.get("kind") in STATEMENT_KINDS else "besked",
                    "quote": quote, "refs": refs})
    ev["statements"] = out[:MAX_STATEMENTS]

    hay_k = _key(hay)
    actors, seen = [], set()
    for x in ev.get("actors") if isinstance(ev.get("actors"), list) else []:
        if not isinstance(x, dict):
            continue
        name = _s(x.get("name"), 120)
        if not name or not _key(name):
            continue
        k = _key(name)
        if hay_k and k not in hay_k and not all(w in hay_k.split() for w in k.split()):
            continue
        if k in seen:
            continue
        seen.add(k)
        t = x.get("type") if x.get("type") in TYPES else "organisation"
        act = {"name": name, "type": t,
               "role": x.get("role") if x.get("role") in ROLES else "kopplad",
               "nationality": _cc(x.get("nationality")),
               "organisation": _s(x.get("organisation"), 80),
               "aliases": [a for a in dict.fromkeys(_s(y, 120) for y in (x.get("aliases") or [])
                                                    if isinstance(y, str)) if a and _key(a) != k][:5],
               "basis_sv": _s(x.get("basis_sv"), 300)}
        if t == "fartyg":
            imo = re.sub(r"\D", "", str(x.get("imo") or ""))
            mmsi = re.sub(r"\D", "", str(x.get("mmsi") or ""))
            act["imo"] = imo if len(imo) == 7 else None
            act["mmsi"] = mmsi if len(mmsi) == 9 else None
            act["flag"] = _cc(x.get("flag"))
        sb = x.get("sanctioned_by") if isinstance(x.get("sanctioned_by"), list) else []
        act["sanctioned_by"] = [s for s in dict.fromkeys(str(y).strip().upper() for y in sb) if s in SANCTIONERS]
        actors.append(act)
    ev["actors"] = actors[:MAX_ACTORS]
    return ev


FIELDS_PROMPT = """   - "occurred": "YYYY-MM-DD" - the day it happened (the start, for
     something that went on for days), which may be before the articles'
     day; null when the articles do not say;
   - "attribution": who is pointed out as behind it, or null for an
     event with no perpetrator (a decision, a statement, an exercise):
     {"attributed_to": "the named state body or group, e.g. GRU, FSB, Unit 29155,
      Russia - null if nobody is named",
      "by": "regering" | "underrättelsetjänst" | "åklagare" | "polis" |
      "militär" | "internationell organisation" | "medier" |
      "självtillskrivet" | "ingen" - who points them out,
      "by_name": "e.g. Polish prosecutors, US intelligence" or null,
      "confidence": "bekräftad" (an authority states it) | "sannolik" |
      "misstänkt" | "påstådd" (claimed only) | "ingen"};
   - "weapons": named weapon systems or munitions in it, e.g. ["Geran-5",
     "Kh-101"], [] for none;
   - "casualties": {"killed": number or null, "injured": number or null},
     the latest figures the articles give; null when nobody was hurt or
     it does not apply;
   - "statements": up to 4 statements on the record that matter for the
     assessment (threats, accusations, attributions, denials, decisions,
     warnings, demands), each {"who": "name", "role": "title and body",
     "country": "XX", "date": "YYYY-MM-DD", "kind": "hot" | "anklagelse" |
     "attribution" | "förnekelse" | "besked" | "varning" | "krav",
     "quote": "the words, quoted or closely paraphrased, max 40 words, in
     the article's language", "refs": ["A3"]}; [] for none;
   - "actors": up to 8 named people, companies, organisations and vessels
     the articles name as involved in the suspected activity (not
     victims, witnesses, journalists, analysts, or officials who only
     comment or act in office): {"name": "...", "type": "person" |
     "foretag" | "organisation" | "fartyg", "role": "misstänkt" | "gripen"
     | "åtalad" | "dömd" | "sanktionerad" | "kopplad", "nationality": "XX"
     or null, "organisation": "the body they belong to, e.g. GRU" or null,
     "aliases": ["other spellings in the articles"], "imo": "7 digits" or
     null, "mmsi": "9 digits" or null, "flag": "XX" or null (vessels),
     "sanctioned_by": ["EU", "UK", "US" ...] as the articles say,
     "basis_sv": "one Swedish sentence: what the articles say about them"};
     [] for none. Never a name that is not in the articles."""

FIELDS_JSON = """"occurred": "YYYY-MM-DD", "attribution": {"attributed_to": "...", "by": "...", "by_name": "...", "confidence": "..."},
     "weapons": ["..."], "casualties": {"killed": 0, "injured": 0},
     "statements": [{"who": "...", "role": "...", "country": "XX", "date": "YYYY-MM-DD", "kind": "...", "quote": "...", "refs": ["A1"]}],
     "actors": [{"name": "...", "type": "...", "role": "...", "nationality": "XX", "organisation": "...", "aliases": [], "imo": null, "mmsi": null, "flag": null, "sanctioned_by": [], "basis_sv": "..."}],"""


# ------------------------------------------------------------------ the log
def _path():
    from common import DATA_DIR
    return DATA_DIR / "event_meta.json"


def build(reports_dir: Path = None) -> dict:
    """data/event_meta.json from every morning report that has the fields:
    one row per event, and the statements as their own list."""
    from common import OUTPUT_DIR
    from blocklist import blocked
    reports_dir = reports_dir or OUTPUT_DIR
    events, statements = [], []
    for f in sorted(reports_dir.glob("*_report_data.json")):
        try:
            rep = json.loads(f.read_text(encoding="utf-8"))
        except ValueError:
            continue
        day = rep.get("date") or f.name[:10]
        for e in rep.get("events") or []:
            if not any(k in e for k in ("occurred", "attribution", "statements", "actors", "weapons")):
                continue
            arts = {a.get("id"): a for a in e.get("articles") or [] if isinstance(a, dict)}

            def src(ids):
                return [{"outlet": arts[i].get("outlet"), "title": arts[i].get("title"), "url": arts[i].get("url"),
                         "published": arts[i].get("published")}
                        for i in ids if i in arts and arts[i].get("url")
                        and not blocked(arts[i].get("url"), arts[i].get("outlet"))]
            row = {"id": e.get("id"), "reported": day, "occurred": e.get("occurred"),
                   "title_sv": e.get("title_sv") or e.get("title"), "score": e.get("score"),
                   "countries": e.get("countries") or [], "places": e.get("places") or [],
                   "topics": e.get("topics") or [], "thread_id": e.get("thread_id"),
                   "attribution": e.get("attribution"), "weapons": e.get("weapons") or [],
                   "casualties": e.get("casualties"),
                   "actors": [{k: v for k, v in a.items() if k != "basis_sv"} for a in e.get("actors") or []],
                   "sources": src(list(arts))[:6]}
            events.append(row)
            for s in e.get("statements") or []:
                statements.append({**{k: v for k, v in s.items() if k != "refs"}, "event": e.get("id"),
                                   "event_title_sv": row["title_sv"], "reported": day, "sources": src(s.get("refs") or [])})
    events.sort(key=lambda r: (r["reported"], r["id"] or ""), reverse=True)
    statements.sort(key=lambda s: (s["date"], s["event"] or ""), reverse=True)
    out = {"updated": datetime.now().isoformat(timespec="minutes"),
           "note": "Strukturerade uppgifter ur morgonrapporternas händelser (Version 3.75). Ur öppna källor; inte verifierat.",
           "events": events, "statements": statements}
    return out


def save(data: dict):
    p = _path()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")


def stats(data: dict) -> dict:
    w = Counter(x for e in data["events"] for x in e["weapons"])
    a = Counter((e["attribution"] or {}).get("attributed_to") for e in data["events"] if (e["attribution"] or {}).get("attributed_to"))
    who = Counter(s["who"] for s in data["statements"])
    out = {"events": len(data["events"]), "statements": len(data["statements"]),
           "weapons": w.most_common(10), "attributed_to": a.most_common(10), "speakers": who.most_common(10)}
    print(f"  Event metadata: {out['events']} events, {out['statements']} statements; "
          f"weapons {out['weapons'][:5]}; attributed to {out['attributed_to'][:5]}")
    return out


def run():
    data = build()
    save(data)
    stats(data)
    return data


def run_safe():
    try:
        return run()
    except Exception as e:
        print(f"  ! Event metadata failed ({type(e).__name__}: {str(e)[:200]})")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "build"
    if cmd == "build":
        run()
    elif cmd == "stats":
        stats(build())
