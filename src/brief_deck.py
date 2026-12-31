"""
The weekly brief as a presentation (Version 3.62): the same choices, the same
material and the same model text as the PDF (src/brief.py), as 16:9 slides.

Slides, each only when its material was chosen:
  1 title and conclusion   2 threat index   3 main judgments
  4 map                    5 events in focus 6 strikes on Ukraine
  7 Russian narratives     8 known, unknown and indicators   9 sources
The original articles are numbered once, in order of first use, as in the PDF.
Russian posts are quoted as claims and never numbered as sources.
"""
import io
import subprocess
from pathlib import Path

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

import brief as B

NAVY = RGBColor(0x15, 0x1F, 0x3A)
INK = RGBColor(0x1B, 0x23, 0x40)
MUTED = RGBColor(0x5F, 0x68, 0x80)
PAPER = RGBColor(0xF6, 0xF3, 0xEC)
CARD = RGBColor(0xFF, 0xFF, 0xFF)
LINE = RGBColor(0xE2, 0xDC, 0xD0)
AMBER = RGBColor(0xA2, 0x56, 0x1A)
AMBER_LT = RGBColor(0xF0, 0xB7, 0x75)
RED = RGBColor(0xB3, 0x26, 0x1E)
BLUE = RGBColor(0x2D, 0x5B, 0x8C)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
HEAD = "Georgia"
BODY = "Calibri"
W, H = 13.333, 7.5
LIKELY = {"Bekräftat": RGBColor(0x2E, 0x7D, 0x5B), "Mycket sannolikt": RED, "Sannolikt": AMBER, "Möjligt": BLUE,
          "Osannolikt": MUTED, "Mycket osannolikt": MUTED}


# ------------------------------------------------------------------ helpers
def _bg(slide, color):
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = color


def _rect(slide, x, y, w, h, fill, line=None):
    s = slide.shapes.add_shape(1, Inches(x), Inches(y), Inches(w), Inches(h))
    s.fill.solid()
    s.fill.fore_color.rgb = fill
    if line:
        s.line.color.rgb = line
        s.line.width = Pt(0.75)
    else:
        s.line.fill.background()
    s.shadow.inherit = False
    return s


def _text(slide, x, y, w, h, runs, size=16, color=INK, font=BODY, bold=False, align=PP_ALIGN.LEFT,
          anchor=MSO_ANCHOR.TOP, spacing=1.1):
    """runs: a string, or paragraphs [[(text, {opts})...], ...]."""
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    paras = [[(runs, {})]] if isinstance(runs, str) else runs
    for i, para in enumerate(paras):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        p.line_spacing = spacing
        for text, o in para:
            r = p.add_run()
            r.text = text
            r.font.size = Pt(o.get("size", size))
            r.font.bold = o.get("bold", bold)
            r.font.italic = o.get("italic", False)
            r.font.name = o.get("font", font)
            r.font.color.rgb = o.get("color", color)
            if o.get("link"):
                r.hyperlink.address = o["link"]
        if para and para[0][1].get("space"):
            p.space_before = Pt(para[0][1]["space"])
    return tb


def _frame(prs, title, kicker, period, n):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    _bg(s, PAPER)
    _rect(s, 0, 0, W, 0.12, AMBER)
    _text(s, 0.6, 0.38, 9, 0.3, kicker.upper(), size=11, color=AMBER, bold=True)
    _text(s, 0.6, 0.66, 12.1, 0.8, title, size=28, color=INK, font=HEAD)
    _text(s, 0.6, H - 0.42, 9, 0.25, f"Hotmonitor · Veckoorientering · {period} · Öppna källor, AI-sammanställd", size=9, color=MUTED)
    _text(s, W - 1.1, H - 0.42, 0.5, 0.25, str(n), size=9, color=MUTED, align=PP_ALIGN.RIGHT)
    return s


def _cites(refs, items, limit=1):
    out = []
    for it in items:
        out += (it.get("refs") or [])[:limit]
    ns = sorted({n for n in (refs.add(r) for r in out) if n})
    return f" [{','.join(map(str, ns))}]" if ns else ""


