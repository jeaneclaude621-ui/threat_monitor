"""
Actors in the incidents (Version 3.66): the people, companies,
organisations and vessels that open reporting names as involved in
suspected hostile activity (sabotage, espionage, sanctions evasion, the
shadow fleet, influence operations, cyber attacks), any nationality, for
an analyst to look up further in another system. Admins only in the app.

The material is what the monitor already holds: the incident log
(data/incidents.json) and the morning reports' events
(reports/*_report_data.json), each with its sources. The light model reads
them in batches and lists the actors each one names, with their role
(misstänkt, gripen, åtalad, dömd, sanktionerad, kopplad) and what the text
says about them. Victims, witnesses, journalists, analysts and officials
who only comment or act in office are never listed. Each item is read once;
the nightly run reads only what is new.

The state: data/entities.json {done: {item id: date}, mentions: [...]}.
The app: PUT /api/ingest/entities (served to admins at /api/admin/entities).

    python3 src/entities.py run        # new incidents and events (after the morning report)
    python3 src/entities.py backfill   # everything not yet read, in batches
    python3 src/entities.py stats      # the most named actors
    python3 src/entities.py push       # send the mentions to the app again
"""
import json
import re
import sys
import unicodedata
from collections import Counter
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import DATA_DIR, OUTPUT_DIR

PATH = DATA_DIR / "entities.json"
BATCH = 25                 # items per model call
MAX_CALLS_RUN = 4          # the nightly run's calls at most (light model)
MAX_CALLS_BACKFILL = 40
TYPES = ("person", "foretag", "organisation", "fartyg")
ROLES = ("misstänkt", "gripen", "åtalad", "dömd", "sanktionerad", "kopplad")

SYSTEM = ("You extract named actors from security reporting for a Swedish threat monitor's analysts. "
          "Strict JSON only. You never guess a name that is not in the text.")


def prompt_for(lines: str) -> str:
    return f"""Below are incidents and events from open reporting, each with an id like [I3].

List every PERSON, COMPANY, ORGANISATION or VESSEL that the text names as involved in suspected
hostile or illicit activity: sabotage, arson, attacks, espionage, recruitment of agents, sanctions
evasion, the shadow fleet, smuggling of military goods, cyber attacks, influence or disinformation
operations, assassination plots. Any nationality - front companies and proxies are often not Russian.

Include an actor only when the text itself ties it to such activity: suspected, arrested, charged,
convicted, sanctioned for it, or named as owner, operator, employer, financier or handler.
NEVER list: victims, witnesses, journalists, researchers, analysts, lawyers, or officials and
politicians who only comment, investigate or act in office; nor a country itself ("Russia").
Intelligence services and military units count as organisations (e.g. "GRU unit 29155").
Write the name as the text gives it, in Latin letters; a vessel's name without "MV"/"the".

For each actor:
- "item": the id of the incident or event, copied exactly (e.g. "I3");
- "name": the name;
- "type": "person", "foretag" (company), "organisation" or "fartyg" (vessel);
- "role": "misstänkt", "gripen", "åtalad", "dömd", "sanktionerad" or "kopplad";
- "nationality": ISO 3166-1 alpha-2 (a vessel: its flag state) when the text says, else null;
- "basis_sv": one short Swedish sentence on what the text says the actor did or is suspected of.
One actor once per item. If no item names such an actor, answer {{"actors": []}}.

Items:
{lines}

Respond as strict JSON: {{"actors": [{{"item": "I1", "name": "...", "type": "...", "role": "...",
"nationality": null, "basis_sv": "..."}}]}}"""


# ------------------------------------------------------------------ material
def _src(outlet, title, url):
    return {"outlet": (outlet or "").strip()[:80], "title": (title or "").strip()[:200], "url": url}


def items() -> list:
    """Every incident and report event, newest first, as
    {id, date, kind, title, text, sources}."""
    from blocklist import blocked
    out = []
    try:
        inc = json.loads((DATA_DIR / "incidents.json").read_text(encoding="utf-8")).get("incidents", [])
    except (FileNotFoundError, ValueError):
        inc = []
    for i in inc:
        srcs = [_src(s.get("outlet"), s.get("title"), s.get("url")) for s in i.get("sources") or []
                if s.get("url") and not blocked(s.get("url"), s.get("outlet"))]
        if not srcs:
            continue
        out.append({"id": f"inc:{i['id']}", "date": i["date"], "kind": "incident", "title": i.get("title_sv") or "",
                    "text": " ".join(filter(None, [i.get("summary_sv"), " | ".join(s["title"] for s in srcs[:4])])),
                    "sources": srcs[:6]})
    for f in sorted(OUTPUT_DIR.glob("*_report_data.json")):
        try:
            rep = json.loads(f.read_text(encoding="utf-8"))
        except ValueError:
            continue
        day = f.name[:10]
        for n, e in enumerate(rep.get("events") or []):
            arts = [a for a in e.get("articles") or [] if isinstance(a, dict) and a.get("url") and not blocked(a.get("url"), a.get("outlet"))]
            if not arts:
                continue
            srcs = [_src(a.get("outlet"), a.get("title"), a["url"]) for a in arts]
            out.append({"id": f"ev:{e.get('id') or f'{day}-e{n + 1}'}", "date": day, "kind": "event",
                        "title": e.get("title_sv") or e.get("title") or "",
                        "text": " ".join(filter(None, [e.get("title"), e.get("detail"), " | ".join(s["title"] for s in srcs[:5])])),
                        "sources": srcs[:6]})
    out.sort(key=lambda x: x["date"], reverse=True)
    return out


