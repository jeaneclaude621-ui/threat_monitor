"""
Trends: what is spreading right now, as a feed of its own beside the
analysis. Runs at 08:00, 12:00 and 16:00 Stockholm.

Two sides, kept apart all the way to the app:
- "open": Wikipedia page views, Google Trends' daily searches, Mastodon
  and Bluesky - what people in Europe read, search and share (Reddit
  answers 429 to GitHub's and most other addresses, so it is left out);
- "ru": public Telegram channels of Russian state media, the defence
  ministry and pro-Kremlin war bloggers - what the Russian side pushes.
  They are the excluded tier of config/methodology.json: shown so the
  readers can see the narratives, never counted as evidence.

Nothing here feeds the daily report, the thread checks, the scores or the
index: no other module reads data/trends.json, and this job only writes
there and to the app (PUT /api/ingest/trends). A failing source is
skipped and noted; a failing job stops nothing else.

Virality is growth, not size: views against the page's usual level
(Wikipedia), a post's views against its channel's usual level
(Telegram), today's sharing against the days before (Mastodon). Only
items on the subject are kept.

One Gemini call a run: a Swedish title and short summary for each new
Russian post and each open item in another language than Swedish or
English; the first run from 20:00 (or --summary) adds the day's Swedish
summary of each side to the same call.

    python3 src/trends.py            # collect, translate, upload, summarise if due
    python3 src/trends.py --summary  # the day's summary now, whatever the hour
    python3 src/trends.py --dry-run  # print what it found, keep and send nothing
"""
import argparse
import hashlib
import os
import html
import json
import re
import statistics
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import DATA_DIR, load_state, ask_model_json
import news_sources
import feed_prefilter

TRENDS_PATH = DATA_DIR / "trends.json"
TIMEOUT = 20
UA = "threat-monitor/1 (https://github.com/jeaneclaude621-ui/threat_monitor)"

WIKI_LANGS = ["en", "sv", "fi", "no", "da", "de", "pl", "et", "lv", "lt"]
GOOGLE_GEOS = ["SE", "FI", "NO", "DK", "DE", "PL", "EE", "LV", "LT", "GB", "US"]
MASTODON = "https://mastodon.social/api/v1/trends/links?limit=40"
BLUESKY = "https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics"
# Russian state media, the defence ministry and pro-Kremlin war bloggers
# with a public web preview (t.me/s/...). RIA Novosti has none.
TELEGRAM = ["tass_agency", "mod_russia", "medvedev_telegram", "SolovievLive",
            "rybar", "readovkanews", "boris_rozhin", "wargonzo"]
# The feeds' subject filter, without "Russell" (Brand, Crowe ...), which
# fills the search and Wikipedia trends.
RELEVANT = re.compile(news_sources.RELEVANT.pattern.replace("(russ|", "(russ(?!ell)|", 1), re.I)
# A Russian post is kept when it names NATO, Europe or the neighbours, not
# only the front - that is where the hybrid narratives are. Drones alone
# are mostly the front.
RU_TOPIC = re.compile(r"НАТО|Европ|Евросоюз|Швец|Швед|Финлян|Норвег|Дани[яию]|Эстон|Латви|Литв|Прибалт"
                      r"|Балти|Польш|Герман|Франц|Британ|Калинингр|Арктик|диверс|саботаж|санкци|тенев", re.I)

KEEP_DAYS = 3
WIKI_SPIKE = 2.0          # views at least this many times the page's median
WIKI_MIN_VIEWS = {"en": 1000, "de": 500}   # and at least this many views; 100 elsewhere
TELEGRAM_SPIKE = 1.5      # a post's views against its channel's median
MAX_ITEMS = {"open": 40, "ru": 30}
SUMMARY_FROM_HOUR = 20


def _get(url: str, headers: dict = None) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return resp.read()


def _id(*parts) -> str:
    return hashlib.sha1("|".join(str(p) for p in parts).encode("utf-8")).hexdigest()[:16]


def _iso(dt) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _text(el, tag) -> str:
    x = el.find(tag)
    return html.unescape(re.sub(r"<[^>]+>", " ", x.text or "")).strip() if x is not None and x.text else ""


def _times(n: float) -> str:
    return f"{n:.1f}".replace(".", ",") + "×"