def _items(spec, sec):
    s = spec["sections"].get(sec) or {}
    items = s.get("items") or []
    return sorted(items, key=lambda i: (-(1 if i.get("focus") else 0), -(i.get("score") or 0), i.get("date") or "")), s


def _map_png(points, work: Path):
    svg = B.map_figure(points)
    if not svg:
        return None
    html = ("<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:#F6F3EC;font:13px Calibri,Arial,sans-serif;color:#5F6880}"
            ".fig{width:1180px;height:auto;display:block}.map .sea{fill:#EEF2F7}.map .land path{fill:#E9E3D8;stroke:#fff;stroke-width:.5}"
            ".legend{padding:8px 4px}.sw{display:inline-block;width:12px;height:12px;border-radius:6px;margin:0 6px 0 14px;vertical-align:-1px}</style>"
            f"<body>{svg}</body>")
    import re
    m = re.search(r'viewBox="0 0 (\d+) (\d+)"', svg)
    hgt = round(1180 * int(m[2]) / int(m[1])) + 34 if m else 800      # the map and its legend, nothing below
    src, out = work / "map.html", work / "map.png"
    src.write_text(html, encoding="utf-8")
    cmd = [B.chrome(), "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2",
           f"--window-size=1180,{hgt}", f"--screenshot={out}", src.as_uri()]
    subprocess.run(cmd, check=True, capture_output=True, timeout=120)
    return (out, 1180 / hgt) if out.exists() else None


