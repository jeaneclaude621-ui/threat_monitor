"""
Runs once a day at 03:00 Stockholm time (04:00 before Version 3.57). Consolidates the day's hourly monitoring,
self-checks yesterday's assessments against what actually happened,
does a broad research sweep for new stories, recomputes the two threat
indices (general, and a 30-day forecast), refreshes the watchlist, generates one proposed methodology
change, and builds the PPTX.

Usage:
    python src/daily_report.py                    # run the daily report
    python src/daily_report.py --resolve accept    # accept pending proposal
    python src/daily_report.py --resolve deny      # deny pending proposal
"""
import argparse
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (
    load_state, save_state, ask_model_json,
    load_hourly_log, archive_and_clear_log, resolve_proposal, OUTPUT_DIR,
)
from pptx_builder import build_deck
from mailer import send_daily_email
from reply_checker import check_replies
from executive_sv import build_executive_safe
from app_data import enrich_events, add_favicons, _norm_url
import app_data
from app_sync import pull_assessments, push_report, backup_app
import common
import feed_prefilter
import news_sources
import operator_weight

SYSTEM = """You are a senior OSINT analyst producing a daily intelligence
synthesis on Russia's posture toward NATO/EU/Ukraine. You cross-reference
mainstream, wire-service and official sources. You NEVER treat Russian
state media (Sputnik, RT, TASS) or unattributed/bot-suspected social
accounts as part of the credibility-weighted evidence base - log them
only under disinformation tracking. Respond with STRICT JSON only."""


# --------------------------------------------------------------------------
# 1. Self-check: did yesterday's assessments hold up?
# --------------------------------------------------------------------------
def run_self_check(state, yesterday_report, pool):
    if not yesterday_report:
        return {"summary": "No prior report to self-check (first run).", "log_entry": None}

    claims = [{"id": e.get("id"), "title": e["title"], "detail": e["detail"], "score": e["score"]}
              for e in yesterday_report.get("events", [])]
    # The day's articles plus a two-day Google News search per claim.
    articles = news_sources.Pool().add(pool.items)
    for c in claims:
        articles.add(news_sources.google_news(" ".join(c["title"].split()[:8]), days=2))
    prompt = f"""Yesterday's report scored these claims/events:
{json.dumps(claims, indent=2)}

Reporting from the last two days, newest first. Base your judgment ONLY
on these articles - you cannot search, and your own knowledge may be
outdated:
{articles.prompt_block(400)}

For each claim, compare it with what has been reported SINCE, and classify:
CONFIRMED (subsequent reporting supports it), CONTRADICTED (subsequent
reporting undermines or reverses it), or UNRESOLVED (not enough new
information either way).

Respond as strict JSON:
{{
  "results": [{{"id": "the claim's id, copied", "title": "...", "outcome": "CONFIRMED|CONTRADICTED|UNRESOLVED",
               "note": "short reason", "note_sv": "the reason in one or two Swedish sentences",
               "refs": ["A3"]}}],
  "summary_sentence": "one sentence summarizing the self-check for a status slide"
}}

"refs" are the refs ([A1], [A2] ...) of the articles above the outcome
rests on, copied exactly - required for CONFIRMED and CONTRADICTED. A
CONTRADICTED claim is published as a correction to yesterday's report,
with "note_sv" as its text and the refs as its sources.

Do NOT write any analysis, commentary or per-claim reasoning before the
JSON - put short reasons in each "note" field. Your entire reply must be
the JSON object."""
    listed = list(common.LAST_SEARCH_RESULTS)
    try:
        # Ten claims x reasoning + JSON does not fit in ~2k tokens; the
        # response was getting truncated before the JSON.
        result = ask_model_json(prompt, system=SYSTEM, max_tokens=9000)
    except Exception as e:
        return {"summary": f"Self-check failed to run ({e}).", "log_entry": None}

    # Per-event outcomes, for the app and the operator's track record;
    # refs checked against the articles the model was given.
    ids = {e.get("id") for e in yesterday_report.get("events", [])}
    today = date.today().isoformat()
    results = []
    for r in result.get("results", []):
        if not isinstance(r, dict) or r.get("id") not in ids or \
                r.get("outcome") not in ("CONFIRMED", "CONTRADICTED", "UNRESOLVED"):
            continue
        row = {"event_id": r["id"], "outcome": r["outcome"], "note": r.get("note", "")}
        if isinstance(r.get("note_sv"), str) and r["note_sv"].strip():
            row["note_sv"] = r["note_sv"].strip()
        row["refs"] = verified_refs(r.get("refs"), today, listed)
        results.append(row)
    log_entry = dict(date=today, **self_check_counts(results))
    state["self_eval_log"].append(log_entry)
    state["self_eval_log"] = state["self_eval_log"][-90:]
    return {"summary": result.get("summary_sentence", "Self-check complete."), "log_entry": log_entry,
            "results": results}


def self_check_counts(results: list) -> dict:
    """The self-check's counts and accuracy, counted in code from its
    per-event results (#10), not taken from the model. accuracy_pct is
    the share of resolved claims (confirmed or contradicted) that held;
    None when none was resolved."""
    n = {o: sum(1 for r in results if r.get("outcome") == o)
         for o in ("CONFIRMED", "CONTRADICTED", "UNRESOLVED")}
    resolved = n["CONFIRMED"] + n["CONTRADICTED"]
    return {"accuracy_pct": round(100 * n["CONFIRMED"] / resolved) if resolved else None,
            "confirmed": n["CONFIRMED"], "contradicted": n["CONTRADICTED"], "unresolved": n["UNRESOLVED"]}


def apply_corrections(report: dict, results: list, today: str) -> int:
    """Puts correction {date, note_sv, refs} on each event of `report`
    (yesterday's) that the self-check found CONTRADICTED (#8). Only with
    a verified ref and a Swedish note; a correction already there from
    an earlier run of the same day is replaced. Returns how many."""
    by_id = {e.get("id"): e for e in report.get("events", [])}
    n = 0
    for r in results:
        ev = by_id.get(r.get("event_id"))
        if ev is None or r.get("outcome") != "CONTRADICTED":
            continue
        if not r.get("refs") or not r.get("note_sv"):
            print(f"  ! {r.get('event_id')} contradicted, but no verified ref or Swedish note - no correction published")
            continue
        ev["correction"] = {"date": today, "note_sv": r["note_sv"], "refs": r["refs"]}
        n += 1
    return n