def _count(n: int) -> str:
    return f"{n:,}".replace(",", "\u00a0")


# --------------------------------------------------------------------------
# Open side
# --------------------------------------------------------------------------
def wikipedia(now: datetime) -> list:
    """Pages on the subject among each language's most read yesterday,
    kept when read at least WIKI_SPIKE times their usual level."""
    day = now - timedelta(days=1)
    out, failed = [], []
    for lang in WIKI_LANGS:
        # A small wiki's list for yesterday can still be missing (404): skip
        # that language, not the whole source.
        try:
            top = json.loads(_get(f"https://wikimedia.org/api/rest_v1/metrics/pageviews/top/"
                                  f"{lang}.wikipedia/all-access/{day:%Y/%m/%d}"))
        except Exception as e:
            failed.append(f"{lang}: {e}")
            continue
        for a in top["items"][0]["articles"]:
            title = a["article"].replace("_", " ")
            if ":" in title or not RELEVANT.search(title):
                continue
            series = json.loads(_get(
                f"https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/{lang}.wikipedia/all-access/user/"
                f"{urllib.parse.quote(a['article'], safe='')}/daily/{day - timedelta(days=30):%Y%m%d}/{day:%Y%m%d}"))
            views = [i["views"] for i in series["items"]]
            if len(views) < 8:
                continue
            base = statistics.median(views[:-1]) or 1
            spike = views[-1] / base
            if spike < WIKI_SPIKE or views[-1] < WIKI_MIN_VIEWS.get(lang, 100):
                continue
            out.append({
                "id": _id("wikipedia", lang, a["article"], f"{day:%Y-%m-%d}"), "side": "open",
                "source": "wikipedia", "where": f"{lang}.wikipedia", "title": title,
                "url": f"https://{lang}.wikipedia.org/wiki/{urllib.parse.quote(a['article'])}",
                "metric": views[-1], "spike": round(spike, 1),
                "metric_sv": f"{_count(views[-1])} visningar i går, {_times(spike)} det normala",
                "published": f"{day:%Y-%m-%d}",
            })
    if len(failed) == len(WIKI_LANGS):
        raise RuntimeError(failed[0])
    return out


def google_trends(now: datetime) -> list:
    """Each country's daily search trends that are on the subject, by the
    search term or the news it links to."""
    ns = {"ht": "https://trends.google.com/trending/rss"}
    out = []
    for geo in GOOGLE_GEOS:
        root = ET.fromstring(_get(f"https://trends.google.com/trending/rss?geo={geo}"))
        for item in root.iter("item"):
            title = _text(item, "title")
            news = [(_text(n, "ht:news_item_title"), _text(n, "ht:news_item_url"), _text(n, "ht:news_item_source"))
                    for n in item.findall("ht:news_item", ns)]
            if not (RELEVANT.search(title) or any(RELEVANT.search(t) for t, _, _ in news)):
                continue
            traffic = _text(item, "ht:approx_traffic")
            out.append({
                "id": _id("google_trends", geo, title.lower(), f"{now:%Y-%m-%d}"), "side": "open",
                "source": "google_trends", "where": geo, "title": title,
                "url": news[0][1] if news and news[0][1] else None,
                "detail": " · ".join(f"{t} ({s})" if s else t for t, _, s in news[:3]) or None,
                "metric": int(re.sub(r"\D", "", traffic) or 0), "spike": None,
                "metric_sv": f"{traffic} sökningar i {geo}" if traffic else f"Trendar i {geo}",
            })
    return out


def mastodon(now: datetime) -> list:
    out = []
    for link in json.loads(_get(MASTODON)):
        text = f"{link.get('title', '')} {link.get('description', '')}"
        if not RELEVANT.search(text):
            continue
        hist = [int(d.get("accounts") or 0) for d in link.get("history") or []]
        today, before = (hist[0], hist[1:]) if hist else (0, [])
        base = statistics.mean(before) if before and statistics.mean(before) else None
        out.append({
            "id": _id("mastodon", link.get("url")), "side": "open",
            "source": "mastodon", "where": link.get("provider_name") or "Mastodon",
            "title": link.get("title") or link.get("url"), "url": link.get("url"),
            "detail": (link.get("description") or "")[:300] or None,
            "metric": today, "spike": round(today / base, 1) if base else None,
            "metric_sv": f"Delad av {today} konton i dag" + (f", {_times(today / base)} dagarna innan" if base else ""),
        })
    return out