# ------------------------------------------------------------------ names
def key(name: str) -> str:
    """One key per actor however the reports write the name."""
    t = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    t = re.sub(r"\b(mv|m/v|the|llc|ltd|limited|gmbh|ab|oy|as|ooo|jsc|pjsc|inc|sa|s\.a\.|plc|co)\b\.?", " ", t)
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


# A description, not a name: "Russian intelligence", "rysk underrättelsetjänst", "unknown hackers".
GENERIC = re.compile(r"^(the )?(russian|russia s|rysk|ryska|pro russian|prorysk|ryssvanlig|unknown|okand|okanda|unidentified|foreign|"
                     r"chinese|iranian|belarusian)?\s*(military |state |secret )?(intelligence( services?| agenc(y|ies))?|underrattelsetjanst(en|er)?|"
                     r"security services?|special services?|services?|(hacker )?groups?|hackers?( groups?)?|hackergrupper|agents?|spies|spioner|saboteurs?|sabotorer|military|militaren|"
                     r"armed forces|government|regeringen|authorities|myndigheter(na)?)$")


def generic(name: str) -> bool:
    return bool(GENERIC.match(key(name)))


def clean(a: dict, by_ref: dict) -> dict:
    item = by_ref.get(str(a.get("item") or "").strip())
    name = re.sub(r"\s+", " ", str(a.get("name") or "")).strip(" .,\"'")
    if not item or not (2 <= len(name) <= 120) or not key(name):
        return None
    # The name must be in the item's text (or its sources' headlines): no invented names.
    hay = key(" ".join([item["title"], item["text"]] + [s["title"] for s in item["sources"]]))
    if key(name) not in hay and not all(w in hay.split() for w in key(name).split()):
        return None
    if key(name) in {"russia", "russian federation", "kremlin", "ukraine", "belarus", "china", "iran"} or generic(name):
        return None
    t = a.get("type") if a.get("type") in TYPES else "organisation"
    role = a.get("role") if a.get("role") in ROLES else "kopplad"
    nat = a.get("nationality")
    nat = nat.upper() if isinstance(nat, str) and re.fullmatch(r"[A-Za-z]{2}", nat) else None
    return {"name": name, "key": key(name), "type": t, "role": role, "nationality": nat,
            "basis_sv": str(a.get("basis_sv") or "").strip()[:300], "item": item["id"], "date": item["date"],
            "kind": item["kind"], "title": item["title"][:200], "sources": item["sources"][:3]}


# ------------------------------------------------------------------ from the morning report
EXTRA = ("organisation", "aliases", "imo", "mmsi", "flag", "sanctioned_by")


def from_events(state: dict) -> int:
    """Version 3.75: the morning report names an event's actors itself
    ("actors", checked by event_meta.clean). Those events are taken from
    the report and marked read, so the light model reads only the
    incidents and the older events - no extra calls."""
    from blocklist import blocked
    seen = {(m["item"], m["key"]) for m in state["mentions"]}
    today = datetime.now().date().isoformat()
    found = 0
    for f in sorted(OUTPUT_DIR.glob("*_report_data.json")):
        try:
            rep = json.loads(f.read_text(encoding="utf-8"))
        except ValueError:
            continue
        day = f.name[:10]
        for n, e in enumerate(rep.get("events") or []):
            item = f"ev:{e.get('id') or f'{day}-e{n + 1}'}"
            if "actors" not in e or item in state["done"]:
                continue
            arts = [a for a in e.get("articles") or [] if isinstance(a, dict) and a.get("url")
                    and not blocked(a.get("url"), a.get("outlet"))]
            srcs = [_src(a.get("outlet"), a.get("title"), a["url"]) for a in arts][:3]
            for a in e.get("actors") or []:
                name = a.get("name") or ""
                if not srcs or not key(name) or generic(name) or (item, key(name)) in seen:
                    continue
                if key(name) in {"russia", "russian federation", "kremlin", "ukraine", "belarus", "china", "iran"}:
                    continue
                m = {"name": name, "key": key(name), "type": a.get("type") if a.get("type") in TYPES else "organisation",
                     "role": a.get("role") if a.get("role") in ROLES else "kopplad", "nationality": a.get("nationality"),
                     "basis_sv": (a.get("basis_sv") or "")[:300], "item": item, "date": day, "kind": "event",
                     "title": (e.get("title_sv") or e.get("title") or "")[:200], "sources": srcs}
                for k in EXTRA:
                    if a.get(k):
                        m[k] = a[k]
                state["mentions"].append(m)
                seen.add((item, m["key"]))
                found += 1
            state["done"][item] = today
    if found:
        print(f"  Entities: {found} mentions from the morning report's own actor lists")
    return found


