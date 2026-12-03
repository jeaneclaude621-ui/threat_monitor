// Data layer: reports, the signed-in user and operator assessments, with an
// offline outbox so a swipe made without coverage is uploaded later.
// Shapes follow webapp/CONTRACT.md.

const ME_KEY = 'hm.me';
const OUTBOX_KEY = 'hm.outbox';
const READS_KEY = 'hm.readsOutbox';
const READ_CACHE_KEY = 'hm.reads';

export class AuthError extends Error {}
// The email is verified but the app does not let it in (removed or never added).
export class DeniedError extends AuthError {}
export class OfflineError extends Error {}
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: keep in memory only */ }
}

export function uuid() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function getJSON(url, opts = {}) {
  let res;
  try {
    res = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' }, ...opts });
  } catch (e) {
    throw new OfflineError(String(e));
  }
  if (res.status === 401) throw new AuthError(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    // Cloudflare's own error pages (1027: the daily quota is used up, or an
    // overloaded origin) are HTML with a 429 or 5xx: not a login problem.
    if (res.status === 429 || res.status >= 500) {
      let text = '';
      try { text = await res.text(); } catch { /* the status is enough */ }
      throw new HttpError(res.status, /\b1027\b/.test(text) ? 'Cloudflare 1027 (kvoten slut)' : `HTTP ${res.status}`);
    }
    // An expired Access session answers with a redirect to its login page.
    throw new AuthError('not json');
  }
  const body = await res.json();
  if (res.status === 403) {
    const reason = String((body && (body.reason || body.error)) || '');
    if (/not[_ ]allowed|not in users|inactive/i.test(reason) || String(url).startsWith('/api/me')) {
      throw new DeniedError(reason || 'not allowed');
    }
    throw new HttpError(403, reason || 'Åtgärden är inte tillåten');
  }
  if (res.status === 503 && body && body.error === 'offline') throw new OfflineError('offline');
  if (!res.ok) throw new HttpError(res.status, (body && body.error) || `HTTP ${res.status}`);
  return body;
}

export const store = {
  me: null,
  index: null,           // [{date, threat_index, threat_index_30d, top_sv}] newest first
  reports: new Map(),    // date -> normalized report
  assessments: [],       // all rows, plus local pending rows
  outbox: lsGet(OUTBOX_KEY, []),
  stale: false,          // true when showing cached data because the server was unreachable
  updates: [],           // live feed rows, newest first
  notices: [],           // active announcements from admins, newest first
  reads: new Set(lsGet(READ_CACHE_KEY, [])), // item ids I have read (events and updates)
  lastVisit: null,       // my previous visit, from the server
  readsOutbox: lsGet(READS_KEY, []),
  refreshedAt: null,
};

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }
function emit() { for (const fn of listeners) fn(); }

export function isAdmin() { return !!store.me && store.me.role === 'admin'; }

// Version 3.17: read without logging in. Read marks stay on the device.
export function isGuest() { return !!store.me && store.me.role === 'guest'; }

// S5: the service worker keeps API answers for offline use. When who is
// signed in changes (guest -> admin, logout, another account), drop them,
// so one person's data does not linger for the next on a shared device.
const who = (me) => (me ? `${me.role || ''}|${me.email || ''}` : '');
function clearDataCache() {
  store.reports.clear();
  store.index = null;
  try {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (sw) sw.postMessage({ type: 'hm-clear-data' });
  } catch { /* no service worker: nothing cached */ }
}

export async function loadMe() {
  try {
    const before = lsGet(ME_KEY, null);
    store.me = await getJSON('/api/me', { cache: 'no-store' });
    if (before && who(before) !== who(store.me)) clearDataCache();
    lsSet(ME_KEY, store.me);
    store.stale = false;
  } catch (e) {
    const cached = lsGet(ME_KEY, null);
    if (e instanceof OfflineError && cached) {
      store.me = cached;
      store.stale = true;
    } else if (e instanceof OfflineError && navigator.onLine) {
      throw new AuthError('unreachable');
    } else {
      throw e;
    }
  }
  emit();
  return store.me;
}

// Views ask for the same data at the same time; one request serves them
// all instead of each starting its own (startup made ~50 report fetches).
const inflight = new Map();
function once(key, fn) {
  if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
  return inflight.get(key);
}

export async function loadIndex(force = false) {
  if (store.index && !force) return store.index;
  return once('index', async () => {
    const list = await getJSON('/api/reports');
    store.index = [...list].sort((a, b) => (a.date < b.date ? 1 : -1));
    return store.index;
  });
}