def bluesky(now: datetime) -> list:
    out = []
    data = json.loads(_get(BLUESKY))
    for t in (data.get("topics") or []) + (data.get("suggested") or []):
        if not RELEVANT.search(t.get("topic", "")):
            continue
        out.append({
            "id": _id("bluesky", t["topic"].lower(), f"{now:%Y-%m-%d}"), "side": "open",
            "source": "bluesky", "where": "Bluesky", "title": t["topic"],
            "url": "https://bsky.app" + t["link"] if t.get("link", "").startswith("/") else t.get("link"),
            "metric": None, "spike": None, "metric_sv": "Trendar på Bluesky",
        })
    return out


# --------------------------------------------------------------------------
# Russian side
# --------------------------------------------------------------------------
POST = re.compile(r'<div class="tgme_widget_message_wrap.*?(?=<div class="tgme_widget_message_wrap|\Z)', re.S)


def _views(text: str) -> int:
    m = re.match(r"([\d.]+)([KM]?)", text.strip())
    if not m:
        return 0
    return int(float(m.group(1)) * {"": 1, "K": 1_000, "M": 1_000_000}[m.group(2)])


def telegram(now: datetime) -> list:
    """Posts of the last 24h on NATO, Europe and the neighbours, with their
    views against the channel's median over the page."""
    out = []
    for channel in TELEGRAM:
        page = _get(f"https://t.me/s/{channel}", {"User-Agent": "Mozilla/5.0"}).decode("utf-8", "replace")
        posts = []
        for block in POST.findall(page):
            post = re.search(r'data-post="([^"]+)"', block)
            when = re.search(r'<time datetime="([^"]+)"', block)
            views = re.search(r'tgme_widget_message_views">([^<]+)<', block)
            body = re.search(r'tgme_widget_message_text[^>]*>(.*?)</div>', block, re.S)
            if not (post and when and views):
                continue
            text = html.unescape(re.sub(r"<br\s*/?>", "\n", body.group(1)) if body else "")
            text = re.sub(r"<[^>]+>", "", text).strip()
            posts.append((post.group(1), datetime.fromisoformat(when.group(1)), _views(views.group(1)), text))
        base = statistics.median([p[2] for p in posts]) if posts else 0
        for post, when, views, text in posts:
            if now - when > timedelta(hours=24) or not text or not RU_TOPIC.search(text):
                continue
            first = next((l.strip(" 📝⚡️❗️🔴") for l in text.splitlines() if l.strip(" 📝⚡️❗️🔴")), text)
            spike = views / base if base else None
            out.append({
                "id": _id("telegram", post), "side": "ru", "source": "telegram", "where": f"@{channel}",
                "title": first[:160], "url": f"https://t.me/{post}", "detail": text[:700],
                "metric": views, "spike": round(spike, 1) if spike else None,
                "metric_sv": f"{_count(views)} visningar"
                             + (f", {_times(spike)} kanalens normala" if spike and spike >= TELEGRAM_SPIKE else ""),
                "published": _iso(when),
            })
    return out


SOURCES = {"wikipedia": wikipedia, "google_trends": google_trends,
           "mastodon": mastodon, "bluesky": bluesky, "telegram": telegram}


# --------------------------------------------------------------------------
# Thread tags, ranking, summary
# --------------------------------------------------------------------------
def tag_threads(items: list, watchlist: list):
    """A display tag only: the watchlist thread an open item names."""
    keywords = [(t["id"], feed_prefilter.thread_keywords(t)) for t in watchlist]
    for it in items:
        if it["side"] != "open":
            continue
        tokens = {w.lower() for raw in feed_prefilter.TOKEN.findall(f"{it['title']} {it.get('detail') or ''}")
                  for w in feed_prefilter._words(raw)}
        hits = [(len(feed_prefilter._matches(kw, tokens)), tid) for tid, kw in keywords]
        best = max(hits, default=(0, None))
        if best[0] >= feed_prefilter.MIN_KEYWORD_HITS:
            it["thread_id"] = best[1]