# ------------------------------------------------------------------ the deck
def build_deck(spec, keyed, syn, work: Path):
    """The .pptx bytes and the number of slides."""
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(W), Inches(H)
    refs = B.Refs()
    by_key = {k: it for k, _, it in keyed}
    secs = spec["sections"]
    period = B.period_sv(spec["from"], spec["to"])
    title = spec.get("title") or syn.get("title") or "Veckoorientering"
    n = 0

    def nxt():
        nonlocal n
        n += 1
        return n

    # 1 title and conclusion
    s = prs.slides.add_slide(prs.slide_layouts[6])
    nxt()
    _bg(s, NAVY)
    _rect(s, 0, 0, 0.18, H, AMBER_LT)
    _text(s, 0.8, 0.7, 11, 0.35, "RIKTAD UNDERRÄTTELSEORIENTERING", size=13, color=AMBER_LT, bold=True)
    _text(s, 0.8, 1.15, 11.6, 1.6, title, size=38, color=WHITE, font=HEAD)
    aud = {"egen": "egen läsning", "ledning": "ledningen", "grupp": "arbetsgruppen"}.get(spec.get("audience"), spec.get("audience") or "")
    focus = ", ".join(spec.get("focus") or [])
    _text(s, 0.8, 2.85, 11.6, 0.4, f"{period} · Till {aud}" + (f" · Fokus: {focus}" if focus else ""), size=15, color=AMBER_LT)
    bluf_items = [by_key[k] for j in syn.get("judgments") or [] for k in j.get("items") or [] if k in by_key][:3]
    _rect(s, 0.8, 3.55, 11.7, 2.9, RGBColor(0x22, 0x2D, 0x4F))
    _text(s, 1.1, 3.8, 11.1, 2.5, [[("Slutsats  ", {"bold": True, "color": AMBER_LT, "size": 18}),
                                    (syn.get("bluf") or "", {"size": 20, "color": WHITE})],
                                   [(_cites(refs, bluf_items).strip(), {"size": 12, "color": AMBER_LT, "space": 6})]],
          font=HEAD, spacing=1.2)
    if spec.get("question"):
        _text(s, 0.8, 6.6, 11.7, 0.4, f"Frågan: {spec['question']}", size=13, color=WHITE)

    # 2 threat index
    idx = (secs.get("index") or {}).get("items") or []
    pts = sorted((i for i in idx if i.get("value") is not None and i.get("date")), key=lambda i: i["date"])
    if len(pts) >= 2:
        s = _frame(prs, "Hotindex under perioden", "Läget", period, nxt())
        cd = CategoryChartData()
        cd.categories = [B.sv_date(i["date"]) for i in pts]
        cd.add_series("I dag", [i["value"] for i in pts])
        if any(i.get("value_30d") is not None for i in pts):
            cd.add_series("Prognos 30 dagar", [i.get("value_30d") for i in pts])
        ch = s.shapes.add_chart(XL_CHART_TYPE.LINE_MARKERS, Inches(0.6), Inches(1.6), Inches(8.2), Inches(5.1), cd).chart
        ch.has_legend = True
        ch.legend.position = XL_LEGEND_POSITION.BOTTOM
        ch.legend.include_in_layout = False
        ch.legend.font.size = Pt(12)
        va = ch.value_axis
        va.minimum_scale, va.maximum_scale = max(0, int(min(i["value"] for i in pts)) - 1), 10
        va.tick_labels.font.size = Pt(11)
        ch.category_axis.tick_labels.font.size = Pt(11)
        for ser, col in zip(ch.series, (NAVY, AMBER)):
            ser.format.line.color.rgb = col
            ser.format.line.width = Pt(2.5)
            ser.smooth = False
        first, last = pts[0], pts[-1]
        delta = last["value"] - first["value"]
        _rect(s, 9.2, 1.6, 3.55, 5.1, CARD, LINE)
        _text(s, 9.5, 1.85, 3.0, 4.7, [
            [("Senast", {"size": 12, "color": MUTED, "bold": True})],
            [(f"{B.num(last['value'])} /10", {"size": 40, "font": HEAD, "color": INK})],
            [(f"{'+' if delta > 0 else ''}{B.num(delta)} sedan {B.sv_date(first['date'])}", {"size": 14, "color": AMBER, "space": 4})],
            [(B.clip(last.get("text"), 260), {"size": 13, "color": INK, "space": 14})],
        ])

    # 3 main judgments
    judg = syn.get("judgments") or []
    if judg:
        s = _frame(prs, "Huvudbedömningar", "Bedömning", period, nxt())
        y = 1.65
        hgt = min(1.7, 5.2 / len(judg))
        for j in judg[:3]:
            _rect(s, 0.6, y, 12.1, hgt - 0.18, CARD, LINE)
            word = j.get("likelihood")
            if word:
                tag = _rect(s, 0.85, y + 0.22, 2.2, 0.42, LIKELY.get(word, MUTED))
                _text(s, 0.85, y + 0.22, 2.2, 0.42, word, size=13, color=WHITE, bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
            items = [by_key[k] for k in j.get("items") or [] if k in by_key]
            tx = 3.3 if word else 0.9
            _text(s, tx, y + 0.18, 12.5 - tx, hgt - 0.5, [[(j["text"], {"size": 18}), (_cites(refs, items), {"size": 12, "color": AMBER})]],
                  font=HEAD, spacing=1.15)
            y += hgt

    # 4 map
    points = []
    for sec in ("events", "incidents", "forces", "strikes"):
        for it in (secs.get(sec) or {}).get("items") or []:
            ll = B.locate(it)
            if ll:
                points.append((ll[0], ll[1], sec, 1 if it.get("focus") else 0))
    png = _map_png(points, work) if len(points) >= 2 else None
    if png:
        s = _frame(prs, "Var det hände", "Karta", period, nxt())
        path, ratio = png
        h_in = min(5.35, 12.1 / ratio)
        w_in = h_in * ratio
        s.shapes.add_picture(str(path), Inches((W - w_in) / 2), Inches(1.55), width=Inches(w_in), height=Inches(h_in))

    # 5 events in focus
    ev, evs = _items(spec, "events")
    inc, _ = _items(spec, "incidents")
    rows = (ev + [i for i in inc if i.get("focus")])[:5] if ev or inc else []
    if rows:
        s = _frame(prs, "Händelser i fokus" if any(r.get("focus") for r in rows) else "Viktigaste händelserna", "Utvecklingen", period, nxt())
        paras = []
        for r in rows:
            paras.append([(r.get("title") or "", {"bold": True, "size": 17, "space": 10}),
                          (f"  · {B.sv_date(r.get('date'))}", {"size": 12, "color": MUTED}),
                          (_cites(refs, [r], 3 if evs.get("articles") else 1), {"size": 12, "color": AMBER})])
            if r.get("text"):
                paras.append([(B.clip(r["text"], 230 if len(rows) <= 4 else 170), {"size": 14, "color": INK})])
        _text(s, 0.6, 1.6, 12.1, 5.3, paras, spacing=1.12)

    # 6 strikes on Ukraine
    st = sorted(((secs.get("strikes") or {}).get("items") or []), key=lambda i: i.get("date") or "")
    if st:
        s = _frame(prs, "Anfall mot Ukraina", "Natt för natt", period, nxt())
        cd = CategoryChartData()
        cd.categories = [B.sv_date(i.get("date")) for i in st]
        cd.add_series("Avfyrade", [i.get("launched") or 0 for i in st])
        cd.add_series("Nedskjutna", [i.get("destroyed") or 0 for i in st])
        ch = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(0.6), Inches(1.6), Inches(8.2), Inches(5.1), cd).chart
        ch.has_legend = True
        ch.legend.position = XL_LEGEND_POSITION.BOTTOM
        ch.legend.include_in_layout = False
        ch.legend.font.size = Pt(12)
        ch.value_axis.tick_labels.font.size = Pt(11)
        ch.category_axis.tick_labels.font.size = Pt(11)
        for ser, col in zip(ch.series, (MUTED, AMBER)):
            ser.format.fill.solid()
            ser.format.fill.fore_color.rgb = col
        tl, td = sum(i.get("launched") or 0 for i in st), sum(i.get("destroyed") or 0 for i in st)
        _rect(s, 9.2, 1.6, 3.55, 5.1, CARD, LINE)
        _text(s, 9.5, 1.85, 3.0, 4.7, [
            [("Under perioden", {"size": 12, "color": MUTED, "bold": True})],
            [(f"{tl:,}".replace(",", " "), {"size": 36, "font": HEAD})], [("avfyrade", {"size": 13, "color": MUTED})],
            [(f"{td:,}".replace(",", " "), {"size": 36, "font": HEAD, "color": AMBER, "space": 10})],
            [(f"nedskjutna ({round(100 * td / tl) if tl else 0} %)", {"size": 13, "color": MUTED})],
            [(_cites(refs, st[-2:]).strip(), {"size": 11, "color": AMBER, "space": 12})],
        ])

    # 6b Cyberbedömning (Version 3.72): each item's level on the cyber scale
    cy, _ = _items(spec, "cyber")
    if cy:
        cy = sorted(cy, key=lambda i: (-(i.get("value") or 0), -(i.get("score") or 0)))
        s = _frame(prs, "Cyberbedömning", "Nivå enligt hotindexets cyberskala: verkan avgör", period, nxt())
        paras = []
        for r in cy[:5]:
            paras.append([(r.get("title") or "", {"bold": True, "size": 16, "space": 10}),
                          (_cites(refs, [r]), {"size": 11, "color": AMBER})])
            if r.get("tags"):
                paras.append([(r["tags"][0], {"size": 13, "color": RED})])
        _text(s, 0.6, 1.6, 12.1, 5.3, paras, spacing=1.1)

    # 6c Uttalanden (Version 3.75): who said what, quoted, with the source
    st, _ = _items(spec, "statements")
    if st:
        s = _frame(prs, "Uttalanden", "Citerade uttalanden under perioden, inte fakta", period, nxt())
        paras = []
        for r in st[:4]:
            paras.append([(r.get("title") or "", {"bold": True, "size": 15, "space": 10}),
                          (f"  {r['tags'][0]}" if r.get("tags") else "", {"size": 12, "color": RED}),
                          (_cites(refs, [r]), {"size": 11, "color": AMBER})])
            if r.get("text"):
                paras.append([(f"”{B.clip(r['text'], 180)}”", {"size": 13})])
        _text(s, 0.6, 1.6, 12.1, 5.3, paras, spacing=1.1)

    # 7 Russian narratives: claims, never sources
    nar, _ = _items(spec, "narratives")
    if nar:
        s = _frame(prs, "Ryska narrativ", "Påståenden, inte källor", period, nxt())
        paras = []
        for r in nar[:4]:
            paras.append([(r.get("title") or "", {"bold": True, "size": 17, "space": 10})])
            if r.get("text"):
                paras.append([(B.clip(r["text"], 200), {"size": 13})])
            for q in (r.get("quotes") or [])[:1]:
                line = [(f"”{B.clip(q.get('quote_sv') or q.get('quote'), 180)}”", {"italic": True, "size": 13, "font": HEAD, "color": RED}),
                        (f"  — {q.get('where') or 'rysk kanal'}, {B.sv_date(q.get('date'))}", {"size": 11, "color": MUTED})]
                if q.get("url"):
                    line.append(("  länk", {"size": 11, "color": BLUE, "link": q["url"]}))
                paras.append(line)
        _text(s, 0.6, 1.6, 12.1, 5.3, paras, spacing=1.1)

    # 8 known, unknown, indicators
    known, unknown, ind = syn.get("known") or [], syn.get("unknown") or [], syn.get("indicators") or []
    if known or unknown or ind:
        s = _frame(prs, "Vad vi vet, vad vi inte vet och vad vi bevakar", "Framåt", period, nxt())
        cols = [("Vi vet", [(k["text"], _cites(refs, [by_key[x] for x in k.get("items") or [] if x in by_key])) for k in known[:3]]),
                ("Vi vet inte", [(u, "") for u in unknown[:3]]),
                ("Indikatorer att bevaka", [(i, "") for i in ind[:5]])]
        cols = [c for c in cols if c[1]]
        cw = (12.1 - 0.3 * (len(cols) - 1)) / len(cols)
        for i, (head, rows) in enumerate(cols):
            x = 0.6 + i * (cw + 0.3)
            _rect(s, x, 1.6, cw, 4.6, CARD, LINE)
            _rect(s, x, 1.6, cw, 0.08, AMBER if i < 2 else NAVY)
            paras = [[(head, {"bold": True, "size": 16, "color": AMBER if i < 2 else NAVY})]]
            for text, cite in rows:
                paras.append([("•  " + B.clip(text, 170), {"size": 13, "space": 8}), (cite, {"size": 11, "color": AMBER})])
            _text(s, x + 0.25, 1.85, cw - 0.5, 4.2, paras, spacing=1.1)
        if syn.get("outlook"):
            _text(s, 0.6, 6.35, 12.1, 0.6, [[("Kommande vecka: ", {"bold": True, "size": 13}), (B.clip(syn["outlook"], 260), {"size": 13})]])

    # 9 sources
    s = _frame(prs, "Källor", "Originalartiklar", period, nxt())
    items = refs.items[:36]
    half = (len(items) + 1) // 2 if len(items) > 12 else len(items)
    for c, chunk in enumerate((items[:half], items[half:])):
        if not chunk:
            continue
        paras = []
        for i, r in enumerate(chunk, start=1 + c * half):
            label = f"{r.get('outlet') or ''}: {B.clip(r.get('title') or '', 70)}".strip(": ")
            line = [(f"[{i}] ", {"bold": True, "size": 10.5, "color": AMBER}), (label, {"size": 10.5})]
            if r.get("url"):
                line.append(("  " + B.short_url(r["url"]), {"size": 9.5, "color": BLUE, "link": r["url"]}))
            paras.append(line)
        _text(s, 0.6 + c * 6.2, 1.6, 5.9 if half < len(items) else 12.1, 5.3, paras, spacing=1.05)
    if len(refs.items) > len(items):
        _text(s, 0.6, 6.75, 12, 0.3, f"och {len(refs.items) - len(items)} källor till i appen.", size=10, color=MUTED)
    if not items:
        _text(s, 0.6, 1.6, 12, 0.5, "Inga originalartiklar valdes.", size=14, color=MUTED)
    _text(s, 0.6, 6.4 if items else 2.4, 12.1, 0.35, "Ryska inlägg citeras som påståenden och räknas aldrig som källor. "
          "Bedömningarna är AI-sammanställda ur öppna källor; sannolikhetsorden följer skalan Bekräftat – Mycket osannolikt.",
          size=10, color=MUTED)

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue(), n