def publish_corrections(results: list, today: date = None) -> bool:
    """Corrections on yesterday's saved report, which is then saved and
    uploaded again (app_sync.push_report, as `app_sync.py repush`)."""
    today = today or date.today()
    path = OUTPUT_DIR / f"{(today - timedelta(days=1)).isoformat()}_report_data.json"
    if not path.exists():
        return False
    with open(path, "r", encoding="utf-8") as f:
        report = json.load(f)
    if not apply_corrections(report, results, today.isoformat()):
        return False
    with open(path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
    print(f"  Corrections put on {report.get('date')}'s report; uploading it again")
    return push_report(report)


# --------------------------------------------------------------------------
# Threat indices: shared by the daily sweep and src/recalibrate.py, so a
# recalibrated history is scored by exactly the rules used going forward.
# --------------------------------------------------------------------------
def index_instructions(m):
    anchors_desc = "\n".join(f"- {k}: {v}" for k, v in sorted(m.get("index_anchors", {}).items(), key=lambda kv: int(kv[0])))
    return f"""2. Two NATO/EU-Russia threat indices (1-10), both scored against these
   anchors - each band names the observable condition that must be met:
{anchors_desc}

   {m.get("index_scoring_note", "")}

   {m.get("index_placement_rule", "")}

   You are not shown earlier index values: score today on today's
   evidence and on conditions that still hold, not on where the index
   stood. The trend is computed afterwards in code.

   GENERAL INDEX - where the relationship stands today. Before choosing
   it, do this explicitly:
   a) list what escalated in the last 24h;
   b) list what de-escalated, stabilised, or failed to materialise -
      talks held, restraint shown, a threatened action not taken, a
      feared attribution not confirmed. If you find nothing, say so,
      but look for it with the same effort as for escalation;
   c) choose the anchor band the evidence actually meets. A band's
      condition must be met, not merely approached: if band 8 requires
      fatalities on NATO/EU territory and there were none, the band is
      not 8, however severe the fighting inside Ukraine was. Give what
      the band rests on: "band_evidence" - the numbers (1-based position
      in your events list) of today's events that meet its condition -
      and "band_standing_conditions" - conditions established earlier
      that still hold, each with the date it was established and the id
      ("event_id", e.g. 2026-11-03-e2) of the event in an earlier report
      that established it. In code, an event scored below {MIN_BAND_SCORE}
      for credibility does not count, nor does a standing condition
      without the id of an earlier report's event (or one whose event
      was later contradicted); a band with nothing left to rest on is
      lowered by one.
   d) place the index within the band by the placement rule above:
      "band_conditions_met" names the band's conditions you rely on, and
      "next_band_partial" the next band's conditions that are partially
      present (empty if none). "threat_index" is the band plus or minus
      at most 0.5; above band +{PLACEMENT_CAP} it needs a named next-band
      condition, or it is capped in code.
   The index may go down as well as up. An unchanged level must be
   defended by today's evidence just as a changed one must.

   30-DAY INDEX - a forecast: the anchor band you expect to best
   describe the relationship over the next 30 days. Base it on dated,
   known drivers inside that window (deadlines, votes, summits,
   exercises, expiring measures, announced deployments) and on the
   direction of current trends - list them in "forecast_drivers", each
   marked up or down. It may be above today's general index (a known
   flashpoint is approaching) or below it (pressure is expected to ease).
   Equal is fine when the drivers balance out, but argue it from them -
   do not default to today's value. Give "index_band_30d" and
   "threat_index_30d" by the same placement rule, with
   "next_band_partial_30d" for the next band's conditions you expect to
   be partially present in the window.
"""


INDEX_JSON_FIELDS = """  "threat_index": 0.0,
  "threat_index_justification": "...",
  "index_band": 0,
  "band_evidence": [1],
  "band_standing_conditions": [{"condition": "...", "established": "YYYY-MM-DD", "event_id": "YYYY-MM-DD-eN"}],
  "band_conditions_met": ["..."],
  "next_band_partial": ["..."],
  "escalation_factors": ["..."],
  "deescalation_factors": ["..."],
  "threat_index_30d": 0.0,
  "index_band_30d": 0,
  "next_band_partial_30d": ["..."],
  "threat_index_30d_justification": "...",
  "forecast_drivers": [{"when": "date or window", "driver": "...", "direction": "up|down"}],"""

# known_sv with refs (#9): each sentence names the refs of the articles
# it rests on; app_data.known_with_refs keeps only sentences with a
# verified ref. The event fields are app_data's, with known_sv asked for
# in that form (the asserts fail loudly if app_data's wording changes).
_KNOWN_FIELD = '   - "known_sv": 2-4 short Swedish sentences - what is established;'
_KNOWN_FIELD_REFS = '''   - "known_sv": 2-4 short Swedish sentences - what is established -
     each {"text": "...", "refs": ["A3"]}, refs being the refs of the
     event's articles that establish it, copied exactly. A sentence
     without a ref to one of the event's articles is left out;'''
_KNOWN_JSON = '"known_sv": ["..."]'
_KNOWN_JSON_REFS = '"known_sv": [{"text": "...", "refs": ["A1"]}]'
assert _KNOWN_FIELD in app_data.SWEEP_EVENT_FIELDS and _KNOWN_JSON in app_data.SWEEP_EVENT_JSON
SWEEP_EVENT_FIELDS = app_data.SWEEP_EVENT_FIELDS.replace(_KNOWN_FIELD, _KNOWN_FIELD_REFS)
SWEEP_EVENT_JSON = app_data.SWEEP_EVENT_JSON.replace(_KNOWN_JSON, _KNOWN_JSON_REFS)


MIN_BAND_SCORE = 7      # credibility an event needs to hold up a band
PLACEMENT_CAP = 0.1     # highest placement above the band without a next-band condition


def enforce_bands(result):
    """The band is the evidence-based judgment; the index is derived from
    it. Left free, the model anchors on yesterday's number and the index
    only ever ratchets upward - so hold each index to the band it chose."""
    for idx_key, band_key in (("threat_index", "index_band"), ("threat_index_30d", "index_band_30d")):
        idx, band = result.get(idx_key), result.get(band_key)
        if band and idx is not None and abs(idx - band) > 0.5:
            corrected = round(band + max(-0.5, min(0.5, idx - band)), 1)
            print(f"  ! {idx_key} {idx} inconsistent with its own anchor band {band} - corrected to {corrected}")
            result[idx_key] = corrected
    return result


def _sv(x):
    return str(x).replace(".", ",")


def _model_score(ev):
    """The event's score before the operator's adjustment: the band rests
    on the evidence, and the operator's effect on the index is capped
    separately (operator_weight.apply_to_index)."""
    s = ev.get("model_score")
    return s if isinstance(s, (int, float)) else ev.get("score")


def check_standing(conditions, known_event_ids):
    """(kept, dropped): a standing condition counts only when its
    event_id names an event of an earlier report, in `known_event_ids`
    (those later found CONTRADICTED left out). known_event_ids None
    skips the check (recalibrate.py, which has no such list)."""
    conditions = [c for c in conditions or [] if c]
    if known_event_ids is None:
        return conditions, []
    kept, dropped = [], []
    for c in conditions:
        eid = c.get("event_id") if isinstance(c, dict) else None
        (kept if isinstance(eid, str) and eid.strip() in known_event_ids else dropped).append(c)
    return kept, dropped


def apply_index_rules(result, events, known_event_ids=None):
    """The checks on the model's index that code can make, after
    enforce_bands:
    - the general band must rest on something: today's events at
      MIN_BAND_SCORE or above (the model's own score, before the
      operator's adjustment), or a standing condition that names an
      earlier report's event (`known_event_ids`, see check_standing). If
      it rests on nothing, it drops one band, keeping its placement;
    - neither index sits above band +PLACEMENT_CAP without a named
      next-band condition.
    Sets result["index_range"], the band's range (band +/- 0.5), and result["index_checks"], what was done."""
    checks = []
    band, idx = result.get("index_band"), result.get("threat_index")
    if band and idx is not None:
        cited = [n for n in result.get("band_evidence") or [] if isinstance(n, int) and 1 <= n <= len(events)]
        holding = [n for n in cited if (_model_score(events[n - 1]) or 0) >= MIN_BAND_SCORE]
        standing, dropped = check_standing(result.get("band_standing_conditions"), known_event_ids)
        if dropped:
            result["band_standing_conditions"] = standing
            result["band_standing_dropped"] = dropped
            names = "; ".join(str(c.get("condition") if isinstance(c, dict) else c)[:80] for c in dropped)
            checks.append(f"{len(dropped)} bestående villkor räknades inte: de pekade inte på en händelse "
                          f"i en tidigare rapport ({names}).")
            print(f"  ! {len(dropped)} standing condition(s) without an earlier report's event id - not counted")
        if not holding and not standing and band > 1:
            weak = ", ".join(f"e{n} ({_model_score(events[n - 1])})" for n in cited) or "inga"
            result["index_band"], result["threat_index"] = band - 1, round(idx - 1, 1)
            checks.append(f"Band {band} sänkt till {band - 1}: inget i underlaget höll trovärdighet "
                          f"{MIN_BAND_SCORE} eller mer (anförda händelser: {weak}) och inga giltiga bestående villkor angavs.")
            print(f"  ! Band {band} rests on nothing credible (cited: {weak}) - lowered to {band - 1}")
    for idx_key, band_key, partial_key, label in (
            ("threat_index", "index_band", "next_band_partial", "Index"),
            ("threat_index_30d", "index_band_30d", "next_band_partial_30d", "30-dagarsindex")):
        idx, band = result.get(idx_key), result.get(band_key)
        if band and idx is not None and idx > band + PLACEMENT_CAP and not result.get(partial_key):
            result[idx_key] = round(band + PLACEMENT_CAP, 1)
            checks.append(f"{label} {_sv(idx)} sänkt till {_sv(result[idx_key])}: högt i band {band} kräver ett "
                          f"delvis uppfyllt villkor från band {band + 1}, och inget angavs.")
            print(f"  ! {idx_key} {idx} high in band {band} with no next-band condition - capped to {result[idx_key]}")
    band = result.get("index_band")
    if band:
        # The band's own range; operator input is held to it, and to
        # +/-0.3, in operator_weight.index_bounds.
        result["index_range"] = (band - 0.5, band + 0.5)
    result["index_checks"] = checks
    return result


# --------------------------------------------------------------------------
# Version 3.36 (the independent review of 14 Nov 2026): the index moved 0.6
# a day on average and changed band 8 times in 17 days, and the reserve
# model's days came out 1.0 lower than the main model's (5.05 against 6.02).
# --------------------------------------------------------------------------
EVIDENCE_WINDOW_DAYS = 7      # band evidence carried by code this many days
RESERVE_HOLD = 0.3            # a reserve-model day stays this close to the last main-model day
UKRAINE_ONLY = {"RU", "UA", "BY", "KP"}   # an event about the war inside Ukraine only
UKRAINE_ONLY_MAX = 1          # of the day's events; the rest go to also_reported
# A band of 7 or more needs its own kind of condition named, not only more
# of the band below (4 Nov: a Polish border operation and Norwegian
# reinforcements were scored band 7).
BAND_CONDITION_WORDS = {
    # Version 3.71: a cyberattack with physical effect counts as a kinetic
    # incident (config/methodology.json, index_anchors 7).
    7: re.compile(r"article\s*4|artikel\s*4|kinetic|kinetisk|struck|impact|crash|explo|shot down on|downed on|"
                  r"fell on|landed on|on nato (soil|territory)|"
                  r"power outage|blackout|outage|knocked out|taken offline|physical (effect|damage)|"
                  r"str\u00f6mavbrott|driftstopp|slogs ut", re.I),
    8: re.compile(r"fatal|killed|dead|death|casualt|exchange of fire|fired on|d\u00f6d", re.I),
    9: re.compile(r"article\s*5|artikel\s*5|sustained|exchange", re.I),
    10: re.compile(r"\bwar\b|krig", re.I),
}


def is_ukraine_only(ev) -> bool:
    c = set(ev.get("countries") or [])
    return bool(c) and c <= UKRAINE_ONLY


def evidence_events(reports, days: int = EVIDENCE_WINDOW_DAYS) -> list:
    """[{id, date, title, score}] of the last `days` days' events that can
    hold a band up: credibility MIN_BAND_SCORE or more (before the
    operator), and about NATO/EU, not the war inside Ukraine only. Kept by
    code and offered to the model as standing conditions each day."""
    since = (date.today() - timedelta(days=days)).isoformat()
    out = []
    for d, r in reports:
        if d < since:
            continue
        for e in r.get("events", []):
            if e.get("id") and (_model_score(e) or 0) >= MIN_BAND_SCORE and not is_ukraine_only(e):
                out.append({"id": e["id"], "date": d, "title": e.get("title") or e.get("title_sv") or "",
                            "score": _model_score(e)})
    return out


def last_main_day(reports, days: int = EVIDENCE_WINDOW_DAYS):
    """(date, index, band, index_30d, band_30d) of the newest report in the
    last `days` days whose sweep ran on the main model, or None."""
    since = (date.today() - timedelta(days=days)).isoformat()
    for d, r in sorted(reports, key=lambda x: x[0], reverse=True):
        sweep = ((r.get("generated_by") or {}).get("sweep") or {})
        if d < since or sweep.get("reserve") or r.get("index_preliminary"):
            continue
        if r.get("threat_index") is not None and r.get("index_band"):
            return d, r["threat_index"], r["index_band"], r.get("threat_index_30d"), r.get("index_band_30d")
    return None


# Version 3.45 (20 Nov 2026): the band may not fall while the week's
# evidence for it still holds, and the index moves at most MAX_DAILY_MOVE a
# day within a band. In the 30 days to 20 Nov the band changed 7 times, every
# time a one- or two-day dip from 6 to 5 while band 6's conditions of the
# days before still held: the model judged the day's news alone.
MAX_DAILY_MOVE = 0.4


def band_floor(reports, days: int = EVIDENCE_WINDOW_DAYS):
    """(band, date) the last `days` days' reports hold today's band at: the
    highest band a report reached on its own evidence - an event of its own
    with credibility MIN_BAND_SCORE or more, about NATO/EU - or None. A report
    whose band was itself held up by this floor does not count, so the floor
    runs out `days` days after the last day that earned it."""
    since = (date.today() - timedelta(days=days)).isoformat()
    best = None
    for d, r in reports:
        if d < since or d >= date.today().isoformat() or r.get("index_floor") or not r.get("index_band"):
            continue
        events = r.get("events") or []
        cited = [events[n - 1] for n in (r.get("band_evidence") or []) if isinstance(n, int) and 1 <= n <= len(events)]
        pool = cited if r.get("band_evidence") else events
        if any((_model_score(e) or 0) >= MIN_BAND_SCORE and not is_ukraine_only(e) for e in pool):
            if best is None or r["index_band"] > best[0] or (r["index_band"] == best[0] and d > best[1]):
                best = (r["index_band"], d)
    return best


def hold_band_floor(result, reports) -> list:
    """Raises today's band to band_floor's, at the band's base value, and
    marks the report (index_floor). Returns the checks."""
    floor = band_floor(reports)
    band, idx = result.get("index_band"), result.get("threat_index")
    if not floor or not band or idx is None or band >= floor[0]:
        return []
    fb, since = floor
    result["index_band"], result["threat_index"] = fb, round(max(idx, float(fb)), 1)
    result["index_floor"] = {"band": fb, "from": since, "model_band": band, "model_index": idx}
    print(f"  ! Band {band} below the week's band {fb} (evidence {since}) - held at {result['threat_index']}")
    return [f"Band {band} höjt till {fb}: band {fb}:s villkor från {_sv_date(since)} gäller fortfarande "
            f"(de gäller i {EVIDENCE_WINDOW_DAYS} dagar). Modellen gav {_sv(idx)}."]


def limit_daily_move(result, reports) -> list:
    """Within the same band as the day before, each index moves at most
    MAX_DAILY_MOVE. A change of band is left as it is. Returns the checks."""
    prev = max(((d, r) for d, r in reports if d < date.today().isoformat() and r.get("threat_index") is not None),
               default=None, key=lambda x: x[0])
    if not prev:
        return []
    checks = []
    for idx_key, band_key, label in (("threat_index", "index_band", "Index"),
                                     ("threat_index_30d", "index_band_30d", "30-dagarsindex")):
        was, band, idx = prev[1].get(idx_key), result.get(band_key), result.get(idx_key)
        if was is None or idx is None or not band or band != prev[1].get(band_key):
            continue
        lim = round(min(max(idx, was - MAX_DAILY_MOVE), was + MAX_DAILY_MOVE), 1)
        if lim != round(idx, 1):
            result[idx_key] = lim
            checks.append(f"{label} {_sv(idx)} begränsat till {_sv(lim)}: högst {_sv(MAX_DAILY_MOVE)} per dag "
                          f"inom samma band (i går {_sv(was)}).")
    return checks


def _sv_date(d: str) -> str:
    months = ["jan", "feb", "mars", "april", "maj", "juni", "juli", "aug", "sep", "okt", "nov", "dec"]
    try:
        y, m, dd = d.split("-")
        return f"{int(dd)} {months[int(m) - 1]}"
    except (ValueError, IndexError):
        return d


def check_band_condition(result) -> list:
    """A band of 7 or more must name a condition of its own kind in
    band_conditions_met (BAND_CONDITION_WORDS); else it drops a band at a
    time until one is named, its placement capped. Returns the checks."""
    checks = []
    for idx_key, band_key in (("threat_index", "index_band"), ("threat_index_30d", "index_band_30d")):
        band, idx = result.get(band_key), result.get(idx_key)
        named = " ".join(str(c) for c in (result.get("band_conditions_met") or []) + (result.get("next_band_partial") or [])
                         if c) if band_key == "index_band" else " ".join(
            str(c) for c in (result.get("next_band_partial_30d") or []) + [result.get("threat_index_30d_justification") or ""])
        if not band or idx is None:
            continue
        start = band
        while band >= 7 and band in BAND_CONDITION_WORDS and not BAND_CONDITION_WORDS[band].search(named):
            band -= 1
        if band != start:
            result[band_key] = band
            result[idx_key] = round(min(idx, band + PLACEMENT_CAP), 1)
            label = "Index" if idx_key == "threat_index" else "30-dagarsindex"
            checks.append(f"{label}: band {start} sänkt till {band}: inget villkor av band {start}:s slag "
                          f"(t.ex. artikel 4 eller en kinetisk incident på Nato-mark) angavs.")
            print(f"  ! {band_key} {start} names no condition of its own kind - lowered to {band}")
    return checks


def hold_reserve_day(result, reports) -> list:
    """A reserve-model day may not move the band: both indices stay within
    RESERVE_HOLD of the last main-model day's, in its band, and the day is
    marked preliminary - the 12:00 and 16:00 runs score it again on the
    main model (rescore_today). Returns the checks."""
    main = last_main_day(reports)
    if not main:
        return []
    d, idx0, band0, idx30, band30 = main
    checks, before = [], {"threat_index": result.get("threat_index"), "index_band": result.get("index_band"),
                          "threat_index_30d": result.get("threat_index_30d"), "index_band_30d": result.get("index_band_30d")}
    for idx_key, band_key, ref, ref_band in (("threat_index", "index_band", idx0, band0),
                                             ("threat_index_30d", "index_band_30d", idx30, band30)):
        idx = result.get(idx_key)
        if idx is None or ref is None or not ref_band:
            continue
        lo, hi = max(ref - RESERVE_HOLD, ref_band - 0.5), min(ref + RESERVE_HOLD, ref_band + 0.5)
        held = round(min(max(idx, lo), hi), 1)
        if held != idx or result.get(band_key) != ref_band:
            result[idx_key], result[band_key] = held, ref_band
    if any(result.get(k) != v for k, v in before.items()):
        checks.append(f"Reservmodellen skrev svepet: index hålls nära senaste bedömning av huvudmodellen "
                      f"({_sv(idx0)}, band {band0}, {d}) och räknas om kl. 12 eller 21. Reservmodellen gav "
                      f"{_sv(before['threat_index'])} (band {before['index_band']}).")
        print(f"  ! Reserve-model day: index {before['threat_index']} held to {result['threat_index']} "
              f"(band {result['index_band']}, from {d}); preliminary")
    result["index_preliminary"] = {"held_from": d, "model_index": before["threat_index"],
                                   "model_band": before["index_band"]}
    return checks


def limit_ukraine_only(result) -> int:
    """At most UKRAINE_ONLY_MAX events about the war inside Ukraine only
    (the method: it does not move the index); the others go to
    also_reported, and band_evidence is renumbered. Returns how many moved."""
    events = result.get("events") or []
    ua = sorted((i for i, e in enumerate(events) if is_ukraine_only(e)),
                key=lambda i: -(_model_score(events[i]) or 0))
    drop = set(ua[UKRAINE_ONLY_MAX:])
    if not drop:
        return 0
    keep = [i for i in range(len(events)) if i not in drop]
    renum = {old + 1: new + 1 for new, old in enumerate(keep)}
    result["band_evidence"] = [renum[n] for n in result.get("band_evidence") or [] if isinstance(n, int) and n in renum]
    for i in sorted(drop):
        e = events[i]
        result.setdefault("also_reported", []).append({
            "title_sv": e.get("title_sv") or e.get("title") or "",
            "refs": [{k: a[k] for k in ("id", "outlet", "title", "url", "tier", "published") if k in a}
                     for a in e.get("articles") or [] if a.get("url")]})
    result["events"] = [events[i] for i in keep]
    print(f"  {len(drop)} event(s) about the war inside Ukraine only moved to also_reported")
    return len(drop)


EDGE_STREAK = 3


def warn_band_edge(history):
    """An index pinned to the top or bottom of its band day after day
    says nothing with its placement inside the band - the model is
    pushing against the limit. Flag it once that has lasted EDGE_STREAK
    days. Entries without a band (before bands were saved) end the run."""
    for key, band_key, label in (("value", "band", "General index"),
                                 ("value_30d", "band_30d", "30-day index")):
        side, streak = None, 0
        for h in reversed(history):
            v, b = h.get(key), h.get(band_key)
            if v is None or not b or abs(abs(v - b) - 0.5) > 0.01 or side not in (None, v > b):
                break
            side, streak = v > b, streak + 1
        if streak >= EDGE_STREAK:
            where = "top" if side else "bottom"
            print(f"  ! {label} at the {where} of band {history[-1][band_key]} for {streak} days running"
                  f" - its placement within the band carries no information; check the justification")


FORECAST_DAYS = 30
FORECAST_MIN_DAYS = 20   # general-index values needed in a window to judge it


def evaluate_forecasts(history):
    """Each 30-day forecast against the mean general index over the 30
    days that followed it, once that window has fully passed. None until
    one has. `bias` is forecast minus outcome: positive means the
    forecast ran high."""
    by_day = {date.fromisoformat(h["date"]): h for h in history if h.get("value") is not None}
    if not by_day:
        return None
    last = max(by_day)
    rows = []
    for day, h in sorted(by_day.items()):
        end = day + timedelta(days=FORECAST_DAYS)
        if h.get("value_30d") is None or end > last:
            continue
        window = [x["value"] for d, x in by_day.items() if day < d <= end]
        if len(window) < FORECAST_MIN_DAYS:
            continue
        actual = sum(window) / len(window)
        rows.append({"date": h["date"], "forecast": h["value_30d"], "actual_mean": round(actual, 2),
                     "error": round(h["value_30d"] - actual, 2)})
    if not rows:
        return None
    return {"evaluated": len(rows),
            "bias": round(sum(r["error"] for r in rows) / len(rows), 2),
            "mae": round(sum(abs(r["error"]) for r in rows) / len(rows), 2),
            "recent": rows[-10:]}


# --------------------------------------------------------------------------
# 2. Broad sweep: fresh event log + both threat indices for today
# --------------------------------------------------------------------------
# The sweep on the reserve (light) model, when the main model cannot take
# it: fewer articles and events, so a smaller model has less to mix up
# (review 1, #18). The main sweep gives a varying number of events: about
# SWEEP_EVENTS_TYPICAL on an ordinary day, up to SWEEP_EVENTS when the
# news warrants it; what does not make it goes in also_reported.
SWEEP_ARTICLES, SWEEP_EVENTS, SWEEP_EVENTS_TYPICAL = 450, 10, 6
RESERVE_SWEEP_ARTICLES, RESERVE_SWEEP_EVENTS = 200, 4
# Minutes to wait before the main model is tried again for the sweep (Version 3.57).
SWEEP_MAIN_WAITS = [int(x) for x in os.environ.get("SWEEP_MAIN_WAITS", "240,480").split(",") if x.strip()]
RESERVE_SWEEP_SMALLER = [(120, 3), (80, 2)]   # when the reserve model's answer is cut off
ALSO_REPORTED_MAX = 8
# Days of earlier reports whose events a standing condition may name.
STANDING_WINDOW_DAYS = 30


def known_event_ids(days: int = STANDING_WINDOW_DAYS, outcomes: dict = None) -> dict:
    """{event id: title} of the events in the reports of the `days` days
    before today, without those a self-check later found CONTRADICTED:
    what a band_standing_condition may name."""
    outcomes = load_outcomes() if outcomes is None else outcomes
    out = {}
    for d, r in load_recent_reports(days):
        for e in r.get("events", []):
            if e.get("id") and outcomes.get(e["id"]) != "CONTRADICTED":
                out[e["id"]] = e.get("title") or ""
    return out


def run_broad_sweep(state, hourly_entries, pool, contradicted=(), forecast_accuracy=None):
    tiers_desc = "\n".join(f"- {t['name']} ({t['range'][0]}-{t['range'][1]}): {', '.join(t['examples'])}" for t in state["methodology"]["tiers"])
    m = state["methodology"]
    # Earlier values stay out of the prompt (the model anchored on them);
    # yesterday's is kept here only for the jump warning below.
    history = [h for h in state["threat_index_history"] if h["date"] != date.today().isoformat()]
    prior = history[-1]["value"] if history else None
    contradicted_desc = "\n".join(f"- {c['title']}: {c['note']}" for c in contradicted) or "(none)"
    forecast_desc = ""
    if forecast_accuracy:
        forecast_desc = (f"\n   Track record of the 30-day forecast: over {forecast_accuracy['evaluated']} "
                         f"forecasts whose window has passed, the forecast was on average "
                         f"{forecast_accuracy['bias']:+.2f} from the general index that followed "
                         f"(mean absolute error {forecast_accuracy['mae']:.2f}). Correct for that bias.\n")
    accepted_notes = "\n".join(f"- {c}" for c in state["accepted_changes"]) or "(none yet)"
    hourly_summary = "\n".join(f"- [{e['classification']}] {e['thread_label']}: {e['summary']}" for e in hourly_entries) or "(no hourly entries logged)"
    operator_desc = operator_weight.prompt_block()
    recent = load_recent_reports()
    recent_desc = "\n".join(
        f"- {d} [{e.get('id')}]: {e.get('title')}" + "".join(f"\n    · {a.get('outlet')}: {a.get('title')}"
                                              for a in e.get("articles", []) if a.get("title"))
        for d, r in recent for e in r.get("events", [])) or "(none)"
    known_ids = known_event_ids()
    week = load_recent_reports(EVIDENCE_WINDOW_DAYS)
    evidence = evidence_events(week)
    evidence_desc = "\n".join(f"- {e['date']} [{e['id']}] (credibility {e['score']}): {e['title']}"
                              for e in evidence) or "(none)"
    recent_ids = {e.get("id") for _, r in recent for e in r.get("events", [])}
    older_desc = "\n".join(f"- [{i}] {t}" for i, t in sorted(known_ids.items()) if i not in recent_ids) or "(none)"
    threads_desc = "\n".join(f"- {t['id']}: {t['label']}" for t in state["watchlist"])
    named = m.get("named_sources", [])
    named_desc = "\n".join(f"- {n['name']} (site:{n['domain']}, tier {n['tier']}, {n['lang']}): {n['use']}"
                           for n in named) or "(none)"

    def build(n_articles, n_events):
        if n_events > SWEEP_EVENTS_TYPICAL:
            count_rule = (f"About {SWEEP_EVENTS_TYPICAL} on an ordinary day; give more, up to {n_events}, only "
                          f"when the day's news has that many separate, significant events - never pad.")
        else:
            count_rule = "Fewer is fine when the day has fewer significant events - never pad."
        return f"""Below is the last 24 hours of reporting gathered from news feeds,
Google News and GDELT, newest first, each with a ref ([A1], [A2] ...).
From it, assess Russia's hybrid activity, threats, and posture toward
NATO/EU/Ukraine. Base everything ONLY on these articles - you cannot
search, and your own knowledge may be outdated. Many items are
irrelevant, duplicates or low-quality outlets; weigh them by the tiers.

<articles>
{pool.prompt_block(n_articles)}
</articles>

Credibility tiers to use when scoring each item (1-10):
{tiers_desc}

Named sources - their newest items are in the list. Swedish-language
items: read them in Swedish, write the English fields in English as
usual, and name the outlet exactly as given here. Each keeps its listed
tier; a tier 4 source adds analysis and context but never confirms a
claim on its own:
{named_desc}

Additional accepted methodology refinements to apply:
{accepted_notes}

Today's hourly monitoring already logged these thread updates - factor
them in, don't just repeat them:
{hourly_summary}

The intelligence operator's own assessments of earlier articles
(+2 very credible ... -2 not credible; weight decays with age), for
context only. Do NOT adjust any score or either index for them: score
each event and both indices on the evidence alone. The operator's effect
on event scores and on the general index is applied separately in code,
from each event's "direction", with its own caps.
{operator_desc}

Yesterday's events that today's self-check found CONTRADICTED by later
reporting. They do not count toward any band, and a standing condition
that rested on them no longer holds:
{contradicted_desc}

The events of the last {REPEAT_WINDOW_DAYS} days' reports, with their ids and the articles they
cited. The readers have seen them: don't report the same thing again. A
story comes back only with a material new development since then, and
the event then says what is new. Cite articles not listed here; cite a
listed one again only where today's event cannot be understood without it.
{recent_desc}

Earlier events (ids, up to {STANDING_WINDOW_DAYS} days back) a standing condition may also
name; contradicted ones are left out:
{older_desc}

Band evidence of the last {EVIDENCE_WINDOW_DAYS} days, kept by code: earlier events about
NATO/EU scored {MIN_BAND_SCORE} or more. A condition one of them established (an
interception, an attributed sabotage, a force posture change) still holds
unless today's reporting shows it ended: list each that still holds in
"band_standing_conditions" with its event_id. Do not let the band fall only
because today's list happens to lack such an event:
{evidence_desc}

Produce:
1. Up to {n_events} of the most important events from the last 24h, each scored
   for credibility per the tiers above, with the corroborating outlets named.
   {count_rule}
   At most {UKRAINE_ONLY_MAX} event may be about the war inside Ukraine only (strikes
   between Russia and Ukraine with no NATO/EU party): it does not move the
   index, and the strike map shows it. Put the others in "also_reported".
   {SWEEP_EVENT_FIELDS}
   Watchlist threads (for "thread_id"):
{threads_desc}
{index_instructions(m)}{forecast_desc}
3. A one-sentence "top development" headline.
4. Up to 4 "deception watch" items - recurring Kremlin narrative/denial
   patterns observed in the last 24h (not scored, tracked separately).
5. Up to 3 "key signals" - short phrases for a sidebar.
6. "also_reported": up to {ALSO_REPORTED_MAX} other relevant stories from the list
   that did not make it into the events - each a short Swedish title and
   the refs of the articles that report it (e.g. ["A7"]), copied exactly.

Respond as strict JSON:
{{
  "events": [{SWEEP_EVENT_JSON}],
{INDEX_JSON_FIELDS}
  "top_development": "...",
  "deception_items": [{{"heading": "...", "body": "..."}}],
  "key_signals": ["..."],
  "also_reported": [{{"title_sv": "...", "refs": ["A1"]}}]
}}"""
    # The escalation/de-escalation/delta fields pushed this past 5000, the
    # 30-day forecast another 1500, the app fields (Swedish text, topics,
    # countries, article links) roughly 3000, and the per-article Swedish
    # summaries with known/unknown lists about 4000 more.
    # The main model first, with no fallback: if it cannot take the sweep,
    # the reserve model gets the smaller sweep instead of the full one.
    mark = common.calls_mark()
    reserve = common.lite_model()
    result = None
    try:
        # Up to ten events instead of six: about 1500 tokens each more.
        result = ask_model_json(build(SWEEP_ARTICLES, SWEEP_EVENTS), system=SYSTEM, max_tokens=30000,
                                model=common.MODEL, fallback=False)
    except common.NoModelAvailable as first:
        if not reserve or reserve == common.MODEL:
            raise
        err = str(first)
        # Version 3.57: at four in the morning the main model is often
        # overloaded (503) for a few minutes; the reduced sweep (at most four
        # events) took the morning report on six of eleven days. Wait and
        # try the main model again before settling for it.
        for wait in SWEEP_MAIN_WAITS:
            print(f"  ! Main model unavailable for the sweep ({err[:100]}); trying it again in {wait // 60} min")
            time.sleep(wait)
            try:
                result = ask_model_json(build(SWEEP_ARTICLES, SWEEP_EVENTS), system=SYSTEM, max_tokens=30000,
                                        model=common.MODEL, fallback=False)
                print("  Main model answered on a later try")
                break
            except common.NoModelAvailable as again:
                err = str(again)
        if result is None:
            print(f"  ! Main model unavailable for the sweep ({err[:160]}); reduced sweep on the reserve "
                  f"model {reserve}: {RESERVE_SWEEP_ARTICLES} articles, at most {RESERVE_SWEEP_EVENTS} events")
    if result is None:
        # The reserve model stops short of the main one's output length: a
        # cut-off answer is tried again smaller (fewer articles and events),
        # rather than losing the whole morning report.
        ladder = [(RESERVE_SWEEP_ARTICLES, RESERVE_SWEEP_EVENTS)] + RESERVE_SWEEP_SMALLER
        third = common.third_model()
        import model_providers
        # The reserve models in order: Gemini's light and third models, then
        # Mistral and GitHub Models (Version 3.37; GitHub Models refuses a
        # prompt this size and is passed over).
        candidates = [m for m in [reserve, third] if m and m != common.MODEL] + model_providers.configured()
        for i, (n_articles, n_events) in enumerate(ladder):
            try:
                while True:
                    try:
                        result = ask_model_json(build(n_articles, n_events), system=SYSTEM,
                                                max_tokens=22000, model=reserve, fallback=False)
                        break
                    except common.NoModelAvailable as e:
                        later = candidates[candidates.index(reserve) + 1:] if reserve in candidates else []
                        if not later:
                            raise
                        print(f"  ! {reserve} unavailable for the sweep ({str(e)[:120]}); the sweep runs on {later[0]}")
                        reserve = later[0]
                break
            except ValueError as e:
                if i == len(ladder) - 1:
                    raise
                nxt = ladder[i + 1]
                print(f"  ! Reserve sweep cut off ({str(e)[:80]}); again with {nxt[0]} articles, at most {nxt[1]} events")
        result["events"] = (result.get("events") or [])[:n_events]
        result["sweep_reduced"] = True
    result["events"] = (result.get("events") or [])[:SWEEP_EVENTS]
    by = common.generated_by(mark)
    result["sweep_generated_by"] = {"models": by["models"], "reserve": bool(result.get("sweep_reduced")),
                                    "articles": n_articles if result.get("sweep_reduced") else SWEEP_ARTICLES}

    enforce_bands(result)
    enrich_events(result.get("events", []), date.today().isoformat(), common.LAST_SEARCH_RESULTS,
                  {t["id"] for t in state["watchlist"]})
    drop_repeated_articles(result.get("events", []), recent)
    result["also_reported"] = verify_also_reported(result.get("also_reported"), date.today().isoformat(),
                                                   common.LAST_SEARCH_RESULTS, result.get("events", []))
    trace = operator_weight.apply_to_events(result.get("events", []))
    # Version 3.36: the week's band evidence counts as standing conditions
    # even when the model names none (the reserve model never does).
    if not result.get("band_standing_conditions") and evidence:
        result["band_standing_conditions"] = [{"condition": e["title"], "established": e["date"],
                                               "event_id": e["id"], "by": "code"} for e in evidence]
    apply_index_rules(result, result.get("events", []), set(known_ids))
    result["index_checks"] = result.get("index_checks", []) + check_band_condition(result)
    if result.get("sweep_reduced"):
        result["index_checks"] += hold_reserve_day(result, week)
    # Version 3.65: a reduced report raises an alarm in the app (the run's
    # warning line; the Worker pushes it to the admins).
    n_events = len(result.get("events") or [])
    if result.get("sweep_reduced") or n_events < REDUCED_EVENTS:
        why = "reservmodellen skrev svepet" if result.get("sweep_reduced") else f"bara {n_events} händelser"
        print(f"  ! Reducerad rapport: {why} ({', '.join(by['models']) or 'okänd modell'})")
    result["index_checks"] += hold_band_floor(result, week) + limit_daily_move(result, week)
    result["operator_influence"] = operator_weight.apply_to_index(result, trace)
    limit_ukraine_only(result)
    idx = result.get("threat_index")
    if prior is not None and idx is not None and abs(idx - prior) >= 1.5:
        print(f"  ! Threat index moved {prior} -> {idx} in one day - check the justification")
    if not result.get("deescalation_factors"):
        print("  ! No de-escalation factors identified - index may be drifting upward unchecked")
    return result


REDUCED_EVENTS = 4   # fewer events than this in the morning report: an alarm (Version 3.65)


def verified_refs(refs, report_date, search_results) -> list:
    """Refs ("A3") to the articles of the list the model was given, as
    {id, outlet, title, url, tier, published}, checked exactly as an
    event's articles are (app_data.enrich_events); an unknown ref is
    left out."""
    refs = [refs] if isinstance(refs, str) else (refs if isinstance(refs, list) else [])
    probe = {"title": "", "articles": [{"ref": str(r)} for r in refs if r]}
    if not probe["articles"]:
        return []
    enrich_events([probe], report_date, search_results or [])
    return [{k: a[k] for k in ("id", "outlet", "title", "url", "tier", "published") if k in a}
            for a in probe["articles"] if a.get("url")]


def verify_also_reported(items, report_date, search_results, events=()) -> list:
    """also_reported as [{title_sv, refs}], refs being verified articles
    ({id, outlet, title, url, tier, published}) checked against the
    article list exactly as an event's are (app_data.enrich_events). An
    item with no verified ref is left out, and so is an article already
    cited by one of today's events."""
    cited = {a.get("url") for e in events for a in e.get("articles", []) if a.get("url")}
    out, dropped = [], 0
    for x in (items or [])[:ALSO_REPORTED_MAX]:
        if not isinstance(x, dict) or not isinstance(x.get("title_sv"), str) or not x["title_sv"].strip():
            continue
        arts = [a for a in verified_refs(x.get("refs"), report_date, search_results) if a["url"] not in cited]
        if arts:
            out.append({"title_sv": x["title_sv"].strip(), "refs": arts})
        else:
            dropped += 1
    if dropped:
        print(f"  Left out {dropped} also_reported item(s) without a verified ref")
    return out


# --------------------------------------------------------------------------
# 3. Narrative stability slide data (from today's hourly log)
# --------------------------------------------------------------------------
def build_narrative_stability(state, hourly_entries):
    by_thread = {}
    for e in hourly_entries:
        by_thread.setdefault(e["thread_id"], []).append(e)

    rows = []
    for thread in state["watchlist"]:
        entries = by_thread.get(thread["id"], [])
        if any(e["classification"] == "CORRECTION" for e in entries):
            status, summary = "corrected", next(e["summary"] for e in entries if e["classification"] == "CORRECTION")
        elif any(e["classification"] == "NARRATIVE_SHIFT" for e in entries):
            status, summary = "shifted", next(e["summary"] for e in entries if e["classification"] == "NARRATIVE_SHIFT")
        elif any(e["classification"] == "NEW_DEVELOPMENT" for e in entries):
            status, summary = "new", next(e["summary"] for e in entries if e["classification"] == "NEW_DEVELOPMENT")
        else:
            status, summary = "stable", "No meaningful change across today's hourly checks."
        rows.append({"thread": thread["label"].split(":")[0], "summary": summary, "status": status})
    return rows


# --------------------------------------------------------------------------
# 4. Refresh the watchlist (keep it at configured size)
# --------------------------------------------------------------------------
def refresh_watchlist(state, sweep_result):
    size = state["methodology"]["watchlist_size"]
    prompt = f"""Current watchlist threads:
{json.dumps([t['label'] for t in state['watchlist']], indent=2)}

Today's top events:
{json.dumps(sweep_result.get('events', []), indent=2)}

Decide if any current thread is now stale/resolved and should be dropped,
and whether any new thread from today's events deserves to be added.
Keep the total at exactly {size} threads. For every thread, kept or new,
give 1-3 short Google News search queries (2-5 words each, the names and
terms an article on it would contain; quotes for exact phrases, OR
allowed) - they are how tomorrow's articles on it are found.
Respond as strict JSON:
{{"watchlist": [{{"id": "short-kebab-id", "label": "...", "queries": ["..."]}}]}}"""
    try:
        # Six ids plus labels describing today's events does not fit in 800.
        result = ask_model_json(prompt, system=SYSTEM, max_tokens=2000)
        new_list = result.get("watchlist", [])
        if len(new_list) == size:
            existing_by_id = {t["id"]: t for t in state["watchlist"]}
            state["watchlist"] = [
                dict(existing_by_id.get(t["id"], {"id": t["id"], "label": t["label"], "last_snapshot": "New thread, no prior snapshot.", "last_checked": None}),
                     queries=[q for q in t.get("queries") or [] if isinstance(q, str)][:3])
                for t in new_list
            ]
    except Exception as e:
        print(f"  ! watchlist refresh failed, keeping existing list ({e})")


# --------------------------------------------------------------------------
# 5. Proposal generation (only if none pending)
# --------------------------------------------------------------------------
def generate_proposal(state, forecast_accuracy=None):
    if state.get("pending_proposal"):
        return state["pending_proposal"], True  # still pending from before

    prompt = f"""Review this monitoring system's recent track record:

Self-evaluation log (last 10 entries): {json.dumps(state['self_eval_log'][-10:], indent=2)}
30-day forecast vs. the general index that followed: {json.dumps(forecast_accuracy, indent=2) if forecast_accuracy else "(no forecast window has passed yet)"}
Outlet transparency scores: {json.dumps(state['outlet_scores'], indent=2)}
Author scores: {json.dumps(state['author_scores'], indent=2)}
Current methodology notes already accepted: {json.dumps(state['accepted_changes'], indent=2)}

Propose exactly ONE specific, scoped improvement to how sources are
weighted or verified, to make the system more reliable and credible.
It must be simple enough to accept or deny in one sentence. Do not
propose vague things like "be more careful" - propose a concrete rule.

Respond as strict JSON:
{{"title": "...", "rationale": "...", "change_detail": "..."}}"""
    proposal = ask_model_json(prompt, system=SYSTEM, max_tokens=1500)
    proposal["date_proposed"] = date.today().isoformat()
    proposal["status"] = "pending"
    state["pending_proposal"] = proposal
    return proposal, False


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------
def load_outcomes() -> dict:
    """event id -> self-check outcome, from every saved report."""
    outcomes = {}
    for f in sorted(OUTPUT_DIR.glob("*_report_data.json")):
        try:
            for r in json.load(open(f, encoding="utf-8")).get("self_check_results", []):
                outcomes[r["event_id"]] = r["outcome"]
        except (OSError, ValueError, KeyError):
            continue
    return outcomes


# Days of earlier reports whose events and articles today's report should
# not repeat.
REPEAT_WINDOW_DAYS = 3


def load_recent_reports(days: int = REPEAT_WINDOW_DAYS) -> list:
    """[(date, report_data)] for the `days` days before today that have a report."""
    out = []
    for n in range(days, 0, -1):
        d = (date.today() - timedelta(days=n)).isoformat()
        path = OUTPUT_DIR / f"{d}_report_data.json"
        if path.exists():
            with open(path, "r", encoding="utf-8") as f:
                out.append((d, json.load(f)))
    return out


def drop_repeated_articles(events: list, recent: list):
    """Takes out of today's events the articles an earlier report in
    `recent` already cited, unless that would leave an event with none.
    They stay in the reports that cited them first."""
    # With the #fragment: each update of a live blog post is its own article.
    def key(url):
        return _norm_url(url) + ("#" + url.split("#", 1)[1] if "#" in url else "")
    cited = {key(a["url"]) for _, r in recent for e in r.get("events", [])
             for a in e.get("articles", []) if a.get("url")}
    dropped = sentences = 0
    for ev in events:
        fresh = [a for a in ev.get("articles", []) if not (a.get("url") and key(a["url"]) in cited)]
        if fresh and len(fresh) < len(ev.get("articles", [])):
            dropped += len(ev["articles"]) - len(fresh)
            ev["articles"] = fresh
            sentences += prune_known(ev)
    if dropped:
        print(f"  Left out {dropped} article(s) already cited in the last {REPEAT_WINDOW_DAYS} days' reports")
    if sentences:
        print(f"  Left out {sentences} known_sv sentence(s) whose refs were all among them")


def prune_known(ev: dict) -> int:
    """known_sv {text, refs} after articles were taken out of the event:
    refs to articles no longer on it are dropped, and a sentence left
    with no ref is dropped. Plain strings (reports from before refs) are
    kept. Returns how many sentences were dropped."""
    if not isinstance(ev.get("known_sv"), list):
        return 0
    ids = {a.get("id") for a in ev.get("articles", [])}
    out = []
    for x in ev["known_sv"]:
        if isinstance(x, dict):
            refs = [r for r in x.get("refs") or [] if isinstance(r, str) and r in ids]
            if not refs:
                continue
            x = {**x, "refs": refs}
        out.append(x)
    n = len(ev["known_sv"]) - len(out)
    ev["known_sv"] = out
    return n


RECALIBRATION_PATH = common.DATA_DIR / "recalibration.json"


def history_with_originals(history: list, path: Path = None) -> list:
    """The index history for the report, each entry a copy; where
    recalibration.json changed a value that the history still holds, the
    entry gets original_value, the value the report of that day had, so
    the app can mark it "omräknat"."""
    path = path or RECALIBRATION_PATH
    recal = {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            recal = {r["date"]: r for r in json.load(f) if isinstance(r, dict) and r.get("date")}
    except (OSError, ValueError, TypeError):
        pass
    out = []
    for h in history:
        h = dict(h)
        r = recal.get(h.get("date"))
        orig = r.get("original_value") if r else None
        if (r and isinstance(orig, (int, float)) and h.get("value") == r.get("value")
                and orig != h.get("value")):
            h["original_value"] = orig
            h["recalibrated"] = True
        out.append(h)
    return out


def load_yesterday_report():
    path = OUTPUT_DIR / f"{(date.today() - timedelta(days=1)).isoformat()}_report_data.json"
    if path.exists():
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    return None


def top_authors_summary(state):
    if not state["author_scores"]:
        return "Building history - check back after a few days of monitoring."
    ranked = sorted(
        state["author_scores"].items(),
        key=lambda kv: kv[1]["corrections"] - kv[1]["contradictions"] + kv[1]["confirmed_calls"],
        reverse=True,
    )[:3]
    parts = []
    for name, rec in ranked:
        parts.append(f"{name}: {rec['corrections']} self-corrections, {rec['contradictions']} uncorrected contradictions")
    return " | ".join(parts)


def run_daily_report():
    state = load_state()
    today = date.today()
    print(f"[{datetime.now().isoformat(timespec='minutes')}] Daily report starting for {today.isoformat()}")
    calls_mark = common.calls_mark()

    # Pick up any "accept"/"deny" reply to yesterday's email before we
    # decide whether to generate a fresh proposal below.
    check_replies(state)
    # The operator's swipes from the web app, before they weigh in below.
    pull_assessments()

    # What the model reads: it cannot search (news_sources.py).
    app = news_sources.app_sources()
    feed_articles, _ = feed_prefilter.fetch_all(news_sources.all_feeds(app))
    pool = news_sources.for_daily(state, feed_articles, [s for s in app if s.get("kind") == "article"])
    print(f"  Articles gathered: {len(pool.items)} ({len(feed_articles)} feed items before filtering)")

    yesterday_report = load_yesterday_report()
    self_check = run_self_check(state, yesterday_report, pool)
    publish_corrections(self_check.get("results", []), today)

    hourly_entries = load_hourly_log(today) + load_hourly_log(today - timedelta(days=1))
    # Yesterday's events the self-check found contradicted, so today's
    # band cannot rest on them.
    by_id = {e.get("id"): e for e in (yesterday_report or {}).get("events", [])}
    contradicted = [{"title": by_id[r["event_id"]]["title"], "note": r["note"]}
                    for r in self_check.get("results", [])
                    if r["outcome"] == "CONTRADICTED" and r["event_id"] in by_id]
    forecast_accuracy = evaluate_forecasts(state["threat_index_history"])
    sweep = run_broad_sweep(state, hourly_entries, pool, contradicted, forecast_accuracy)
    narrative_rows = build_narrative_stability(state, hourly_entries)
    refresh_watchlist(state, sweep)

    earlier = [h for h in state["threat_index_history"] if h["date"] != today.isoformat()]
    prior_value = earlier[-1]["value"] if earlier else sweep["threat_index"]
    trend_label = "Trending up" if sweep["threat_index"] > prior_value else ("Trending down" if sweep["threat_index"] < prior_value else "Stable")
    # A second run on the same day (a manual rerun) replaces that day's
    # entry instead of adding a duplicate date to the trend chart.
    state["threat_index_history"] = [h for h in state["threat_index_history"] if h["date"] != today.isoformat()]
    state["threat_index_history"].append({"date": today.isoformat(), "value": sweep["threat_index"],
                                          "value_30d": sweep.get("threat_index_30d"),
                                          "band": sweep.get("index_band"),
                                          "band_30d": sweep.get("index_band_30d"),
                                          "preliminary": bool(sweep.get("index_preliminary"))})
    state["threat_index_history"] = state["threat_index_history"][-180:]
    warn_band_edge(state["threat_index_history"])

    proposal, was_already_pending = generate_proposal(state, forecast_accuracy)

    report_data = {
        "date": today.isoformat(),
        "threat_index": sweep["threat_index"],
        "trend_label": trend_label,
        "threat_reading": sweep.get("threat_index_justification", ""),
        "index_band": sweep.get("index_band"),
        "index_checks": sweep.get("index_checks", []),
        # Version 3.36: what the band rests on, kept for review.
        "band_evidence": sweep.get("band_evidence", []),
        "band_conditions_met": sweep.get("band_conditions_met", []),
        "next_band_partial": sweep.get("next_band_partial", []),
        "band_standing_conditions": sweep.get("band_standing_conditions", []),
        "index_preliminary": sweep.get("index_preliminary"),
        "index_floor": sweep.get("index_floor"),
        "threat_index_30d": sweep.get("threat_index_30d"),
        "index_band_30d": sweep.get("index_band_30d"),
        "forecast_accuracy": forecast_accuracy,
        "threat_reading_30d": sweep.get("threat_index_30d_justification", ""),
        "forecast_drivers": sweep.get("forecast_drivers", []),
        "self_check_summary": self_check["summary"],
        "self_check_results": self_check.get("results", []),
        # Counted in code from the results (#10).
        "self_check_counts": self_check.get("log_entry"),
        "top_development": sweep.get("top_development", ""),
        "events": sweep.get("events", []),
        "also_reported": sweep.get("also_reported", []),
        "threat_index_history": history_with_originals(state["threat_index_history"]),
        "key_signals": sweep.get("key_signals", []),
        "narrative_stability": narrative_rows,
        "tiers": [{"name": t["name"], "range": f"{t['range'][0]}-{t['range'][1]}", "examples": ", ".join(t["examples"])} for t in state["methodology"]["tiers"]],
        "top_authors_summary": top_authors_summary(state),
        "deception_items": sweep.get("deception_items", []),
        "operator_influence": sweep.get("operator_influence"),
        "operator_track_record": operator_weight.track_record(
            {**load_outcomes(), **{r["event_id"]: r["outcome"] for r in self_check.get("results", [])}}),
        "proposal": proposal,
        "prior_proposal_still_pending": was_already_pending,
        "generated_by": dict(common.generated_by(calls_mark), sweep=sweep.get("sweep_generated_by")),
    }

    add_favicons(report_data)
    OUTPUT_DIR.mkdir(exist_ok=True)
    with open(OUTPUT_DIR / f"{today.isoformat()}_report_data.json", "w", encoding="utf-8") as f:
        json.dump(report_data, f, indent=2, ensure_ascii=False)

    pptx_path = OUTPUT_DIR / f"{today.isoformat()}_hybrid_threat_monitor.pptx"
    build_deck(report_data, str(pptx_path))
    print(f"Report built: {pptx_path}")

    executive = build_executive_safe(report_data)
    if executive:
        report_data["executive_sv"] = executive
        report_data["generated_by"] = dict(common.generated_by(calls_mark), sweep=sweep.get("sweep_generated_by"))
        with open(OUTPUT_DIR / f"{today.isoformat()}_report_data.json", "w", encoding="utf-8") as f:
            json.dump(report_data, f, indent=2, ensure_ascii=False)
    send_daily_email(report_data, str(pptx_path), executive)
    push_report(report_data)
    backup_app()
    # Save the state now: what follows (courses, forces, strikes) must never
    # cost the report if the run is stopped (17-18 Nov 2026).
    checkpoint("daily report saved")
    # Version 3.48: the incident log from the same articles (one light call).
    import incidents
    incidents.run_safe(report_data, pool)
    # Version 3.75: the events' structured metadata and statements, kept in
    # data/event_meta.json - before the actors, whose upload carries the statements.
    import event_meta
    event_meta.run_safe()
    # Version 3.66: the actors the new incidents and events name (light model, at most 4 calls).
    import entities
    entities.run_safe()
    import acled          # Version 3.49: ACLED, when the account gives event rows
    acled.run_safe()
    # Russia's courses of action, from the finished report (one call; a
    # failure there stops nothing here).
    import courses
    courses.run_safe(report_data, hourly_entries)
    # The forces map: the night's attacks on bases and changes to the
    # forces there (one call, same terms).
    import forces
    forces.run_safe(report_data, pool)
    # Russia's air attacks on Ukraine, from the Kaggle dataset (no call).
    import strikes
    strikes.run_safe()

    archive_and_clear_log(today - timedelta(days=1))
    save_state(state)
    print("Daily report done.\n")


def checkpoint(message: str):
    """Commit and push the state repo mid-run, through schedule/run_job.py
    (only in a scheduled run: RUN_JOB_CHECKPOINT is set there)."""
    if not os.environ.get("RUN_JOB_CHECKPOINT"):
        return
    import subprocess
    root = Path(__file__).resolve().parent.parent
    r = subprocess.run([sys.executable, str(root / "schedule" / "run_job.py"), "--checkpoint", message],
                       capture_output=True, text=True, timeout=300)
    print(f"  State saved mid-run ({message})" if r.returncode == 0 else f"  ! Mid-run save failed: {(r.stderr or r.stdout)[-200:]}")


def rescore_today() -> bool:
    """Version 3.36, for the 12:00 and 16:00 runs: today's index, held as
    preliminary because the reserve model wrote the morning sweep, scored
    again on the main model - one call, today's events as they stand, the
    same rules. Does nothing when the index is not preliminary or the main
    model is still unavailable. Returns whether it changed the report."""
    today = date.today().isoformat()
    path = OUTPUT_DIR / f"{today}_report_data.json"
    if not path.exists():
        return False
    report = json.loads(path.read_text(encoding="utf-8"))
    if not report.get("index_preliminary"):
        return False
    state = load_state()
    m = state["methodology"]
    events = report.get("events", [])
    evidence = evidence_events(load_recent_reports(EVIDENCE_WINDOW_DAYS))
    events_desc = "\n".join(
        f"{i}. [{e.get('id')}] credibility {_model_score(e)} | {', '.join(e.get('countries') or [])} | "
        f"{e.get('title') or e.get('title_sv')}: {e.get('detail') or e.get('summary_sv') or ''}"
        for i, e in enumerate(events, start=1)) or "(none)"
    evidence_desc = "\n".join(f"- {e['date']} [{e['id']}] (credibility {e['score']}): {e['title']}"
                              for e in evidence) or "(none)"
    prompt = f"""Today's events, already scored for credibility, numbered for "band_evidence":
{events_desc}

Band evidence of the last {EVIDENCE_WINDOW_DAYS} days, kept by code (still holding unless
today's reporting shows it ended; name each that holds in "band_standing_conditions"):
{evidence_desc}

{index_instructions(m)}
Respond as strict JSON with exactly these fields:
{{
{INDEX_JSON_FIELDS.rstrip(',')}
}}"""
    try:
        result = ask_model_json(prompt, system=SYSTEM, max_tokens=6000, model=common.MODEL, fallback=False)
    except common.NoModelAvailable as e:
        print(f"  Index still preliminary: the main model is unavailable ({str(e)[:120]})")
        return False
    if not result.get("band_standing_conditions") and evidence:
        result["band_standing_conditions"] = [{"condition": e["title"], "established": e["date"],
                                               "event_id": e["id"], "by": "code"} for e in evidence]
    enforce_bands(result)
    apply_index_rules(result, events, set(known_event_ids()))
    week = load_recent_reports(EVIDENCE_WINDOW_DAYS)
    checks = result.get("index_checks", []) + check_band_condition(result)
    checks += hold_band_floor(result, week) + limit_daily_move(result, week)
    delta = ((report.get("operator_influence") or {}).get("index_delta")) or 0
    if delta and result.get("index_band") and result.get("threat_index") is not None:
        b = result["index_band"]
        result["threat_index"] = round(min(max(result["threat_index"] + delta, b - 0.5), b + 0.5), 1)
    was = report.get("threat_index")
    report.update({
        "threat_index": result.get("threat_index"), "index_band": result.get("index_band"),
        "threat_index_30d": result.get("threat_index_30d"), "index_band_30d": result.get("index_band_30d"),
        "threat_reading": result.get("threat_index_justification", report.get("threat_reading", "")),
        "threat_reading_30d": result.get("threat_index_30d_justification", report.get("threat_reading_30d", "")),
        "forecast_drivers": result.get("forecast_drivers") or report.get("forecast_drivers", []),
        "band_evidence": result.get("band_evidence", []), "band_conditions_met": result.get("band_conditions_met", []),
        "next_band_partial": result.get("next_band_partial", []),
        "band_standing_conditions": result.get("band_standing_conditions", []),
        "index_checks": [f"Omräknat {datetime.now():%H:%M} med huvudmodellen: morgonens index var preliminärt "
                         f"({_sv(was)}, hållet nära senaste huvudmodellsdag)."] + checks,
        "index_preliminary": None,
        "index_floor": result.get("index_floor"),
    })
    report.setdefault("generated_by", {})["index_rescored"] = {"at": datetime.now().isoformat(timespec="minutes"),
                                                               "model": common.MODEL}
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    hist = state.get("threat_index_history", [])
    for h in hist:
        if h.get("date") == today:
            h.update({"value": report["threat_index"], "value_30d": report.get("threat_index_30d"),
                      "band": report.get("index_band"), "band_30d": report.get("index_band_30d"), "preliminary": False})
    save_state(state)
    print(f"  Index rescored on the main model: {was} -> {report['threat_index']} (band {report['index_band']})")
    from app_sync import push_report
    push_report(report)
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--resolve", choices=["accept", "deny"], help="Resolve the pending methodology proposal instead of running the report.")
    parser.add_argument("--rescore", action="store_true", help="Score today's preliminary index again on the main model.")
    args = parser.parse_args()

    if args.resolve:
        resolve_proposal(load_state(), args.resolve)
    elif args.rescore:
        rescore_today()
    else:
        run_daily_report()