def rank(item: dict) -> float:
    """Growth first; items with no growth figure rank by being there at all."""
    return (item.get("spike") or 1.0) + (0.5 if item["source"] in ("google_trends", "wikipedia") else 0)


# Open items already in Swedish or English need no translation.
NATIVE_PLACES = {"sv.wikipedia", "en.wikipedia", "SE", "GB", "US"}
MAX_TRANSLATE = 60
RETRY_WAIT_S = 600   # one more try when Gemini is overloaded


def needs_swedish(item: dict) -> bool:
    if item.get("title_sv"):
        return False
    return item["side"] == "ru" or (item["source"] in ("wikipedia", "google_trends")
                                    and item.get("where") not in NATIVE_PLACES)


def ask_gemini(to_translate: list, todays: list, summary_date: str = None) -> dict:
    """One call: Swedish titles and summaries for `to_translate`, and with
    `summary_date` the day's summary of each side from `todays`."""
    tasks, parts = [], []
    if to_translate:
        parts.append("Items to put into Swedish:\n" + "\n".join(
            f"[{i['id']}] ({i['side']}) {i['where']} · {i['title']}"
            + (f"\n    {i['detail'][:500]}" if i.get("detail") else "") for i in to_translate))
        tasks.append("""- "items": for every item listed under "Items to put into Swedish",
  keyed by its id: "title_sv", a short Swedish title (max ~12 words), and
  "summary_sv", one or two Swedish sentences on what it says (max ~40
  words; empty when there is only a title). For "ru" items write them as
  the channel's claims ("Rybar hävdar att ...", "TASS uppger att ..."),
  never as facts. For "ru" items also "on_topic": true when the post is
  about NATO, the EU or a European country, Sweden, the Nordic or Baltic
  states, or Russia's neighbours as seen from Europe; false when it is
  Russian domestic life, history or anniversaries, front-line daily life,
  sport, or other regions (Latin America, US domestic politics).""")
    if summary_date:
        by_side = {s: sorted((i for i in todays if i["side"] == s), key=rank, reverse=True)[:MAX_ITEMS[s]]
                   for s in ("open", "ru")}
        parts.append(f"What spread on {summary_date}:\n\n" + "\n\n".join(
            f"=== {side}\n" + "\n".join(f"[{i['id']}] {i['where']} · {i['metric_sv']} · {i.get('title_sv') or i['title']}"
                                         + (f"\n    {i['detail'][:400]}" if side == "ru" and i.get("detail") else "")
                                         for i in group)
            for side, group in by_side.items() if group))
        tasks.append("""- "open_sv": 2-4 Swedish sentences on what is spreading on the open
  side that day and what it seems to be about. Say plainly when little is.
- "ru_sv": 2-4 Swedish sentences on which narratives the Russian side is
  pushing about NATO, Europe and the neighbours, as claims and narratives
  ("ryska kanaler hävdar ..."), never as facts.
- "ru_brief": the longer version (Version 3.60), as an object:
  "summary_sv": 5-8 Swedish sentences: the main narratives, who pushes
  them, what they aim at (Sweden, the Nordic and Baltic states, NATO, the
  EU, Ukraine's supporters) and what is new compared with earlier days;
  "themes": 3-5 narratives, each {"title_sv": a short name (max 8 words),
  "text_sv": 2-3 sentences on the claim and its purpose, "examples": 1-3
  posts that show it, each {"id": the item's id in brackets above,
  "quote": a short excerpt copied word for word from that post in its own
  language (max 30 words, only from the "ru" items' text), "quote_sv": the
  excerpt in Swedish}}. Everything as claims, never as facts.""")
    prompt = f"""Two sides of what spreads on the subject of Russia, NATO, the EU and
Ukraine, kept apart:
- "open": what people in Europe read on Wikipedia, searched on Google and
  shared on Mastodon and Bluesky;
- "ru": posts of Russian state media, the Russian defence ministry and
  pro-Kremlin war bloggers on Telegram (in Russian).

{chr(10).join(parts)}

Write, in natural Swedish:
{chr(10).join(tasks)}

Respond as strict JSON with just those keys:
{{"items": {{"<id>": {{"title_sv": "...", "summary_sv": "...", "on_topic": true}}}}, "open_sv": "...", "ru_sv": "...",
 "ru_brief": {{"summary_sv": "...", "themes": [{{"title_sv": "...", "text_sv": "...", "examples": [{{"id": "...", "quote": "...", "quote_sv": "..."}}]}}]}}}}"""
    system = "You translate and summarise social-media and search trends for a Swedish security analysis team. Strict JSON only."
    tokens = 1500 + 150 * len(to_translate) + (1800 if summary_date else 0)
    # The light model, with its own daily quota: the reports' model ran out
    # on most runs on 2 Nov and left half the Russian posts untranslated.
    # The main model takes over if the light one is overloaded or spent.
    # Version 3.26: the third model is the reserve, not the main one, so the
    # day's runs leave the main model's quota to the morning report.
    from common import lite_model, third_model, MODEL
    return ask_model_json(prompt, system=system, max_tokens=tokens,
                          model=lite_model() or None, fallback=third_model() or MODEL)