def canonical_keys(mentions: list) -> dict:
    """One key per actor across spellings: names joined by an alias
    ("Ch-101"/"Kh-101", "Nizhny"/"Nizhniy") share the most named key."""
    parent = {}

    def find(k):
        parent.setdefault(k, k)
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k
    for m in mentions:
        find(m["key"])
        for a in m.get("aliases") or []:
            if key(a) and not generic(a):
                parent[find(key(a))] = find(m["key"])
    count = Counter(m["key"] for m in mentions)
    groups = {}
    for k in parent:
        groups.setdefault(find(k), []).append(k)
    out = {}
    for ks in groups.values():
        best = max(ks, key=lambda k: (count.get(k, 0), -len(k)))
        for k in ks:
            out[k] = best
    return out


# ------------------------------------------------------------------ runs
def load() -> dict:
    if PATH.exists():
        return json.loads(PATH.read_text(encoding="utf-8"))
    return {"done": {}, "mentions": [], "updated": None}


def save(state: dict):
    state["updated"] = datetime.now().isoformat(timespec="minutes")
    PATH.parent.mkdir(parents=True, exist_ok=True)
    PATH.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")


def read(state: dict, max_calls: int) -> dict:
    """Reads the items not yet read, BATCH per call, at most max_calls calls."""
    import common
    todo = [i for i in items() if i["id"] not in state["done"]]
    model = common.lite_model() or common.MODEL
    calls = found = 0
    for start in range(0, len(todo), BATCH):
        if calls >= max_calls:
            break
        chunk = todo[start:start + BATCH]
        by_ref = {f"I{n + 1}": it for n, it in enumerate(chunk)}
        lines = "\n".join(f"[{r}] {it['date']} · {it['title']} · {it['text'][:900]}" for r, it in by_ref.items())
        calls += 1
        try:
            result = common.ask_model_json(prompt_for(lines), system=SYSTEM, max_tokens=6000, model=model)
        except Exception as e:
            print(f"  ! Entities: call failed ({type(e).__name__}: {str(e)[:160]})")
            break
        raw = result.get("actors") if isinstance(result, dict) else None
        new = [m for m in (clean(a, by_ref) for a in (raw if isinstance(raw, list) else [])) if m]
        seen = {(m["item"], m["key"]) for m in state["mentions"]}
        for m in new:
            if (m["item"], m["key"]) not in seen:
                state["mentions"].append(m)
                seen.add((m["item"], m["key"]))
                found += 1
        today = datetime.now().date().isoformat()
        for it in chunk:
            state["done"][it["id"]] = today
    left = len([i for i in items() if i["id"] not in state["done"]])
    print(f"  Entities: {calls} calls on {model}, {found} new mentions, {len(state['mentions'])} in all; {left} items left")
    return {"calls": calls, "found": found, "left": left}


def payload(state: dict) -> dict:
    ms = [m for m in state["mentions"] if not generic(m["name"])]
    canon = canonical_keys(ms)
    ms = [{**m, "key": canon.get(m["key"], m["key"])} for m in ms]
    out = {"date": datetime.now().date().isoformat(), "updated": state.get("updated"),
           "note": "Aktörer som öppna källor nämner i samband med misstänkt verksamhet. Misstanke är inte skuld; inte verifierat.",
           "mentions": sorted(ms, key=lambda m: (m["date"], m["item"]), reverse=True)}
    # Version 3.75: the statements on the record, for the admin page and its export.
    try:
        meta = json.loads((DATA_DIR / "event_meta.json").read_text(encoding="utf-8"))
        out["statements"] = meta.get("statements", [])[:3000]
    except (FileNotFoundError, ValueError):
        out["statements"] = []
    return out


def push(state: dict) -> bool:
    from app_sync import push_entities
    return push_entities(payload(state))


def stats(state: dict = None) -> list:
    state = state or load()
    c = Counter(m["key"] for m in state["mentions"])
    names = {m["key"]: m["name"] for m in state["mentions"]}
    top = [(names[k], n) for k, n in c.most_common(30)]
    for name, n in top:
        print(f"  {n:3d}  {name}")
    return top


def run(max_calls: int = MAX_CALLS_RUN):
    state = load()
    from_events(state)
    read(state, max_calls)
    save(state)
    push(state)


def run_safe():
    try:
        run()
    except Exception as e:
        print(f"  ! Entities failed ({type(e).__name__}: {str(e)[:200]})")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    if cmd == "run":
        run()
    elif cmd == "backfill":
        run(MAX_CALLS_BACKFILL)
        stats()
    elif cmd == "stats":
        stats()
    elif cmd == "push":
        push(load())
