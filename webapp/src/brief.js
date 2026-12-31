// Version 3.59: the weekly brief ("Veckoorientering"). A signed-in person
// picks a period, a focus and what to include from each section of the app;
// the Worker saves the choice and starts .github/workflows/brief.yml, which
// writes the summary with the model, makes a PDF of at most three pages
// (src/brief.py) and sends it back here, and mails it when asked.
// webapp/CONTRACT.md, Version 3.59.

export const BRIEF_TABLE = `CREATE TABLE IF NOT EXISTS briefs (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  period_from TEXT NOT NULL,
  period_to   TEXT NOT NULL,
  title       TEXT,
  status      TEXT NOT NULL,
  spec        TEXT NOT NULL,
  error       TEXT,
  mail        INTEGER NOT NULL DEFAULT 0,
  mailed_at   TEXT,
  pages       INTEGER,
  finished_at TEXT,
  pdf         BLOB
)`;
const BRIEF_INDEX = 'CREATE INDEX IF NOT EXISTS briefs_email ON briefs (email, created_at)';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const MAX_DAYS = 31;
const MAX_SPEC_BYTES = 600 * 1024;
const MAX_PDF_BYTES = 1900 * 1024;           // D1 keeps a row under 2 MB
export const BRIEFS_PER_DAY = { reader: 5, admin: 15 };
// Version 3.61: guests may make briefs too (no account): all guests together
// at most GUEST_BRIEFS_PER_DAY a day, and one address gets at most
// MAILS_PER_ADDRESS_PER_DAY mails a day, whoever asks.
export const GUEST_BRIEFS_PER_DAY = 20;
export const MAILS_PER_ADDRESS_PER_DAY = 3;
const EMAIL_RE = /^[^\s@<>",;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
export const GUEST_OWNER = 'guest';
const isGuest = (who) => !who || who.kind === 'guest';
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const mayRead = (row, who) => row && (row.email === GUEST_OWNER || row.shared === 1 || (!isGuest(who) && (row.email === who.email || who.role === 'admin')));
const STALE_MS = 25 * 60000;                  // a run that never reported back
export const SECTION_KEYS = ['index', 'events', 'cyber', 'statements', 'updates', 'assessment', 'courses', 'authorities', 'incidents', 'forces', 'strikes', 'narratives'];
const MODES = new Set(['med', 'fokus', 'ut']);

export class BriefError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

let tableReady = null;
export function ensureBriefTable(env) {
  if (!tableReady) {
    tableReady = env.DB.batch([env.DB.prepare(BRIEF_TABLE), env.DB.prepare(BRIEF_INDEX)]).catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

export function checkPeriod(from, to) {
  if (!DATE_RE.test(from || '') || !DATE_RE.test(to || '')) throw new BriefError(400, 'from and to must be dates (YYYY-MM-DD)');
  const span = daysBetween(from, to);
  if (span < 0) throw new BriefError(400, 'from must not be after to');
  if (span >= MAX_DAYS) throw new BriefError(400, `at most ${MAX_DAYS} days`);
  return span + 1;
}

const parse = (s, fallback) => { if (s == null) return fallback; try { return JSON.parse(s); } catch { return fallback; } };
const clip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const ref = (a, fallbackDate) => (a && a.url && /^https?:\/\//.test(a.url)
  ? { outlet: clip(a.outlet || a.via || '', 80), title: clip(a.title || '', 200), url: String(a.url).slice(0, 1200), date: a.published || a.date || fallbackDate || null }
  : null);
const refs = (list, fallbackDate, max = 6) => (Array.isArray(list) ? list : []).map((a) => ref(a, fallbackDate)).filter(Boolean).slice(0, max);

/**
 * Everything the app has for a period, as one list of items per section:
 * {id, date, title, text, refs: [{outlet, title, url, date}], countries,
 * tags, lat, lon, score}. Read straight from D1; the report's large parts
 * (operator traces) stay in the database.
 */
export async function briefSource(env, from, to) {
  const days = checkPeriod(from, to);
  const db = env.DB;
  const toEnd = `${addDays(to, 1)}T00:00:00`;
  const prevFrom = addDays(from, -days);
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const [reps, evs, ups, auths, course, inc, strikes, forces, also] = await db.batch([
    q(`SELECT date, threat_index, threat_index_30d,
         json_extract(data, '$.index_band') AS band, json_extract(data, '$.trend_label') AS trend,
         json_extract(data, '$.executive_sv') AS exec, json_extract(data, '$.key_signals') AS signals,
         json_extract(data, '$.deception_items') AS deception
       FROM reports WHERE date BETWEEN ? AND ? ORDER BY date`, from, to),
    q(`SELECT r.date AS date, json_extract(e.value, '$.id') AS id, json_extract(e.value, '$.title_sv') AS title_sv,
         json_extract(e.value, '$.title') AS title, json_extract(e.value, '$.summary_sv') AS summary_sv,
         json_extract(e.value, '$.score') AS score, json_extract(e.value, '$.direction') AS direction,
         json_extract(e.value, '$.countries') AS countries, json_extract(e.value, '$.topics') AS topics,
         json_extract(e.value, '$.places') AS places, json_extract(e.value, '$.known_sv') AS known,
         json_extract(e.value, '$.unknown_sv') AS unknown, json_extract(e.value, '$.articles') AS articles,
         json_extract(e.value, '$.occurred') AS occurred, json_extract(e.value, '$.attribution') AS attribution,
         json_extract(e.value, '$.weapons') AS weapons, json_extract(e.value, '$.casualties') AS casualties,
         json_extract(e.value, '$.statements') AS statements
       FROM reports r, json_each(r.data, '$.events') e WHERE r.date BETWEEN ? AND ? ORDER BY r.date, e.key`, from, to),
    q(`SELECT id, ts, thread_label, title_sv, summary_sv, outlets FROM updates
       WHERE ts >= ? AND ts < ? ORDER BY ts DESC LIMIT 150`, `${from}T00:00:00`, toEnd),
    q('SELECT generated_at, data FROM authority_briefs WHERE generated_at >= ? AND generated_at < ? ORDER BY generated_at DESC LIMIT 40', from, toEnd),
    q('SELECT date, data FROM course_assessments WHERE date <= ? ORDER BY date DESC LIMIT 1', to),
    q('SELECT data FROM incident_maps ORDER BY date DESC LIMIT 1'),
    q(`SELECT json_extract(data, '$.days') AS days FROM strike_maps ORDER BY date DESC LIMIT 1`),
    q(`SELECT json_extract(data, '$.nights') AS nights,
         (SELECT json_group_array(json_array(json_extract(b.value, '$.id'), json_extract(b.value, '$.db_id'),
            json_extract(b.value, '$.wikidata'), json_extract(b.value, '$.name'), json_extract(b.value, '$.lat'), json_extract(b.value, '$.lon')))
          FROM json_each(force_maps.data, '$.bases') b) AS bases
       FROM force_maps ORDER BY date DESC LIMIT 1`),
    q(`SELECT r.date AS date, e.key AS k, json_extract(e.value, '$.title_sv') AS title_sv, json_extract(e.value, '$.refs') AS refs
       FROM reports r, json_each(r.data, '$.also_reported') e WHERE r.date BETWEEN ? AND ? ORDER BY r.date, e.key`, from, to),
  ]);
  const sections = {};

  // Hotindex: one item per day.
  sections.index = reps.results.map((r) => {
    const ex = parse(r.exec, {}) || {};
    return {
      id: `idx-${r.date}`, date: r.date, title: `Hotindex ${fmt(r.threat_index)} (${trendSv(r.trend)})`,
      text: clip(ex.top || ex.index_line || '', 400), value: r.threat_index, value_30d: r.threat_index_30d, band: r.band, refs: [],
    };
  });

  // Dygnets händelser, with their facts (Version 3.75), and the statements
  // on the record as their own section.
  sections.statements = [];
  sections.events = evs.results.map((e) => {
    const arts = parse(e.articles, []) || [];
    (parse(e.statements, []) || []).forEach((s, n) => {
      if (!s || !s.who || !s.quote) return;
      const ids = new Set(Array.isArray(s.refs) ? s.refs : []);
      sections.statements.push({
        id: `st-${e.id}-${n}`, date: s.date || e.date, title: clip(`${s.who}${s.role ? `, ${s.role}` : ''}`, 200),
        text: clip(s.quote, 400), tags: [STATEMENT_KIND[s.kind] || 'Uttalande', clip(e.title_sv || e.title, 110)],
        countries: s.country ? [s.country] : [], score: e.score, refs: refs(arts.filter((a) => a && ids.has(a.id)), e.date, 3),
      });
    });
    const known = parse(e.known, []) || [];
    const unknown = parse(e.unknown, []) || [];
    const places = parse(e.places, []) || [];
    return {
      id: e.id || `ev-${e.date}-${clip(e.title, 20)}`, date: e.date, title: clip(e.title_sv || e.title, 200),
      text: clip(e.summary_sv || '', 700), score: e.score, direction: e.direction || null,
      countries: parse(e.countries, []) || [], tags: parse(e.topics, []) || [],
      places: places.slice(0, 3).map((p) => p && p.name).filter(Boolean),
      known: known.slice(0, 4).map((k) => clip(k && (k.text || k), 300)).filter(Boolean),
      unknown: unknown.slice(0, 3).map((k) => clip(k, 300)).filter(Boolean),
      refs: refs(arts, e.date, 8),
      facts: eventFacts(e),
    };
  });
  sections.statements.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.score || 0) - (a.score || 0)));
  // Also reported: the reports' shorter items, after the events (no score).
  for (const a of also.results) {
    if (!a.title_sv) continue;
    sections.events.push({
      id: `ar-${a.date}-${a.k}`, date: a.date, title: clip(a.title_sv, 200), text: '', score: null,
      tags: ['Även rapporterat'], refs: refs(parse(a.refs, []), a.date, 6),
    });
  }
  sections.events.sort((a, b) => (b.score || 0) - (a.score || 0) || (a.date < b.date ? 1 : -1));

  // Cyberbedömning (Version 3.72): the period's cyber events and the
  // authorities' cyber items, each with its level on the cyber scale.
  sections.cyber = [];
  for (const e of sections.events) {
    if (!e.text && !e.score) continue;   // "även rapporterat" has no text to judge
    const body = [e.title, e.text, ...(e.known || [])].join(' ');
    if (!isCyber(body, e.tags)) continue;
    const c = cyberItem({ ...e, id: `cy-${e.id}` }, body);
    if (c) sections.cyber.push(c);
  }

  // Löpande: the hourly updates (outlets, no links of their own).
  sections.updates = ups.results.map((u) => ({
    id: `up-${u.id}`, date: String(u.ts).slice(0, 10), title: clip(u.title_sv, 200), text: clip(u.summary_sv, 500),
    tags: u.thread_label ? [clip(u.thread_label, 120)] : [],
    refs: (parse(u.outlets, []) || []).slice(0, 4).map((o) => ({ outlet: clip(o, 80), title: '', url: null, date: String(u.ts).slice(0, 10) })),
  }));

  // Bedömning: each day's Swedish summary and its signals.
  sections.assessment = reps.results.map((r) => {
    const ex = parse(r.exec, {}) || {};
    const lines = [];
    for (const s of (ex.sections || []).slice(0, 2)) for (const it of (s.items || []).slice(0, 3)) lines.push(`${it.label}: ${it.text}`);
    return { id: `bed-${r.date}`, date: r.date, title: clip(ex.top || '', 240), text: clip(lines.join(' '), 700), refs: [] };
  }).filter((x) => x.title);

  // Handlingsalternativ: the latest assessment within the period.
  const c = course.results[0] ? parse(course.results[0].data, null) : null;
  sections.courses = c && Array.isArray(c.courses) ? c.courses.map((k) => ({
    id: `ha-${k.id}`, date: c.date, title: clip(`${k.label}: ${k.title}`, 240), likelihood: k.likelihood,
    text: clip((k.text || []).slice(0, 3).join(' '), 700),
    signs: (k.signs || []).slice(0, 6).map((s) => ({ text: clip(s.text, 200), status: s.status })),
    refs: [],
  })) : [];
  const coursesChanged = c && c.changed_sv ? clip(c.changed_sv, 600) : '';

  // Myndigheter och Nato: every item once (by link).
  const seen = new Set();
  sections.authorities = [];
  for (const row of auths.results) {
    const b = parse(row.data, {}) || {};
    const lists = [[b.items || [], 'Sverige'], [(b.nato && b.nato.items) || [], 'Nato']];
    for (const [items, side] of lists) {
      for (const it of items) {
        const key = it.url || it.text_sv;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const d = it.date || String(row.generated_at).slice(0, 10);
        if (d < from || d > to) continue;
        sections.authorities.push({
          id: `myn-${hash(key)}`, date: d, title: clip(`${it.agency}: ${it.text_sv}`, 240), text: '',
          tags: [side], refs: [ref({ outlet: it.via || it.agency, title: it.text_sv, url: it.url }, d)].filter(Boolean),
        });
      }
    }
  }
  sections.authorities.sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const a of sections.authorities) {
    const c = isCyber(a.title) ? cyberItem({ ...a, id: `cy-${a.id}` }, a.title) : null;
    if (c) sections.cyber.push(c);
  }
  sections.cyber.sort((a, b) => (b.value || 0) - (a.value || 0) || (b.score || 0) - (a.score || 0) || (a.date < b.date ? 1 : -1));

  // Incidenter: the newest log, the period's own incidents.
  const log = inc.results[0] ? parse(inc.results[0].data, {}) || {} : {};
  const cats = log.cats || {};
  const all = (log.incidents || []).filter((i) => i && i.origin !== 'historik');
  sections.incidents = all.filter((i) => i.date >= from && i.date <= to).map((i) => ({
    id: i.id || `inc-${hash(i.title_sv)}`, date: i.date, title: clip(i.title_sv, 200), text: clip(i.summary_sv, 500),
    countries: i.country ? [i.country] : [], tags: [cats[i.cat] || i.cat].filter(Boolean), places: i.place ? [i.place] : [],
    lat: i.lat, lon: i.lon, refs: refs(i.sources, i.date, 5),
  })).sort((a, b) => (a.date < b.date ? 1 : -1));
  const incidentsBefore = all.filter((i) => i.date >= prevFrom && i.date < from).length;

  // Styrkor: the nights' attacks on bases and other strikes in Russia.
  const nightsRow = forces.results[0] || {};
  const baseList = parse(nightsRow.bases, []) || [];
  const baseBy = new Map();
  for (const [id, dbId, qid, name, lat, lon] of baseList) for (const k of [id, dbId, qid]) if (k) baseBy.set(k, { name, lat, lon });
  sections.forces = [];
  for (const n of parse(nightsRow.nights, []) || []) {
    if (!n || n.date < from || n.date > to) continue;
    for (const a of n.attacks || []) {
      const b = baseBy.get(a.base) || {};
      sections.forces.push({
        id: `fs-${n.date}-${hash(a.base + a.text_sv)}`, date: a.date || n.date, title: clip(`${b.name || 'Bas'}: ${a.kind || 'anfallen'}`, 160),
        text: clip(a.text_sv, 500), places: b.name ? [b.name] : [], lat: b.lat, lon: b.lon, countries: ['RU'], tags: ['Anfall mot bas'], refs: refs(a.sources, n.date, 4),
      });
    }
    for (const o of n.other || []) {
      sections.forces.push({
        id: `fo-${n.date}-${hash(o.place + o.text_sv)}`, date: n.date, title: clip(o.place || 'Annat anfall', 160), text: clip(o.text_sv, 500),
        places: o.place ? [o.place] : [], countries: ['RU'], tags: ['Annat mål'], refs: refs(o.sources, n.date, 4),
      });
    }
  }
  sections.forces.sort((a, b) => (a.date < b.date ? 1 : -1));

  // Anfall mot Ukraina: launched and destroyed per night.
  sections.strikes = (parse((strikes.results[0] || {}).days, []) || []).filter((d) => d && d.date >= from && d.date <= to).map((d) => {
    let launched = 0; let destroyed = 0;
    for (const t of Object.values(d.totals || {})) { launched += t.launched || 0; destroyed += t.destroyed || 0; }
    const kinds = Object.entries(d.totals || {}).map(([k, t]) => `${k} ${t.launched || 0}/${t.destroyed || 0}`).join(', ');
    return {
      id: `uk-${d.date}`, date: d.date, title: `Natten till ${svDate(d.date)}: ${launched} avfyrade, ${destroyed} nedskjutna`,
      text: kinds ? `Avfyrade/nedskjutna: ${kinds}.${d.preliminary ? ' Preliminärt.' : ''}` : '', launched, destroyed,
      countries: ['UA'], refs: refs(d.sources, d.date, 3),
    };
  }).sort((a, b) => (a.date < b.date ? -1 : 1));

  // Narrativ: the longer Russian-side summaries of the period (Version 3.60),
  // each narrative once (the newest), with its quoted posts; then the
  // reports' deception items. Claims, never sources: the quotes are not refs.
  sections.narratives = [];
  let ruRows = [];
  try {
    ({ results: ruRows } = await db.prepare('SELECT date, ru_brief FROM trend_summaries WHERE date BETWEEN ? AND ? AND ru_brief IS NOT NULL ORDER BY date DESC')
      .bind(from, to).all());
  } catch { ruRows = []; }   // before migration 0020
  const seenTheme = new Set();
  for (const [n, row] of ruRows.entries()) {
    const b = parse(row.ru_brief, null);
    if (!b) continue;
    if (n === 0 && b.summary_sv) {
      sections.narratives.push({ id: `rn-sum-${row.date}`, date: row.date, title: 'Ryska narrativ i sammanfattning', text: clip(b.summary_sv, 800), tags: ['Ryskt narrativ'], refs: [], quotes: [] });
    }
    for (const [i, t] of (b.themes || []).entries()) {
      const key = String(t.title_sv || '').toLowerCase().replace(/[^a-zåäö0-9]+/g, ' ').trim();
      if (!key || seenTheme.has(key)) continue;
      seenTheme.add(key);
      sections.narratives.push({
        id: `rn-${row.date}-${i}`, date: row.date, title: clip(t.title_sv, 200), text: clip(t.text_sv, 600), tags: ['Ryskt narrativ'], refs: [],
        quotes: (t.examples || []).slice(0, 3).map((x) => ({ quote_sv: clip(x.quote_sv, 300), quote: clip(x.quote, 240), where: clip(x.where, 60),
          url: typeof x.url === 'string' && /^https:\/\/t\.me\//.test(x.url) ? x.url : null, date: String(x.published || row.date).slice(0, 10) })),
      });
    }
  }
  for (const r of reps.results) {
    for (const [i, d] of (parse(r.deception, []) || []).entries()) {
      if (!d || !d.heading) continue;
      sections.narratives.push({ id: `nar-${r.date}-${i}`, date: r.date, title: clip(d.heading, 200), text: clip(d.body, 500), tags: ['Rysk vilseledning'], refs: [], quotes: [] });
    }
  }

  return { from, to, days, reports: reps.results.length, courses_changed: coursesChanged, incidents_before: incidentsBefore, sections };
}

// Version 3.75: an event's facts in one line, and the statement kinds.
const STATEMENT_KIND = { hot: 'Hot', anklagelse: 'Anklagelse', attribution: 'Utpekande', 'förnekelse': 'Förnekelse', besked: 'Besked', varning: 'Varning', krav: 'Krav' };
const SV_MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const svDay = (d) => (DATE_RE.test(d || '') ? `${Number(d.slice(8, 10))} ${SV_MONTHS[Number(d.slice(5, 7)) - 1]}` : '');
export function eventFacts(e) {
  const out = [];
  if (e.occurred && e.occurred !== e.date) out.push(`inträffade ${svDay(e.occurred)}`);
  const a = parse(e.attribution, null);
  if (a && a.attributed_to) {
    out.push(`utpekad: ${a.attributed_to}${a.confidence && a.confidence !== 'ingen' ? ` (${a.confidence})` : ''}${a.by_name ? `, enligt ${a.by_name}` : ''}`);
  }
  const w = parse(e.weapons, []) || [];
  if (w.length) out.push(`vapen: ${w.slice(0, 4).join(', ')}`);
  const c = parse(e.casualties, null);
  if (c && (c.killed || c.injured)) out.push([c.killed ? `${c.killed} dödade` : null, c.injured ? `${c.injured} skadade` : null].filter(Boolean).join(', '));
  return clip(out.join('; '), 300);
}

// Version 3.72: Cyberbedömning. A cyber item's level on the threat index's
// cyber scale (config/methodology.json, index_anchors), read from its own
// text: the effect decides, and only an attributed attack reaches the band
// of its effect; an unclear effect gives the lower band.
const CY = {
  cyber: /cyber|it-angrepp|it-attack|dataintrång|hacker|hackar|hacka|ddos|överbelastningsattack|ransomware|utpressningsvirus|malware|skadlig kod|wiper|nätverksattack|it-hot|ncsc|cert-se/i,
  attributed: /pekar ut|pekade ut|pekas ut|tillskriv|attribuer|attribut|officiellt ut|ligger bakom|står bakom|blamed|accus|anklaga/i,
  claim: /hackergrupp|hacktivist|noname|killnet|påstår sig|tar på sig|claim(s|ed)? responsibility/i,
  deaths: /dödade|dödsfall|omkom|dog av|killed|fatal|death toll/i,
  physical: /strömavbrott|elavbrott|blackout|power outage|slogs ut|slog ut|slagit ut|slår ut|ur drift|driftstopp|knocked out|taken offline|vattenförsörjning|fysisk skada|physical damage/i,
  disrupt: /störde|störning|lamslog|lamslag|disrupt|stoppade|avbrott|outage|nere i|slutade fungera/i,
  ddos: /ddos|överbelastningsattack/i,
  attack: /cyberangrepp|cyberattack|cyber-attack|it-angrepp|it-attack|hackerattack|cyber attack/i,
  intrusion: /intrång|infiltr|tog sig in|pre-position|förbered|breach|intrusion|datastöld|stal |spionage|kartlägg/i,
};
export function cyberLevel(text) {
  const t = String(text || '');
  const att = CY.attributed.test(t) && !(CY.claim.test(t) && !/regering|government|säkerhetstjänst|ncsc|fbi|nsa|säpo|supo|must|minister/i.test(t));
  const who = att ? 'utpekad aktör' : 'ej utpekat';
  // A hacking group's own claim never counts, whatever effect it claims.
  if (CY.claim.test(t) && !att) return { band: 2, basis: 'hackergruppens eget påstående' };
  if (CY.deaths.test(t) && CY.physical.test(t)) return att ? { band: 8, basis: `dödsfall, ${who}` } : { band: 6, basis: `uppgift om dödsfall, ${who}` };
  if (CY.physical.test(t)) return att ? { band: 7, basis: `fysisk verkan, ${who}` } : { band: 6, basis: `fysisk verkan, ${who}` };
  if (CY.ddos.test(t)) return { band: 2, basis: 'överbelastning av webbplatser' };
  if (CY.disrupt.test(t)) return att ? { band: 6, basis: `störning av infrastruktur, ${who}` } : { band: 4, basis: `störning, ${who}` };
  if (CY.intrusion.test(t)) return att ? { band: 5, basis: `intrång utan störning, ${who}` } : { band: 2, basis: `intrång, ${who}` };
  // An attributed attack whose effect the text does not give: the lower band.
  if (att && CY.attack.test(t)) return { band: 5, basis: `${who}, verkan ej bekräftad` };
  return { band: null, basis: 'verkan oklar' };
}
export const isCyber = (text, topics) => (Array.isArray(topics) && topics.includes('IT-hot')) || CY.cyber.test(String(text || ''));

// Only items the scale can place: a warning, a visit or a new unit that
// merely mentions cyber is no cyber event.
function cyberItem(base, text) {
  const lv = cyberLevel(text);
  return lv.band ? { ...base, value: lv.band, tags: [`Cybernivå ${lv.band}: ${lv.basis}`] } : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
function svDate(d) { const [, m, day] = String(d).split('-'); return m ? `${Number(day)} ${MONTHS[Number(m) - 1]}` : String(d); }
function fmt(v) { return v == null ? '–' : Number(v).toFixed(1).replace('.', ','); }
function trendSv(t) { return { Rising: 'stigande', Falling: 'sjunkande', Stable: 'stabilt' }[t] || String(t || '').toLowerCase(); }
function hash(s) {
  let h = 2166136261;
  for (const ch of String(s || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

/** Checks a brief the app sends and keeps only what the job reads. */
export function cleanSpec(b) {
  if (!b || typeof b !== 'object') throw new BriefError(400, 'body must be a brief');
  checkPeriod(b.from, b.to);
  const str = (v, n) => clip(typeof v === 'string' ? v : '', n);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out = {
    from: b.from, to: b.to, audience: str(b.audience, 40) || 'egen', title: str(b.title, 140),
    question: str(b.question, 400), focus: (Array.isArray(b.focus) ? b.focus : []).slice(0, 6).map((f) => str(f, 60)).filter(Boolean),
    sections: {}, mail: !!b.mail, format: b.format === 'pptx' ? 'pptx' : 'pdf',
  };
  let items = 0;
  for (const key of SECTION_KEYS) {
    const s = b.sections && b.sections[key];
    if (!s || !MODES.has(s.mode) || s.mode === 'ut') continue;
    const list = (Array.isArray(s.items) ? s.items : []).slice(0, 40).map((it) => ({
      id: str(it.id, 120), date: str(it.date, 10), title: str(it.title, 300), text: str(it.text, 800),
      countries: (Array.isArray(it.countries) ? it.countries : []).slice(0, 8).map((x) => str(x, 4)),
      tags: (Array.isArray(it.tags) ? it.tags : []).slice(0, 4).map((x) => str(x, 120)),
      places: (Array.isArray(it.places) ? it.places : []).slice(0, 3).map((x) => str(x, 120)),
      known: (Array.isArray(it.known) ? it.known : []).slice(0, 4).map((x) => str(x, 300)),
      unknown: (Array.isArray(it.unknown) ? it.unknown : []).slice(0, 3).map((x) => str(x, 300)),
      facts: str(it.facts, 300),
      signs: (Array.isArray(it.signs) ? it.signs : []).slice(0, 6).map((x) => ({ text: str(x && x.text, 200), status: str(x && x.status, 30) })),
      likelihood: str(it.likelihood, 20), score: num(it.score), value: num(it.value), value_30d: num(it.value_30d),
      launched: num(it.launched), destroyed: num(it.destroyed), lat: num(it.lat), lon: num(it.lon), focus: !!it.focus,
      quotes: (Array.isArray(it.quotes) ? it.quotes : []).slice(0, 3).map((x) => ({
        quote_sv: str(x && x.quote_sv, 300), quote: str(x && x.quote, 240), where: str(x && x.where, 60), date: str(x && x.date, 10),
        url: x && typeof x.url === 'string' && /^https:\/\/t\.me\//.test(x.url) ? x.url.slice(0, 300) : null,
      })).filter((x) => x.quote_sv || x.quote),
      refs: (Array.isArray(it.refs) ? it.refs : []).slice(0, 8).map((r) => ({
        outlet: str(r && r.outlet, 80), title: str(r && r.title, 200), date: str(r && r.date, 10),
        url: r && typeof r.url === 'string' && /^https?:\/\//.test(r.url) ? r.url.slice(0, 1200) : null,
      })),
    })).filter((it) => it.title);
    if (!list.length) continue;
    items += list.length;
    out.sections[key] = { mode: s.mode, image: !!s.image, articles: s.articles !== false, items: list };
  }
  if (!items) throw new BriefError(400, 'Välj minst en post att ta med.');
  if (typeof b.courses_changed === 'string') out.courses_changed = str(b.courses_changed, 600);
  if (num(b.incidents_before) != null) out.incidents_before = b.incidents_before;
  return out;
}

/** POST /api/brief: saves the brief and starts the job. */
export async function createBrief(env, who, body, dispatch) {
  await ensureBriefTable(env);
  const spec = cleanSpec(body);
  const data = JSON.stringify(spec);
  if (data.length > MAX_SPEC_BYTES) throw new BriefError(413, 'För mycket valt: välj färre poster.');
  const guest = isGuest(who);
  const owner = guest ? GUEST_OWNER : who.email;
  // Where to mail: the address given, else the account's own. Kept only
  // until the mail is sent (ingestBrief clears it), never in the spec.
  let mailTo = null; let mailHash = null;
  if (spec.mail) {
    mailTo = (typeof body.mail_to === 'string' ? body.mail_to.trim().toLowerCase() : '') || (guest ? '' : String(who.email).toLowerCase());
    if (!EMAIL_RE.test(mailTo)) throw new BriefError(400, 'Skriv en giltig e-postadress, eller välj att bara ladda ner.');
    mailHash = await sha256(mailTo);
  }
  const since = new Date(Date.now() - 86400000).toISOString();
  const { n } = await env.DB.prepare('SELECT count(*) AS n FROM briefs WHERE email = ? AND created_at > ?').bind(owner, since).first();
  if (guest) {
    if (n >= GUEST_BRIEFS_PER_DAY) throw new BriefError(429, 'Dagens gräns för orienteringar utan konto är nådd. Logga in, eller försök igen i morgon.');
  } else {
    const cap = BRIEFS_PER_DAY[who.role] || BRIEFS_PER_DAY.reader;
    if (n >= cap) throw new BriefError(429, `Du har skapat ${n} orienteringar det senaste dygnet; gränsen är ${cap}.`);
  }
  if (mailHash) {
    const { m } = await env.DB.prepare('SELECT count(*) AS m FROM briefs WHERE mail_hash = ? AND created_at > ?').bind(mailHash, since).first();
    if (m >= MAILS_PER_ADDRESS_PER_DAY) throw new BriefError(429, `Adressen har redan fått ${m} orienteringar det senaste dygnet. Välj att ladda ner i stället.`);
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  // Version 3.63: in the common archive unless the maker says no.
  const shared = body.share === false ? 0 : 1;
  await env.DB.prepare(`INSERT INTO briefs (id, email, created_at, period_from, period_to, title, status, spec, mail, mail_to, mail_hash, format, shared)
    VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`).bind(id, owner, now, spec.from, spec.to, spec.title || null, data, spec.mail ? 1 : 0, mailTo, mailHash, spec.format, shared).run();
  try {
    await dispatch(id);
  } catch (e) {
    await env.DB.prepare("UPDATE briefs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?")
      .bind(clip(`Kunde inte starta sammanställningen: ${e.message}`, 400), now, id).run();
    throw new BriefError(503, 'Sammanställningen kunde inte startas. Försök igen om en stund.');
  }
  return { id, status: 'queued' };
}

const PUBLIC_COLS = 'id, created_at, period_from, period_to, title, status, error, mail, mailed_at, pages, finished_at, length(pdf) AS pdf_bytes, format';

function shape(row) {
  if (!row) return null;
  let status = row.status;
  if ((status === 'queued' || status === 'running') && Date.now() - Date.parse(row.created_at) > STALE_MS) status = 'failed';
  return { ...row, status, error: status === 'failed' && !row.error ? 'Sammanställningen svarade inte.' : row.error, mail: !!row.mail, format: row.format || 'pdf' };
}

export async function listBriefs(env, who) {
  if (isGuest(who)) return [];      // a guest's briefs are reached by their id only
  await ensureBriefTable(env);
  const { results } = await env.DB.prepare(`SELECT ${PUBLIC_COLS} FROM briefs WHERE email = ? ORDER BY created_at DESC LIMIT 20`).bind(who.email).all();
  return results.map(shape);
}

export async function getBrief(env, who, id) {
  await ensureBriefTable(env);
  const row = await env.DB.prepare(`SELECT ${PUBLIC_COLS}, email, shared FROM briefs WHERE id = ?`).bind(id).first();
  if (!mayRead(row, who)) throw new BriefError(404, 'no such brief');
  delete row.email;
  row.shared = !!row.shared;
  return shape(row);
}

export async function briefPdf(env, who, id) {
  await ensureBriefTable(env);
  const row = await env.DB.prepare('SELECT email, pdf, period_from, period_to, format, shared FROM briefs WHERE id = ?').bind(id).first();
  if (!mayRead(row, who)) throw new BriefError(404, 'no such brief');
  if (!row.pdf) throw new BriefError(404, 'the PDF is not ready');
  // Version 3.63: how often the files are fetched (best effort).
  try { await env.DB.prepare('UPDATE briefs SET downloads = downloads + 1 WHERE id = ?').bind(id).run(); } catch { /* before 0023 */ }
  const bytes = row.pdf instanceof ArrayBuffer ? new Uint8Array(row.pdf) : new Uint8Array(row.pdf);
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': row.format === 'pptx' ? PPTX_TYPE : 'application/pdf',
      'Content-Disposition': row.format === 'pptx'
        ? `attachment; filename="Hotmonitor-presentation-${row.period_from}-${row.period_to}.pptx"`
        : `inline; filename="Hotmonitor-veckoorientering-${row.period_from}-${row.period_to}.pdf"`,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** GET /api/export/brief/<id> (the job): the brief and who to mail. */
export async function exportBrief(env, id) {
  await ensureBriefTable(env);
  const row = await env.DB.prepare('SELECT id, email, created_at, spec, mail, mail_to, status FROM briefs WHERE id = ?').bind(id).first();
  if (!row) throw new BriefError(404, 'no such brief');
  const mailTo = row.mail_to || (row.email !== GUEST_OWNER ? row.email : null);
  return { id: row.id, created_at: row.created_at, mail: !!row.mail && !!mailTo, mail_to: mailTo, status: row.status, spec: parse(row.spec, {}) };
}

/** PUT /api/ingest/brief/<id> (the job): status as JSON, or the PDF itself. */
export async function ingestBrief(env, request, id) {
  await ensureBriefTable(env);
  const row = await env.DB.prepare('SELECT id FROM briefs WHERE id = ?').bind(id).first();
  if (!row) throw new BriefError(404, 'no such brief');
  const type = request.headers.get('Content-Type') || '';
  const now = new Date().toISOString();
  if (type.startsWith('application/pdf') || type.startsWith(PPTX_TYPE)) {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > MAX_PDF_BYTES) throw new BriefError(413, 'file too large');
    const head = new Uint8Array(buf, 0, Math.min(5, buf.byteLength));
    const pptx = type.startsWith(PPTX_TYPE);
    if (pptx ? !(head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4) : new TextDecoder().decode(head) !== '%PDF-') {
      throw new BriefError(400, pptx ? 'not a presentation' : 'not a PDF');
    }
    const pages = Number(request.headers.get('X-Pages')) || null;
    await env.DB.prepare("UPDATE briefs SET pdf = ?, pages = ?, status = 'done', error = NULL, finished_at = ? WHERE id = ?")
      .bind(buf, pages, now, id).run();
    return { ok: true, bytes: buf.byteLength };
  }
  let b;
  try { b = await request.json(); } catch { throw new BriefError(400, 'body is not valid JSON'); }
  const status = ['running', 'failed', 'done'].includes(b.status) ? b.status : null;
  const sets = []; const args = [];
  if (status) { sets.push('status = ?'); args.push(status); }
  if (status === 'failed') { sets.push('error = ?', 'finished_at = ?'); args.push(clip(b.error || 'Okänt fel', 400), now); }
  if (typeof b.title === 'string') { sets.push('title = ?'); args.push(clip(b.title, 140)); }
  if (b.mailed) { sets.push('mailed_at = ?'); args.push(now); }
  if (b.mail_error) { sets.push('error = ?'); args.push(clip(`Mailet kunde inte skickas: ${b.mail_error}`, 400)); }
  // The address is only kept until the mail has gone (or never will).
  if (b.mailed || b.mail_error || status === 'failed') sets.push('mail_to = NULL');
  if (!sets.length) throw new BriefError(400, 'nothing to change');
  await env.DB.prepare(`UPDATE briefs SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id).run();
  return { ok: true };
}

// ---------------------------------------------------------------- the archive (Version 3.63)
// Every finished brief its maker shared, for everyone: title, period, focus,
// question, format and the file. Never who made it or where it was mailed.
export async function briefArchive(env, url) {
  await ensureBriefTable(env);
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);
  const sort = url.searchParams.get('sort');
  const format = url.searchParams.get('format');
  const order = sort === 'period' ? 'period_to DESC, created_at DESC' : sort === 'popular' ? 'downloads DESC, created_at DESC' : 'created_at DESC';
  const where = ["shared = 1", "status = 'done'"];
  const args = [];
  if (format === 'pdf' || format === 'pptx') { where.push("COALESCE(format, 'pdf') = ?"); args.push(format); }
  if (q) {
    where.push("(lower(COALESCE(title, '')) LIKE ? OR lower(json_extract(spec, '$.question')) LIKE ? OR lower(json_extract(spec, '$.focus')) LIKE ? OR period_from LIKE ? OR period_to LIKE ?)");
    const like = `%${q.replace(/[%_]/g, '')}%`;
    args.push(like, like, like, like, like);
  }
  const { results } = await env.DB.prepare(`SELECT id, created_at, period_from, period_to, title, pages, COALESCE(format, 'pdf') AS format, downloads,
      json_extract(spec, '$.focus') AS focus, json_extract(spec, '$.question') AS question, json_extract(spec, '$.audience') AS audience
    FROM briefs WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 100`).bind(...args).all();
  return results.map((r) => ({ ...r, focus: parse(r.focus, []) || [] }));
}

// How often briefs are made, finish, are mailed and fetched (admin status).
export async function briefStats(env, days = 30) {
  try {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const r = await env.DB.prepare(`SELECT COUNT(*) AS made,
        SUM(status = 'done') AS done,
        SUM(status = 'failed' OR (status IN ('queued', 'running') AND created_at < ?)) AS failed,
        SUM(mail = 1) AS mail_wanted, SUM(mailed_at IS NOT NULL) AS mailed,
        SUM(mail = 1 AND mailed_at IS NULL AND status = 'done') AS mail_failed,
        SUM(COALESCE(format, 'pdf') = 'pptx') AS pptx, SUM(email = 'guest') AS guests,
        SUM(shared = 1 AND status = 'done') AS shared, SUM(downloads) AS downloads
      FROM briefs WHERE created_at > ?`).bind(new Date(Date.now() - STALE_MS).toISOString(), since).first();
    return Object.fromEntries(Object.entries(r || {}).map(([k, v]) => [k, v || 0]));
  } catch { return null; }
}