def _norm(t: str) -> str:
    return re.sub(r"\s+", " ", (t or "")).strip().lower()


def ru_brief(raw, items: dict):
    """The longer Russian-side summary (Version 3.60), checked: each example
    must name a Russian post we have, and its quote must be in that post
    word for word (else only the Swedish rendering is kept). Each example
    gets the post's channel, time and link. None when nothing usable."""
    if not isinstance(raw, dict) or not isinstance(raw.get("summary_sv"), str) or not raw["summary_sv"].strip():
        return None
    themes = []
    for t in (raw.get("themes") or [])[:5]:
        if not isinstance(t, dict) or not isinstance(t.get("title_sv"), str) or not t["title_sv"].strip():
            continue
        examples = []
        for ex in (t.get("examples") or [])[:3]:
            it = items.get(ex.get("id")) if isinstance(ex, dict) else None
            if not it or it.get("side") != "ru" or it.get("off_topic"):
                continue
            quote = ex.get("quote") if isinstance(ex.get("quote"), str) else ""
            if quote and _norm(quote.strip(" «»\"'…")) not in _norm(f"{it.get('title', '')} {it.get('detail', '')}"):
                quote = ""      # not word for word: the original is not shown
            quote_sv = ex.get("quote_sv") if isinstance(ex.get("quote_sv"), str) else ""
            if not (quote or quote_sv):
                continue
            examples.append({"id": it["id"], "quote": quote.strip()[:300], "quote_sv": quote_sv.strip()[:400],
                             "where": it.get("where"), "url": it.get("url"), "published": it.get("published"),
                             "metric_sv": it.get("metric_sv")})
        themes.append({"title_sv": t["title_sv"].strip()[:120], "text_sv": str(t.get("text_sv") or "").strip()[:800],
                       "examples": examples})
    return {"summary_sv": raw["summary_sv"].strip()[:2000], "themes": themes}


