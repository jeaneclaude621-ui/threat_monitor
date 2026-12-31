"""
The weekly brief, "Veckoorientering" (Version 3.59; webapp/CONTRACT.md).

Someone signed in to the app picks a period, a focus and what to include
from each section; the Worker saves that (webapp/src/brief.js) and starts
.github/workflows/brief.yml, which runs this:

    python3 src/brief.py <brief id>          # the brief saved in the app
    python3 src/brief.py --sample out.pdf    # a sample from tests/fixtures/brief_sample.json, nothing sent

1. GET /api/export/brief/<id>: the choices and the person's address.
2. One model call (the third model, then the light one: never the main
   model's 20 calls a day) writes the conclusion, three key judgments with
   a word from a fixed probability scale, what we know and do not know,
   indicators and the outlook. Without a model the brief is still made, from
   the material alone, and says so.
3. HTML of three A4 pages, printed to PDF by headless Chrome. More than three
   pages: shorter texts and fewer items, again, until it fits.
4. PUT the PDF to /api/ingest/brief/<id>; mail it when asked.

Every item keeps its original articles: numbered references [n] in the
text, the list with outlet, title, date and link on the last page.
"""
import html
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import date, datetime
from email.message import EmailMessage
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

PUBLIC = ROOT / "webapp" / "public"
MAX_PAGES = 3
SCALE = ["Bekräftat", "Mycket sannolikt", "Sannolikt", "Möjligt", "Osannolikt", "Mycket osannolikt"]
SECTION_LABEL = {
    "index": "Hotindex", "events": "Händelser under perioden", "cyber": "Cyberbedömning", "statements": "Uttalanden", "updates": "Löpande", "assessment": "Bedömningar under perioden",
    "courses": "Handlingsalternativ", "authorities": "Myndigheter och Nato", "incidents": "Incidenter i Europa",
    "forces": "Styrkor: anfall mot ryska baser", "strikes": "Anfall mot Ukraina", "narratives": "Ryska narrativ och vilseledning",
}
# Page 2's order; index goes on page 1, courses on page 3.
PAGE2 = ["events", "cyber", "statements", "incidents", "forces", "strikes", "authorities", "updates", "assessment", "narratives"]
AUDIENCE = {
    "egen": "egen läsning: fullständig men kort",
    "ledning": "ledningen: slutsatser först, korta meningar, inga detaljer som inte påverkar beslut",
    "grupp": "en arbetsgrupp: något mer detalj om händelserna och indikatorerna",
}
MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"]
COLORS = {"events": "#A2561A", "incidents": "#B3261E", "forces": "#2D5B8C", "strikes": "#5B6478"}
COUNTRY_POS = {   # rough centres, when an item has a country but no place
    "SE": (62.5, 16.0), "FI": (63.5, 26.5), "NO": (61.5, 9.0), "DK": (56.0, 9.5), "EE": (58.7, 25.5), "LV": (56.9, 24.6),
    "LT": (55.3, 23.9), "PL": (52.0, 19.4), "DE": (51.0, 10.4), "NL": (52.2, 5.5), "BE": (50.6, 4.6), "FR": (46.6, 2.4),
    "GB": (53.0, -1.5), "IE": (53.2, -8.0), "CZ": (49.8, 15.5), "SK": (48.7, 19.7), "HU": (47.2, 19.4), "RO": (45.9, 24.9),
    "MD": (47.2, 28.5), "BG": (42.7, 25.3), "UA": (49.0, 31.4), "BY": (53.7, 28.0), "RU": (56.0, 38.0), "AT": (47.6, 14.1),
    "IT": (42.8, 12.6), "ES": (40.3, -3.7), "GR": (39.1, 22.0), "NL ": (52.2, 5.5), "IS": (64.9, -18.6), "GE": (42.2, 43.5),
    "AM": (40.2, 44.9), "AZ": (40.3, 47.6), "TR": (39.0, 35.0), "CH": (46.8, 8.2), "PT": (39.6, -8.0), "RS": (44.0, 20.9),
}


# ------------------------------------------------------------------ the Worker
def _config():
    url = (os.environ.get("HOTMONITOR_URL") or "").rstrip("/")
    cid, secret = os.environ.get("CF_ACCESS_CLIENT_ID"), os.environ.get("CF_ACCESS_CLIENT_SECRET")
    if not (url and cid and secret):
        raise SystemExit("HOTMONITOR_URL and CF_ACCESS_CLIENT_ID/SECRET must be set")
    return url, cid, secret


