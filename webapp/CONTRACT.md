# Hotmonitor web app - data and API contract

The Mac pipeline (`src/`), the Worker (`webapp/src/`) and the web app
(`webapp/public/`) all build against this file. Change it first, then the code.

## Hosting

One Cloudflare Worker serves the static app (`public/`, Workers Static
Assets) and the API (`/api/*`, handled by the Worker first). Data lives in
Cloudflare D1. Cloudflare Access sits in front of the whole hostname; the
Worker also verifies the Access JWT itself and fails closed without it.

## Report JSON (uploaded by the Mac, one per day)

The existing `reports/<date>_report_data.json`, plus:

```jsonc
{
  "date": "2026-09-30",
  "executive_sv": { "index_line": "...", "top": "...",
                    "sections": [{ "heading": "...", "items": [{ "label": "...", "text": "..." }] }] },
  "events": [{
    "id": "2026-09-30-e1",            // <date>-e<1-based index>
    "title": "...", "detail": "...", "sources": "...",
    "score": 9.3,                      // final score, operator adjustment applied (one decimal)
    "model_score": 9,                  // the model's own score before it
    "title_sv": "...", "summary_sv": "...",
    "topics": ["Sabotage"],            // from TOPICS below
    "countries": ["EE"],               // ISO 3166-1 alpha-2
    "direction": "escalating",         // escalating | de-escalating | neutral: which way
                                       // the event pushes the general index
    "articles": [{ "id": "a1b2c3d4e5f60718", "outlet": "Reuters",
                   "title": "..." , "url": "https://..." , "tier": 1 }],  // url/title may be null
    "operator": { "delta": 0.0, "divergent": false,
                  "trace": [{ "assessment_id": "...", "article_id": "...", "outlet": "...",
                              "value": 1, "date": "2026-09-29", "weight": 0.8, "effect": 0.4 }] }
  }],
  "operator_influence": { "index_delta": 0.0,   // applied to threat_index, after the band limit
                          "computed_delta": 0.0, // before the band limit
                          "note_sv": "...",
                          "trace": [/* same shape as events[].operator.trace */] }
}
```

Reports from before this contract (19-30 Sep) are backfilled with
`id`, `title_sv`, `summary_sv`, `topics`, `countries` and `articles`
(outlet names from `sources`, `url: null`). `operator` may be absent:
treat as no influence.

TOPICS (fixed, Swedish, used as ids and labels):
`Drönare`, `Sabotage`, `IT-hot`, `Skuggflotta`, `Sanktioner`,
`Diplomati`, `Arktis`, `Desinformation`, `Kinetiskt`.

Map countries: NO SE FI DK EE LV LT PL DE BY UA RU SK RO MD (others may
appear in data; the map only draws these).

Article id: first 16 hex chars of sha1(url) when there is a url, else of
sha1("<date>|<event index>|<outlet>").

## Operator assessments

Append-only. A change is a new row with `supersedes` = the row it
replaces. The latest row in a chain is the current verdict.

| value | meaning (Swedish label in the app) |
|---|---|
| +2 | Mycket trovärdig |
| +1 | Trovärdig |
| -1 | Tveksam |
| -2 | Inte trovärdig |
| 0  | Återkallad (withdrawn) |

A skipped card stores nothing.

Row: `{ id, ts, operator, article_id, report_date, event_id, outlet, value, supersedes, client_id }`
- `id`: server-generated uuid. `ts`: server time, ISO 8601 UTC.
- `operator`: the email from the verified Access JWT - never from the client.
- `client_id`: uuid made on the phone, for idempotent retries of an offline queue.

## API

All responses JSON. Errors: `{ "error": "..." }` with 4xx/5xx.

| Method | Path | Who | Returns |
|---|---|---|---|
| GET | `/api/me` | any user | `{ email, role }`, role `admin` or `reader` |
| GET | `/api/reports` | any user | `[{ date, threat_index, threat_index_30d, top_sv }]`, newest first |
| GET | `/api/reports/:date` | any user | the full report JSON |
| GET | `/api/assessments` | any user | all rows, oldest first |
| POST | `/api/assessments` | admin | body `{ article_id, report_date, event_id, outlet, value, supersedes, client_id }` -> the stored row (same row again for a repeated `client_id`) |
| PUT | `/api/ingest/reports/:date` | machine | body = report JSON -> `{ ok: true }` (replaces that date) |
| GET | `/api/export/assessments?since=<ts>` | machine | rows with `ts > since`, oldest first |

Roles: `ADMINS` and `READERS` (comma-separated emails, Worker vars).
Machine = an Access service token whose JWT `common_name` equals
`MACHINE_CLIENT_ID`. The Mac sends `CF-Access-Client-Id` and
`CF-Access-Client-Secret` headers; Access turns them into the JWT.

## Operator weighting (applied on the Mac, in `src/operator_weight.py`)

High, never decisive. Caps are enforced in code, not left to the model.
- Per article: current verdicts, each decayed with a 30-day half-life.
- Per outlet: the operator's decayed mean verdict, blended into the
  outlet's credibility at most 35 %.
- Per event: score moves at most +/-1 (on 1-10) from the model's score;
  the operator can never alone make a claim confirmed.
- Index: at most +/-0.3, and never across the anchor band.
- When operator and model clearly disagree, `divergent: true`: the report
  shows "Operatören avviker" instead of overriding.
Every effect is listed in a `trace` so the app can show why.

---

# Version 2 (1 Oct 2026)

## Access model: A - the app decides who gets in

Cloudflare Access only proves the visitor owns an email address
(one-time PIN, policy "Hotmonitor verified email": include everyone,
login method OTP only). The Worker decides who is let in, from the D1
`users` table. Unknown or removed emails get 403 and are logged. The
Mac's service token policy is unchanged.