# --------------------------------------------------------------------------
def load() -> dict:
    if TRENDS_PATH.exists():
        with open(TRENDS_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {"items": {}, "summaries": {}, "sources": {}}


def run(dry_run: bool = False, force_summary: bool = False):
    now = datetime.now(timezone.utc)
    local = datetime.now()
    print(f"[{local.isoformat(timespec='minutes')}] Trends starting")
    data = load()

    def one(name):
        try:
            return name, SOURCES[name](now), None
        except Exception as e:
            return name, [], f"{type(e).__name__}: {str(e)[:120]}"

    found = []
    with ThreadPoolExecutor(max_workers=len(SOURCES)) as ex:
        for name, items, err in ex.map(one, SOURCES):
            found += items
            data["sources"][name] = {"at": _iso(now), "found": len(items), "error": err}
            print(f"  {name}: {len(items)} on the subject" + (f"  ! {name} failed ({err})" if err else ""))

    try:   # Version 3.63: each source's read into the app's reliability figures
        from app_sync import push_reads
        push_reads([{"source": f"Narrativ: {n}", "kind": "trends", "ok": not s.get("error"), "items": s.get("found") or 0,
                     "error": s.get("error")} for n, s in data["sources"].items() if s.get("at") == _iso(now)])
    except Exception:
        pass
    tag_threads(found, load_state()["watchlist"])
    for side in ("open", "ru"):
        group = sorted((i for i in found if i["side"] == side), key=rank, reverse=True)[:MAX_ITEMS[side]]
        for it in group:
            prev = data["items"].get(it["id"], {})
            data["items"][it["id"]] = {**prev, **it, "first_seen": prev.get("first_seen") or _iso(now),
                                       "last_seen": _iso(now)}
    cutoff = _iso(now - timedelta(days=KEEP_DAYS))
    data["items"] = {k: v for k, v in data["items"].items() if v["last_seen"] >= cutoff}

    today = f"{local:%Y-%m-%d}"
    todays = [i for i in data["items"].values() if i["last_seen"][:10] >= f"{now:%Y-%m-%d}" and not i.get("off_topic")]
    summary_due = (force_summary or local.hour >= SUMMARY_FROM_HOUR) and bool(todays) \
        and (force_summary or today not in data["summaries"])
    # Newest first and at most MAX_TRANSLATE a call, so a backlog after
    # failed runs is worked off over the next runs without cutting answers.
    to_translate = sorted((i for i in data["items"].values() if needs_swedish(i)),
                          key=lambda i: i.get("last_seen", ""), reverse=True)[:MAX_TRANSLATE]
    if dry_run:
        print(f"  Would put {len(to_translate)} item(s) into Swedish"
              + (f" and summarise {len(todays)}" if summary_due else ""))
    elif to_translate or summary_due:
        try:
            try:
                result = ask_gemini(to_translate, todays, today if summary_due else None)
            except Exception as e:
                # Both models overloaded (503): once more ten minutes later, so
                # the Russian side is not left untranslated until the next run.
                if not any(k in str(e) for k in ("503", "UNAVAILABLE", "high demand", "timed out")):
                    raise
                import time
                print(f"  ! Gemini overloaded; Swedish titles again in {RETRY_WAIT_S // 60} minutes")
                time.sleep(RETRY_WAIT_S)
                result = ask_gemini(to_translate, todays, today if summary_due else None)
            done = 0
            for iid, sv in (result.get("items") or {}).items():
                if iid in data["items"] and isinstance(sv, dict) and isinstance(sv.get("title_sv"), str):
                    data["items"][iid]["title_sv"] = sv["title_sv"]
                    if isinstance(sv.get("summary_sv"), str) and sv["summary_sv"].strip():
                        data["items"][iid]["summary_sv"] = sv["summary_sv"]
                    # Russian posts the regex let through that are not about
                    # NATO, Europe or the neighbours (BACKLOG, 2 Nov): kept
                    # here so they are not fetched again, never shown.
                    if data["items"][iid]["side"] == "ru" and sv.get("on_topic") is False:
                        data["items"][iid]["off_topic"] = True
                    done += 1
            print(f"  Put {done} of {len(to_translate)} item(s) into Swedish")
            if summary_due:
                data["summaries"][today] = {"date": today, "open_sv": result.get("open_sv"), "ru_sv": result.get("ru_sv"),
                                            "ru_brief": ru_brief(result.get("ru_brief"), data["items"])}
                print("  Daily summary written")
        except Exception as e:
            print(f"  ! Swedish titles and summary failed ({e})")
    data["summaries"] = dict(sorted(data["summaries"].items())[-14:])

    if dry_run:
        for it in sorted(data["items"].values(), key=rank, reverse=True)[:25]:
            print(f"  [{it['side']}] {it['where']:>16} | {it['metric_sv']} | {it['title'][:90]}")
        return
    with open(TRENDS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    from app_sync import push_trends
    hidden = sum(1 for i in data["items"].values() if i.get("off_topic"))
    if hidden:
        print(f"  {hidden} Russian post(s) off the subject, not shown")
    push_trends({"items": [i for i in data["items"].values() if not i.get("off_topic")],
                 "remove": [i["id"] for i in data["items"].values() if i.get("off_topic")],
                 "summaries": list(data["summaries"].values())[-7:], "sources": data["sources"]})
    print("Trends done.\n")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--summary", action="store_true", help="write the day's summary now, whatever the hour")
    args = ap.parse_args()
    # TRENDS_SUMMARY=1: the workflow's "summary" input, through run_job.py.
    run(args.dry_run, args.summary or os.environ.get("TRENDS_SUMMARY") == "1")