const arr = (v) => (Array.isArray(v) ? v : []);

function normalize(r) {
  const events = arr(r.events).map((e, i) => ({
    ...e,
    id: e.id || `${r.date}-e${i + 1}`,
    topics: arr(e.topics),
    countries: arr(e.countries),
    articles: arr(e.articles),
  }));
  return { ...r, events };
}

export async function loadReport(date) {
  if (store.reports.has(date)) return store.reports.get(date);
  return once(`report:${date}`, async () => {
    const r = normalize(await getJSON(`/api/reports/${encodeURIComponent(date)}`));
    store.reports.set(date, r);
    return r;
  });
}

// The reports dated from..to (inclusive, ISO dates) that the index lists.
// Views load only the window they show: a first visit to Idag must not
// cost one request per report ever published (review K1).
export async function loadReportsRange(from, to) {
  const index = await loadIndex();
  return loadMany(index.filter((x) => (!from || x.date >= from) && (!to || x.date <= to)));
}

// Reports already in memory, newest first; never fetches.
export function loadedReports() {
  return [...store.reports.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

export async function loadAllReports() {
  return loadMany(await loadIndex());
}

async function loadMany(index) {
  const out = [];
  const queue = [...index];
  async function worker() {
    while (queue.length) {
      const item = queue.shift();
      try { out.push(await loadReport(item.date)); } catch (e) {
        if (e instanceof AuthError) throw e;
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

export async function loadAssessments() {
  // Guests are always answered [] (verdicts are not public): skip the request.
  const rows = isGuest() ? [] : await getJSON('/api/assessments');
  const serverClientIds = new Set(rows.map((r) => r.client_id).filter(Boolean));
  // Anything the server already has was uploaded before a reload: drop it.
  store.outbox = store.outbox.filter((o) => !serverClientIds.has(o.client_id));
  lsSet(OUTBOX_KEY, store.outbox);
  const pending = store.outbox.map(pendingRow);
  store.assessments = [...rows, ...pending];
  emit();
  flush();
  return store.assessments;
}

function pendingRow(item) {
  return {
    ...item,
    id: `pending:${item.client_id}`,
    ts: item.queued_at || new Date().toISOString(),
    operator: store.me ? store.me.email : '',
    pending: true,
  };
}

// --- The current user's verdicts --------------------------------------------

export function myRows() {
  const me = store.me && store.me.email;
  return store.assessments.filter((a) => a.operator === me);
}

// article_id -> the latest row of each of my chains (value 0 = withdrawn).
export function currentByArticle() {
  const rows = myRows();
  const superseded = new Set(rows.map((r) => r.supersedes).filter(Boolean));
  const current = new Map();
  for (const r of rows) {
    if (superseded.has(r.id)) continue;
    const prev = current.get(r.article_id);
    if (!prev || r.ts > prev.ts) current.set(r.article_id, r);
  }
  return current;
}

export function chainOf(row) {
  const byId = new Map(store.assessments.map((a) => [a.id, a]));
  const out = [];
  const seen = new Set();
  let r = row;
  while (r && !seen.has(r.id)) {
    out.push(r);
    seen.add(r.id);
    r = r.supersedes ? byId.get(r.supersedes) : null;
  }
  return out;
}

// target = { article, event, date }. Returns the local (pending) row.
export function assess(target, value, supersedesRow) {
  const item = {
    client_id: uuid(),
    article_id: target.article.id,
    report_date: target.date,
    event_id: target.event.id,
    outlet: target.article.outlet || '',
    value,
    supersedes: supersedesRow ? supersedesRow.id : null,
    queued_at: new Date().toISOString(),
  };
  const local = pendingRow(item);
  store.assessments.push(local);
  store.outbox.push(item);
  lsSet(OUTBOX_KEY, store.outbox);
  emit();
  flush();
  return local;
}

// Take back a row: drop it if it never left the phone, otherwise record a
// withdrawal (value 0) that supersedes it, keeping the history intact.
const undoRequested = new Set();
export function undo(row, target) {
  if (row.pending) {
    const cid = row.client_id;
    if (inFlight === cid) { undoRequested.add(cid); return; }
    store.outbox = store.outbox.filter((o) => o.client_id !== cid);
    store.assessments = store.assessments.filter((a) => a.id !== row.id);
    lsSet(OUTBOX_KEY, store.outbox);
    emit();
    return;
  }
  assess(target, 0, row);
}

let flushing = false;
let inFlight = null;
export async function flush() {
  if (flushing || !store.outbox.length) return;
  flushing = true;
  try {
    while (store.outbox.length) {
      const item = store.outbox[0];
      const body = { ...item };
      delete body.queued_at;
      if (body.supersedes && body.supersedes.startsWith('pending:')) break; // predecessor not uploaded yet
      inFlight = item.client_id;
      let row;
      try {
        row = await getJSON('/api/assessments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body),
        });
      } catch (e) {
        if (e instanceof HttpError && e.status >= 400 && e.status < 500) {
          // The server rejected this row; retrying will not help.
          store.outbox.shift();
          store.assessments = store.assessments.filter((a) => a.id !== `pending:${item.client_id}`);
          store.lastError = e.message;
          lsSet(OUTBOX_KEY, store.outbox);
          emit();
          continue;
        }
        throw e;
      } finally {
        inFlight = null;
      }
      const pid = `pending:${item.client_id}`;
      store.assessments = store.assessments.map((a) => (a.id === pid ? row : a.supersedes === pid ? { ...a, supersedes: row.id } : a));
      store.outbox = store.outbox.filter((o) => o.client_id !== item.client_id)
        .map((o) => (o.supersedes === pid ? { ...o, supersedes: row.id } : o));
      lsSet(OUTBOX_KEY, store.outbox);
      if (undoRequested.delete(item.client_id)) {
        const target = { article: { id: row.article_id, outlet: row.outlet }, event: { id: row.event_id }, date: row.report_date };
        assess(target, 0, row);
      }
      emit();
    }
  } catch (e) {
    store.lastError = e.message;
    if (e instanceof AuthError) store.authLost = true;
    emit();
  } finally {
    flushing = false;
  }
}

window.addEventListener('online', () => flush());

// --- Live feed and read marks -------------------------------------------------

export async function loadUpdates() {
  const rows = await getJSON('/api/updates');
  store.updates = [...(Array.isArray(rows) ? rows : [])].sort((a, b) => (a.ts < b.ts ? 1 : -1));
  emit();
  return store.updates;
}

// Side data asked for by every redraw of Idag: one request per few minutes,
// not one per redraw. A failure is remembered for a minute.
const memo = new Map();
function memoized(key, fn, ttl = 5 * 60000) {
  const hit = memo.get(key);
  if (hit && Date.now() < hit.until) return hit.promise;
  const promise = fn();
  memo.set(key, { promise, until: Date.now() + ttl });
  promise.catch(() => { const m = memo.get(key); if (m && m.promise === promise) m.until = Date.now() + 60000; });
  return promise;
}

// --- Russia's courses of action (Version 3.11) ----------------------------------

export function loadCourses() {
  return memoized('courses', () => getJSON('/api/courses', { cache: 'no-store' }));
}

// --- The forces map (Version 3.12) ----------------------------------------------

export function loadStrikes() {
  return getJSON('/api/strikes', { cache: 'no-store' });
}

// Version 3.48: the incident log (src/incidents.py).
export function loadIncidents() {
  return getJSON('/api/incidents', { cache: 'no-store' });
}

export function loadChannels() {
  return getJSON('/api/channels', { cache: 'no-store' });
}

export function loadForces() {
  return getJSON('/api/forces', { cache: 'no-store' });
}

// --- The Swedish authorities' brief (Version 3.10) ------------------------------

export function loadAuthorities() {
  return memoized('authorities', () => getJSON('/api/authorities', { cache: 'no-store' }));
}

// --- Trends (Version 3.9) ------------------------------------------------------

// One side at a time; 'ru' is asked for only when the reader chose to see it.
export function loadTrends(side) {
  return getJSON(`/api/trends?side=${encodeURIComponent(side)}`, { cache: 'no-store' });
}

export async function loadNotices() {
  const rows = await getJSON('/api/notices', { cache: 'no-store' });
  store.notices = Array.isArray(rows) ? rows : [];
  emit();
  return store.notices;
}

export async function loadReads() {
  if (isGuest()) return store.reads;
  const body = await getJSON('/api/reads', { cache: 'no-store' });
  const ids = Array.isArray(body && body.item_ids) ? body.item_ids : [];
  // Marks still waiting in the outbox stay read locally.
  store.reads = new Set([...ids, ...store.readsOutbox.flatMap((o) => o.item_ids || [])]);
  if (body && body.last_visit) store.lastVisit = body.last_visit;
  lsSet(READ_CACHE_KEY, [...store.reads]);
  emit();
  flushReads();
  return store.reads;
}

export function isRead(id) { return store.reads.has(id); }

export function markRead(ids) {
  const fresh = [...new Set(ids)].filter((id) => id && !store.reads.has(id));
  if (!fresh.length) return;
  for (const id of fresh) store.reads.add(id);
  lsSet(READ_CACHE_KEY, [...store.reads]);
  if (isGuest()) { emit(); return; }
  // Batches of 200 keep each request small.
  for (let i = 0; i < fresh.length; i += 200) store.readsOutbox.push({ item_ids: fresh.slice(i, i + 200) });
  lsSet(READS_KEY, store.readsOutbox);
  emit();
  flushReads();
}

let flushingReads = false;
export async function flushReads() {
  if (isGuest()) return;
  if (flushingReads || !store.readsOutbox.length) return;
  flushingReads = true;
  try {
    while (store.readsOutbox.length) {
      try {
        await getJSON('/api/reads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(store.readsOutbox[0]),
        });
      } catch (e) {
        // A rejected mark (4xx) will never succeed; drop it and go on.
        if (!(e instanceof HttpError && e.status >= 400 && e.status < 500)) throw e;
      }
      store.readsOutbox.shift();
      lsSet(READS_KEY, store.readsOutbox);
    }
  } catch (e) {
    if (e instanceof AuthError) store.authLost = true;
  } finally {
    flushingReads = false;
  }
}

// Everything that can change on the server: the report list (a new morning
// report), the newest report itself (a same-day rerun), the live feed, my
// read marks and the assessments.
export async function refreshAll() {
  const before = store.index && store.index[0] && store.index[0].date;
  const index = await loadIndex(true);
  if (index.length) {
    store.reports.delete(index[0].date);
    if (before && before !== index[0].date) store.reports.delete(before);
  }
  await Promise.all([
    // /api/me also carries the missing-report alarm, so refresh it too.
    loadMe().catch((e) => { if (e instanceof AuthError) throw e; }),
    loadUpdates().catch((e) => { if (e instanceof AuthError) throw e; }),
    loadNotices().catch((e) => { if (e instanceof AuthError) throw e; }),
    loadReads().catch((e) => { if (e instanceof AuthError) throw e; }),
    loadAssessments().catch((e) => { if (e instanceof AuthError) throw e; }),
  ]);
  store.refreshedAt = new Date().toISOString();
  store.stale = false;
  emit();
}

// --- Admin --------------------------------------------------------------------

export function adminGet(path) { return getJSON(path, { cache: 'no-store' }); }

export function adminSend(method, path, body) { return sendJSON(method, path, body); }

// --- Device, notifications ------------------------------------------------------

// Once per session: whether the app runs from the home screen, and on what.
export async function reportDevice(info) {
  if (isGuest()) return;
  try {
    if (sessionStorage.getItem('hm.deviceSent') === JSON.stringify(info)) return;
  } catch { /* ignore */ }
  try {
    await sendJSON('POST', '/api/me/device', info);
    try { sessionStorage.setItem('hm.deviceSent', JSON.stringify(info)); } catch { /* ignore */ }
  } catch (e) {
    console.warn('device report', e);
  }
}

export async function pushKey() {
  const body = await getJSON('/api/push/key', { cache: 'no-store' });
  return body && body.publicKey;
}
export const pushSubscribe = (sub) => sendJSON('POST', '/api/push/subscribe', sub);
export const pushUnsubscribe = (endpoint) => sendJSON('POST', '/api/push/unsubscribe', { endpoint });
// Version 3.23: follow topics or countries; empty lists follow everything.
export const pushPrefs = (endpoint, topics, countries) => sendJSON('POST', '/api/push/prefs', { endpoint, topics, countries });

function sendJSON(method, path, body) {
  return getJSON(path, {
    method,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body == null ? undefined : JSON.stringify(body),
  });
}

window.addEventListener('online', () => flushReads());

// ---------------------------------------------------------------- the weekly brief (Version 3.59)
// Not cached: the period's material, a brief being written, and the list.
export function briefSource(from, to) {
  return getJSON(`/api/brief/source?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
}
export function listBriefs() { return getJSON('/api/brief'); }
// Version 3.63: the common archive of the reports people shared.
export function briefArchive({ q = '', sort = 'new', format = '' } = {}) {
  const p = new URLSearchParams({ q, sort, format });
  return getJSON(`/api/brief/archive?${p}`);
}
export function getBrief(id) { return getJSON(`/api/brief/${encodeURIComponent(id)}`); }
export function createBrief(body) {
  return getJSON('/api/brief', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
}