`OWNER` (Worker secret, the owner's address) is always an active
admin, whatever the table says - the break-glass key so nobody can lock
the owner out. `ADMINS`/`READERS` (optional Worker secrets) only seed the table on first use.

## New D1 tables

- `users(email PK, role 'admin'|'reader', active 0/1, created_at, created_by, last_seen)`
- `audit_log(id, ts, actor, action, target, detail)` - append-only (triggers), every user change
- `security_log(id, ts, email, ip_country, path, method, reason, detail)` - reasons:
  `not_allowed` (verified email not in users / inactive), `invalid_jwt`,
  `forbidden` (role may not do this), `bad_request` (validation failed),
  `rate_limited`, `bad_origin`. Kept 90 days.
- `reads(email, item_id, ts, PK(email,item_id))` - item_id is an event id
  (`2026-09-30-e1`) or an update id.
- `updates(id PK, ts, thread_id, thread_label, classification, title_sv, summary_sv, outlets TEXT json, report_date)`
  - the live feed from the Mac's hourly monitor.

## New and changed API

| Method | Path | Who | |
|---|---|---|---|
| GET | `/api/me` | user | `{ email, role, is_owner }` |
| GET | `/api/updates?since=<ts>` | user | live feed rows, newest first (default last 7 days) |
| GET | `/api/reads` | user | `{ item_ids: [...], last_visit }` for me |
| POST | `/api/reads` | user | `{ item_ids: [...] }` or `{ all_before: <ts> }` -> marks read |
| GET | `/api/admin/users` | admin | users with last_seen and assessment counts |
| POST | `/api/admin/users` | admin | `{ email, role }` add (or reactivate) |
| PATCH | `/api/admin/users/:email` | admin | `{ role }` or `{ active: false }` |
| DELETE | `/api/admin/users/:email` | admin | deactivate (kept for history) |
| GET | `/api/admin/security?days=7` | admin | `{ counts: {reason: n} for 24h and 7d, rows: [...] }` newest first, max 200 |
| GET | `/api/admin/audit` | admin | audit rows newest first |
| GET | `/api/admin/status` | admin | `{ last_report_date, last_report_uploaded_at, last_update_at, last_machine_pull_at, counts: {reports, events, assessments, users}, service_token_expires }` |
| PUT | `/api/ingest/updates` | machine | `[update rows]`, upsert by id |

Rules: the last active admin cannot be demoted or removed; OWNER can't
be demoted or removed. Every mutating request must carry
`Origin` equal to the app's own origin (else `bad_origin`). Per-email
rate limit ~120 requests/min, per IP address without a login (guests)
~600/min since 4 Nov 2026 (else 429 `rate_limited`).

## Richer report JSON (from 2 Oct reports; older ones lack these - render only if present)

Per event: `known_sv` [strings], `unknown_sv` [strings], `thread_id`
(one of the watchlist thread ids, or null).
Since 5 Nov 2026 (src/app_data.py), per event:
- `known_sv`: `[{text, refs: [article id]}]`, each sentence tied to the
  event's own verified articles; reports from before keep plain strings.
  Readers must accept both.
- `unverified`: `true` when no verified news source backs the event (all
  reports 19-30 Sep, and new events whose cited articles were dropped or
  are only video/social posts). Absent otherwise. Shown as "Obekräftad –
  ingen hämtad källa"; the event is kept, not removed.
- `independent_sources`: integer, the number of independent outlets among
  the verified articles (0 for legacy reports).
- `score_capped_reason`: string, set when the credibility score was capped
  (e.g. one source only); shown next to the score.
- `correction { date, note_sv, refs }` and per report `also_reported
  [{title_sv, refs}]`: see Version 3.39 below.
Per article: `summary_sv` (2-3 sentences, what this article says),
`published` (YYYY-MM-DD or null), `relation` one of
`bekräftar` | `motsäger` | `tillför` | null.

## App behaviour (frontend)

- New/unread: an event or update not in my reads is "Ny"; an event whose
  thread got an update after I read it is "Uppdaterad". Opening marks read.
  Tab badges show unread counts. "Nytt sedan senast" box on Idag.
- Filter bar: facets = TOPICS + countries, counted over events in the
  chosen period, top 10 by count, shown with counts. Multi-select = AND.
  On Idag, Arkiv, Ämnen and Bedöm; state in the hash (`f=Drönare,RO`).
- Every title, outlet, topic, country and date is a link. Outlet ->
  `#/kalla/<outlet>` (tier, appearances, my verdicts, latest articles).
- External links always go through an in-app warning sheet first
  ("Du lämnar Hotmonitor och öppnar <domän>…" [Stanna kvar] [Öppna originalet]).
- Tap always reads; swipe only in Bedöm (event page source rows become tap targets).
- `#/admin` (admins): Användare, Säkerhet, Systemstatus, Ändringslogg.

---

# Version 3 (1 Oct 2026)

## Report JSON additions (from the Mac)

- `self_check_results`: `[{ event_id, outcome: "CONFIRMED"|"CONTRADICTED"|"UNRESOLVED", note }]`
  - yesterday's events re-checked today (event ids of the PREVIOUS report).
- `operator_track_record`: `{ "<email>": { evaluated, agreed, rate } }` - an
  operator's current verdicts on articles whose event later got a
  CONFIRMED/CONTRADICTED outcome; agreed = (+ and CONFIRMED) or (- and
  CONTRADICTED). rate = agreed/evaluated (null if evaluated = 0). Shown,
  not (yet) used as weight.
- Outlet names are canonical (aliases merged: "Associated Press" -> "AP",
  "The Guardian" -> "Guardian", ...), so the app can group by outlet.

## Missing-report alarm (Worker cron)

Worker `scheduled` handler, cron `*/30 3-9 * * *` (UTC). When Europe/Stockholm
local time is past 07:00 and no report for today's Stockholm date exists,
set `meta.alarm_missing_report = <date>` (once per date), write an
audit row `alarm` and send a push (below) to admins. Cleared when that
date's report is ingested. `/api/admin/status` gains `alarm: { missing_report: <date>|null }`,
and `/api/me` gains `alarm` (same object) so the app can show a red banner
to everyone: "Dagens rapport har inte kommit än".

## Web Push

VAPID keys: public key in var `VAPID_PUBLIC_KEY`, private key as Worker
secret `VAPID_PRIVATE_KEY` (JWK or base64url raw), subject `mailto:<OWNER>`.
- D1 `push_subscriptions(endpoint PK, email, p256dh, auth, created_at, prefs TEXT json)`.
- `GET /api/push/key` -> `{ publicKey }`; `POST /api/push/subscribe` body = PushSubscription JSON
  (+ optional `prefs`); `POST /api/push/unsubscribe` `{ endpoint }`.
- Sent (aes128gcm, RFC 8291/8292, WebCrypto only) on ingest of a report when
  (a) threat_index moved >= 0.5 from the previous report, or (b) any event
  score >= 9 that is new; and for the missing-report alarm (admins only).
  Payload `{ title, body, url }` in Swedish, e.g. "Hotindex 7,1 (+0,6)".
  Expired subscriptions (404/410) are deleted.
- Endpoint host must be a known push service (web.push.apple.com,
  fcm.googleapis.com, updates.push.services.mozilla.com, *.notify.windows.com).

## Home screen

- `POST /api/me/device` `{ standalone: bool, platform: "ios"|"android"|"desktop" }`
  - stored on the user (`users.installed_at` when standalone first seen, `users.platform`).
  Admin users list shows "Hemskärm: ja/nej".
- App: a "Lägg till på hemskärmen" button/card on Idag until the app runs
  standalone (`navigator.standalone` or `display-mode: standalone`). iOS has
  no install prompt: the button opens a sheet with the three Safari steps
  (Dela-ikonen -> Lägg till på hemskärmen -> Lägg till), drawn as inline
  SVG; on Android/Chrome use `beforeinstallprompt`. "Inte nu" hides it 7 days.
  Push can only be enabled once installed on iOS - the push toggle explains that.

## Backup

`GET /api/export/all` (machine): `{ users, audit_log, security_log, reads,
updates, push_subscription_count, exported_at }` - no push keys. The Mac
saves it daily to `data/backups/app-<date>.json` (keeps 30).

---

# Version 3.1 (1 Oct 2026) - Bedöm per news item

- Report JSON gains `favicons`: `{ "<domain>": "data:image/png;base64,..." }` for
  every article domain in the report (domain = url host without `www.`), max
  ~6 KB each, fetched on the Mac. Missing domain -> show a monogram tile.
- Bedöm shows ONE card per event that has >= 1 article with a url. The card:
  event title_sv, summary_sv, topics/countries, the model's score, and a list
  of source previews (favicon or monogram, outlet, tier badge, domain,
  published date, article title, summary_sv, relation chip), each opening the
  original through the external-link warning sheet. Articles without url are
  listed under "Utan länk" but are not assessed.
- One swipe = the event verdict, written as one assessment row per linked
  article (same value; supersedes each article's current row when re-assessing).
  Tapping a source row before swiping lets the user give that source its own
  value (5 small verdict buttons); unset sources take the swipe value.
- An event leaves the deck when every linked article has a current verdict by
  me (including queued outbox rows) or when skipped (skips kept in localStorage
  for 7 days, try/catch). After a swipe the card animates out and the next
  event animates in. Deck order: newest report first, then by score.
- `thread_label` in updates is a short label (<= 120 chars) from the Mac.

---

# Version 3.2 (1 Oct 2026) - notices, broadcast push, auto-update

- D1 `notices(id TEXT PK, ts, author, title, body, url NULL, active INTEGER, expires_at)`.
- `GET /api/notices` (user): active, not expired, newest first.
- `POST /api/admin/notices` (admin, Origin-checked) `{ title (1-80), body (1-500),
  url? ("#/..." or "/..." same-origin path), push: bool, expires_days (1-30, default 7) }`
  -> stores, audit row `notice`; when `push`, Web Push to every subscribed active
  user (skipped where `prefs.notice === false`) with `{ title, body, url: url || "/#/" }`.
  Returns `{ notice, pushed, failed }`.
- `DELETE /api/admin/notices/:id` (admin) -> active = 0, audit row `notice_removed`.
- App: active notices as dismissible cards at the top of Idag (dismissed ids in
  localStorage). Admin sub-tab "Meddelanden": compose, push toggle, expiry,
  device count with notifications on, active list with "Ta bort".
- Auto-update: when a new service worker takes control the page reloads once
  (sessionStorage guard); `registration.update()` on start and when the app
  becomes visible (max once per 10 min). A deploy is picked up on first open.
- Idag shows "Få notiser vid allvarliga händelser" when running standalone,
  notifications are supported, permission is not denied and there is no
  subscription; "Inte nu" hides it 14 days.

---

# Version 3.3 (4 Oct 2026) - invitation emails, "Uppdatera alla appar"

Invitations. The Worker cannot send mail, so it queues and the Mac sends.
- D1 `invites(id TEXT PK, email, role, requested_at, requested_by, status
  'pending'|'sent'|'failed'|'cancelled', sent_at, error, attempts)`.
- `POST /api/admin/users` takes `invite: bool`. A new user is invited unless
  `invite === false`; an existing one (reactivation, role change) only when
  `invite === true`. Audit row `invite`. One open invite per person: queueing
  cancels an older pending one; removing a user cancels theirs.
- `POST /api/admin/users/:email/invite` (admin) -> queues a new invite (409 if
  the user is removed). Returns the user row.
- User rows gain `invite_status`, `invite_requested_at`, `invite_sent_at`,
  `invite_error` (latest invite).
- `GET /api/export/invites` (machine): pending invites for active users,
  `{ id, email, role, requested_at, requested_by, attempts }`, oldest first,
  max 50; records `meta.last_invite_pull_at`.
- `PUT /api/ingest/invites/:id` (machine) `{ status: 'sent' | 'failed', error? }`.
  A failure stays pending (retried next run) until 3 attempts, then `failed`.
- Mac: `src/app_mail.py send-invites` every 2 min (launchd
  `se.threatmonitor.invites`). Mail: link, login steps, role; Reply-To the
  admin who invited; ids mailed kept in `data/app_invites_sent.json` so a lost
  report never mails twice.
- `/api/admin/status` gains `invites: { pending, last_pull_at }`; the app shows
  a tile while any are pending (warn when the Mac has not pulled for 30 min).

"Uppdatera alla appar".
- `POST /api/admin/refresh` (admin, Origin-checked) `{ message? (<= 200) }` ->
  `meta.app_refresh = { id, at, by, message }`, audit row `refresh`, Web Push
  to all (respecting `prefs.notice === false`) with `{ title: "Hotmonitor har
  uppdaterats", body, url: "/#/", tag: "hm-refresh", kind: "refresh",
  refresh_id }`. 429 within 30 s of the previous one. Returns `{ refresh,
  pushed, failed }`.
- `GET /api/me` and `/api/admin/status` gain `refresh` (null if never sent).
- Service worker (hm-v3.5, hm-v3.6): a `kind: "refresh"` push also runs
  `registration.update()` and posts `{ type: "hm-refresh" }` to open windows;
  tapping the notification posts it to the focused window.
- App: when `me.refresh.id` is new to this device (localStorage
  `hm.refreshSeen`) and newer than the page's start (2 min slack), it waits for
  a new service worker if one is installing (max 8 s) and reloads once, then
  shows "Appen har uppdaterats <time> · <message>" at the top until closed. A
  page started after the refresh only shows the line (if under 3 days old);
  a device's first start shows nothing. The admin page that sent it shows
  the line at once without reloading. `hm-refresh` messages and becoming
  visible re-check `/api/me`.

# Version 3.4 (12 Oct 2026) - scheduled runs on the status page

The daily report and the hourly monitor now run on GitHub Actions or the
Mac (`schedule/run_job.py`, which picks the machine from `data/runner`).
Each run reports itself so admins can see that the jobs keep running.
- D1 `runs(id TEXT PK, job 'daily'|'hourly', host 'mac'|'cloud', started_at,
  finished_at, status 'running'|'ok'|'failed', exit_code, warnings JSON
  array, log_url)`. Rows older than 90 days are deleted on each ingest.
- `PUT /api/ingest/runs/:id` (machine; id = 32 hex) `{ job, host,
  started_at, status, finished_at?, exit_code?, warnings? (<= 50 strings of
  <= 500, the job's "!" lines), log_url? (a github.com Actions run URL) }`.
  Sent with `status: 'running'` at the start and again at the end, same id.
  Test runs are not reported.
- `/api/admin/status` gains `runs: { runner, jobs, mac, recent }`.
  `jobs[]` = `{ job, label, due: ['HH:MM'], light, text, last }` with
  `light` green | yellow | red. Stockholm due hours live in `RUN_JOBS`
  (daily 05, hourly 01 and 16):
  - red: the last run failed, has run over twice its expected time, or the
    due run has not started 45 min after its time;
  - yellow: finished with warnings, or no run reported yet;
  - green: finished without warnings, or running normally. Before the 45
    minutes are up, a job keeps the light of its previous run.
  `mac` = the invitation job (hourly on GitHub Actions since 2026-10-24;
  the key keeps its old name), from `meta.last_invite_pull_at`: green
  when heard from in the last 75 min, red when it has been silent over
  150 min and an invitation waits, otherwise yellow. `recent` = the last 30 runs.
- App: Status is the first and default admin tab. On top, the worst light
  ("Allt snurrar" / "Något att hålla koll på" / "Något har gått fel") and
  where the jobs run, then one row per job and the Mac, then the last 15
  runs with their warnings and a link to the GitHub Actions log.
- The missing-report alarm's push and card no longer tell the reader to
  check the Mac.

# Version 3.5 (24 Oct 2026) - sources added in the app
The model (Gemini's free tier) no longer searches; the jobs gather the
articles it reads (`src/news_sources.py`). Admins can add to what is read.
- D1 `sources(id TEXT PK uuid, kind 'rss'|'article', url, title, added_by,
  added_at, active 0|1)`.
- `GET /api/admin/sources` (admin): active sources, newest first.
- `POST /api/admin/sources` (admin) `{ url, kind?: 'auto'|'rss'|'article',
  title? }`. The Worker fetches the URL (8 s): with `auto`, an RSS/Atom
  document becomes `rss`, anything else `article` titled by its og:title
  or <title>; with `rss`, an HTML page is replaced by the feed it announces
  in `<link rel="alternate">`. 400 bad URL, 409 already active, 422 the
  page could not be fetched or has no feed. 201 `{ source }`. Audited as
  `source`.
- `DELETE /api/admin/sources/:id` (admin): sets `active = 0`. Audited as
  `source_removed`.
- `GET /api/export/sources` (machine): active `{ id, kind, url, title,
  added_at }`. Feeds join config/feeds.json in every run; articles are read
  by the hourly checks after they were added and by the daily report for
  three days.
- App: admin tab "Källor" between Status and Användare - a link field with
  "Klistra in", a type choice, and the lists of added feeds and articles,
  each removable.

# Version 3.6 (25 Oct 2026) - schedule and quiet hours

- The hourly monitor runs every hour, day and night
  (`RUN_JOBS.hourly.hours`); invitations are mailed every five minutes,
  so `MAC_QUIET_MIN` is 30. The hourly job fires at :30, so
  `RUN_START_GRACE_MIN` is 75.
- Quiet hours 22:00-07:00 Stockholm time: `pushTo` sends nothing and
  queues the push (at most 20) in `meta.push_deferred`; the cron sends the
  queue on its first run after 07:00. The missing-report alarm moves from
  06:30 to 07:00.
- `OWNER`, `ADMINS` and `READERS` are Worker secrets, no longer vars in
  wrangler.jsonc, so no address lives in the (public) repo.
- Service worker hm-v3.11.

# Version 3.7 (30 Oct 2026) - four runs a day

- The Gemini free tier allows 20 calls a day per model, and the monitor
  used one per thread every hour. The daily report now runs at 04:00 and
  the thread monitor at 12:00, 16:00 and 21:00 Stockholm
  (`RUN_JOBS.daily.hours`, `RUN_JOBS.hourly.hours`); the job keeps its
  name `hourly`. The monitor checks all threads in one call.

# Version 3.8 (31 Oct 2026) - the Worker starts the runs

- GitHub's own schedule started the runs hours late or dropped them. The
  cron `DISPATCH_CRON` (`0 2,3,10,11,14,15,19,20 * * *`, also in
  wrangler.jsonc) starts the jobs due at the Stockholm hour (`RUN_JOBS`)
  through workflow_dispatch of scheduled-jobs.yml, with inputs
  `{ job, test: "false", at: "<hour>" }`; run_job.py skips a run that has
  already started since that hour, so GitHub's schedule stays as the
  fallback. A start that fails is audited and pushed to the admins
  (`pref: 'alarm'`).
- Queueing an invite starts invites.yml at once.
- Var `GITHUB_REPO`; secret `GITHUB_DISPATCH_TOKEN`, a fine-grained token
  for that repo only with Actions read and write.

# Version 3.9 (31 Oct 2026) - trends

- A feed of its own, read by nothing else: src/trends.py collects what
  spreads at 08:00, 12:00, 16:00 and 21:00 Stockholm (`RUN_JOBS.trends`,
  workflow trends.yml, which takes `{ test, at }` and no `job`) and the
  first run from 20:00 adds one Gemini summary a day.
- Two sides: `open` (Wikipedia page views, Google Trends, Mastodon,
  Bluesky; Reddit was tried and refuses GitHub's addresses) and `ru` (Russian state and pro-Kremlin Telegram channels, the
  excluded tier).
- `PUT /api/ingest/trends` (machine): `{ items, summaries, sources }`.
  Items `{ id, side, source, where, title, title_sv?, url?, detail?,
  metric?, spike?, metric_sv?, published?, thread_id?, first_seen,
  last_seen }`, upserted by id (a later run without `title_sv` keeps the
  earlier one); summaries `{ date, open_sv, ru_sv }`; `sources` (each
  source's last status) is kept in meta `trend_sources`. Items and
  summaries older than 30 days are pruned.
- `GET /api/trends?side=open|ru` (user): the side's items seen in the last
  3 days, its summary text of the last 7 days, and the source status.
- App: tab "Trender" (`#/trender`, `?s=ru` for the Russian side). The
  Russian side is asked for only after the reader chose to see it
  (localStorage `hm.showRussianSide`), and every item, the summary and a
  banner carry "Rysk sida · utesluten källa".
- Migration 0008_trends.sql. Service worker hm-v3.12.
- 1 Nov: the tab is called "Narrativ" (`#/narrativ`; `#/trender` still
  works), the status page's job label too, and Idag links to the Russian
  side ("Visa det ryska narrativet", in red), which asks first as before.
  Service worker hm-v3.14.
- 1 Nov: trend items carry `summary_sv` too (migration
  0009_trend_summary_sv.sql). Each run puts new Russian posts, and open
  items not in Swedish or English, into Swedish; the app shows the Swedish
  and folds the original away. Service worker hm-v3.16.

# Version 3.10 (1 Nov 2026) - the Swedish authorities

- src/authorities.py briefs at 07:00 and 17:00 Stockholm (`RUN_JOBS.authorities`,
  workflow authorities.yml, `{ test, at }`) on what Försvarsmakten, MUST, MCF,
  the Government, the Police, Säpo, Tullverket and Kustbevakningen say about
  the security situation: one Gemini call a run. Read by nothing else.
- `PUT /api/ingest/authorities` (machine): `{ generated_at, overall_sv,
  items: [{ agency, text_sv, via|null, url|null, date, fresh }], quiet }`;
  one row per run in `authority_briefs`, the newest 60 kept.
- `GET /api/authorities` (user): the newest brief, or null. Read only, so a
  later guest access can serve it as it is.
- App: on Idag, a row "Svenska myndigheter" under the top development, with
  the count of items from the last 24 h; `#/myndigheter` shows the brief,
  marked as an AI summary, "via" naming the media when the word is not the
  agency's own.
- Migration 0010_authorities.sql; the dispatch cron gains 05 and 16 UTC.
  Service worker hm-v3.17.
- 1 Nov: NATO in the same brief and Gemini call: `nato: { overall_sv,
  items }`, items with a topic in `agency` (Generalsekreteraren, Militära
  kommandon, Östersjön och östflanken, Ukraina, EU och partner, Övrigt),
  translated into Swedish. The Idag row is "Sverige och Nato"; the page has
  two tabs (`#/myndigheter`, `?s=nato`). Service worker hm-v3.19.

# Version 3.11 (1 Nov 2026) - Russia's courses of action

- src/courses.py, run by daily_report.py after the report is out (one
  Gemini call; a failure there stops nothing): the most likely, a possible
  and the most dangerous course of action, from the report, the thread
  checks and the authorities' and NATO brief - never the Russian side of
  the trends feed. Fixed roles (`troligast`, `mojligt`, `farligast`), at
  most five sentences each, a likelihood (låg, måttlig, hög) that code
  moves at most one step a day, a fixed list of signs whose status the
  model sets (with refs to events), and map arrows and symbols from the
  app's tiles only. Starting point config/courses_seed.json.
- `PUT /api/ingest/courses` (machine): `{ date, generated_at, changed_sv,
  courses: [...], history: [{ date, likelihood: { id: level } }] }`, one
  row per day in `course_assessments` (120 days kept).
- `GET /api/courses` (user): the newest assessment, or null.
- App: a row on Idag (each course's likelihood, and how many changed) and
  `#/handlingsalternativ`: a contents list, then each course under its
  heading with its likelihood and trend, the last 30 days as bars, the map,
  the text and the signs.
- Migration 0011_courses.sql. Service worker hm-v3.20.

# Version 3.12 (1 Nov 2026) - the forces map

- src/forces.py, run by daily_report.py after the report and the courses of
  action (one Gemini call), or alone as the `forces` job of scheduled-jobs.yml.
  It reads the last day's reporting on Russian bases and forces (its own
  Google News searches and the report's articles, no Russian state media)
  and records attacks, follow-ups and changes to units and equipment, each
  with sources. State in data/forces.json.
- `PUT /api/ingest/forces` (machine): `{ date, generated_at, note, bases:
  [{ id, name, name_ru, lat, lon, branch, country, curated, source,
  original: { units, equipment }, units, equipment, changes, events,
  status (anfallen | aktiv | okänd), last_attack, updated }], nights:
  [{ date, summary_sv, attacks, follow_ups, changes, other }] }`. One row a
  day in D1 `force_maps`, kept 30 days.
- `GET /api/forces` (user): the newest map, or null.
- The app's tab Styrkor (`#/styrkor`). The land outlines are static
  (/forces/countries.json, Natural Earth).
- Migration 0012_forces.sql.

# Version 3.13 (1 Nov 2026) - the bases' weekly survey and the strike map

- src/forces_survey.py, run by forces.py each night: the bases surveyed
  longest ago (3 calls of 15 a night, all bases in a week) get their
  Wikipedia article read by a flash-lite model (its own free quota;
  repo variable FORCES_SURVEY_MODEL overrides). Each base gains `survey:
  { date, summary_sv, units, equipment, as_of, source: { url, outlet } }`
  or `{ date, none: true }`. A full round now: the `forces_survey` job.
- src/strikes.py, run by daily_report.py after the forces map, or as the
  `strikes` job: Russia's air attacks on Ukraine from the Kaggle dataset
  piterfm/massive-missile-attacks-on-ukraine (secrets KAGGLE_USERNAME,
  KAGGLE_KEY). No model call.
- `PUT /api/ingest/strikes` (machine): `{ date, generated_at, source: { url,
  outlet }, days: [{ date, totals: { <kind>: { launched, destroyed } },
  rows: [{ model, kind, launched, destroyed, carrier, launch_place, target,
  from: [{ name, lat, lon }], to: [...], time_start, time_end }] }] }`.
  D1 `strike_maps`, kept 14 days.
- `GET /api/strikes` (user): the newest, or null.
- The Styrkor tab gains "Anfall mot Ukraina" (`#/styrkor?s=anfall`).
- Migration 0013_strikes.sql.

# Version 3.14 (2 Nov 2026) - the forces foundation database

- config/forces_db/{bases,units,systems}.json (see its README): bases,
  units and weapon systems from open sources, each with sources; system
  images from Wikimedia Commons under free licences in
  /forces/img/sys-<id>.jpg. src/forces_db_check.py validates them.
- src/forces.py lays the database over Wikidata and the hand-kept list.
  Bases keep their ids; in `PUT /api/ingest/forces` a base may now also
  carry `db_id, military_district, description_sv, status_sv,
  status_as_of, sources: [{ url, outlet, accessed }], unit_ids,
  system_ids` (the Worker passes them through unchecked; `units` and
  `equipment` stay display strings).
- Static catalogues for the app, read once: /forces/systems.json
  `{ systems: [...] }` and /forces/units.json `{ units: [...] }`, written
  by `python3 src/forces.py export-db`.
- App: in a base's detail units and equipment are tappable;
  `#/styrkor?sys=<id>` and `#/styrkor?unit=<id>` show a system's or a
  unit's card. Service worker hm-v3.25.

# Version 3.15 (3 Nov 2026) - two thread checks a day

- On 3 Nov the main model's 20 calls a day ran out twice: the 04:00
  report failed and so did the 17:00 authorities' brief. The thread
  monitor now runs at 12:00 and 21:00 Stockholm (`RUN_JOBS.hourly.hours`),
  on the light model with the main one as fallback. Any call on the main
  model that finds its quota spent, or the model still overloaded after
  two retries, moves to the light model (src/common.py `ask_model`).

# Version 3.16 (3 Nov 2026) - no Telegram or Russian state media as sources

- `POST /api/admin/sources` answers 422 for a link to Telegram (t.me,
  telegram.me, telegram.org, telegra.ph, telesco.pe) or Russian state
  media (tass.ru, tass.com, rt.com, ria.ru, sputniknews.*, sputnikglobe.com,
  sputnik.by, sputnik.kz, iz.ru, tvzvezda.ru, rg.ru), the host or any
  subdomain - also when the link redirects there or a site's announced
  feed lives there.
- `GET /api/export/sources` leaves such sources out, so one added before
  this version never reaches the analysis; `src/news_sources.py` drops
  them again on its side.
- Narrativ's reading of the Russian side (src/trends.py) is not a source
  for the analysis and is unchanged.
- App: the Sources form says that these are not accepted. Service worker
  hm-v3.30.

# Version 3.17 (3 Nov 2026) - guests: open to everyone

- With `PUBLIC_READ` = `"1"`, a request without a valid Access token (or
  from a verified address without an account) is a **guest** on the public
  reads, GET or HEAD only: `/api/me`, `/api/reports`, `/api/reports/:date`,
  `/api/assessments`, `/api/notices`, `/api/updates`, `/api/courses`,
  `/api/strikes`, `/api/forces`, `/api/authorities`, `/api/trends`.
  Everything else answers 401 as before (403 for a verified address
  without an account). With `PUBLIC_READ` unset, nothing changes.
- `/api/me` for a guest: `{email: null, role: "guest", is_owner: false,
  alarm: null, refresh: null}`. `GET /api/assessments`: `[]`.
- A guest's answer has every e-mail address, as a value or a key,
  replaced by `Bedömare N` (stable within one answer), and drops
  `author`, `added_by`, `created_by` and `actor`.
- `/api/trends?side=ru` for a guest: only items with a Swedish title or
  summary, with `title`, `detail` and `url` set to null - no Russian
  headlines, quotes or links to the channels.
- Guests' answers carry `Cache-Control: public, max-age=60` and
  `Vary: Cookie`, and are cached a minute per isolate.
- `GET /login` (behind Access) answers 302 to `/`. The app's *Logga in*
  links go there.
- `ACCESS_AUD` may name several Access applications, comma-separated.
- App: the guest role hides Bedöm, the bell (notices) and admin, keeps read
  marks on the device only, and reports no device. New page `#/om`: what
  Hotmonitor is, AI-generated content (EU AI Act, art. 50), sources and
  privacy. Service worker hm-v3.31.

# Version 3.18 (4 Nov 2026) - all strikes in Russia, satellite map links

- `/api/forces`: each night's `other` entries (attacks on targets in
  Russia, Belarus or occupied Ukraine away from the listed bases:
  refineries, depots, factories, ports ...) may carry `target_sv`,
  `search_name`, `date`, and `lat`/`lon`/`precision` ("site" when
  OpenStreetMap knows the facility, "town" when only the town; null when
  not found). They get `firms` like base attacks: `{date, count,
  confidence, radius_km}` (3 km at a site, 10 km at a town), or null
  when the window passed without fire. Base attacks' `firms` gains
  `radius_km`.
- The nightly search looks for the bases by their English spelling
  (romanised from the Russian name), not the Swedish display name, and
  for Ukraine's strikes on refineries, depots, factories, power and ports.
- `other` entries found only at their town are looked for again among
  OpenStreetMap's features of the target's kind within 25 km (Overpass:
  refineries, oil depots, power plants, ports, airfields, works ...); a
  find gives `precision` "site" and `osm_name`.
- An attack (on a base or elsewhere) needs at least one news source:
  YouTube, X, Telegram and other social posts never stand alone.
- When Gemini is overloaded the nightly forces call is tried once more ten
  minutes later; if that fails too, the 12:00 and 21:00 runs try the night
  again (`forces.py retry`).
- App: every attack has a "Satellitkarta, bränder" button that opens NASA
  FIRMS's map at the place, on the attack day and the next. Styrkor shows
  the week's other strikes. Service worker hm-v3.33.

# Version 3.19 (5 Nov 2026) - functions menu

- App only: a small chip beside "Hotläget" on Idag ("15 nya", or
  "Funktioner" when nothing is new) opens a sheet with every function:
  the last 10 days' new ones first, then all of them by area, and a search
  field that filters on every letter. Selecting one goes there. The list
  is `webapp/public/features.js`: add a row (with the day it reached the
  app) whenever a function is added. Admin-only rows are hidden for
  others, login-only rows for guests. Service worker hm-v3.34.

# Version 3.20 (5 Nov 2026) - back on every page

- App only: every page but Idag has an arrow back at the top. It goes back
  where you came from within the app (history.back), to the same scroll
  position, and is labelled with that page ("Styrkor", "Händelsen" ...).
  A page opened from outside falls back to its tab or Idag. Filters that
  change the address in place keep the way back in step. Service worker
  hm-v3.36.

# Version 3.21 (5 Nov 2026) - fonts from the app itself

- Newsreader and IBM Plex Sans (SIL Open Font License) are served from
  `/fonts/` (latin, latin-ext, cyrillic), not Google Fonts: reading the
  app sends nothing to a third party. CSP `style-src 'self'; font-src
  'self'`. The About page says so. Service worker hm-v3.37.

# Version 3.22 (5 Nov 2026) - before the public launch: share links, feed, access requests

Worker:
- **Guest cache.** The key keeps only the query parameters a public read
  uses (`side`, `since`, `p`, in that order); `?x=1` and the like hit the
  same entry. At 200 entries the least recently used goes, not all of
  them. Guests' answers are also put in `caches.default` for 60 s, shared
  by every isolate in a data centre (only on a custom domain; a no-op on
  `workers.dev`).
- **Share links.** `GET /h/<date>/<event id>` and `GET /d/<date>`
  (`run_worker_first`) answer `index.html` with, from the report in D1:
  `<title>` (`<title> · Hotmonitor`), `meta description`, `og:title`,
  `og:description` (the first sentence of the event's `summary_sv`, or of
  `title_sv` when that is empty; for a day the first sentence of
  `executive_sv.top`, then `" · AI-sammanfattning · Hotmonitor"`),
  `og:url` and `<link rel="canonical">` (the share path), `og:type`
  `article`, `og:image` (`/og/<date>.png` when the deploy has it, else
  `/og/default.png`, 1200x630), `twitter:card` `summary_large_image` and
  `meta name="ai-generated" content="true"`. A day's `og:title` is
  `Lägesbild <d month yyyy> · hotindex <x,x>`. Cached 10 min
  (`Cache-Control: public, max-age=600`, and `caches.default`). A
  malformed or impossible date, an unknown id or a day without a report
  answers **404** with the plain `index.html` (no OG tags). With
  `PUBLIC_READ` off the paths answer the plain app.
- **`GET /feed.xml`**: RSS 2.0, the last 14 days. Per report an item
  `Hotindex <x,x> · <top event's title_sv>` linking `/d/<date>`, and per
  event scored 8 or more `<title_sv> (<score>/10)` linking
  `/h/<date>/<id>`. Every description starts `AI-sammanfattning: `.
  Cached 15 min.
- **`GET /sitemap.xml`**: `/`, every `/d/<date>` and `/h/<date>/<id>` of
  the last 90 days. **`/robots.txt`** (static, `public/robots.txt`)
  allows everything but `/api/`; the Worker writes this host into its
  `Sitemap:` line.
- **U7.** `GET /api/me` for a verified Access address without an account
  (with `PUBLIC_READ` on): `{ email: null, role: 'guest', is_owner: false,
  alarm: null, refresh: null, verified_no_account: true,
  access_request: null | { status, ts } }`, never cached. Everything else
  still reads as a guest, pseudonymized as before.
- **`POST /api/access-request`** (no body): needs a verified Access
  identity, not a guest (401) or the machine (403), and the app's Origin.
  201 with `{ id, email, ts, status: 'requested', decided_at: null,
  decided_by: null }`; 200 with the same row if one is already open; 409
  if the address already has access; 429 after three in a day; 503 with
  500 open in all. Migration `0014_access_requests.sql`: `access_requests
  (id PK, email, ts, status 'requested' | 'approved' | 'denied',
  decided_at, decided_by)`.
- **`GET /api/admin/access-requests[?status=requested]`** (admin): rows,
  newest first, at most 500. **`POST
  /api/admin/access-requests/<id>`** (admin) body `{ decision: 'approve' |
  'deny', invite?: boolean }` -> `{ request, user }`. Approving makes a
  reader through the same path as `POST /api/admin/users` (an invite is
  queued unless `invite: false`); `user` is null on deny. 409 once
  decided. Audit actions `access_request`, `access_approved`,
  `access_denied`.
- **Push in batches.** A push is queued in meta `push_queue` (the
  matching endpoints) and sent 40 at a time: the first 40 at once, the
  rest by a new cron every 10 min (`*/10 * * * *`). The free plan allows
  50 subrequests per invocation. Pushes in one invocation share the 40.
  meta `last_push` gains `queued`.
- CSP: `object-src 'none'`, `upgrade-insecure-requests`.

For the app (another session):
- Turn `/h/<date>/<id>` into `#/handelse/<date>/<id>` and `/d/<date>`
  into `#/rapport/<date>` at start, and use the share
  paths in a Dela button (`navigator.share`, copy as fallback).
- Add `<link rel="alternate" type="application/rss+xml"
  title="Hotmonitor" href="/feed.xml">` to `index.html`'s `<head>`.
- When `/api/me` has `verified_no_account`, say that the address has no
  account yet and offer *Be om tillgång* (`POST /api/access-request`),
  showing `access_request.status` once asked. The admin page lists
  `GET /api/admin/access-requests?status=requested` with Godkänn / Avslå.
- A 404 on a share path loads the app normally; it should show its own
  "finns inte" page for the route.

# Version 3.23 (5 Nov 2026) - push for guests, follow topics, text on share pages, one-call start

Worker:
- **Web Push for guests.** With `PUBLIC_READ` on, `GET /api/push/key`
  is public, and `POST /api/push/subscribe`, `/api/push/unsubscribe` and
  `/api/push/prefs` work without a login (also for a verified address
  without an account). The subscription is the key: `email` is NULL
  (migration `0015_guest_push.sql`, which also adds `topics` and
  `countries`). A guest's POST needs the app's Origin; at most 20 such
  writes an hour per IP; at most 5000 guest subscriptions (then 503); the
  same push-service allowlist. A guest's `prefs` keep only `report`.
  Subscribe answers `{ ok: true, guest: true|false }`. Unsubscribe as a
  guest removes only a guest subscription.
- Guests get only the public pushes from a report (index moved 0.5 or
  more, events scored 9+). Never the missing-report or run alarms, admin
  notices or "update everyone".
- **Follow topics or countries.** `POST /api/push/prefs { endpoint,
  topics?: [TOPICS], countries?: ['EE', ...] }` -> `{ ok, topics,
  countries }` (404 if the endpoint is not this person's or a guest's
  subscription). Subscribe takes the same two fields. Event pushes reach a
  subscription only when one of the pushed events has a followed topic or
  country; empty lists follow everything. An index push goes to all.
- **Text on share pages.** `/h/...` and `/d/...` put the text into `<main
  id="view">` as `<article id="ssr" lang="sv">`: the AI label, date,
  credibility score, title, `summary_sv`, topics and countries, outlet
  names and a link to the day (event); the index, top line and the events
  linking `/h/...` (day); and the line *AI-genererad sammanställning ur
  öppna källor. Kan innehålla fel. Hotmonitor är ett privat projekt och
  ingen myndighet.* The app's first render replaces it.
- **`GET /api/public/latest`** (public with `PUBLIC_READ` on, GET/HEAD):
  `{ generated_at, index: [{ date, threat_index, threat_index_30d,
  top_sv }] (newest first), latest: <newest report JSON> | null }`,
  pseudonymized like every guest answer. `Cache-Control: public,
  max-age=300`, and cached five minutes in `caches.default` and per
  isolate.

For the app (another session):
- Guests: offer *Få notiser* (subscribe without logging in), with topic and
  country choices sent to `/api/push/prefs`.
- Guests' first view: read `/api/public/latest` instead of `/api/reports`
  plus `/api/reports/<newest>`, and fetch older reports only when needed.
- Give `#ssr` styles if wanted; it is visible only until the app renders.

# Version 3.24 (5 Nov 2026) - the day's shareable image

- The morning run deploys `public/og/<date>.png` and `og/latest.png`.
  `/d/<date>` and `/h/<date>/<id>` use `/og/<date>.png` as `og:image`
  when that file exists (checked with a HEAD through `env.ASSETS`), else
  `/og/default.png`.
- The start page `/` now runs through the Worker (`run_worker_first`):
  `index.html` with `og:type` `website`, `og:title` Hotmonitor, the
  tagline and AI label as description, `og:image` `/og/latest.png` (or the
  default), `twitter:card` and canonical `/`. `<title>` is unchanged and
  there is no `#ssr` article. `Cache-Control: public, max-age=60`, and
  cached a minute in `caches.default`. With `PUBLIC_READ` off it is the
  plain asset. Cost: one Worker request per app start (hash routes do not
  reload the page).
- Workers' sources blocklist matches `src/blocklist.py`; access requests
  and guest push answer 503 naming the migration until 0014/0015 have run.

# Version 3.39 (5 Nov 2026) - the app shows refs, caps, corrections; guest notices

App only (webapp/public); no new endpoints.
- `known_sv` is read as `[{text, refs: [article id]}]` or plain strings;
  refs become small links to the event's own articles (matched on `id`).
- At the event's score: `score_capped_reason` (shown as "Högst N: ...") or,
  without one, `independent_sources` ("2 oberoende källor").
- `event.correction { date, note_sv, refs }`: a "Rättelse" box at the top of
  the event and "Rättad <datum>" on its row. `#/rattelser` lists every
  corrected event in the loaded reports (last 30 days, or all on request),
  linked from Om.
- `report.also_reported [{ title_sv, refs }]`: a folded "Fler händelser i
  dag" under the event list; refs match articles of any event that day.
- Forces: `firms.baseline { days, count }` adds "Normalt N brandpunkter
  veckan före"; change kind `uppgift` (with `claimed_kind`) reads "Uppgift:
  <kind> <what> (en källa, listan oförändrad)".
- Notices: the bell shows for guests too. Subscribe sends `topics` and
  `countries` (kept in localStorage `hm.follow`); chips in the settings post
  `/api/push/prefs { endpoint, topics, countries }`. A 503 (or, for a guest,
  401/403/404 from an older Worker) shows "Notiser för gäster öppnar snart".
- First visit: three intro cards (`hm.introSeen` in localStorage).
- `<link rel="alternate" type="application/rss+xml" href="/feed.xml">` and
  a link on Om; the Worker or the run must serve `/feed.xml`.
- Service worker cache `hm-v3.39`.

# Version 3.25 (6 Nov 2026) - the morning report retried, a third model

- Worker: when today's report has not come, the morning report is started
  again at 05:30 and at 07:00 Stockholm time (at most twice a day, never
  while a run of it is still going; meta `report_retries`, audit
  `retry`). The 07:00 alarm says so.
- `src/common.py`: when the main and the light model are both spent or
  overloaded, a call goes to a third Gemini model (`THIRD_MODEL`, else the
  newest plain flash model the key can use, 2.5 or newer), with a daily
  quota of its own. The morning sweep's reserve does the same.

# Version 3.26 (6 Nov 2026) - the day's runs spare the main model

- Narrativ (`trends`) starts at half past (08:30, 12:30, 16:30, 21:30), not
  with the thread check at 12 and 21: RUN_JOBS `minute: 30`, a new Worker
  cron `30 6,7,10,11,14,15,19,20 * * *`; the status page shows the half hour
  and a 'partial' run yellow.
- The main model's daily quota (reset at 09:00 Stockholm time) is kept for
  the 04:00 morning report: Narrativ and the thread check fall back to the
  third model instead of the main one, and the authorities brief runs on the
  third model with the light one as reserve (as before when the key has no
  third model).

# Version 3.27 (7 Nov 2026) - every base's equipment leads somewhere

- `/api/forces`: a base's `equipment` and `system_ids` include the
  equipment of the units garrisoned there (units.json `garrison`), after
  the base's own.
- `systems.json`: `aliases` per system (other spellings: Yak-130, Yars,
  Oniks, Su-35 ...), and new cards for An-12, An-72/74, An-30, An-148,
  Tu-134, L-39 and S-70 Ochotnik and for FAB glide bombs (UMPK).
- App: matching drops makers' names ("Sukhoi Su-34" -> Su-34) and uses the
  aliases; the weekly survey's equipment is shown as chips linking to the
  system cards. Service worker bumped.
- `config/forces_db/research/todo-*.json`: the bases with no known
  equipment, the basis for the research pass.

# Version 3.28 (7 Nov 2026) - pictures for the new systems, ship types named

- `/api/forces`: a hand-kept type word in a base's `equipment` ("Ubåtar",
  "Korvetter", "Fregatter", "Jagare", "Kryssare", "Landstigningsfartyg",
  "Fartyg") is left out when the base already lists a class of that type
  by name (forces.py `SHIP_WORDS`). Baltijsk gets the Steregusjtjij and
  Ropucha classes and Novorossijsk the Admiral Grigorovitj class, with
  sources.
- `systems.json`: Commons photos for 24 of the 27 systems that had none,
  each looked at by hand; Banderol, Oresjnik and S-70 have no free photo.

# Version 3.29 (7 Nov 2026) - Idag as fold-out boxes, the tabs at the top

- Idag: the hero, then "Viktigast i dag" and one box each for the day's
  events, the live updates, last night's air attacks on Ukraine
  (`/api/strikes`, the newest day if from the last two days), last night's
  strikes in Russia (`/api/forces` `nights`) and the assessment ("Kort om
  allt" with the authorities' and courses-of-action rows). Each box shows a
  headline and one line of figures and opens on a tap. Both feeds are
  fetched at most every ten minutes for Idag.
- The tab bar sits at the top, inside the sticky `.topbars`: Idag, Karta,
  Styrkor, Narrativ (Bedöm for admins) and "Mer", a sheet with Arkiv,
  Ämnen, Myndigheter, Handlingsalternativ, Funktioner, notifications, home
  screen, Om and Rättelser. Arkiv's unread count shows on "Mer".
- The fallback-model note is a chip in the hero; the share button an icon
  in the header; the home-screen card moved into "Mer".

# Version 3.30 (7 Nov 2026) - the Telegram channels judged

- `GET /api/channels` (readers and guests): the newest Telegram channel
  figures from src/telegram_log.py (data/telegram/stats.json): per channel
  its kind, posts, rhythm (posts per Stockholm hour, night share), forwarding
  and its top sources, own pictures, copied text, views, and its strike posts
  against the strikes known from the news and the Ukrainian Air Force; with
  30+ posts three indicators of 0-10 (bot_likeness, firsthand, accuracy) and
  their parts.
- `PUT /api/ingest/channels` (machine): one row a day in `channel_stats`
  (kept 60 days). The Worker makes the table when missing, as the deploy
  token may lack D1 Edit; migrations/0016_channels.sql is the same.
- Narrativ gets a third segment, "Kanaler" (`#/narrativ?s=kanaler`): a
  fold-out box per channel, sortable by each indicator, and who forwards whom.

# Version 3.31 (7 Nov 2026) - invitations as links, no mail

- An invitation is a link the admin passes on: `/#/valkommen?i=<invite id>`.
  `queueInvite` stores it with status `link` and starts no job; the user
  rows (`/api/admin/users`) carry `invite_id`. Statuses: `link` (made),
  `opened` (the link was opened), `used` (the person logged in: `/api/me`
  marks their open link), `cancelled`; `pending`/`sent`/`failed` are the old
  mail ones, and the admin views turn any left `pending` into `link`.
- `GET /api/invite/<id>`, for anyone holding the link: `{valid, reason,
  role, email_hint, used, expires}` - the address only as a hint, never who
  sent it. Good for 7 days. It grants nothing: logging in still takes the
  one-time code Access mails to that address.
- The admin page shows the link after adding a person or asking for a new
  one: copy, or share through the phone's share sheet with a ready message.
- `invites.yml` has no schedule any more (it ran every five minutes, about
  half of all Actions time); it can still be run by hand.

# Version 3.32 (7 Nov 2026) - access requests on the admin page

- Admin → Användare lists the open access requests
  (`GET /api/admin/access-requests?status=requested`) above the users, each
  with "Godkänn som läsare" (`decision: 'approve', invite: true`: a reader
  account and an invitation link, shown at once to pass on) and "Avslå".

# Version 3.33 (10 Nov 2026) - courses of action as a small link on Idag

- Under the index on Idag, a small link "Handlingsalternativ" with each
  course's likelihood in a word (and "ändrat" when one moved since
  yesterday), to `#/handlingsalternativ`. The row left the "Bedömning och
  underlag" box.

# Version 3.34 (13 Nov 2026) - strike trails on the preliminary nights

- src/strikes.py: a preliminary night (after the Kaggle dataset's newest)
  is read from the headlines and the opening text of up to three articles
  with figures, so the Air Force's launch areas come along; a night read
  before from headlines alone, with no launch place, is read once more
  (`launch_tried` marks a night read this way).
- The strike map: a night with no launch area for a weapon kind draws its
  trails, dashed, from the launch areas of the latest night that has them,
  and the preliminary note says they are assumed and from which night.

# Version 3.35 (13 Nov 2026) - weapon cards that add up

- The strike map's weapon cards: one per weapon line of the night (lines
  with the same weapons added together), with the line's figure once and
  the types it names beside it - not one card per type, which counted a
  line naming four types four times (7 Nov: 16 for 4).
- src/strikes.py: a line with more shot down than launched (3 Nov: 81 and
  139) keeps its launched figure without the shot-down one; the night's
  total then carries `destroyed_partial` and the app says "minst".

# Version 3.36 (14 Nov 2026) - a steadier threat index

After an independent review (the index moved 0.6 a day, changed band 8
times in 17 days, and the reserve model's days came out 1.0 lower):
- A reserve-model sweep may not move the band: both indices are held within
  0.3 of the last main-model day's (last 7 days), in its band, and the
  report carries `index_preliminary` {held_from, model_index, model_band};
  the 12:00 and 21:00 runs score it again on the main model
  (`daily_report.py --rescore`, one call), which clears it.
- The last 7 days' events about NATO/EU scored 7 or more are offered to the
  model each day as band evidence, and count as standing conditions when
  it names none.
- A band of 7 or more must name a condition of its own kind (Article 4, a
  kinetic incident on NATO soil, fatalities ...), or it drops a band.
- At most one event about the war inside Ukraine only; the others go to
  `also_reported`.
- Reports keep what the band rests on: `band_evidence`,
  `band_conditions_met`, `next_band_partial`, `band_standing_conditions`;
  a manual review is `index_review` {date, from, to, note_sv}, shown under
  the index.

## Version 3.38: Workers AI as the reserve model

`POST /api/ingest/ai` (service token only) runs Workers AI (binding `AI`,
model `AI_MODEL`, default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
- **Body:** `{messages: [{role, content}], max_tokens, json}`, at most 20
  messages and 4000 output tokens.
- **Answer:** `{text, model, usage, neurons, neurons_today, cap}`.
- **Daily cap:** the free allocation is 10,000 Neurons a day (UTC). The
  table `ai_usage` (made at runtime) counts them. A call that could pass
  `AI_DAILY_NEURONS` (default 9000) gets 429 before it is run.
- **Errors:** a model error gives 502.
- **Caller:** `src/model_providers.py` calls it as `cloudflare:<label>`,
  first after Gemini's three models. GitHub Models was switched off on
  14 Nov 2026.

## Version 3.39: a tighter Idag

Under the index, Idag now shows only the figures. The following are under
"Om indexet" at the end of the Bedömning box:
- the reserve-model chip;
- the review note;
- the code's checks and the forecast record;
- "Vad betyder siffran?".

Other changes:
- The courses of action are a card of their own under the index.
- The boxes are tighter.
- On the courses map, a drone is a flying wing seen from above. Service
  worker hm-v3.54.
- Version 3.39 also: the Ukraine strikes box on Idag uses the same
  flying-wing drone as its icon (hm-v3.55).

## Version 3.40: the heat map of events (Karta)

`#/karta` draws Europe from `forces/countries.json`. Each country is
coloured by how many events in the chosen period name it, in four
square-root steps (`--heat-1`..`--heat-4`).
- **Period:** `from` and `to` are ISO dates in the route. There are quick
  choices for 7 days, 30 days and everything. A slider moves the period
  and keeps its length.
- **Country:** `c` is an ISO alpha-2 code. A tap lists the country's
  events, each linking to its event page, where the articles are.
- **Off the map:** countries outside the map (USA, EU, Kina ...) are
  chips.
- **Old links:** `?p=7|30|all` still work.
- **No API change:** the reports are loaded as before.

Service worker hm-v3.56.

## Version 3.41: points on the heat map

The Karta view now has two modes: Länder (countries) and Platser (points,
`m=p`).

**How a place is found.** A place comes from the event's own text, read in
the browser: `title`, `title_sv`, `summary_sv`, `detail` and `known_sv`.
- Each name is looked up in `forces/places.json`: Natural Earth's
  populated places, built by `webapp/scripts/build_places.py`.
- Only towns in one of the event's countries count.
- A capital counts only after "in/at/on/against/i/mot/vid ..." or before
  "region/oblast/flygplats ...".
- A shorter name inside a longer match in the same text is dropped.
- `pl` in the route is the chosen place.

**Period controls.** The period has two slider handles, `from` and `to`.
The date fields follow the slider, and the slider follows the date fields.

**Map controls.** The map zooms: pinch, double tap, or the + and −
buttons.

Service worker hm-v3.57.

## Version 3.42: the guest counter

The Worker counts guests: people who read without an account.
- **Visitor code:** a SHA-256 of the day's random salt, the IP and the
  User-Agent, cut to 20 hex.
- **Salt:** `meta` key `guest_salt:<day>`, made new each UTC day, with
  the old one deleted. Nothing can be traced back or followed across days.
- **Table:** `guest_visits` (day, vid, first_ts, hits, sections), made at
  runtime. `sections` is a bit set of the parts read: start, idag,
  rapporter, styrkor, narrativ, myndigheter, handlingsalternativ.
- **Not counted:** bots.
- **Retention:** rows are deleted after 60 days.
- **Status:** `/api/admin/status` gets `guests` {today, last7, days[14],
  sections (7 days)}, shown on Status under "Gäster utan konto".

`app_sync.py repush` also re-uploads reports with an `index_review` from
the last week.

Service worker hm-v3.58.

## Version 3.43: invite a friend

Anyone may read the app without an account, so an invitation is the app's
link with a ready message.
- **Where:** "Bjud in" in the Idag header; a card on Idag, not in the
  first two days and gone for 14 days once closed; first in "Mer".
- **The sheet:** an editable message with today's index, and the link
  `/?v=inbjudan`. It sends through the phone's share sheet, SMS, WhatsApp
  or mail, or copies the text.
- **Counting:** `GET /api/hit?e=<kind>` (anyone, 204, bots skipped) counts
  per day in `hit_counts` (made at runtime), nothing about who. The kinds:
  - `invite_open`;
  - `invite_share`, `invite_sms`, `invite_whatsapp`, `invite_mail`,
    `invite_copy`;
  - `invite_arrived`, counted once when the app starts with `?v=inbjudan`.
- **Status:** `/api/admin/status` gets `invites_shared`, shown on Status
  under "Bjud in en vän".

Service worker hm-v3.59.

## Version 3.45: band floor and daily move limit

`src/daily_report.py` adds two rules after the index rules. They run in the
morning sweep and in the 12/21 rescore.
- **Band floor (`hold_band_floor`):** today's band may not fall below the
  highest band a report of the last 7 days reached on its own evidence.
  Such a report has an event of its own with credibility ≥ 7, about
  NATO/EU. The index is raised to the band's base value.
  - The report gets `index_floor` {band, from, model_band, model_index}.
  - A floored report is never a floor source, so the floor runs out 7
    days after the last day that earned it.
- **Daily move limit (`limit_daily_move`):** within the same band as the
  day before, each index moves at most 0.4 a day. A change of band is not
  limited.
- **In the app:** Idag shows `index_floor` under "Om indexet". The
  explanation of the index (Om → "Vad betyder siffran?") describes both
  rules.

Also in this version:
- **Google News breaker:** Google News is switched off for the run after 3
  failed searches in a row.
- **Forces search budget:** the per-base forces searches have 10 minutes.
- **Mid-run save:** the morning run saves the state right after the
  report (`daily_report.checkpoint`, `run_job.py --checkpoint`).
- **Restore:** `app_sync.py restore` (job `restore_reports`, and every
  12/21 run) fetches reports the app has but the state lacks.

Service worker hm-v3.60.

## Version 3.46: migrations through the Worker

The deploy token lacks D1 Edit, so `wrangler d1 migrations apply` was
refused (code 7403). The Worker now applies migrations itself.
- **Bundle:** `scripts/bundle_migrations.mjs` bundles `migrations/*.sql`
  into `src/migrations.js`. The deploy's tests fail when the bundle is
  stale (`--check`).
- **Endpoint:** `POST /api/ingest/migrate` (service token only) applies
  each migration not yet in `d1_migrations`, in order.
  - Each file runs as one batch (a transaction), with its row in
    `d1_migrations`, so wrangler's bookkeeping holds too.
  - Statements are split on `;` at line ends. A `CREATE TRIGGER … END;`
    block is one statement.
  - The answer is {applied, total}, or 500 with the failing file.
- **Deploy:** `deploy.yml` calls the endpoint after each deploy, with
  HOTMONITOR_URL and CF_ACCESS_CLIENT_*.
- **Test:** `scripts/migrate_test.mjs` applies all migrations to an empty
  SQLite database through the Worker's own code.
- **0017_runtime_tables.sql:** adds ai_usage, guest_visits and hit_counts
  (IF NOT EXISTS), the tables the Worker made at runtime.

A new migration now needs only a new file in `migrations/` and
`node webapp/scripts/bundle_migrations.mjs`.

## Version 3.47: weekend mornings without pushes

Pushes have quiet hours, Stockholm time:
- **Weekdays:** 22:00–07:00, as before.
- **Saturdays and Sundays:** 22:00–10:30.

A push due in quiet hours is held in meta `push_deferred`. The `*/30 3-9`
cron sends it at the end of the quiet hours; it runs until 10:30
Stockholm time in winter and summer alike. This also covers the morning
report's push and the missing-report alarm to admins.

`stockholmClock` gains `weekend`. The notification settings say so.
`push_test.mjs` checks the times.

Service worker hm-v3.61.

## Version 3.48: the incident log and map

`src/incidents.py` keeps a log of physical, subversive incidents in Europe
outside Russia and Belarus. It holds seven kinds: sabotage, kabel,
dronare, spionage, hot, gps, paverkan.

**Daily run.** After the report, the day's article pool is narrowed to
incident-like articles (INCIDENT_WORDS, many languages, at most 140). One
light-model call lists the incidents, each tied to its articles' refs.
- **Check:** each incident needs a known kind and a European country (not
  RU or BY). A date in the future becomes today. At least one cited
  article is required, and no source may be blocked.
- **Place:** looked up in `forces/places.json`, else the country's capital
  with precision "land", which the map draws as a ring.
- **Merge:** the same kind, country and place within 3 days is one
  incident, with the sources joined.
- **Storage:** the log is `data/incidents.json`.

**Pushed to the app** with `PUT /api/ingest/incidents` into `incident_maps`
(migration 0018), and served by `GET /api/incidents` (guests too).

**History.** `config/incidents_history.json` holds:
- 23 dated cases 2022–2026, from Wikipedia's compilation and the CSIS
  brief, with their own sources;
- the CSIS totals: 52 attacks Jan 2022 – Mar 2025, per year and per target;
- the IISS finding, an almost fourfold rise 2023–2024; the full IISS paper
  could not be read automatically.

**Jobs:**
- `incidents` runs a fresh search;
- `incidents_backfill` reads the saved reports' events and also_reported
  in batches;
- `repush` sends the log too.

**App** (Karta → Incidenter, `#/karta?v=inc`):
- kind chips that filter;
- 30 days / 90 days / 1 year / all;
- monthly stacked bars with a two-handled slider and date fields;
- a comparison with the equal period before: two mini maps, and countries
  shaded red for more and blue for fewer;
- hot spots with deltas;
- a list of incidents with attribution badges and sources;
- the CSIS/IISS history;
- an optional Ukraine filter, off by default.

Idag shows a card with the last 7 days against the 7 before. Om names
CSIS, IISS and Wikipedia as sources.

Service worker hm-v3.62.

## Version 3.49: ACLED in the incident log, and a quieter schedule

**ACLED** (`src/acled.py`, jobs `acled`, `acled_backfill`, `acled_check`):
- signs in with OAuth (`POST acleddata.com/oauth/token`, password grant,
  client_id `acled`) with the GitHub secrets `ACLED_EMAIL` and
  `ACLED_PASSWORD`; without them the job ends quietly;
- reads `GET acleddata.com/api/acled/read` for the log's European countries
  without Russia, Belarus and Ukraine, event types Explosions/Remote
  violence, Strategic developments and Violence against civilians;
- keeps an event only when its text names sabotage, drones, airspace,
  espionage, cables, GPS jamming, arson or Russia, maps it to the log's
  kinds and adds it with `origin: "acled"`, `acled_id`, ACLED as the source
  and no ACLED notes text (ACLED's terms: attribution, no passing on of the
  dataset);
- runs after the incident step in the daily job (last 60 days);
  `acled_backfill` loads 2022 to today once, year by year;
- `data/acled.json` keeps each run: rows, kept, added, newest event date
  (the account tier's delay shows there).

The app labels such incidents "ACLED"; Om names ACLED as a source.

**Schedule** (Stockholm): daily 04:00; authorities 07:00 and 16:00 (was
17:00); trends 08:30, 12:30 and 16:30 (21:30 dropped); thread monitor
12:00 and 16:00 (was 21:00); the Telegram log 06-22 only (each run reads 36
hours back). Nothing runs at night before the daily report.
`DISPATCH_CRON` `0 2,3,5,6,10,11,14,15 * * *`, `DISPATCH_CRON_HALF`
`30 6,7,10,11,14,15 * * *`.

Service worker hm-v3.63.

## Version 3.50: a tighter Idag

- "Hotläget" first, the date under it, the buttons on the same row.
- Under the index, three tiles (`quickTiles`): Russia's courses of action
  (`#/handlingsalternativ`), the Swedish authorities and Nato
  (`#/myndigheter`, items fresh in 24 h) and incidents (`#/karta?v=inc`,
  the last 7 days against the 7 before). They replace the courses link and
  the incident card; the authorities, which were only under Mer and in the
  assessment box, are one tap from Idag.
- "Nytt i appen" (Version 3.49): a card with the new functions until it is
  opened or closed (localStorage `hm-features-seen`).

Service worker hm-v3.65.

## Version 3.51: ACLED's aggregated data under Incidenter

The account's Open tier answers 403 on every API read, so ACLED's
aggregated Europe file (downloaded from the website, weekly counts per
country, region and sub-event) is loaded once: `python3 src/acled.py
aggregate FILE.xlsx` writes `data/acled_agg.json` - four groups (drone
strikes, disrupted weapons, explosives, property destruction), the log's
countries without Ukraine, Russia, Belarus, Armenia and Azerbaijan, by
month, country and region with ACLED's centroid. The incident payload
carries it as `acled_agg` ({source, since, through, cats, regions:
[cc, region, lat, lon], rows: [month, cc, region index, cat, events]}).
The app shows "Bredare bakgrund enligt ACLED" under Incidenter: groups,
yearly stacked bars, the last 12 months against the 12 before per
country, the regions with most, and ACLED as the source. Kept apart from
the log; it has no event text. A newer file: run `aggregate` again.

Service worker hm-v3.66.

## Version 3.52: ACLED's regions on the incident map

A toggle under the incident map ("Visa ACLED:s regioner på kartan", URL
`a=1`) draws a dashed ring per ACLED region with events in the chosen
period (whole months), sized by the count and coloured by the group with
most; the group buttons in the ACLED section filter the layer too. Tapping
a ring shows the region, the months and the count per group under the map.
The incident dots stay on top. Service worker hm-v3.67.

## Version 3.53: new functions always show

The 3.49 card remembered a date, so a function added or changed later the
same day stayed hidden. Now each function is remembered as seen by its id
and a hash of its title and text (localStorage `hm-features-seen-v2`): a new
or changed row in features.js shows again. Idag: a card with a glowing
"N nya funktioner" button (opens the menu), "Alla funktioner", × and up to
three rows that each go to the function. The Mer tab's badge adds the
unseen functions, and Mer → Funktioner glows with the count. Rule: every
new or changed function gets a row (or an updated text) in features.js.
Service worker hm-v3.68.

## Version 3.54: the base card and deeper zoom on the forces map

- Zoom to `FULL.w / 2000` (about 8 km across). Below `MIN_W * 6` bases are
  not grouped; bases within 16 screen px spread on a small ring with a line
  to the true point (`.fspider`).
- The base card: status, name, a thumbnail; the short description; a facts
  grid (status, latest attack, number of systems, units); attacks and
  follow-ups; "Bestyckning" - one row per system (`baseKit`) from the
  base's own list, the weekly Wikipedia reading and the equipment of the
  units based there (unit_ids, units whose garrison is the base), with the
  catalogue's picture, role, "via" unit and the number from
  `survey.counts`; units (`baseUnits`, the same unit in two spellings
  once); changes; links (sources, Wikipedia, Wikidata, Commons).
- `src/forces_survey.py` asks for `counts` (equipment -> number as the
  article writes it, only listed equipment, never guessed); surveys made
  before the counts are due again.

Service worker hm-v3.69.

## Version 3.55: "Viktigast i dag" as a button, clearer frames

- `topBox(r, top, date, archived)` replaces the static box. `topEvents()` matches the
  sentence (`executive_sv.top`) and `top_development` against the day's events on word
  stems (first five letters, four letters or more, Swedish against `title_sv`/`summary_sv`,
  English against `title`/`detail`). Events with at least half the best match (minimum 2)
  are shown, at most three; with no match, the highest-scored event. Open state is kept in
  `openBoxes` under `top`.
- Each event shows its title (a link to the event), `summary_sv` and a `details` "Originallänkar
  (n)" with the articles, opened via `openExternal`.
- CSS tokens `--tap-line` and `--tap-shadow` frame what can be tapped: `.ibox`, `.qtile`,
  `.btn`, `.chip.big`, `.icon-btn`, `.head-link`, `.linkbtn` (not `.inline`), and the round
  `.ibox-chev`.
- Fix: `whatsNewCard` no longer appends a `null` child (it showed the text "null").

## Version 3.56: counts from satellite images on the forces map

- `webapp/public/forces/observed.json` is hand-kept: `{observed: [{base (db_id or id), date
  (of the image), counts {system id: "n"}, note?, source {outlet, url}, partisan}]}`. Open
  analyses only (AviVector, AMK Mapping, Ukrainian and Western media); never Russian state
  media or Telegram. Ukrainian sources carry `partisan: true` and show "partsinlaga".
- `loadForceCatalogue()` reads it into `cat.observed` (newest per base). `baseKit()` sets
  `obs`/`obsDate` per system and sorts those first; the card shows "satellit <month year>"
  under the number, and a line with the image date, note and source under the list.
  A Wikipedia count shows the year it refers to (`survey.as_of`).

## Version 3.57: the morning report at 03:00, and it waits for the main model

- `RUN_JOBS.daily.hours` is `[3]`; `DISPATCH_CRON` is `0 1,2,5,6,10,11,14,15 * * *` (worker.js
  and wrangler.jsonc); GitHub's fallback cron is `0 1,2 * * *` with `--at 3 daily`.
- `daily_report.py`: when the main model cannot take the sweep, it is tried again after
  `SWEEP_MAIN_WAITS` seconds (default 240 and 480) before the reduced sweep on the reserve
  model (at most four events). The reduced sweep had taken six of the eleven mornings
  21 Nov - 1 Dec (503 overload, once 429). Tests set `SWEEP_MAIN_WAITS` empty.
- The workflow's `timeout-minutes` is 90 (was 60: the morning run was stopped at 60 minutes on
  21, 27 and 30 Nov, and the steps after the report were lost). `RUN_JOBS.daily.maxMinutes` 60;
  the missing-report retries are at 04:30 and 06:00 (`REPORT_RETRY_AT_MINUTES`), not while a
  run started within `RUN_STILL_GOING_MS` (95 min).
- `config/feeds.json`: eight feeds added after `run_job.py feeds_check` (Svenska Yle, LRT English,
  Notes from Poland, OSW, Euractiv, Naval News, Breaking Defense, Ukrainska Pravda); 38 in all.

## Version 3.58: no Russian Wikipedia in the forces data

- `ru.wikipedia.org` is in `blocklist.BLOCKED_HOSTS`, so `forces_db_check` refuses it as a source.
- `config/forces_db`: every ruwiki link removed. 99 bases whose only source it was keep name,
  position and the units that have their own source, with `position_only: true` and the
  status "bara position känd"; 175 units with only ruwiki behind them are removed
  (Östersjöflottan stays, sourced to English Wikipedia).
- `forces_survey.WIKI_LANGS` = en, uk, pl, de, fr, sv (never ru); a survey read from ruwiki
  is due again. `forces_db_images` reads English article images only.

## Version 3.59: the weekly brief ("Veckoorientering")

A signed-in person (not a guest) builds a brief of at most three A4 pages for a period of
1 to 31 days, at `#/veckorapport` (under Mer).

- `GET /api/brief/source?from=&to=` (users; the job's check reads the same at
  `GET /api/export/brief-source`, where Access takes the service token):
  the period's material from D1 as one list per section, `{from, to, days, reports,
  courses_changed, incidents_before, sections: {index, events, updates, assessment, courses,
  authorities, incidents, forces, strikes, narratives}}`. Each item is
  `{id, date, title, text, refs: [{outlet, title, url, date}], countries, tags, places, lat,
  lon, score, ...}`; the report's large parts (operator traces) are not read.
- `POST /api/brief`: `{from, to, audience: egen|ledning|grupp, title, question, focus: [label],
  mail, courses_changed, incidents_before, sections: {key: {mode: med|fokus, image, articles,
  items}}}`. Checked and trimmed (`cleanSpec`: at most 40 items per section, 600 kB), saved in
  `briefs` (migration 0019, also made at runtime), and `.github/workflows/brief.yml` is
  dispatched with `brief_id`. At most 5 a day per reader, 15 per admin (429). 201 `{id, status}`.
- `GET /api/brief`: the person's last 20. `GET /api/brief/<id>`: status
  (`queued | running | done | failed`; queued or running for more than 25 minutes reads as
  failed), `title, pages, mailed_at, error`. `GET /api/brief/<id>/pdf`: the PDF (own briefs;
  admins all).
- The job (service token): `GET /api/export/brief/<id>` gives the choices and the person's
  address; `PUT /api/ingest/brief/<id>` takes `{status, error, title, mailed, mail_error}` as
  JSON, or the PDF itself (`Content-Type: application/pdf`, `X-Pages`, at most 1.9 MB).
- `src/brief.py`: one model call (`BRIEF_MODEL`, else the third model, then the light one;
  never the main model's 20 a day) writes the conclusion, three key judgments each with one
  word from the scale Bekräftat, Mycket sannolikt, Sannolikt, Möjligt, Osannolikt, Mycket
  osannolikt, what we know and do not know, indicators and the outlook. Without a model the
  brief is made from the material's own text and says so. Page 1: conclusion, index, judgments.
  Page 2: map and charts, focus sections first, then the rest as headlines. Page 3: courses of
  action, indicators, the numbered sources with outlet, title, date and link, and the method.
  Every included item keeps at least one original article as a reference. Each page has a fixed
  height; Chrome measures them and a page that runs over is shortened step by step on its own
  (shorter texts, fewer items, no figure) until all three fit.
- `brief.yml` with `check: FROM:TO` makes a test brief from the app's data with the default
  choices and keeps it as the run's artifact; nothing is saved or mailed.


## Version 3.60: the day's brief button and the Russian narrative summary

- Idag: a "Dagens brief" button at the far right of the index box opens the report's
  `executive_sv` (the Super Executive mailed every morning) in a sheet. No new data.
- The "new features" card on Idag starts folded; opening it marks every listed feature
  seen (localStorage), so it is gone on the next visit.
- `trends.py` asks the summary call for `ru_brief`: `summary_sv` (5–8 sentences) and 3–5
  `themes` {`title_sv`, `text_sv`, `examples` 1–3 {`id`, `quote`, `quote_sv`}}. Examples are
  checked against the day's Russian items; a quote that is not word for word in the post is
  dropped; `where`, `url`, `published` and `metric_sv` come from the item, not the model.
- Stored in `trend_summaries.ru_brief` (migration 0020); `GET /api/trends?side=ru` returns
  it as `brief` (guests get no examples). Links are only `https://t.me/...`.
- The brief's `narratives` section reads the period's `ru_brief` rows: the newest summary
  and each theme once (newest first), with up to three `quotes` {`quote_sv`, `quote`, `where`,
  `date`, `url`}. In the PDF the quotes stand as Russian claims with channel, date and link,
  never in the numbered source list.

## Version 3.61: the weekly brief for guests, download or mail

- With PUBLIC_READ on, guests reach `/api/brief*` (`guestBriefRoute`): POST needs the app's
  Origin and counts against the guest write limit per IP. Guest briefs have owner `guest`;
  all guests together make at most `GUEST_BRIEFS_PER_DAY` (20) a day; a guest's brief is read
  by its id only, and `GET /api/brief` gives a guest `[]`.
- POST `/api/brief` takes `mail_to` beside the spec (never in it). With `mail`, the address
  is the one given, else the account's own; a guest must give one. Stored in
  `briefs.mail_to` until the mail is sent or fails, then cleared; `mail_hash` (SHA-256)
  limits one address to `MAILS_PER_ADDRESS_PER_DAY` (3) mails a day (migration 0021).
- `/api/export/brief/<id>` returns `mail_to` (no longer the owner's address); `brief.py`
  mails there.
- The app: the review step asks Ladda ner, Maila or Båda. A guest's address can be kept in
  localStorage (`hm.briefMail`) on that device only; "Registrera dig" leads to the login,
  where asking for an account stores only the address.
- The date fields no longer redraw the step on change (that ate the first tap on Nästa);
  the nav sticks to the bottom; a bar under the steps moves through the ten sections.
- Dagens brief: a sticky head with a close button, coloured section headings; sheets use
  `90dvh` so their top is not cut off on phones.

## Version 3.62: own report or presentation

- "Skapa egen underrättelserapport" is the first item in Mer and the last in Dagens brief;
  both open `#/veckorapport` (now titled "Egen underrättelserapport").
- The spec takes `format`: `pdf` (default) or `pptx`. `briefs.format` (migration 0022) is
  returned in the list and status. `src/brief_deck.py` builds the presentation from the same
  material and model text: title and conclusion, threat index chart, judgments, map (Chrome
  screenshot of the PDF's map), events in focus, strikes chart, Russian narratives (quotes
  as claims, linked, never numbered), known/unknown/indicators, sources. Each slide only when
  its material was chosen.
- `PUT /api/ingest/brief/<id>` takes the presentation with its content type
  (`application/vnd.openxmlformats-officedocument.presentationml.presentation`; checked as a
  zip); `GET /api/brief/<id>/pdf` serves it as an attachment `.pptx`. The mail attaches it.
- `brief.py --sample out.pptx` / `--check FROM:TO out.pptx` make a presentation.

## Version 3.63: how often it works, and the report archive

- Every job run by `schedule/run_job.py` reports its runs, also the quiet ones (`PUT
  /api/ingest/runs/<id>` now takes any job name). The status lights still cover the four
  scheduled jobs.
- `PUT /api/ingest/reads` (machine): `{reads: [{source, kind, ok, items, error}]}`, at most
  400; summed per day and source in `source_reads` (migration 0023), kept 120 days. Sent by
  `feed_prefilter.fetch_all` (each RSS feed, kind `rss`) and `trends.run` (each narrative
  source, kind `trends`).
- `GET /api/admin/status` adds `reliability`: per job the runs of the last 30 days (ok,
  partial, failed, hung), per source reads and failures (worst first, last error, failing
  now), and the briefs (made, done, failed, mailed, mail failures, presentations, guests,
  downloads, shared).
- Briefs: `share` in the POST body (default true) sets `briefs.shared`; `downloads` counts
  file fetches. `GET /api/brief/archive?q=&sort=new|period|popular&format=pdf|pptx`, for
  everyone (guests too): finished shared briefs, never the maker or the address. A shared
  brief's file can be fetched by anyone with its id. Page `#/rapportarkiv`, a row in Mer.

## Version 3.64: Gör rapport in the index box

- The index box on Idag has two stacked buttons to the right of the figures: "Dagens brief"
  (the Super Executive sheet) and "Gör rapport" (a link to `#/veckorapport`). The box is a
  little tighter (padding, figure size). No new data.

## Version 3.65: more open sources on the bases, the 01:30 night, a safer morning

**Bases.** `src/forces_osint.py` reads, per base, without model calls:
- Wikidata (P137 operator, P466 occupant without end time, P571 inception), labels in Swedish or English;
- Google News: satellite-image news (`"<name>" satellite …`), and analysis from OSW, RUSI, IISS, CSIS, FOI and ISW (site queries);
- Militarnyi's WordPress search (kind `anfall`, `partisan: true`);
- FAS's WordPress search (kind `karnvapen`) for missile and naval bases and bases with strategic systems.

Items pass `blocklist.blocked` (no Russian state media, no Telegram); a headline must contain the base's name. Ukrainian outlets get `partisan: true`. Each base's `osint` is `{date, wikidata: {label_en, operators, occupants, inception}, items: [{kind, outlet, title, url, date, partisan}]}` with at most 6 items per kind; `forces.merge` keeps it. The state's `oryx` is `{date, url, total, categories: [{name, name_sv, total, destroyed, damaged, abandoned, captured}]}` (Russia only); `payload()` passes it on.

Modes: `full` (every base; the job `forces_osint_full`, run once), `nightly` (Oryx plus the 40 bases read longest ago, each re-read after 14 days; the job `night`), `check` (one base, nothing saved). A base whose sources met an error is due again the next night; a source that fails 8 times in a row is left for the rest of the run. Each source's reads go to `PUT /api/ingest/reads` (kind `web`).

**The night run.** The job `night` runs at 01:30 Stockholm: `RUN_JOBS.night` (`minute: 30`) in the Worker, with the half-hour dispatch cron now `30 0,6,7,10,11,14,15,23 * * *` (also in wrangler.jsonc), and the fallback cron `30 23,0 * * *` with `--at 1` in scheduled-jobs.yml.

**Models.** When the main model is overloaded or spent, `ask_model` tries `FLASH_CHAIN` (default gemini-3.7-flash, gemini-3.6-flash, gemini-4-hydrogen; only the ones the key lists) before the light model. Any call on the main model does this, `fallback=False` included. A chain model that fails is skipped for the rest of the process. An answer from the chain does not count as a reserve answer (`fallback: false` in `MODEL_CALLS`).

**Alarms.** The morning report prints `! Reducerad rapport: …` when the reserve model wrote the sweep or it has fewer than 4 events. The run is then `partial`, and `ingestRun` pushes an alarm to the admins. A workflow step with `if: cancelled()` runs `run_job.py --cancelled`, which reports the run under way (`$RUNNER_TEMP/hm_current_run.json`) as `failed` with a warning. This step is in scheduled-jobs, trends and authorities.

## Version 3.66: actors in the incidents

`src/entities.py` reads the incident log (`data/incidents.json`) and the morning reports' events (`reports/*_report_data.json`). Only items with at least one source that passes the blocklist are read. The light model gets 25 items per call and lists the persons, companies (`foretag`), organisations and vessels (`fartyg`) that the text ties to suspected hostile or illicit activity, with:
- role: `misstänkt`, `gripen`, `åtalad`, `dömd`, `sanktionerad` or `kopplad`;
- nationality: ISO-2, or null;
- `basis_sv`.

Victims, witnesses, journalists, analysts and officials who only comment or act in office are excluded, as are countries themselves. A name not found in the item's text or its source headlines is dropped. Each item is read once (`done`). The morning run reads at most 4 calls of new items after the incident log. The job `entities_backfill` reads up to 40 calls.

**Mention:** `{name, key, type, role, nationality, basis_sv, item, date, kind (incident|event), title, sources: [{outlet, title, url}] (max 3)}`. `key` folds spelling, case, accents and company suffixes.

**Storage and access:**
- `PUT /api/ingest/entities` (machine) stores `{date, updated, note, mentions}` in `entity_maps` (migration 0024; kept for a week). Blocked sources are refused.
- `GET /api/admin/entities` (admins only, `no-store`; the service worker never caches /api/admin/) returns the latest document.
- `POST /api/admin/entities/export` with `{from, to, count, format}` writes an `entities_export` row to the audit log.

**App:** `#/aktorer` is admin-only and reached only from the function list. It groups the mentions in a period by `key` and ranks them by the number of distinct incidents and events. Filters: type, minimum count and name. The chosen rows export as a file:
- JSON: `schema: "hotmonitor.actors/1"`, `period`, `entities: [{name, aliases, type, nationalities, roles, mentions, first_seen, last_seen, appearances: [{date, kind, title, role, basis_sv, sources}]}]`. This is the format a later API to another system will serve.
- CSV: semicolon-separated, UTF-8 with BOM.

## Version 3.67: the Telegram log on the Worker's schedule

GitHub's own hourly cron for telegram.yml ran about once a day. Now:
- **Worker schedule:** `RUN_JOBS.telegram` starts it every hour 06–22 Stockholm, with `DISPATCH_CRON` now `0 1,2,4-21 * * *` (also in wrangler.jsonc).
- **Inputs:** a `RUN_JOBS` entry with `inputs` is dispatched with just those (`{job: 'collect'}`). telegram.yml has no `test` or `at` input.
- **Fallback:** telegram.yml keeps GitHub's cron three times a day (`17 6,12,18 * * *` UTC). The log is idempotent, so a double run does no harm.
- **Status page:** `runsStatus` reads each job's latest run with its own query, so the hourly log cannot push the morning report out of the 30 most recent.


## Version 3.68: Oryx refused is a note

Oryx (Blogspot) mostly answers 429 or 403 to GitHub's runners. `forces_osint.oryx` now prints such a refusal without a leading "!". It is not a warning line, so the night run is not reported as `partial` for it. It is still counted as a failed read in `source_reads`, and the next night tries again. Any other error is still a warning.


## Version 3.69: locked workflows

Security hardening of the GitHub workflows and the app's headers. No change to the API.
- **Pinned actions:** every `uses:` names a commit SHA with the version as a comment (`actions/checkout@<sha> # v4.4.0`). Dependabot (`.github/dependabot.yml`) proposes updates weekly for github-actions, pip and npm.
- **Least privilege:** every workflow has a `permissions` block (`telegram.yml` and `invites.yml` got `contents: read`). Checkout uses `persist-credentials: false` everywhere except `scheduled-jobs.yml`, which pushes images to the repo.
- **Host key:** `schedule/fetch_state.sh` writes GitHub's published ed25519 host key to `known_hosts` instead of trusting `ssh-keyscan`.
- **deploy.yml:**
  - `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set only in the "Secrets present" and "Deploy" steps.
  - `npm ci --ignore-scripts`: no package runs install scripts.
  - "No secrets in the repo" runs `webapp/scripts/secrets_check.mjs` (with `--self-test`) before the deploy. It reads every tracked file and fails on Google, GitHub, AWS, Slack and sk- keys, private keys, Cloudflare Access secrets, long bearer tokens, and e-mail addresses outside the test domains. Findings print masked. A line with `secrets-check: allow` is skipped.
- **Headers** (`public/_headers`): `Strict-Transport-Security: max-age=31536000` (no includeSubDomains or preload) and `Cross-Origin-Opener-Policy: same-origin`.

## Version 3.70: dependency updates (Dependabot)

Merged one at a time, each tested in Actions after it reached main:
- **GitHub actions to v7** (checkout 7.0.1, setup-python 7.1.0, setup-node 7.2.0, upload-artifact 7.0.2), still pinned to SHAs. They run on Node 24, so the Node 20 warning is gone. setup-node's package cache is off in deploy.yml (`package-manager-cache: false`).
- **wrangler 4.170.0.**
- **requirements.txt:** httpx >= 0.29, Pillow >= 13 (both were already installed; only the floor rose) and google-genai 3.x.
- **google-genai 3** sends with httpx2, whose `TransportError` does not subclass httpx's. `common.transport_errors()` returns both, so a dropped connection is still retried (tests/test_common_transport.py).
- **Test runs** (`run_job.py --test`, quiet jobs too) now print "Push access to the code repo" as well. It is a dry-run push with checkout's token, which the morning run uses for its images.


## Version 3.71: cyberattacks by their effect; fewer false "partial"

**Cyber in the index scale** (`config/methodology.json` version 4, `index_anchors` and `index_scoring_note`):
- Each of bands 2 and 4-9 has a "Cyber:" sentence. A cyberattack is scored as the physical act of the same effect. Intrusion, data theft and DDoS on websites are band 2. Reversible disruption is band 4. Attributed pre-positioning in critical infrastructure is band 5. Brief or local disruption is band 6. Physical effect without fatalities (power, water, hospitals, rail, ports, physical damage) is band 7. Fatalities are band 8. Sustained attacks on national infrastructure are band 9.
- It moves the band only when Russia's responsibility is attributed (a government or security service, or two independent tier 1-2 sources) and the effect is confirmed. A hacktivist claim never counts. An unclear effect gives the lower band.
- `daily_report.BAND_CONDITION_WORDS[7]` also accepts cyber effects (power outage, blackout, outage, knocked out, taken offline, physical effect/damage, strömavbrott, driftstopp, slogs ut). Band 8 already needs a fatality word.
- The app's `INDEX_SCALE` (Om) shows the same rows in Swedish. Tests: `tests/test_cyber_scale.py`.
- Event scores are unchanged: they measure credibility, not severity.

**Warnings:**
- `common.ask_model`: the flash chain's switch to another Gemini model, and a light model handing its call to another Gemini model, print "Note:" instead of "!". The run is no longer `partial` for them. The main model stepping down to a lighter model, and any reserve outside Gemini, are still warnings.
- `acled.fetch`: a 403 (the account tier gives no event data) prints a note. 401 and other errors are still warnings.


## Version 3.72: Cyberbedömning in the weekly brief

A new brief section, `cyber`, in `SECTION_KEYS` (webapp/src/brief.js), `BRIEF_SECTIONS` (app.js, default `med`), and `SECTION_LABEL`/`PAGE2` in src/brief.py (page 2, after the events). The presentation has a slide of its own (src/brief_deck.py).

**Source** (`briefSource`): the period's events whose topics include `IT-hot`, or whose text is about cyber (`isCyber`), plus authority items about cyber. Each item is `{..., value: band|null, tags: ["Cybernivå N: basis"]}`. They are sorted by level, then credibility.

**Level** (`cyberLevel(text)`): the cyber rows of the index scale (Version 3.71), read from the item's own text. Rules are checked in this order:
- a hacking group's claim with no government or agency attribution: 2;
- fatalities with physical effect: 8 when attributed, else 6;
- physical effect (power or water outage, systems knocked out, physical damage): 7 when attributed, else 6;
- DDoS: 2;
- disruption: 6 when attributed, else 4;
- intrusion without disruption: 5 when attributed, else 2;
- an attributed cyberattack whose effect the text does not give: 5 (the lower band);
- otherwise no level, and the item is left out. A warning, a visit or a new unit that only mentions cyber is no cyber event.

The level is a reading of the text, marked preliminary in the app. The model sees it in the brief prompt.

**PDF:** each item shows its level after the title. The heading says "nivå enligt cyberskalan, läst ur texten". Tests: `webapp/scripts/brief_test.mjs` (levels) and `tests/test_brief.py` (PDF and slide).



## Version 3.73: FIRMS gives up when it is down

On 19 Dec 2026 FIRMS answered nothing. Every request waited 60 s, and the morning run's forces check went on until GitHub's 90-minute limit stopped it. The report had been saved at 03:13, but the run was reported as failed.

- `forces_firms._fetch` counts failed requests in a row. After `FAIL_LIMIT` (3) it raises `FirmsDown`, and `run` prints one warning and returns.
- Nothing is marked as checked, so the attacks are checked on the next run. A successful request resets the count.
- The request timeout is now 30 s.
- Tests: `tests/test_firms_down.py`.



## Version 3.74: external noise is a note, not a "partial"

Every morning run from 15 to 23 Dec 2026 was marked partial, although each report was complete. The cause was external services:

- Google News answered 429 or 503 to single searches, mostly in the forces base sweep, and was then switched off for the rest of the run.
- ACLED answered with an empty body. This is the account tier without event data, like the 403 handled in 3.71.
- An OpenStreetMap facility lookup failed. The place keeps its town position.

These now print `Note:` instead of `!`, so they are kept in the log but not in the run's warnings. ACLED's empty answer gives the status `no_data`.

The following still make a run partial: a "reducerad rapport", the reserve model, a survey call that failed, a feed that failed, and FIRMS that is unreachable. Checked against the warnings stored for the last 10 days: only the 16 Dec morning run (its survey call failed) and the authorities run on 14 Dec (MCF feed timeout) would still be partial.

Tests: `tests/test_fewer_partials.py`.



## Version 3.75: structured metadata on events, new feeds

The morning report's own model call (no extra calls) gives each event these fields, which `src/event_meta.py` checks in `app_data.enrich_events`:

| Field | Content |
|---|---|
| `occurred` | `YYYY-MM-DD`, the day it happened: on or before the report day and at most 60 days earlier, else null. |
| `attribution` | `{attributed_to, by, by_name, confidence}` or null. `by` is one of regering, underrättelsetjänst, åklagare, polis, militär, internationell organisation, medier, självtillskrivet, ingen. `confidence` is one of bekräftad, sannolik, misstänkt, påstådd, ingen. The key is `attributed_to`, not `actor`, because the worker's guest pseudonymization drops `actor` keys. |
| `weapons` | At most 6 names, one spelling each (Ch-101 → Kh-101). |
| `casualties` | `{killed, injured}`, whole numbers or null; null for the whole field when both are null. |
| `statements` | At most 4 `{who, role, country, date, kind, quote, refs}`. `kind` is one of hot, anklagelse, attribution, förnekelse, besked, varning, krav. `refs` are the event's verified article ids; a statement without one is left out. |
| `actors` | At most 8 `{name, type, role, nationality, organisation, aliases, basis_sv, sanctioned_by}`. Vessels also have `imo` (7 digits), `mmsi` (9 digits) and `flag`. A name found in none of the event's texts is left out. |

Older events do not have these fields.

**Kept every run.** After the incidents, `event_meta.run_safe()` rebuilds `data/event_meta.json` (`{updated, events, statements}`) from all reports. Then `entities.run_safe()` runs:

- `entities.from_events` takes the actors of events that have `actors` straight from the report and marks those events as read, so the light model reads only the incidents and the older events.
- `canonical_keys` joins spellings of the same actor through `aliases`.
- The upload to the app carries `statements` (at most 3000).

**App**
- The event page has an "Uppgifter" box.
- `actors` are shown only to admins. `GET /api/reports/:date` removes them for everyone who is not an admin, guests included.
- The actor page shows organisation, IMO and sanctions, and has a statements list that follows the chosen period and is exported as JSON (`hotmonitor.statements/1`) or CSV.
- The actor export is now `hotmonitor.actors/2`, with `organisations`, `imo`, `mmsi`, `flag` and `sanctioned_by`.

**Feeds**
- Politico Europe is out: it has answered 403 since 22 Dec, and Google News still finds Politico.
- In, all at tier 3: Anadolu Ajansı (Europe desk), Militarnyi, UK Defence Journal and Euromaidan Press.
- Dead candidates are removed. The new outlets are in `config/outlet_tiers.json`.

Tests: `tests/test_event_meta.py` and `webapp/scripts/auth_test.mjs` (actors are admin-only).



## Version 3.76: statements and event facts in the weekly brief

- **Source:** `briefSource` (webapp/src/brief.js) also reads the events' `occurred`, `attribution`, `weapons`, `casualties` and `statements`.
- **Statements:** each statement becomes an item in the new section `statements` ("Uttalanden"):
  - `title` is who and their role, and `text` is the quote;
  - `tags` holds the kind (Hot, Varning …) and the event's title;
  - `refs` are the statement's own articles.
- **Event facts:** an event item gets `facts`, one line made by `eventFacts`: inträffade, utpekad, vapen, dödade/skadade. `cleanSpec` keeps `facts`.
- **App:** `SECTION_KEYS`, `BRIEF_SECTIONS` (selected by default, `med`) and `BRIEF_DEFAULT_MODE`.
- **PDF (src/brief.py):**
  - `SECTION_LABEL` and `PAGE2` (after Cyberbedömning) and `DEFAULT_MODES` have the new section;
  - each statement is shown as a quote with its kind;
  - an event's facts are shown under its title;
  - the model prompt has the facts, and statements are marked as quotes, not facts.
- **Presentation (src/brief_deck.py):** an "Uttalanden" slide.
- **Data:** statements exist from 28 Dec 2026 onward.

Tests: `webapp/scripts/brief_test.mjs` and `tests/test_brief.py`.