def _call(method, path, body=None, content_type="application/json", headers=None):
    url, cid, secret = _config()
    if body is not None and content_type == "application/json":
        body = json.dumps(body, ensure_ascii=False).encode("utf-8")
    h = {"CF-Access-Client-Id": cid, "CF-Access-Client-Secret": secret, "Content-Type": content_type,
         "User-Agent": "hotmonitor-mac/1", **(headers or {})}
    for attempt in range(4):
        req = urllib.request.Request(url + path, data=body, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8") or "null")
        except urllib.error.HTTPError as e:
            if e.code < 500 or attempt == 3:
                raise RuntimeError(f"{method} {path}: HTTP {e.code} {e.read()[:200]!r}") from e
        except (urllib.error.URLError, OSError) as e:
            if attempt == 3:
                raise RuntimeError(f"{method} {path}: {e}") from e
        time.sleep(10 * (attempt + 1))


# ------------------------------------------------------------------ helpers
def esc(s) -> str:
    return html.escape(str(s or ""), quote=True)


def clip(s, n) -> str:
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return s if len(s) <= n else s[: n - 1].rstrip(" ,.;:") + "…"


def sv_date(d, year=False) -> str:
    try:
        x = date.fromisoformat(str(d)[:10])
    except ValueError:
        return str(d or "")
    return f"{x.day} {MONTHS[x.month - 1]}" + (f" {x.year}" if year else "")


def period_sv(a, b) -> str:
    try:
        x, y = date.fromisoformat(a), date.fromisoformat(b)
    except ValueError:
        return f"{a} – {b}"
    if x.year == y.year:
        return f"{sv_date(a)} – {sv_date(b, True)}"
    return f"{sv_date(a, True)} – {sv_date(b, True)}"


def num(v, d=1) -> str:
    return "–" if v is None else f"{v:.{d}f}".replace(".", ",")


# ------------------------------------------------------------------ references
class Refs:
    """Numbers each original article once, in order of first use."""

    def __init__(self):
        self.items = []
        self.by_key = {}

    def add(self, r) -> int:
        if not r or not (r.get("url") or r.get("outlet")):
            return 0
        key = r.get("url") or f"{r.get('outlet')}|{r.get('title')}"
        if key not in self.by_key:
            self.items.append(r)
            self.by_key[key] = len(self.items)
        return self.by_key[key]

    def cite(self, refs, limit) -> str:
        ns = sorted({n for n in (self.add(r) for r in (refs or [])[: max(limit, 0)]) if n})
        return f' <span class="cite">[{",".join(map(str, ns))}]</span>' if ns else ""


# ------------------------------------------------------------------ the model
SYSTEM = """Du är underrättelseanalytiker och skriver en riktad underrättelseorientering på svenska ur öppna källor.
Regler:
- Använd bara materialet du får. Hitta inte på händelser, siffror eller källor.
- Skilj fakta från bedömning. Varje bedömning får exakt ett sannolikhetsord ur skalan:
  Bekräftat, Mycket sannolikt, Sannolikt, Möjligt, Osannolikt, Mycket osannolikt.
- Hänvisa till posterna med deras nycklar (t.ex. "p3"), aldrig med egna länkar.
- Rysk statsmedia och Telegram är aldrig källor; ryska påståenden får nämnas som påståenden.
- Kort, sakligt, utan utfyllnad. Svara bara med JSON."""


def model_prompt(spec, keyed) -> str:
    lines = []
    for key, sec, it in keyed:
        extra = ""
        if it.get("known"):
            extra += " Vet: " + " | ".join(it["known"][:3])
        if it.get("unknown"):
            extra += " Vet inte: " + " | ".join(it["unknown"][:2])
        if it.get("likelihood"):
            extra += f" Sannolikhet: {it['likelihood']}."
        if it.get("quotes"):
            extra += " Ryska inlägg (påståenden): " + " | ".join(f"{q.get('where')}: {q.get('quote_sv') or q.get('quote')}" for q in it["quotes"][:2])
        if sec == "cyber" and it.get("tags"):
            extra += f" {it['tags'][0]} (cyberskalan: verkan avgör, utpekat krävs)."
        if it.get("facts"):
            extra += f" Uppgifter: {it['facts']}."
        if sec == "statements" and it.get("tags"):
            extra += f" {it['tags'][0]} (uttalande, citerat - återge som uttalande, inte fakta)."
        if it.get("signs"):
            extra += " Indikatorer: " + "; ".join(f"{s['text']} ({s['status']})" for s in it["signs"][:4])
        focus = " [FOKUS]" if it.get("focus") or spec["sections"][sec]["mode"] == "fokus" else ""
        lines.append(f"{key} | {SECTION_LABEL[sec]} | {it.get('date')}{focus} | {clip(it.get('title'), 220)} | {clip(it.get('text'), 420)}{clip(extra, 500)}")
    focus = ", ".join(spec.get("focus") or []) or "inget särskilt"
    return f"""Period: {spec['from']} till {spec['to']}.
Mottagare: {AUDIENCE.get(spec.get('audience'), AUDIENCE['egen'])}.
Fokusområden: {focus}.
Frågan orienteringen ska svara på: {spec.get('question') or 'Vad har hänt under perioden och vad betyder det för Sverige och närområdet?'}
{('Ändring i handlingsalternativen: ' + spec['courses_changed']) if spec.get('courses_changed') else ''}
{('Incidenter perioden innan: ' + str(spec['incidents_before'])) if spec.get('incidents_before') is not None else ''}

Underlag (nyckel | avsnitt | datum | rubrik | text):
{chr(10).join(lines)}

Skriv JSON:
{{"title": "rubrik för orienteringen, högst 70 tecken, säger vad som är viktigast",
 "bluf": "slutsatsen först: 2-3 meningar som svarar på frågan",
 "judgments": [{{"text": "en huvudbedömning, högst 30 ord", "likelihood": "ett ord ur skalan", "items": ["p1"]}}],
 "known": [{{"text": "ett bekräftat faktum, högst 25 ord", "items": ["p2"]}}],
 "unknown": ["en viktig kunskapslucka, högst 20 ord"],
 "indicators": ["vad som skulle ändra bedömningen, högst 15 ord"],
 "outlook": "1-2 meningar om kommande vecka"}}
Exakt 3 judgments, högst 3 known, högst 3 unknown, 3-5 indicators. Fokusområdena går först."""


def synthesize(spec, keyed):
    """The model's text, or None when no model answers."""
    if os.environ.get("BRIEF_NO_MODEL") == "1":
        return None
    try:
        import common
        model = os.environ.get("BRIEF_MODEL") or common.third_model() or common.lite_model()
        out = common.ask_model_json(model_prompt(spec, keyed), system=SYSTEM, max_tokens=2500,
                                    model=model, fallback=common.lite_model())
        used = common.MODEL_CALLS[-1]["model"] if common.MODEL_CALLS else model
        print(f"  Model: {used}")
        return clean_synthesis(out, {k for k, _, _ in keyed}, used)
    except Exception as e:
        print(f"  ! No model text ({type(e).__name__}: {str(e)[:200]}); the brief is made from the material alone")
        return None


def clean_synthesis(out, keys, model):
    if not isinstance(out, dict):
        return None
    norm = {s.lower(): s for s in SCALE}

    def items(v):
        return [k for k in (v if isinstance(v, list) else []) if isinstance(k, str) and k in keys][:4]
    judg = []
    for j in (out.get("judgments") or [])[:3]:
        if isinstance(j, dict) and j.get("text"):
            judg.append({"text": clip(j["text"], 260), "likelihood": norm.get(str(j.get("likelihood", "")).strip().lower()),
                         "items": items(j.get("items"))})
    known = [{"text": clip(k["text"], 220), "items": items(k.get("items"))}
             for k in (out.get("known") or [])[:3] if isinstance(k, dict) and k.get("text")]
    strs = lambda v, n, m: [clip(x, m) for x in (v if isinstance(v, list) else []) if isinstance(x, str) and x.strip()][:n]
    if not out.get("bluf") or not judg:
        return None
    return {"title": clip(out.get("title"), 90), "bluf": clip(out["bluf"], 600), "judgments": judg, "known": known,
            "unknown": strs(out.get("unknown"), 3, 200), "indicators": strs(out.get("indicators"), 5, 160),
            "outlook": clip(out.get("outlook"), 400), "model": model}


def fallback_synthesis(spec, keyed):
    """Without a model: the material's own words, marked as such."""
    secs = spec["sections"]
    ranked = sorted(keyed, key=lambda t: (-(t[2].get("focus") or secs[t[1]]["mode"] == "fokus"), -(t[2].get("score") or 0)))
    top = [t for t in ranked if t[1] not in ("index", "courses")][:3]
    idx = (secs.get("index") or {}).get("items") or []
    last = sorted(idx, key=lambda i: i.get("date") or "")[-1] if idx else None
    bluf = (last.get("text") if last else "") or (top[0][2].get("text") if top else "")
    known, unknown = [], []
    for k, _, it in top:
        for t in (it.get("known") or [])[:1]:
            known.append({"text": clip(t, 220), "items": [k]})
        unknown += [clip(t, 200) for t in (it.get("unknown") or [])[:1]]
    indicators = []
    for _, sec, it in keyed:
        if sec == "courses":
            indicators += [clip(s["text"], 160) for s in it.get("signs") or [] if s.get("status") != "observerat"]
    return {"title": "", "bluf": clip(bluf, 600),
            "judgments": [{"text": clip(it.get("title"), 260), "likelihood": None, "items": [k]} for k, _, it in top],
            "known": known[:3], "unknown": unknown[:3], "indicators": indicators[:5],
            "outlook": clip(spec.get("courses_changed"), 400), "model": None}


# ------------------------------------------------------------------ figures
def index_chart(items) -> str:
    pts = sorted((i["date"], i["value"]) for i in items if i.get("value") is not None and i.get("date"))
    if len(pts) < 2:
        return ""
    w, hgt, pad = 300, 92, 22
    lo = max(0, math.floor(min(v for _, v in pts)) - 1)
    hi = min(10, math.ceil(max(v for _, v in pts)) + 1)
    x = lambda i: pad + i * (w - pad - 6) / (len(pts) - 1)
    y = lambda v: 6 + (hi - v) * (hgt - 24) / max(hi - lo, 1)
    path = " ".join(f"{'M' if i == 0 else 'L'}{x(i):.1f} {y(v):.1f}" for i, (_, v) in enumerate(pts))
    area = path + f" L{x(len(pts) - 1):.1f} {hgt - 18} L{x(0):.1f} {hgt - 18} Z"
    grid = "".join(f'<line x1="{pad}" x2="{w - 4}" y1="{y(g):.1f}" y2="{y(g):.1f}" class="gl"/><text x="{pad - 4}" y="{y(g) + 3:.1f}" class="ax" text-anchor="end">{g}</text>'
                   for g in range(lo, hi + 1) if (hi - lo) <= 4 or g % 2 == 0)
    step = max(1, len(pts) // 6)
    labels = "".join(f'<text x="{x(i):.1f}" y="{hgt - 5}" class="ax" text-anchor="middle">{sv_date(d)}</text>'
                     for i, (d, _) in enumerate(pts) if i % step == 0 or i == len(pts) - 1)
    dots = "".join(f'<circle cx="{x(i):.1f}" cy="{y(v):.1f}" r="1.8"/>' for i, (_, v) in enumerate(pts))
    return (f'<svg class="fig" viewBox="0 0 {w} {hgt}" role="img" aria-label="Hotindex per dag">{grid}'
            f'<path d="{area}" class="area"/><path d="{path}" class="line"/>{dots}{labels}</svg>')


def strikes_chart(items) -> str:
    pts = sorted((i["date"], i.get("launched") or 0, i.get("destroyed") or 0) for i in items if i.get("date"))
    if not pts:
        return ""
    w, hgt, pad = 300, 86, 26
    top = max(l for _, l, _ in pts) or 1
    bw = (w - pad - 6) / len(pts)
    bars = []
    for i, (d, l, dd) in enumerate(pts):
        x0 = pad + i * bw
        hl, hd = (hgt - 22) * l / top, (hgt - 22) * dd / top
        bars.append(f'<rect x="{x0 + bw * .12:.1f}" y="{hgt - 16 - hl:.1f}" width="{bw * .76:.1f}" height="{hl:.1f}" class="bl"/>'
                    f'<rect x="{x0 + bw * .12:.1f}" y="{hgt - 16 - hd:.1f}" width="{bw * .76:.1f}" height="{hd:.1f}" class="bd"/>')
        if len(pts) <= 8 or i % max(1, len(pts) // 7) == 0:
            bars.append(f'<text x="{x0 + bw / 2:.1f}" y="{hgt - 5}" class="ax" text-anchor="middle">{sv_date(d)}</text>')
    return (f'<svg class="fig" viewBox="0 0 {w} {hgt}" role="img" aria-label="Avfyrade och nedskjutna per natt">'
            f'<text x="{pad - 4}" y="10" class="ax" text-anchor="end">{top}</text>{"".join(bars)}</svg>'
            '<div class="legend"><i class="sw bl"></i>avfyrade <i class="sw bd"></i>nedskjutna</div>')


_places = None


def locate(it):
    if it.get("lat") is not None and it.get("lon") is not None:
        return it["lat"], it["lon"]
    global _places
    if _places is None:
        _places = {}
        try:
            for names, cc, lat, lon, *_ in json.loads((PUBLIC / "forces" / "places.json").read_text())["places"]:
                for n in names:
                    _places.setdefault((n.lower(), cc), (lat, lon))
                    _places.setdefault((n.lower(), None), (lat, lon))
        except (OSError, ValueError, KeyError):
            pass
    ccs = it.get("countries") or []
    for p in it.get("places") or []:
        name = re.split(r"[,(]", p)[0].strip().lower()
        for cc in ccs + [None]:
            if (name, cc) in _places:
                return _places[(name, cc)]
    for cc in ccs:
        if cc != "RU" and cc in COUNTRY_POS:
            return COUNTRY_POS[cc]
    return COUNTRY_POS.get(ccs[0]) if ccs else None


def map_figure(points) -> str:
    """points: [(lat, lon, section, n)] on Europe's outline."""
    if not points:
        return ""
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    la0, la1 = max(34, min(lats) - 3), min(71, max(lats) + 3)
    lo0, lo1 = max(-12, min(lons) - 5), min(62, max(lons) + 5)
    if la1 - la0 < 12:
        mid = (la0 + la1) / 2
        la0, la1 = mid - 6, mid + 6
    if lo1 - lo0 < 22:
        mid = (lo0 + lo1) / 2
        lo0, lo1 = mid - 11, mid + 11
    k = math.cos(math.radians((la0 + la1) / 2))
    w = 300
    hgt = max(90, min(190, w * (la1 - la0) / ((lo1 - lo0) * k)))
    sx = lambda lon: (lon - lo0) / (lo1 - lo0) * w
    sy = lambda lat: (la1 - lat) / (la1 - la0) * hgt
    shapes = []
    try:
        for c in json.loads((PUBLIC / "forces" / "countries.json").read_text())["countries"]:
            for ring in c["rings"]:
                if not any(lo0 - 8 < x < lo1 + 8 and la0 - 8 < y < la1 + 8 for x, y in ring[:: max(1, len(ring) // 20)]):
                    continue
                d = "M" + " L".join(f"{sx(x):.1f} {sy(y):.1f}" for x, y in ring) + "Z"
                shapes.append(f'<path d="{d}"/>')
    except (OSError, ValueError, KeyError):
        pass
    dots = []
    for lat, lon, sec, n in points:
        dots.append(f'<circle cx="{sx(lon):.1f}" cy="{sy(lat):.1f}" r="{2.6 if n else 2}" fill="{COLORS.get(sec, "#A2561A")}"/>')
    used = []
    for _, _, sec, _ in points:
        if sec not in used:
            used.append(sec)
    legend = " ".join(f'<i class="sw" style="background:{COLORS.get(s, "#A2561A")}"></i>{esc(SECTION_LABEL[s].split(":")[0])}' for s in used)
    return (f'<svg class="fig map" viewBox="0 0 {w} {hgt:.0f}" role="img" aria-label="Karta över periodens poster">'
            f'<rect width="{w}" height="{hgt:.0f}" class="sea"/><g class="land">{"".join(shapes)}</g>{"".join(dots)}</svg>'
            f'<div class="legend">{legend}</div>')


# ------------------------------------------------------------------ the pages
# Each page has its own steps, tried in order until that page fits (Chrome
# measures every page), so a long page 2 never shortens page 1.
P1 = [dict(known=3, chart=True, outlook=True), dict(known=2, chart=True, outlook=True),
      dict(known=2, chart=False, outlook=True), dict(known=1, chart=False, outlook=False)]
P2 = [
    dict(fokus_items=8, med_items=6, fokus_text=420, refs=3, figs=True),
    dict(fokus_items=6, med_items=5, fokus_text=300, refs=3, figs=True),
    dict(fokus_items=5, med_items=4, fokus_text=220, refs=2, figs=True),
    dict(fokus_items=4, med_items=3, fokus_text=160, refs=2, figs=True),
    dict(fokus_items=4, med_items=3, fokus_text=110, refs=1, figs=True),
    dict(fokus_items=3, med_items=2, fokus_text=90, refs=1, figs=True),
    dict(fokus_items=3, med_items=2, fokus_text=90, refs=1, figs=False),
    dict(fokus_items=2, med_items=2, fokus_text=0, refs=1, figs=False),
]
P3 = [dict(course_text=240, indicators=5, refs=9), dict(course_text=140, indicators=4, refs=9),
      dict(course_text=0, indicators=3, refs=2), dict(course_text=0, indicators=3, refs=1)]


def font_css() -> str:
    try:
        css = (PUBLIC / "fonts" / "fonts.css").read_text()
        return css.replace("url(/fonts/", f"url({(PUBLIC / 'fonts').as_uri()}/")
    except OSError:
        return ""


CSS = """
@page { size: A4; margin: 12mm 13mm 11mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: 'IBM Plex Sans', Arial, sans-serif; font-size: 8.6pt; line-height: 1.38; color: #15203B; }
body { width: 184mm; }
.page { break-after: page; display: flex; flex-direction: column; gap: 2.4mm; height: 272mm; overflow: hidden; }
.page:last-child { break-after: auto; }
.run { display: flex; justify-content: space-between; font-size: 6.6pt; letter-spacing: .07em; text-transform: uppercase;
  color: #5B6478; border-bottom: .4pt solid #BDB4A3; padding-bottom: 1.2mm; }
.run b { color: #A2561A; font-weight: 600; }
h1, h2, h3 { font-family: Newsreader, Georgia, serif; font-weight: 600; margin: 0; line-height: 1.12; }
h1 { font-size: 19pt; }
h2 { font-size: 12pt; margin-top: 1mm; }
h3 { font-size: 9.6pt; font-family: 'IBM Plex Sans', Arial, sans-serif; font-weight: 600; text-transform: uppercase;
  letter-spacing: .06em; color: #A2561A; margin-top: 1.2mm; }
p { margin: 0; }
.meta { color: #5B6478; font-size: 7.8pt; }
.bluf { background: #15203B; color: #fff; border-radius: 1.5mm; padding: 3mm 3.6mm; font-size: 9.6pt; line-height: 1.42; }
.bluf b { color: #F0B775; }
.bluf .cite { color: #B9C3DD; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
.box { border: .5pt solid #E2DDD3; border-radius: 1.2mm; padding: 2.2mm 2.6mm; }
.idx { display: grid; grid-template-columns: 34mm 1fr; gap: 3mm; align-items: center; }
.idx .v { font-family: Newsreader, Georgia, serif; font-size: 24pt; font-weight: 600; line-height: 1; }
.idx .s { font-size: 7.6pt; color: #5B6478; }
ol.j { margin: 0; padding-left: 4.5mm; display: flex; flex-direction: column; gap: 1.4mm; }
ul { margin: 0; padding-left: 4mm; display: flex; flex-direction: column; gap: .9mm; }
.sl { display: inline-block; font-size: 6.6pt; font-weight: 700; letter-spacing: .03em; padding: .2mm 1.4mm; border-radius: .8mm;
  background: #DCE5F1; color: #15203B; white-space: nowrap; margin-left: 1mm; }
.sl.hi { background: #A2561A; color: #fff; }
.sl.fact { background: #15203B; color: #fff; }
.cite { color: #2D5B8C; font-size: 7pt; white-space: nowrap; }
.it { break-inside: avoid; display: flex; flex-direction: column; gap: .4mm; }
.it .t { font-weight: 600; }
.it .d { color: #5B6478; font-weight: 400; }
.it .lvl { color: #8A1F12; font-weight: 600; font-size: 8pt; white-space: nowrap; }
.sec { display: flex; flex-direction: column; gap: 1.6mm; }
.fig { width: 100%; height: auto; max-height: 52mm; display: block; }
.fig .gl { stroke: #E2DDD3; stroke-width: .5; }
.fig .ax { font-size: 6.4px; fill: #5B6478; font-family: 'IBM Plex Sans', Arial, sans-serif; }
.fig .line { fill: none; stroke: #A2561A; stroke-width: 1.4; }
.fig .area { fill: #F1E2D0; }
.fig circle { fill: #A2561A; }
.fig .bl { fill: #D9D3C7; } .fig .bd { fill: #2D5B8C; }
.map .sea { fill: #EEF2F7; } .map .land path { fill: #E9E3D8; stroke: #fff; stroke-width: .5; }
.legend { font-size: 6.6pt; color: #5B6478; display: flex; gap: 2.4mm; align-items: center; flex-wrap: wrap; margin-top: .6mm; }
.sw { display: inline-block; width: 2.2mm; height: 2.2mm; border-radius: 50%; margin-right: .6mm; vertical-align: -.2mm; }
.sw.bl { background: #D9D3C7; border-radius: .4mm; } .sw.bd { background: #2D5B8C; border-radius: .4mm; }
.figrow { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; align-items: start; }
.figrow.one { grid-template-columns: 1fr; width: 62%; }
.refs { font-size: 6.4pt; line-height: 1.3; columns: 2; column-gap: 5mm; color: #2E3850; margin: 0; padding-left: 5mm; }
.refs li { break-inside: avoid; margin-bottom: .6mm; }
.refs a { color: #2D5B8C; text-decoration: none; word-break: break-all; }
.foot { margin-top: auto; font-size: 6.6pt; color: #5B6478; border-top: .4pt solid #BDB4A3; padding-top: 1.2mm; }
.course { display: grid; grid-template-columns: 1fr auto; gap: 2mm; }
.it .q { border-left: 1.2pt solid #8A1F12; padding-left: 2mm; font-family: Newsreader, Georgia, serif; font-size: 8.6pt; }
.it .q a { color: #2D5B8C; text-decoration: none; font-family: 'IBM Plex Sans', Arial, sans-serif; }
.small { font-size: 7.4pt; }
"""


def short_url(u) -> str:
    return re.sub(r"^https?://(www\.)?", "", u or "")


def likelihood_tag(word) -> str:
    if not word:
        return ""
    cls = "fact" if word == "Bekräftat" else "hi" if word in ("Mycket sannolikt", "Sannolikt") else ""
    return f'<span class="sl {cls}">{esc(word)}</span>'


def render(spec, keyed, syn, lv1, lv2, lv3, meta) -> str:
    secs = spec["sections"]
    refs = Refs()
    by_key = {k: (sec, it) for k, sec, it in keyed}
    key_of = {id(it): k for k, _, it in keyed}

    def cite_items(keys):
        out = []
        for k in keys:
            sec, it = by_key.get(k, (None, None))
            if it:
                out += (it.get("refs") or [])[:1]
        return refs.cite(out, len(out))

    period = period_sv(spec["from"], spec["to"])
    title = spec.get("title") or syn.get("title") or "Veckoorientering"
    focus = ", ".join(spec.get("focus") or [])
    run = f'<div class="run"><span>Hotmonitor · Veckoorientering · {esc(period)}</span><b>Öppna källor · AI-sammanställd</b></div>'

    # ---- page 1: the conclusion first
    p1 = [run, f"<h1>{esc(title)}</h1>",
          f'<p class="meta">{esc(period)} · Till: {esc({"egen": "egen läsning", "ledning": "ledningen", "grupp": "arbetsgruppen"}.get(spec.get("audience"), spec.get("audience")))}'
          + (f" · Fokus: {esc(focus)}" if focus else "") + "</p>"]
    if spec.get("question"):
        p1.append(f'<p class="meta"><b>Frågan:</b> {esc(spec["question"])}</p>')
    p1.append(f'<div class="bluf"><b>Slutsats.</b> {esc(syn["bluf"])}</div>')
    idx = (secs.get("index") or {}).get("items") or []
    if idx:
        days = sorted(idx, key=lambda i: i.get("date") or "")
        last, first = days[-1], days[0]
        delta = (last.get("value") or 0) - (first.get("value") or 0)
        chart = index_chart(days) if (secs["index"].get("image") and lv1["chart"]) else ""
        p1.append(f'<div class="idx box"><div><div class="v">{num(last.get("value"))}</div><div class="s">hotindex {sv_date(last.get("date"))}'
                  f'<br>{"+" if delta > 0 else ""}{num(delta)} under perioden · 30 dagar: {num(last.get("value_30d"))}</div></div>'
                  f'<div>{chart or esc(clip(last.get("text"), 220))}</div></div>')
    p1.append("<h3>Huvudbedömningar</h3>")
    p1.append('<ol class="j">' + "".join(
        f"<li>{esc(j['text'])}{likelihood_tag(j.get('likelihood'))}{cite_items(j.get('items') or [])}</li>" for j in syn["judgments"]) + "</ol>")
    known = syn.get("known")[: lv1["known"]]
    unknown = syn.get("unknown")[: lv1["known"]]
    if known or unknown:
        p1.append('<div class="cols"><div class="box"><h3 style="margin-top:0">Vad vi vet</h3><ul>'
                  + "".join(f"<li>{esc(k['text'])}{cite_items(k.get('items') or [])}</li>" for k in known)
                  + '</ul></div><div class="box"><h3 style="margin-top:0">Vad vi inte vet</h3><ul>'
                  + "".join(f"<li>{esc(u)}</li>" for u in unknown) + "</ul></div></div>")
    if syn.get("outlook") and lv1["outlook"]:
        p1.append(f"<h3>Kommande vecka</h3><p>{esc(syn['outlook'])}</p>")

    # ---- page 2: the focus areas, then the rest in short
    p2 = [run.replace("Veckoorientering", "Utvecklingen"), "<h2>Utvecklingen under perioden</h2>"]
    figs = []
    if lv2["figs"]:
        pts = []
        for sec in ("events", "incidents", "forces"):
            s = secs.get(sec)
            if s and s.get("image"):
                for it in s["items"]:
                    loc = locate(it)
                    if loc:
                        pts.append((loc[0], loc[1], sec, it.get("focus")))
        if pts:
            figs.append(map_figure(pts))
        if secs.get("strikes") and secs["strikes"].get("image"):
            figs.append(strikes_chart(secs["strikes"]["items"]))
    figs = [f for f in figs if f]
    if figs:
        p2.append(f'<div class="figrow{" one" if len(figs) == 1 else ""}">' + "".join(f"<div>{f}</div>" for f in figs) + "</div>")
    order = [s for s in PAGE2 if s in secs]
    order.sort(key=lambda s: 0 if secs[s]["mode"] == "fokus" else 1)
    for sec in order:
        s = secs[sec]
        fok = s["mode"] == "fokus"
        items = sorted(s["items"], key=lambda i: (not i.get("focus"), -(i.get("score") or 0), i.get("date") or ""))
        cap = lv2["fokus_items"] if fok else lv2["med_items"]
        nref = min(lv2["refs"], lv3["refs"]) if s.get("articles", True) else 1
        rows = []
        for it in items[:cap]:
            text_len = lv2["fokus_text"] if fok else 0
            text = f'<span>{esc(clip(it.get("text"), text_len))}</span>' if text_len and it.get("text") else ""
            quotes = ""
            if sec == "narratives" and it.get("quotes"):
                quotes = "".join(
                    f'<div class="q">”{esc(clip(q.get("quote_sv") or q.get("quote"), 200))}”'
                    f' <span class="d">— {esc(q.get("where") or "rysk kanal")}, {sv_date(q.get("date"))}'
                    + (f', <a href="{esc(q["url"])}">{esc(short_url(q["url"]))}</a>' if q.get("url") else "") + "</span></div>"
                    for q in it["quotes"][: (2 if fok else 1)])
            level = ""
            if sec in ("cyber", "statements") and it.get("tags"):
                level = f' <span class="lvl">{esc(it["tags"][0])}</span>'
            if sec == "statements" and it.get("text"):
                # Version 3.75: the quote itself, always - it is the item.
                text = f'<div class="q">”{esc(clip(it["text"], 240 if fok else 160))}”</div>'
            facts = f'<span class="d small">{esc(it["facts"])}</span>' if sec == "events" and it.get("facts") else ""
            rows.append(f'<div class="it"><span><span class="t">{esc(it.get("title"))}</span>{level} <span class="d">· {sv_date(it.get("date"))}</span>'
                        f'{refs.cite(it.get("refs"), nref)}</span>{facts}{text}{quotes}</div>')
        more = len(items) - cap
        extra = ""
        if sec == "incidents" and spec.get("incidents_before") is not None:
            extra = f' <span class="d small">({len(s["items"])} under perioden, {spec["incidents_before"]} perioden innan)</span>'
        if sec == "narratives":
            extra = ' <span class="d small">(ryska påståenden, inte källor)</span>'
        if sec == "cyber":
            extra = ' <span class="d small">(nivå enligt cyberskalan, läst ur texten)</span>'
        if sec == "statements":
            extra = ' <span class="d small">(citerade uttalanden, inte fakta)</span>'
        p2.append(f'<div class="sec"><h3>{esc(SECTION_LABEL[sec])}{" · fokus" if fok else ""}{extra}</h3>{"".join(rows)}'
                  + (f'<p class="meta">+ {more} till i appen.</p>' if more > 0 else "") + "</div>")

    # ---- page 3: ahead, and the sources
    p3 = [run.replace("Veckoorientering", "Framåt"), "<h2>Framåt</h2>"]
    courses = (secs.get("courses") or {}).get("items") or []
    if courses:
        p3.append("<h3>Rysslands handlingsalternativ</h3>")
        for c in courses[:3]:
            lk = {"hög": "Sannolikt", "måttlig": "Möjligt", "låg": "Osannolikt"}.get(c.get("likelihood"), c.get("likelihood"))
            p3.append(f'<div class="it"><div class="course"><span class="t">{esc(c.get("title"))}</span>{likelihood_tag(lk)}</div>'
                      + (f'<span>{esc(clip(c.get("text"), lv3["course_text"]))}</span>' if lv3["course_text"] and c.get("text") else "") + "</div>")
        if spec.get("courses_changed"):
            p3.append(f'<p class="meta">Ändrat under perioden: {esc(spec["courses_changed"])}</p>')
    if syn.get("indicators"):
        p3.append("<h3>Indikatorer att bevaka</h3><ul>" + "".join(f"<li>{esc(i)}</li>" for i in syn["indicators"][: lv3["indicators"]]) + "</ul>")
    p3.append("<h3>Källor</h3>")
    lis = []
    for r in refs.items:
        bits = [f"<b>{esc(r.get('outlet') or 'Källa')}</b>"]
        if r.get("title"):
            bits.append(f"”{esc(clip(r['title'], 140))}”")
        if r.get("date"):
            bits.append(esc(sv_date(r["date"], True)))
        link = f' <a href="{esc(r["url"])}">{esc(clip(short_url(r["url"]), 70))}</a>' if r.get("url") else " (länk saknas: redaktionens namn från timuppdateringen)"
        lis.append(f"<li>{', '.join(bits)}.{link}</li>")
    p3.append(f'<ol class="refs">{"".join(lis)}</ol>' if lis else '<p class="meta">Inga originalartiklar bland de valda posterna.</p>')
    made = f"Sammanställd {meta['made']} av Hotmonitor" + (f" med {meta['model']}" if meta.get("model") else ", utan språkmodell: texten är underlagets egen")
    p3.append(f'<div class="foot"><b>Metod.</b> Underlaget är Hotmonitors dagliga analys av öppna källor (nyhetsflöden, myndigheter, Nato, ACLED och Kaggle-data om anfallen mot Ukraina). '
              'Sannolikhetsorden följer en fast skala: Bekräftat, Mycket sannolikt, Sannolikt, Möjligt, Osannolikt, Mycket osannolikt. '
              'Rysk statsmedia, Telegram och rysk Wikipedia används aldrig som källor; ukrainska källor är partsinlagor. '
              f'Siffrorna inom hakparentes hänvisar till källistan. {esc(made)}. Granskad av: ______________</div>')

    pages = "".join(f'<section class="page">{"".join(p)}</section>' for p in (p1, p2, p3))
    return (f'<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>{esc(title)}</title>'
            f"<style>{font_css()}{CSS}</style>{MEASURE}</head><body>{pages}</body></html>"), title


# How far each page runs over its fixed height, written where --dump-dom shows it.
MEASURE = """<script>addEventListener('load', () => document.fonts.ready.then(() => {
  document.documentElement.setAttribute('data-over',
    [...document.querySelectorAll('.page')].map((p) => Math.max(0, p.scrollHeight - p.clientHeight)).join(','));
}));</script>"""


# ------------------------------------------------------------------ PDF
def chrome() -> str:
    for c in [os.environ.get("CHROME"), "google-chrome", "google-chrome-stable", "chromium", "chromium-browser",
              "/opt/pw-browsers/chromium-1243/chrome-linux/chrome"]:
        if c and (shutil.which(c) or Path(c).exists()):
            return shutil.which(c) or c
    raise RuntimeError("no Chrome or Chromium found")


def to_pdf(html_text, work: Path) -> bytes:
    src, out = work / "brief.html", work / "brief.pdf"
    src.write_text(html_text, encoding="utf-8")
    if out.exists():
        out.unlink()
    cmd = [chrome(), "--headless=new", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer", "--allow-file-access-from-files",
           "--run-all-compositor-stages-before-draw", "--virtual-time-budget=4000", f"--print-to-pdf={out}", src.as_uri()]
    subprocess.run(cmd, check=True, capture_output=True, timeout=120)
    return out.read_bytes()


def measure(html_text, work: Path) -> list:
    """Pixels each page runs over its height (0 = fits)."""
    src = work / "measure.html"
    src.write_text(html_text, encoding="utf-8")
    cmd = [chrome(), "--headless=new", "--no-sandbox", "--disable-gpu", "--allow-file-access-from-files",
           "--virtual-time-budget=4000", "--dump-dom", src.as_uri()]
    out = subprocess.run(cmd, check=True, capture_output=True, timeout=120).stdout.decode("utf-8", "replace")
    m = re.search(r'data-over="([\d,]*)"', out)
    if not m:
        raise RuntimeError("Chrome did not measure the pages")
    return [int(x) for x in m[1].split(",") if x]


def page_count(pdf: bytes) -> int:
    return len(re.findall(rb"/Type\s*/Page[^s]", pdf))


def keyed_items(spec):
    out, n = [], 0
    for sec in ["index"] + PAGE2 + ["courses"]:
        for it in (spec["sections"].get(sec) or {}).get("items") or []:
            if sec == "index":
                continue
            n += 1
            out.append((f"p{n}", sec, it))
    return out


PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


def build(spec, work: Path):
    """(file bytes, pages or slides, title, synthesis). Version 3.62: a
    presentation when spec["format"] is "pptx", else the PDF."""
    keyed = keyed_items(spec)
    syn = synthesize(spec, keyed) if keyed else None
    model = syn.get("model") if syn else None
    syn = syn or fallback_synthesis(spec, keyed)
    if spec.get("format") == "pptx":
        import brief_deck
        data, slides = brief_deck.build_deck(spec, keyed, syn, work)
        title = spec.get("title") or syn.get("title") or "Veckoorientering"
        print(f"  Presentation: {slides} slides, {len(data) // 1024} kB")
        return data, slides, title, syn
    meta = {"made": datetime.now().strftime("%Y-%m-%d %H:%M"), "model": model}
    lv = [0, 0, 0]
    steps = (P1, P2, P3)
    for _ in range(sum(len(s) for s in steps)):
        doc, title = render(spec, keyed, syn, P1[lv[0]], P2[lv[1]], P3[lv[2]], meta)
        over = measure(doc, work)
        print(f"  Steps {lv}: over by {over} px")
        bumped = False
        for i, o in enumerate(over[:3]):
            if o > 0 and lv[i] < len(steps[i]) - 1:
                lv[i] += 1
                bumped = True
        if not bumped:
            break
    pdf = to_pdf(doc, work)
    pages = page_count(pdf)
    print(f"  PDF: {pages} pages, {len(pdf) // 1024} kB")
    return pdf, pages, title, syn


# ------------------------------------------------------------------ mail
def mail(to, spec, pdf, title, syn) -> str:
    """'' when sent, else why not."""
    import mailer
    from common import masked
    host, port, user, pw, sender = (os.environ.get(k) for k in ("SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "MAIL_FROM"))
    if not all([host, port, user, pw, sender]):
        return "e-post är inte inställd"
    msg = EmailMessage()
    deck = spec.get("format") == "pptx"
    msg["Subject"] = f"Hotmonitor {'presentation' if deck else 'veckoorientering'} {period_sv(spec['from'], spec['to'])}: {title}"
    msg["From"] = sender
    msg["To"] = to
    msg["Auto-Submitted"] = "auto-generated"
    what = "den bifogade presentationen" if deck else "den bifogade PDF:en (högst tre sidor)"
    msg.set_content(f"{title}\n\nSlutsats: {syn['bluf']}\n\nHela orienteringen, med källor och länkar, finns i {what}. "
                    f"Skapa en egen i appen under Mer.\n\nHotmonitor")
    if deck:
        msg.add_attachment(pdf, maintype="application", subtype=PPTX_TYPE.split("/")[1],
                           filename=f"Hotmonitor-presentation-{spec['from']}-{spec['to']}.pptx")
    else:
        msg.add_attachment(pdf, maintype="application", subtype="pdf",
                           filename=f"Hotmonitor-veckoorientering-{spec['from']}-{spec['to']}.pdf")
    try:
        mailer._smtp_send(host, port, user, pw, msg)
        print(f"  Mailed to {masked(to)}")
        return ""
    except Exception as e:
        print(f"  ! Mail failed: {type(e).__name__}")
        return type(e).__name__


# ------------------------------------------------------------------ main
def run(brief_id: str) -> int:
    if not re.fullmatch(r"[0-9a-f-]{36}", brief_id or ""):
        raise SystemExit("usage: brief.py <brief id>")
    b = _call("GET", f"/api/export/brief/{brief_id}")
    spec = b["spec"]
    _call("PUT", f"/api/ingest/brief/{brief_id}", {"status": "running"})
    try:
        with tempfile.TemporaryDirectory() as tmp:
            pdf, pages, title, syn = build(spec, Path(tmp))
        _call("PUT", f"/api/ingest/brief/{brief_id}", pdf, content_type=PPTX_TYPE if spec.get("format") == "pptx" else "application/pdf",
              headers={"X-Pages": str(pages)})
        update = {"title": title}
        if b.get("mail") and b.get("mail_to"):
            why = mail(b["mail_to"], spec, pdf, title, syn)
            update.update({"mailed": True} if not why else {"mail_error": why})
        _call("PUT", f"/api/ingest/brief/{brief_id}", update)
        print(f"  Brief done: {pages} pages, {len(pdf) // 1024} kB")
        return 0
    except Exception as e:
        print(f"  ! Brief failed: {type(e).__name__}: {str(e)[:300]}")
        try:
            _call("PUT", f"/api/ingest/brief/{brief_id}", {"status": "failed", "error": f"{type(e).__name__}: {str(e)[:200]}"})
        except Exception as e2:
            print(f"  ! Could not report the failure: {e2}")
        return 1


DEFAULT_MODES = {   # the app's own defaults (webapp/public/app.js, viewBrief)
    "index": ("med", True), "events": ("fokus", True), "cyber": ("med", False), "statements": ("med", False), "incidents": ("med", True), "forces": ("med", True),
    "strikes": ("med", True), "authorities": ("med", False), "courses": ("med", False),
}


def check(period: str, out: Path) -> int:
    """A test brief from the app's data, the default choices, nothing sent."""
    frm, _, to = period.partition(":")
    src = _call("GET", f"/api/export/brief-source?from={frm}&to={to}")
    counts = {k: len(v) for k, v in src["sections"].items() if isinstance(v, list)}
    print(f"  Source {frm} - {to}: {src.get('reports')} reports; {counts}")
    spec = {"from": frm, "to": to, "audience": "egen", "title": "", "question": "", "focus": [], "mail": False,
            "format": "pptx" if out.suffix == ".pptx" else "pdf",
            "courses_changed": src.get("courses_changed") or "", "incidents_before": src.get("incidents_before"), "sections": {}}
    for key, (mode, image) in DEFAULT_MODES.items():
        items = src["sections"].get(key) or []
        if items:
            spec["sections"][key] = {"mode": mode, "image": image, "articles": True, "items": items[:40]}
    with tempfile.TemporaryDirectory() as tmp:
        pdf, pages, title, _ = build(spec, Path(tmp))
    out.write_bytes(pdf)
    print(f"  {out}: {pages} pages, {len(pdf) // 1024} kB, {title}")
    return 0 if spec["format"] == "pptx" or pages <= MAX_PAGES else 1


if __name__ == "__main__":
    if sys.argv[1:2] == ["--check"]:
        sys.exit(check(sys.argv[2], Path(sys.argv[3] if len(sys.argv) > 3 else "brief_check.pdf")))
    if sys.argv[1:2] == ["--sample"]:
        spec = json.loads((ROOT / "tests" / "fixtures" / "brief_sample.json").read_text())
        out = Path(sys.argv[2] if len(sys.argv) > 2 else "brief_sample.pdf")
        spec["format"] = "pptx" if out.suffix == ".pptx" else "pdf"
        with tempfile.TemporaryDirectory() as tmp:
            pdf, pages, title, _ = build(spec, Path(tmp))
        out.write_bytes(pdf)
        print(f"{out}: {pages} pages, {title}")
    else:
        sys.exit(run(sys.argv[1] if len(sys.argv) > 1 else ""))
