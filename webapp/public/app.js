// Hotmonitor: reports, archive, topics, map, sources, the operator's swipe
// assessments and the admin/status pages. All data is rendered as text
// (textContent / createElement), never as HTML.
import {
  store, onChange, isAdmin, isGuest, loadMe, loadIndex, loadReport, loadAllReports, loadReportsRange, loadedReports, loadAssessments,
  currentByArticle, myRows, chainOf, assess, undo, AuthError, OfflineError, DeniedError, HttpError,
  loadUpdates, loadReads, loadNotices, markRead, isRead, refreshAll, adminGet, adminSend,
  reportDevice, pushKey, pushSubscribe, pushUnsubscribe, pushPrefs, loadTrends, loadAuthorities, loadCourses, loadForces, loadStrikes, loadChannels, loadIncidents,
  briefSource, listBriefs, briefArchive, getBrief, createBrief,
} from './api.js';
import { gesture, verdictFor, stepFor, vibrate, isDragging } from './swipe.js';
import { FEATURES, AREAS, NEW_DAYS } from './features.js';

// ---------------------------------------------------------------- constants
const TOPICS = ['Drönare', 'Sabotage', 'IT-hot', 'Skuggflotta', 'Sanktioner', 'Diplomati', 'Arktis', 'Desinformation', 'Kinetiskt'];
const VERDICT = { 2: 'Mycket trovärdig', 1: 'Trovärdig', '-1': 'Tveksam', '-2': 'Inte trovärdig', 0: 'Återkallad', skip: 'Hoppa över' };
const STEPS = [-2, -1, 1, 2];
const TREND = { Stable: 'Stabilt', 'Trending up': 'Stigande', 'Trending down': 'Sjunkande' };
const COUNTRY = {
  NO: 'Norge', SE: 'Sverige', FI: 'Finland', DK: 'Danmark', EE: 'Estland', LV: 'Lettland', LT: 'Litauen',
  PL: 'Polen', DE: 'Tyskland', BY: 'Belarus', UA: 'Ukraina', RU: 'Ryssland', SK: 'Slovakien', RO: 'Rumänien',
  MD: 'Moldavien', US: 'USA', GB: 'Storbritannien', FR: 'Frankrike', BE: 'Belgien', NL: 'Nederländerna',
  CN: 'Kina', IN: 'Indien', AE: 'Förenade Arabemiraten', GL: 'Grönland', IS: 'Island', BG: 'Bulgarien',
  HU: 'Ungern', CZ: 'Tjeckien', AT: 'Österrike', IT: 'Italien', ES: 'Spanien', TR: 'Turkiet', GE: 'Georgien',
  IR: 'Iran', KP: 'Nordkorea', KZ: 'Kazakstan', AM: 'Armenien', AZ: 'Azerbajdzjan', GR: 'Grekland', PT: 'Portugal',
  IE: 'Irland', CH: 'Schweiz', HR: 'Kroatien', RS: 'Serbien', SI: 'Slovenien', JP: 'Japan', EU: 'EU',
};
const MAP_LAYOUT = [
  '', 'NO', 'SE', 'FI', '', '',
  '', 'DK', '', 'EE', 'RU', '',
  '', '', '', 'LV', '', '',
  '', 'DE', 'PL', 'LT', 'BY', '',
  '', '', 'SK', '', 'UA', '',
  '', '', '', 'RO', 'MD', '',
];
const MAP_CODES = new Set(MAP_LAYOUT.filter(Boolean));

// ---------------------------------------------------------------- DOM helpers
const SVG_NS = 'http://www.w3.org/2000/svg';

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'style') el.style.cssText = v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : String(k));
  }
}
function frag(...kids) { const f = document.createDocumentFragment(); append(f, kids); return f; }
function icon(paths, cls = 'chev', viewBox = '0 0 16 16') {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', viewBox);
  s.setAttribute('class', cls);
  s.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
  }
  return s;
}
const chevRight = () => icon(['M6 3l5 5-5 5']);
const chevDown = () => icon(['M4 6l4 4 4-4']);
const extIcon = () => icon(['M6 3h7v7', 'M13 3L4 12'], '');
const searchIcon = () => { const s = icon(['M20 20l-4.2-4.2'], '', '0 0 24 24'); const c = document.createElementNS(SVG_NS, 'circle'); c.setAttribute('cx', '11'); c.setAttribute('cy', '11'); c.setAttribute('r', '6.5'); s.prepend(c); return s; };
// ---------------------------------------------------------------- back (Version 3.20)
// The way here within the app, so the arrow goes back where you came from
// (and to the same scroll position), not to a fixed parent. A link opened
// from outside, with nothing before it, falls back to the page's parent.
const NAV_KEY = 'hm.nav';
let navStack = (() => { try { return JSON.parse(sessionStorage.getItem(NAV_KEY)) || []; } catch { return []; } })();
const scrollMemo = new Map();
let navBack = false;
const curHash = () => (location.hash && location.hash !== '#' ? location.hash : '#/');
function saveNav() { try { sessionStorage.setItem(NAV_KEY, JSON.stringify(navStack.slice(-50))); } catch { /* ignore */ } }
let lastHash = curHash();
function noteNav() {
  const now = curHash();
  const prevHash = lastHash;
  lastHash = now;
  if (prevHash) scrollMemo.set(prevHash, window.scrollY);
  navBack = navStack.length > 1 && navStack[navStack.length - 2] === now;
  if (navBack) navStack.pop();
  else if (navStack[navStack.length - 1] !== now) navStack.push(now);
  saveNav();
}
if (!navStack.length || navStack[navStack.length - 1] !== curHash()) { navStack.push(curHash()); saveNav(); }
// Filters change the address in place (history.replaceState): the way back
// follows, so the arrow returns to the page as it was left.
const replaceStateRaw = history.replaceState.bind(history);
history.replaceState = (...args) => {
  replaceStateRaw(...args);
  lastHash = curHash();
  if (navStack.length) navStack[navStack.length - 1] = lastHash; else navStack.push(lastHash);
  saveNav();
};

const ROUTE_LABEL = { '': 'Idag', rapport: 'Rapporten', handelse: 'Händelsen', arkiv: 'Arkiv', amnen: 'Ämnen', karta: 'Karta',
  narrativ: 'Narrativ', trender: 'Narrativ', myndigheter: 'Myndigheter', handlingsalternativ: 'Handlingsalternativ',
  styrkor: 'Styrkor', veckorapport: 'Egen rapport', rapportarkiv: 'Rapportarkiv', aktorer: 'Aktörer i incidenter', valkommen: 'Inbjudan', bedom: 'Bedöm', mina: 'Mina bedömningar', kalla: 'Källan', admin: 'Administration', om: 'Om', rattelser: 'Rättelser' };
function labelOf(hash) {
  const first = hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  if (first === 'styrkor' && /[?&](sys|unit)=/.test(hash)) return 'Förbandet';
  if (first === 'styrkor' && /[?&]s=anfall/.test(hash)) return 'Anfall mot Ukraina';
  return ROUTE_LABEL[first] || 'Tillbaka';
}

function goBack(fallback) {
  if (navStack.length > 1) history.back();
  else location.hash = fallback || '#/';
}

function backLink(href, label) {
  const prev = navStack.length > 1 ? navStack[navStack.length - 2] : null;
  return h('a', { class: 'back', href: prev || href, onclick: (ev) => { ev.preventDefault(); goBack(href); } },
    icon(['M12.5 4l-6 6 6 6'], '', '0 0 20 20'), prev ? labelOf(prev) : label);
}

// ---------------------------------------------------------------- formatting
const fmt1 = (v) => (v == null || Number.isNaN(Number(v)) ? '–' : Number(v).toFixed(1).replace('.', ','));
const fmtScore = (v) => (v == null ? '–' : Number.isInteger(Number(v)) ? String(v) : fmt1(v));
const signed = (v) => { const n = Number(v) || 0; return (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt1(Math.abs(n)); };
const toDate = (d) => new Date(`${d}T12:00:00Z`);
const dateLong = (d) => toDate(d).toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const dateShort = (d) => toDate(d).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
const weekdayShort = (d) => toDate(d).toLocaleDateString('sv-SE', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
const addDays = (d, n) => { const x = toDate(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const tsFmt = (ts) => { const x = new Date(ts); return Number.isNaN(x.getTime()) ? '' : x.toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
const countryName = (c) => COUNTRY[c] || c;
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const eventHref = (date, id) => `#/handelse/${encodeURIComponent(date)}/${encodeURIComponent(id)}`;

// Shared links are real paths the Worker answers with Open Graph tags:
// /h/<date>/<event id> and /d/<date>. The app itself routes on the hash.
const shareEventUrl = (date, id) => `${location.origin}/h/${encodeURIComponent(date)}/${encodeURIComponent(id)}`;
const shareDayUrl = (date) => `${location.origin}/d/${encodeURIComponent(date)}`;
function translateSharePath() {
  const m = location.pathname.match(/^\/(h|d)\/(\d{4}-\d{2}-\d{2})(?:\/([^/]+))?\/?$/);
  if (!m) return;
  let id = m[3] || '';
  try { id = decodeURIComponent(id); } catch { /* keep as is */ }
  const hash = m[1] === 'h' && id ? eventHref(m[2], id) : m[1] === 'd' ? `#/rapport/${encodeURIComponent(m[2])}` : '#/';
  history.replaceState(null, '', `/${hash}`);
}

// navigator.share where there is one (phones), otherwise copy the link.
async function shareLink({ title, text, url }) {
  if (navigator.share) {
    try { await navigator.share({ title, text, url }); return; } catch (e) {
      if (e && e.name === 'AbortError') return;   // the reader closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    announce('Länken är kopierad');
  } catch {
    openSheet((close) => frag(
      h('h2', { class: 'title-m' }, 'Dela'),
      h('p', { class: 'small muted' }, 'Kopiera länken:'),
      h('input', { class: 'share-url', type: 'text', readonly: true, value: url, autofocus: true, onfocus: (ev) => ev.target.select() }),
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Stäng'))),
    { label: 'Dela' });
  }
}
function shareIcon() {
  return icon(['M12 3v12', 'M7.5 7.5L12 3l4.5 4.5', 'M5 13v6h14v-6'], '', '0 0 24 24');
}
function shareButton(info, label = 'Dela') {
  return h('button', { class: 'share-btn', type: 'button', onclick: () => shareLink(info) }, shareIcon(), label);
}
// ---- Version 3.43: invite a friend. Anyone may read Hotmonitor without an
// account, so an invitation is the app's link with a ready message: shared
// through the phone's own sheet, or SMS, WhatsApp, mail or a copy. The
// Worker counts how often the sheet is used and how many arrive by such a
// link (GET /api/hit, nothing about who).
const INVITE_PARAM = 'inbjudan';
function hit(kind) { fetch(`/api/hit?e=${encodeURIComponent(kind)}`, { credentials: 'same-origin', keepalive: true }).catch(() => {}); }
function inviteIcon(cls = '') {
  return icon(['M15 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 3 17.5V19', 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M19 8v6', 'M16 11h6'], cls, '0 0 24 24');
}
function inviteButton(label = 'Bjud in', cls = 'invite-btn') {
  return h('button', { class: cls, type: 'button', onclick: openInviteFriend }, inviteIcon(), label);
}
function openInviteFriend() {
  hit('invite_open');
  const url = `${location.origin}/?v=${INVITE_PARAM}`;
  const latest = store.index && store.index[0];
  const idx = latest && latest.threat_index != null ? ` Dagens hotindex: ${String(latest.threat_index).replace('.', ',')} av 10.` : '';
  const defaultText = `Jag följer Hotmonitor – en daglig sammanställning av ryska hybridhot mot Sverige och Europa, med källor.${idx} Gratis och utan konto:`;
  openSheet((close) => {
    const msg = h('textarea', { class: 'invite-msg', rows: 4, 'aria-label': 'Meddelandet' }, defaultText);
    const full = () => `${msg.value.trim()} ${url}`;
    const sent = (how) => { hit(`invite_${how}`); announce('Tack för att du tipsar!'); };
    const go = (how, href) => () => { sent(how); window.open(href, '_blank', 'noopener'); };
    const copyBtn = h('button', { class: 'btn', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(full()); copyBtn.textContent = 'Kopierat ✓'; sent('copy'); } catch { msg.select(); }
    } }, 'Kopiera');
    return frag(
      h('div', { class: 'invite-head' }, h('span', { class: 'invite-badge', 'aria-hidden': 'true' }, inviteIcon()),
        h('div', null, h('h2', { class: 'title-m' }, 'Bjud in en vän'),
          h('p', { class: 'small muted' }, 'Hotmonitor är gratis och kräver inget konto. Skicka länken till någon som borde följa hotläget.'))),
      msg,
      h('p', { class: 'small muted invite-url' }, url),
      navigator.share ? h('button', { class: 'btn primary invite-share', type: 'button', onclick: () => {
        navigator.share({ title: 'Hotmonitor', text: msg.value.trim(), url }).then(() => sent('share')).catch(() => {});
      } }, inviteIcon(), 'Skicka inbjudan') : null,
      h('div', { class: 'invite-grid' },
        h('button', { class: 'btn', type: 'button', onclick: go('sms', `sms:?&body=${encodeURIComponent(full())}`) }, 'SMS'),
        h('button', { class: 'btn', type: 'button', onclick: go('whatsapp', `https://wa.me/?text=${encodeURIComponent(full())}`) }, 'WhatsApp'),
        h('button', { class: 'btn', type: 'button', onclick: go('mail', `mailto:?subject=${encodeURIComponent('Tips: Hotmonitor')}&body=${encodeURIComponent(full())}`) }, 'Mejl'),
        copyBtn),
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Stäng')));
  }, { label: 'Bjud in en vän' });
}
// A card on Idag, now and then: not on the first visit, and away for two
// weeks once closed or used.
const INVITE_NUDGE_KEY = 'hm.inviteNudge';
function inviteNudge() {
  let st = {};
  try { st = JSON.parse(localStorage.getItem(INVITE_NUDGE_KEY) || '{}'); } catch { /* private mode */ }
  const now = Date.now();
  if (!st.first) { st.first = now; try { localStorage.setItem(INVITE_NUDGE_KEY, JSON.stringify(st)); } catch { /* */ } }
  if (now - st.first < 2 * 864e5 || (st.hidden && now - st.hidden < 14 * 864e5)) return null;
  const hide = () => { st.hidden = Date.now(); try { localStorage.setItem(INVITE_NUDGE_KEY, JSON.stringify(st)); } catch { /* */ } card.remove(); };
  const card = h('section', { class: 'card card-pad invite-card', 'aria-labelledby': 'inv-title' },
    h('div', { class: 'invite-head' }, h('span', { class: 'invite-badge', 'aria-hidden': 'true' }, inviteIcon()),
      h('div', null, h('h2', { class: 'invite-card-title', id: 'inv-title' }, 'Känner du någon som borde följa hotläget?'),
        h('p', { class: 'small muted' }, 'Tipsa en vän eller kollega. Det är gratis och kräver inget konto.'))),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => { hide(); openInviteFriend(); } }, 'Bjud in'),
      h('button', { class: 'btn', type: 'button', onclick: hide }, 'Inte nu')));
  return card;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function scoreClass(s) { const n = Number(s); return n >= 8 ? 'score' : n >= 5 ? 'score mid' : 'score low'; }
function verdictPill(value, pending) {
  return h('span', { class: `verdict v-${value}${pending ? ' v-pending' : ''}` }, VERDICT[value], pending ? ' · väntar' : '');
}
function tierBadge(t) {
  const n = Number(t);
  return n ? h('span', { class: `badge tier-${Math.min(5, Math.max(1, n))}` }, `Nivå ${n}`) : null;
}
function firstSentence(text, max = 180) {
  const s = String(text || '').trim();
  const cut = s.search(/[.!?](\s|$)/);
  const one = cut > 0 && cut < max ? s.slice(0, cut + 1) : s;
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

// ---------------------------------------------------------------- router
let renderSeq = 0;
let currentRoute = '';
let hasNavigated = false;   // the first render keeps the browser's own focus
let assessmentsReady = Promise.resolve();

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  return { parts, q: new URLSearchParams(qs) };
}

// Change query parameters of the current view without a new history entry.
function updateHash(mutate) {
  const { parts, q } = parseHash();
  mutate(q);
  const path = `#/${parts.map(encodeURIComponent).join('/')}`;
  const qs = q.toString();
  history.replaceState(null, '', `${path}${qs ? `?${qs}` : ''}`);
  route({ keepScroll: true });
}

// The pages behind "Mer" light that button instead of a tab.
const MORE_ROUTES = new Set(['arkiv', 'rapport', 'amnen', 'myndigheter', 'handlingsalternativ', 'veckorapport', 'rapportarkiv', 'aktorer', 'om', 'rattelser']);
function setTab(tab) {
  const shown = MORE_ROUTES.has(currentRoute) ? 'mer' : tab;
  for (const a of document.querySelectorAll('.tabbar [data-tab]')) {
    if (a.dataset.tab === shown) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

// The way into the user's own report or presentation: first in Mer and at
// the end of Dagens brief.
function makeReportCta(onclick) {
  return h('button', { class: 'make-cta', type: 'button', onclick },
    h('span', { class: 'make-cta-ic', 'aria-hidden': 'true' },
      icon(['M5 3h9l5 5v13H5z', 'M14 3v5h5', 'M8.5 13h7', 'M8.5 16.5h5'], '', '0 0 24 24')),
    h('span', { class: 'make-cta-main' },
      h('span', { class: 'make-cta-t' }, 'Skapa egen underrättelserapport'),
      h('span', { class: 'make-cta-s' }, 'Rapport som PDF eller presentation · välj period, fokus och vad som ska med')),
    chevRight());
}

// "Mer": the pages without a tab of their own, and the app's settings.
function openMore() {
  openSheet((close) => {
    const go = (href) => () => { close(); if (location.hash === href) route(); else location.hash = href; };
    const act = (fn) => () => { close(); setTimeout(fn, 0); };
    const nNew = unseenFeatures().length;
    const unreadArchive = badgeCounts.arkiv || 0;
    const row = (label, note, onclick, glow) => h('li', null,
      h('button', { class: 'more-row', type: 'button', onclick }, h('span', null, label), note ? h('span', { class: `more-note${glow ? ' feat-glow' : ''}` }, note) : null));
    return frag(
      h('h2', { class: 'title-m' }, 'Mer'),
      makeReportCta(go('#/veckorapport')),
      h('button', { class: 'btn primary invite-more', type: 'button', onclick: act(openInviteFriend) }, inviteIcon(), 'Bjud in en vän – gratis, inget konto'),
      h('ul', { class: 'more-list' },
        row('Arkiv', unreadArchive ? `${unreadArchive} olästa` : 'Tidigare dagar', go('#/arkiv')),
        row('Rapportarkiv', 'Egna rapporter och presentationer', go('#/rapportarkiv')),
        row('Ämnen', 'Sök och följ', go('#/amnen')),
        row('Myndigheter', 'Svenska lägesbilder', go('#/myndigheter')),
        row('Handlingsalternativ', null, go('#/handlingsalternativ')),
        row('Funktioner', nNew ? `${nNew} nya` : null, act(() => { markFeaturesSeen(); openFeatures(); }), nNew > 0),
        row('Notiser och hemskärm', null, act(openSettings)),
        canOfferInstall() ? row('Lägg till på hemskärmen', null, act(openInstall)) : null,
        row('Om Hotmonitor', null, go('#/om')),
        row('Rättelser', null, go('#/rattelser')),
        isAdmin() ? row('Status och administration', null, go('#/admin')) : null),
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Stäng')));
  }, { label: 'Mer' });
}

async function route({ keepScroll = false } = {}) {
  const seq = ++renderSeq;
  const { parts, q } = parseHash();
  const [first, ...rest] = parts;
  currentRoute = first || '';
  let tab = 'idag';
  let view;
  switch (first) {
    case undefined: view = () => viewReport(null, q); break;
    case 'rapport': tab = 'arkiv'; view = () => viewReport(rest[0], q); break;
    case 'handelse': view = () => viewEvent(rest[0], rest[1]); break;
    case 'arkiv': tab = 'arkiv'; view = () => viewArchive(q); break;
    case 'amnen': tab = 'amnen'; view = () => viewTopics(q); break;
    case 'karta': tab = 'karta'; view = () => (q.get('v') === 'inc' ? viewIncidents(q) : viewMap(q)); break;
    // #/trender is the tab's first name; links to it still work.
    case 'narrativ': case 'trender': tab = 'narrativ'; view = () => viewTrends(q); break;
    case 'myndigheter': view = () => viewAuthorities(q); break;
    case 'handlingsalternativ': view = () => viewCourses(); break;
    case 'veckorapport': view = () => viewBrief(); break;
    case 'rapportarkiv': view = () => viewBriefArchive(q); break;
    case 'aktorer': view = () => viewActors(); break;
    case 'styrkor': tab = 'styrkor'; view = () => (q.get('s') === 'anfall' ? viewStrikes()
      : q.get('sys') ? viewForceSystem(q.get('sys')) : q.get('unit') ? viewForceUnit(q.get('unit')) : viewForces()); break;
    case 'bedom': tab = 'bedom'; view = () => viewAssess(q); break;
    case 'mina': tab = 'bedom'; view = () => viewMine(); break;
    case 'kalla': view = () => viewSource(rest.join('/')); break;
    case 'admin': tab = ''; view = () => viewAdmin(q); break;
    case 'om': tab = ''; view = () => viewAbout(); break;
    case 'valkommen': tab = ''; view = () => viewWelcome(q); break;
    case 'rattelser': tab = ''; view = () => viewCorrections(); break;
    default: view = () => viewReport(null, q);
  }
  setTab(tab);
  const main = document.getElementById('view');
  if (!main) return;
  const y = window.scrollY;
  let node;
  try { node = await view(); } catch (e) { node = errorView(e); }
  if (seq !== renderSeq) return;
  // Every page but Idag itself has the arrow back.
  if (currentRoute !== '' && node && !(node.querySelector && node.querySelector('.back'))) {
    const fallback = tab && tab !== 'idag' && currentRoute !== tab ? `#/${tab}` : '#/';
    const wrap = document.createDocumentFragment();
    wrap.append(backLink(fallback, labelOf(fallback)), node);
    node = wrap;
  }
  main.replaceChildren(node);
  const back = navBack && scrollMemo.has(curHash()) ? scrollMemo.get(curHash()) : null;
  navBack = false;
  if (back != null) {
    window.scrollTo(0, back);
    requestAnimationFrame(() => window.scrollTo(0, back));   // after late layout (maps, images)
  } else {
    window.scrollTo(0, keepScroll ? y : 0);
  }
  // A1: a new page (not a redraw of the same one) moves focus to its heading,
  // so a screen reader starts there; <main> is no longer a live region.
  if (!keepScroll && hasNavigated) {
    const h1 = main.querySelector('h1');
    if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
  }
  hasNavigated = true;
  // #/om?s=integritet and the like: open Om at that section.
  const anchor = currentRoute === 'om' && q.get('s') ? document.getElementById(`om-${q.get('s')}`) : null;
  if (anchor && !keepScroll) anchor.scrollIntoView({ block: 'start' });
}

function rerender() { if (!isDragging() && !document.querySelector('dialog[open]')) route({ keepScroll: true }); }

function errorView(e) {
  if (e instanceof DeniedError) {
    return h('div', { class: 'empty' },
      h('p', { class: 'title-m' }, 'Ingen åtkomst'),
      h('p', { class: 'muted' }, 'Din e-postadress är verifierad, men den har inte åtkomst till Hotmonitor. Kontakta en administratör om du behöver komma in.'));
  }
  if (e instanceof AuthError) {
    return h('div', { class: 'empty' },
      h('p', { class: 'title-m' }, 'Logga in igen'),
      h('p', { class: 'muted' }, 'Inloggningen saknas eller har gått ut.'),
      h('a', { class: 'btn primary', href: '/login' }, 'Logga in'));
  }
  if (e instanceof OfflineError) {
    return h('div', { class: 'empty' },
      h('p', { class: 'title-m' }, 'Ingen anslutning'),
      h('p', { class: 'muted' }, 'Det finns ingen sparad kopia av den här sidan ännu.'),
      h('button', { class: 'btn', type: 'button', onclick: () => route() }, 'Försök igen'));
  }
  console.error(e);
  const [title, text] = friendlyError(e);
  return h('div', { class: 'empty' },
    h('h1', { class: 'title-m' }, title),
    text ? h('p', { class: 'muted' }, text) : null,
    // The server's own (English, technical) words only for administrators.
    isAdmin() ? h('p', { class: 'muted small' }, `Tekniskt: ${String((e && e.message) || e)}`) : null,
    h('button', { class: 'btn', type: 'button', onclick: () => route() }, 'Försök igen'));
}

// U8: known failures in Swedish; the technical text stays out of sight.
const BUSY = 'Hotmonitor har många besökare just nu, försök igen om en stund.';
function friendlyError(e) {
  const status = e instanceof HttpError ? e.status : 0;
  if (status === 429 || /1027/.test(String(e && e.message))) return ['Många besökare just nu', BUSY];
  if (status === 404) return ['Hittades inte', 'Sidan eller uppgiften finns inte, eller har inte publicerats än.'];
  if (status === 503) return ['Tillfälligt otillgängligt', 'Tjänsten är tillfälligt otillgänglig. Försök igen om en stund.'];
  if (status >= 500) return ['Fel på servern', 'Något gick fel hos Hotmonitor. Försök igen om en stund.'];
  return ['Något gick fel', 'Sidan kunde inte visas. Försök igen.'];
}

function emptyState(text, ...extra) { return h('div', { class: 'empty' }, h('p', null, text), ...extra); }
function adminOnly() { return emptyState('Den här delen är bara för administratörer.'); }

// ---------------------------------------------------------------- sheets
// Bottom sheets are native modal <dialog>s: the rest of the page is inert,
// focus stays inside, and Esc closes them.
function openSheet(build, { label } = {}) {
  const dlg = h('dialog', { class: 'sheet', 'aria-label': label || null });
  const close = () => { if (dlg.open) dlg.close(); };
  // Changes made while the sheet was open were not painted: catch up now.
  dlg.addEventListener('close', () => { dlg.remove(); if (LIVE_ROUTES.has(currentRoute)) rerender(); });
  dlg.addEventListener('click', (ev) => { if (ev.target === dlg) close(); });
  append(dlg, [h('div', { class: 'sheet-body' }, build(close))]);
  document.body.append(dlg);
  dlg.showModal();
  const first = dlg.querySelector('[autofocus]');
  if (first) first.focus();
  return dlg;
}

function hostOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.hostname.replace(/^www\./, '');
  } catch { return null; }
}

// Every link that leaves the app goes through this warning first.
function openExternal(url, info = {}) {
  const host = hostOf(url);
  if (!host) return;
  openSheet((close) => frag(
    h('h2', { class: 'title-m', id: 'ext-title' }, 'Du lämnar Hotmonitor'),
    h('p', null, 'Du öppnar ', h('b', null, host), info.outlet ? ` (${info.outlet})` : '', '.'),
    h('p', { class: 'small muted' }, [
      info.tier ? `Källnivå ${info.tier}` : null,
      info.date ? `hämtad ${dateShort(info.date)}` : null,
    ].filter(Boolean).join(' · ')),
    h('p', { class: 'small muted' }, 'Externa sidor kan spåra dig. Det mesta av innehållet finns sammanfattat här i appen.'),
    h('div', { class: 'sheet-actions' },
      h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, 'Stanna kvar'),
      h('a', { class: 'btn primary', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: () => setTimeout(close, 0) }, 'Öppna originalet', extIcon()))),
  { label: 'Du lämnar Hotmonitor' });
}

function externalButton(url, info, label = 'Läs originalet') {
  if (!url || !hostOf(url)) return null;
  return h('button', { class: 'btn', type: 'button', onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); openExternal(url, info); } }, label, extIcon());
}


// ---------------------------------------------------------------- device: home screen, notifications
// On localhost only, ?sim=ios, ?sim=ios-standalone or ?sim=android fakes
// the device so these flows can be tried from a desktop browser.
const SIM = (() => {
  if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return '';
  try {
    const m = /[?&]sim=([a-z-]+)/.exec(location.search);
    if (m) sessionStorage.setItem('hm.sim', m[1] === 'off' ? '' : m[1]);
    return sessionStorage.getItem('hm.sim') || '';
  } catch { return ''; }
})();
const isIOS = () => (SIM ? SIM.startsWith('ios')
  : /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const isAndroid = () => (SIM ? SIM === 'android' : /android/i.test(navigator.userAgent));
const isStandalone = () => (SIM ? SIM.endsWith('standalone')
  : navigator.standalone === true || matchMedia('(display-mode: standalone)').matches);
const platformOf = () => (isIOS() ? 'ios' : isAndroid() ? 'android' : 'desktop');
const PLATFORM_SV = { ios: 'iPhone/iPad', android: 'Android', desktop: 'dator' };
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

let installPrompt = null;   // Chrome/Android: the deferred beforeinstallprompt event
window.addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  installPrompt = ev;
  if (currentRoute === '') rerender();
});
window.addEventListener('appinstalled', () => { installPrompt = null; if (currentRoute === '') rerender(); });

// iOS never fires beforeinstallprompt; ignore one a simulated iOS page gets.
const promptReady = () => !!installPrompt && !isIOS();
const canOfferInstall = () => !isStandalone() && (isIOS() || isAndroid() || promptReady());


function figIcon(paths, cls) { return icon(paths, cls, '0 0 24 24'); }
const shareGlyph = (cls = 'fig-glyph') => figIcon(['M12 3v12', 'M8 7l4-4 4 4', 'M6 11H5v10h14V11h-1'], cls);
const addGlyph = (cls = 'fig-glyph') => figIcon(['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M12 8v8', 'M8 12h8'], cls);

function iosSteps() {
  const step = (n, title, detail, figure) => h('li', { class: 'istep' },
    h('div', { class: 'istep-text' }, h('span', { class: 'istep-n', 'aria-hidden': 'true' }, String(n)),
      h('div', null, h('b', null, title), detail ? h('div', { class: 'small muted' }, detail) : null)),
    h('div', { class: 'fig', 'aria-hidden': 'true' }, figure));
  const toolbar = h('div', { class: 'fig-toolbar' },
    figIcon(['M15 5l-7 7 7 7'], 'fig-dim'), figIcon(['M9 5l7 7-7 7'], 'fig-dim'),
    h('span', { class: 'fig-hit' }, shareGlyph()),
    figIcon(['M6 4h12v17l-6-4-6 4z'], 'fig-dim'), figIcon(['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'], 'fig-dim'));
  const menu = h('div', { class: 'fig-menu' },
    h('div', { class: 'fig-mrow dim' }, h('span', null, 'Kopiera'), figIcon(['M8 8h11v12H8z', 'M5 16V4h11'], 'fig-glyph')),
    h('div', { class: 'fig-mrow hit' }, h('span', null, 'Lägg till på hemskärmen'), addGlyph()),
    h('div', { class: 'fig-mrow dim' }, h('span', null, 'Lägg till bokmärke'), figIcon(['M6 4h12v17l-6-4-6 4z'], 'fig-glyph')));
  const header = h('div', { class: 'fig-header' },
    h('span', { class: 'dim' }, 'Avbryt'), h('b', null, 'Lägg till på hemskärmen'), h('span', { class: 'fig-hit-text' }, 'Lägg till'));
  const notSafari = /crios|fxios|edgios/i.test(navigator.userAgent);
  return frag(
    notSafari ? h('p', { class: 'notice' }, 'Öppna sidan i Safari först – det är där det fungerar säkrast.') : null,
    h('ol', { class: 'isteps' },
      step(1, 'Tryck på Dela-knappen', 'Längst ned i Safari (på iPad uppe till höger).', toolbar),
      step(2, 'Välj ”Lägg till på hemskärmen”', 'Rulla ned i listan om du inte ser raden direkt.', menu),
      step(3, 'Tryck på ”Lägg till”', 'Uppe till höger.', header)),
    h('p', { class: 'small muted' }, 'Öppna sedan Hotmonitor från hemskärmen. Du behöver logga in en gång till där, med en ny engångskod.'));
}

async function openInstall() {
  if (promptReady()) {
    const ev = installPrompt;
    installPrompt = null;
    try { await ev.prompt(); await ev.userChoice; } catch { /* dismissed */ }
    rerender();
    return;
  }
  openSheet((close) => frag(
    h('h2', { class: 'title-m' }, 'Lägg till på hemskärmen'),
    isIOS() ? iosSteps()
      : isAndroid()
        ? h('ol', { class: 'bullets' },
          h('li', null, 'Öppna menyn ⋮ uppe till höger i Chrome.'),
          h('li', null, 'Välj ”Installera app” eller ”Lägg till på startskärmen”.'),
          h('li', null, 'Bekräfta med ”Installera”.'))
        : h('ol', { class: 'bullets' },
          h('li', null, 'Chrome eller Edge: klicka på installationsikonen till höger i adressfältet.'),
          h('li', null, 'Safari på Mac: menyn Arkiv → Lägg till i Dock.')),
    h('div', { class: 'sheet-actions' },
      h('button', { class: 'btn primary', type: 'button', autofocus: true, onclick: close }, 'Klart'))),
  { label: 'Lägg till på hemskärmen' });
}

function b64uToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!pushSupported()) return null;
  try { return await (await navigator.serviceWorker.ready).pushManager.getSubscription(); } catch { return null; }
}

// Called from the switch's change handler: the permission prompt must come
// straight from the user's tap, before any await.
async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'blocked' : 'dismissed');
  const reg = await navigator.serviceWorker.ready;
  // Guests subscribe without a login (Version 3.23). Before the database is
  // upgraded the Worker answers 503 (or, older, asks for a login).
  const notYet = (e) => e instanceof HttpError && e.status === 503 || (isGuest() && (e instanceof AuthError || (e instanceof HttpError && [403, 404].includes(e.status))));
  let key;
  try { key = await pushKey(); } catch (e) { throw notYet(e) ? new Error('guest-soon') : e; }
  if (!key) throw new Error('nokey');
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe().catch(() => {});
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
  const { topics, countries } = savedFollow();
  try {
    await pushSubscribe({ ...sub.toJSON(), topics, countries });
  } catch (e) {
    await sub.unsubscribe().catch(() => {});
    throw notYet(e) ? new Error('guest-soon') : e;
  }
}

function pushErrorText(e) {
  const m = String((e && e.message) || e);
  return m === 'blocked' ? 'Notiser är blockerade. Tillåt dem för Hotmonitor i enhetens inställningar.'
    : m === 'dismissed' ? 'Du valde att inte tillåta notiser.'
      : m === 'guest-soon' ? 'Notiser för gäster öppnar snart.'
        : 'Det gick inte att ändra notiserna just nu. Försök igen.';
}

// The topics and countries this device follows; kept here too, since the
// server takes them but does not hand them back.
const FOLLOW_KEY = 'hm.follow';
function savedFollow() {
  try {
    const v = JSON.parse(localStorage.getItem(FOLLOW_KEY) || '{}');
    return { topics: Array.isArray(v.topics) ? v.topics : [], countries: Array.isArray(v.countries) ? v.countries : [] };
  } catch { return { topics: [], countries: [] }; }
}
function saveFollow(f) { try { localStorage.setItem(FOLLOW_KEY, JSON.stringify(f)); } catch { /* private mode */ } }

function followChoices() {
  const topics = new Set(); const countries = new Set();
  for (const r of loadedReports()) for (const e of r.events || []) {
    for (const t of e.topics || []) if (TOPICS.includes(t)) topics.add(t);
    for (const c of e.countries || []) if (/^[A-Z]{2}$/.test(c)) countries.add(c);
  }
  const f = savedFollow();
  f.topics.forEach((t) => TOPICS.includes(t) && topics.add(t));
  f.countries.forEach((c) => countries.add(c));
  return { topics: TOPICS.filter((t) => topics.has(t)), countries: [...countries].sort((a, b) => countryName(a).localeCompare(countryName(b), 'sv')) };
}

// Topic and country chips; each change goes to /api/push/prefs at once.
function followSection(status) {
  const { topics, countries } = followChoices();
  if (!topics.length && !countries.length) return null;
  const f = savedFollow();
  const sel = { topics: new Set(f.topics), countries: new Set(f.countries) };
  const send = async () => {
    const next = { topics: [...sel.topics], countries: [...sel.countries] };
    saveFollow(next);
    const sub = await currentSubscription();
    if (!sub) { status.textContent = 'Sparat. Det gäller när notiserna är på.'; return; }
    status.textContent = 'Sparar…';
    try {
      await pushPrefs(sub.endpoint, next.topics, next.countries);
      status.textContent = next.topics.length || next.countries.length ? 'Du följer dina val.' : 'Du följer allt.';
    } catch (e) {
      status.textContent = e instanceof HttpError && e.status === 503 ? 'Att följa ämnen öppnar snart.' : 'Valet kunde inte sparas just nu. Försök igen.';
    }
  };
  const chip = (set, value, label) => {
    const b = h('button', { class: 'chip fchip', type: 'button', 'aria-pressed': String(set.has(value)) }, label);
    b.addEventListener('click', () => {
      if (set.has(value)) set.delete(value); else set.add(value);
      b.setAttribute('aria-pressed', String(set.has(value)));
      send();
    });
    return b;
  };
  return h('div', { class: 'follow' },
    h('h3', { class: 'about-h3' }, 'Följ ämnen och länder'),
    h('p', { class: 'small muted' }, 'Notiser om händelser bara när de rör det du väljer. Inget valt: allt. Notiser om hotindex kommer alltid.'),
    topics.length ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Ämnen' }, topics.map((t) => chip(sel.topics, t, t))) : null,
    countries.length ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Länder' }, countries.map((c) => chip(sel.countries, c, countryName(c)))) : null);
}

async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  await pushUnsubscribe(endpoint).catch(() => {});
}

function openSettings() {
  openSheet((close) => {
    const status = h('p', { class: 'small muted', role: 'status', 'aria-live': 'polite' });
    const iosNeedsInstall = isIOS() && !isStandalone();
    let body;
    if (!pushSupported() || iosNeedsInstall) {
      body = iosNeedsInstall
        ? frag(
          h('p', null, 'På iPhone fungerar notiser bara när Hotmonitor är tillagd på hemskärmen och öppnad därifrån.'),
          h('button', { class: 'btn primary', type: 'button', onclick: () => { close(); openInstall(); } }, 'Så lägger du till den'))
        : h('p', null, 'Den här webbläsaren stöder inte notiser.');
    } else {
      const toggle = h('input', { type: 'checkbox', role: 'switch', id: 'push-toggle', class: 'switch', disabled: true });
      toggle.addEventListener('change', () => {
        const on = toggle.checked;
        toggle.disabled = true;
        status.textContent = on ? 'Slår på…' : 'Stänger av…';
        (on ? enablePush() : disablePush()).then(() => {
          pushState = on ? 'on' : 'off';
          status.textContent = on ? 'Notiser är på för den här enheten.' : 'Notiser är avstängda.';
        }).catch((e) => {
          toggle.checked = !on;
          status.textContent = pushErrorText(e);
        }).finally(() => { toggle.disabled = false; });
      });
      currentSubscription().then((sub) => {
        toggle.checked = !!sub && Notification.permission === 'granted';
        toggle.disabled = false;
        if (Notification.permission === 'denied') status.textContent = 'Notiser är blockerade i enhetens inställningar.';
      });
      body = frag(
        h('div', { class: 'switch-row' },
          h('label', { for: 'push-toggle' }, h('b', null, 'Notiser vid allvarliga händelser')),
          toggle),
        h('p', { class: 'small' }, 'Du får en notis när hotindex ändras med 0,5 eller mer, eller när en ny händelse får 9–10 i trovärdighet.'),
        isAdmin() ? h('p', { class: 'small muted' }, 'Som administratör får du också ett larm om morgonrapporten uteblir.') : null,
        isGuest() ? h('p', { class: 'small muted' }, 'Du behöver inget konto. Notisen går till den här webbläsaren; vi får ingen e-postadress.') : null,
        h('p', { class: 'small muted' }, 'Inga notiser mellan 22 och 07, och på lördagar och söndagar inte före 10.30. Det som händer under tiden kommer då.'),
        h('p', { class: 'small muted' }, 'Inställningen gäller den här enheten.'),
        followSection(status));
    }
    return frag(
      h('h2', { class: 'title-m' }, 'Notiser'),
      body,
      status,
      canOfferInstall() && !iosNeedsInstall ? h('div', { class: 'settings-row' },
        h('span', { class: 'small' }, 'Hotmonitor finns inte på hemskärmen ännu.'),
        h('button', { class: 'btn', type: 'button', onclick: () => { close(); openInstall(); } }, 'Lägg till på hemskärmen')) : null,
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, 'Stäng')));
  }, { label: 'Notiser' });
}

// ---------------------------------------------------------------- notices, push nudge
const DISMISS_KEY = 'hm.dismissedNotices';
function dismissedNotices() {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')); } catch { return new Set(); }
}
function dismissNotice(id) {
  const ids = dismissedNotices(); ids.add(id);
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...ids].slice(-100))); } catch { /* private mode */ }
}

function noticeCards() {
  const hidden = dismissedNotices();
  const shown = store.notices.filter((n) => n && n.id && !hidden.has(n.id));
  if (!shown.length) return null;
  return frag(...shown.map((n) => h('section', { class: 'card card-pad notice-card', 'aria-label': `Meddelande: ${n.title}` },
    h('div', { class: 'kicker amber' }, 'Meddelande'),
    h('h2', { class: 'title-m' }, n.title),
    h('p', { class: 'small' }, n.body),
    h('div', { class: 'btn-row' },
      n.url ? h('a', { class: 'btn primary', href: n.url.startsWith('#') ? n.url : n.url }, 'Öppna') : null,
      h('button', { class: 'btn', type: 'button', onclick: () => { dismissNotice(n.id); rerender(); } }, 'Stäng')))));
}

// Whether this device has a push subscription: 'unknown' until checked.
let pushState = 'unknown';
async function refreshPushState() {
  if (!pushSupported()) { pushState = 'unsupported'; return; }
  const sub = await currentSubscription();
  const next = sub && Notification.permission === 'granted' ? 'on' : 'off';
  if (next !== pushState) { pushState = next; if (currentRoute === '') rerender(); }
}
const NUDGE_KEY = 'hm.pushNudgeSnooze';
function nudgeSnoozed() {
  try { return Date.now() < Number(localStorage.getItem(NUDGE_KEY) || 0); } catch { return false; }
}
let nudgeMsg = '';
function pushNudge() {
  if (!isStandalone() || !pushSupported() || pushState !== 'off' || nudgeSnoozed()) return null;
  if (Notification.permission === 'denied') return null;
  const msg = h('p', { class: 'small muted', role: 'status', 'aria-live': 'polite' }, nudgeMsg);
  const btn = h('button', {
    class: 'btn primary', type: 'button',
    // The permission prompt must come straight from this tap: enablePush
    // asks for permission before awaiting anything else.
    onclick: () => {
      btn.disabled = true; msg.textContent = 'Slår på…';
      enablePush().then(() => { pushState = 'on'; nudgeMsg = ''; rerender(); })
        .catch((e) => {
          nudgeMsg = pushErrorText(e);
          msg.textContent = nudgeMsg; btn.disabled = false;
        });
    },
  }, 'Slå på notiser');
  return h('section', { class: 'card card-pad nudge', 'aria-labelledby': 'nudge-title' },
    h('h2', { class: 'kicker amber', id: 'nudge-title' }, 'Få notiser vid allvarliga händelser'),
    h('p', { class: 'small' }, 'En notis när hotindex rör sig mycket, när en ny händelse får 9–10 och när administratörerna skickar ett meddelande.'),
    h('div', { class: 'btn-row' }, btn,
      h('button', { class: 'btn', type: 'button', onclick: () => { try { localStorage.setItem(NUDGE_KEY, String(Date.now() + 14 * 86400000)); } catch { /* private mode */ } rerender(); } }, 'Inte nu')),
    msg);
}

// ---------------------------------------------------------------- first visit
// Three short cards the first time: what Hotmonitor is, how to read the
// figures, notices and the home screen. Skippable; remembered in this browser.
const INTRO_KEY = 'hm.introSeen';
function introSeen() { try { return !!localStorage.getItem(INTRO_KEY); } catch { return true; } }
function markIntroSeen() { try { localStorage.setItem(INTRO_KEY, new Date().toISOString().slice(0, 10)); } catch { /* private mode */ } }

function openIntro() {
  markIntroSeen();
  let step = 0;
  openSheet((close) => {
    const body = h('div', { class: 'intro-body' });
    const dots = h('div', { class: 'intro-dots', 'aria-hidden': 'true' });
    const next = h('button', { class: 'btn primary', type: 'button', autofocus: true });
    const skip = h('button', { class: 'btn', type: 'button', onclick: close }, 'Hoppa över');
    const cards = [
      () => frag(
        h('div', { class: 'kicker amber' }, '1 av 3'),
        h('h2', { class: 'title-m', id: 'intro-title' }, 'Välkommen till Hotmonitor'),
        h('p', null, 'Varje morgon en sammanställning av öppna uppgifter om ryska hybridhot mot Nato, EU och Ukraina: händelser, källor, styrkor och anfall.'),
        h('p', { class: 'small muted' }, 'Texterna skrivs av en AI-modell ur öppna källor och kan innehålla fel. Hotmonitor är ett privat projekt och ingen myndighet.')),
      () => frag(
        h('div', { class: 'kicker amber' }, '2 av 3'),
        h('h2', { class: 'title-m', id: 'intro-title' }, 'Två siffror att hålla isär'),
        h('p', null, h('b', null, 'Hotindex 1–10'), ' högst upp: hur spänt läget är mellan Ryssland och Nato/EU i dag, och en prognos 30 dagar framåt.'),
        h('p', null, h('b', null, 'Trovärdighet 1–10'), ' vid varje händelse: hur väl uppgiften är bekräftad av oberoende källor. Inte hur allvarlig den är. Med bara en oberoende källa blir den högst 6.')),
      () => frag(
        h('div', { class: 'kicker amber' }, '3 av 3'),
        h('h2', { class: 'title-m', id: 'intro-title' }, 'Håll dig uppdaterad'),
        h('p', null, 'Få en notis när läget ändras mycket eller när en väl bekräftad händelse kommer. Lägg Hotmonitor på hemskärmen för att öppna den som en app.'),
        h('div', { class: 'btn-row' },
          pushSupported() ? h('button', { class: 'btn', type: 'button', onclick: () => { close(); openSettings(); } }, bellIcon(), 'Få notiser') : null,
          canOfferInstall() ? h('button', { class: 'btn', type: 'button', onclick: () => { close(); openInstall(); } }, 'Lägg på hemskärmen') : null)),
    ];
    const paint = () => {
      body.replaceChildren(cards[step]());
      dots.replaceChildren(...cards.map((_, i) => h('span', { class: i === step ? 'on' : null })));
      next.textContent = step < cards.length - 1 ? 'Nästa' : 'Kom igång';
      skip.hidden = step === cards.length - 1;
    };
    next.addEventListener('click', () => { if (step < cards.length - 1) { step += 1; paint(); next.focus(); } else close(); });
    paint();
    return frag(body, dots, h('div', { class: 'sheet-actions' }, skip, next));
  }, { label: 'Introduktion' });
}

function bellIcon() {
  return icon(['M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z', 'M10 20.5a2 2 0 0 0 4 0'], '', '0 0 24 24');
}

// ---------------------------------------------------------------- track record, outcomes
async function trackRecords() {
  const index = await loadIndex();
  if (!index.length) return {};
  const r = await loadReport(index[0].date);
  return (r && r.operator_track_record) || {};
}
function trackText(t) {
  if (!t || !Number(t.evaluated)) return null;
  const rate = t.rate != null ? Number(t.rate) : Number(t.agreed) / Number(t.evaluated);
  return `${t.agreed} av ${plural(Number(t.evaluated), 'bedömning', 'bedömningar')} stämde med utfallet (${Math.round(rate * 100)} %)`;
}
const OUTCOME = {
  CONFIRMED: ['Bekräftad senare', 'ok'],
  CONTRADICTED: ['Motsagd senare', 'no'],
  UNRESOLVED: ['Oklart', 'add'],
};
function laterOutcome(e, date, reports) {
  const later = reports.filter((x) => x.date > date).sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const x of later) {
    const hit = (Array.isArray(x.self_check_results) ? x.self_check_results : []).find((c) => c && c.event_id === e.id);
    if (hit && OUTCOME[hit.outcome]) return { ...hit, checked: x.date };
  }
  return null;
}

// ---------------------------------------------------------------- new / read
// Only the last week counts as news: an account's first visit should not
// flag the whole archive as unread.
const SCOPE_DAYS = 7;
let scopeStart = '';            // first report date inside the news window
const badgeCounts = { idag: 0, arkiv: 0, bedom: 0 };

// U6: a guest's first visit draws a line at "now": everything published
// before it counts as read, so a newcomer is not met by "30 olästa".
// The badges and the "nya funktioner" chip start with the second visit.
const FLOOR_KEY = 'hm.readFloor';
let readFloor = null;          // { ts, date }: first visit and the latest report then
let firstVisitNow = false;     // the floor was drawn during this page load
try { readFloor = JSON.parse(localStorage.getItem(FLOOR_KEY) || 'null'); } catch { readFloor = null; }
function ensureReadFloor(index) {
  if (readFloor || !isGuest() || !index.length) return;
  readFloor = { ts: new Date().toISOString(), date: index[0].date };
  firstVisitNow = true;
  try { localStorage.setItem(FLOOR_KEY, JSON.stringify(readFloor)); } catch { /* private mode: this visit only */ }
}
const belowFloor = (date) => isGuest() && readFloor && date <= readFloor.date;

function updateIsNew(u) { return !isRead(u.id) && !(isGuest() && readFloor && u.ts <= readFloor.ts); }

function updatesInScope() {
  const cutoff = Date.now() - SCOPE_DAYS * 86400000;
  return store.updates.filter((u) => new Date(u.ts).getTime() >= cutoff
    && !(isGuest() && readFloor && u.ts <= readFloor.ts));
}
function unreadUpdates() { return updatesInScope().filter((u) => !isRead(u.id)); }
function eventState(date, e) {
  if (!scopeStart || date < scopeStart || belowFloor(date)) return null;
  if (!isRead(e.id)) return 'new';
  if (e.thread_id && unreadUpdates().some((u) => u.thread_id === e.thread_id)) return 'updated';
  return null;
}
function stateBadge(state) {
  if (state === 'new') return h('span', { class: 'nbadge' }, 'Ny');
  if (state === 'updated') return h('span', { class: 'nbadge upd' }, 'Uppdaterad');
  return null;
}

async function computeBadges() {
  try {
    const index = await loadIndex();
    if (!index.length) return;
    const latest = index[0].date;
    ensureScope(index);
    let idag = unreadUpdates().length;
    let arkiv = 0;
    for (const item of index) {
      if (item.date < scopeStart) break;
      // A guest's badges count what is already loaded; fetching the week
      // for them would add six requests to every first visit (review K1).
      if (isGuest() && item.date !== latest && !store.reports.has(item.date)) continue;
      const r = await loadReport(item.date);
      const n = r.events.filter((e) => eventState(r.date, e) === 'new').length;
      if (item.date === latest) idag += n; else arkiv += n;
    }
    // Bedöm counts news items in the latest report with a linked source
    // not yet assessed - the same unit the Bedöm deck shows.
    let bedom = 0;
    if (isAdmin()) {
      const cur = currentByArticle();
      const r = await loadReport(latest);
      for (const e of r.events) {
        if (linkedArticles(e).some((a) => { const c = cur.get(a.id); return !c || c.value === 0; })) bedom += 1;
      }
    }
    Object.assign(badgeCounts, { idag, arkiv, bedom });
    paintBadges();
  } catch (e) {
    if (!(e instanceof OfflineError)) console.warn('badges', e);
  }
}

function paintBadges() {
  for (const a of document.querySelectorAll('.tabbar [data-tab]')) {
    // Arkiv sits behind "Mer" (Version 3.29): its unread count shows there.
    const n = (a.dataset.tab === 'mer' ? (badgeCounts.arkiv || 0) + unseenFeatures().length : badgeCounts[a.dataset.tab]) || 0;
    let b = a.querySelector('.tbadge');
    if (!n) { if (b) b.remove(); a.removeAttribute('aria-description'); continue; }
    if (!b) { b = h('span', { class: 'tbadge', 'aria-hidden': 'true' }); a.append(b); }
    b.textContent = n > 99 ? '99+' : String(n);
    a.setAttribute('aria-description', a.dataset.tab === 'bedom' ? `${n} att bedöma` : `${n} olästa`);
  }
}

// ---------------------------------------------------------------- filters
// Facets are the fixed topics plus every country, ranked by how many events
// mention them in the period, top 10. Several selected = all must match.
const isCountryKey = (k) => /^[A-Z]{2}$/.test(k);
const facetLabel = (k) => (isCountryKey(k) ? countryName(k) : k);

function parseFacets(q) {
  const out = (q.get('f') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const t = q.get('t');
  if (t && !out.includes(t)) out.push(t); // links from before the filter bar
  return [...new Set(out)];
}

function topFacets(events, selected = []) {
  const counts = new Map();
  for (const e of events) {
    for (const t of e.topics) if (TOPICS.includes(t)) counts.set(t, (counts.get(t) || 0) + 1);
    for (const c of new Set(e.countries)) counts.set(c, (counts.get(c) || 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || facetLabel(a[0]).localeCompare(facetLabel(b[0]), 'sv'));
  const top = ranked.slice(0, 10);
  for (const s of selected) if (!top.some(([k]) => k === s)) top.push([s, counts.get(s) || 0]);
  return top;
}

function matchesFacets(e, selected) {
  return selected.every((k) => (isCountryKey(k) ? e.countries.includes(k) : e.topics.includes(k)));
}

function textMatchesFacets(text, selected) {
  const t = norm(text);
  return selected.every((k) => t.includes(norm(facetLabel(k))));
}

function filterBar(facets, selected, onChange) {
  const toggle = (k) => onChange(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k]);
  return h('div', { class: 'fbar-wrap' },
    h('div', { class: 'fbar', role: 'group', 'aria-label': 'Filtrera på ämne eller land' },
      selected.length ? h('button', { class: 'chip fchip clear', type: 'button', onclick: () => onChange([]) }, 'Rensa') : null,
      facets.map(([k, n]) => h('button', {
        class: 'chip fchip', type: 'button', 'aria-pressed': String(selected.includes(k)),
        'aria-label': `${facetLabel(k)}, ${plural(n, 'händelse', 'händelser')}`,
        onclick: () => toggle(k),
      }, facetLabel(k), h('span', { class: 'fcount', 'aria-hidden': 'true' }, String(n))))),
    selected.length ? h('p', { class: 'small muted' }, `Filter: ${selected.map(facetLabel).join(' + ')}`) : null);
}

function setFacets(sel) { updateHash((q) => { q.delete('t'); if (sel.length) q.set('f', sel.join(',')); else q.delete('f'); }); }
const facetHref = (base, k) => `${base}?f=${encodeURIComponent(k)}`;

// ---------------------------------------------------------------- Idag / rapport
const FACET_DAYS = 30;          // Bedöm's filter bar, and how far back Ämnen, Karta and Källa look first

// Review K1: a view loads the reports it shows, not the whole archive. Ämnen,
// Karta and Källa start with the last FACET_DAYS; the reader can ask for all.
let wholeArchive = false;
async function searchableReports() {
  if (wholeArchive) return loadAllReports();
  const index = await loadIndex();
  if (!index.length) return [];
  return loadReportsRange(addDays(index[0].date, -(FACET_DAYS - 1)), index[0].date);
}
function olderReportsNote() {
  if (wholeArchive) return null;
  return h('p', { class: 'small muted' }, `Visar de senaste ${FACET_DAYS} dagarna. `,
    h('button', { class: 'linkbtn', type: 'button', onclick: () => { wholeArchive = true; rerender(); } }, 'Ta med hela arkivet'));
}
const openUpdates = new Set();

function ensureScope(index) { if (index.length) scopeStart = addDays(index[0].date, -(SCOPE_DAYS - 1)); ensureReadFloor(index); }

// The live feed on Idag shows its newest few until the reader asks for all.
const FEED_PREVIEW = 3;
let showAllFeed = false;

// Version 3.29: Idag as fold-out info boxes. Each box shows its kicker, a
// headline and one line of figures; a tap opens it. Which are open is kept
// for the visit (openBoxes); the day's summary is always open.
const openBoxes = new Set();
function infoBox(id, { iconEl, iconCls = '', kicker, title, sub, body }) {
  const bodyId = `ibox-${id}`;
  const open = openBoxes.has(id);
  const panel = h('div', { class: 'ibox-body', id: bodyId, hidden: !open || null }, body);
  const btn = h('button', { class: 'ibox-head', type: 'button', 'aria-expanded': String(open), 'aria-controls': bodyId,
    onclick: () => {
      const now = !openBoxes.has(id);
      if (now) openBoxes.add(id); else openBoxes.delete(id);
      btn.setAttribute('aria-expanded', String(now));
      panel.hidden = !now;
    } },
  h('span', { class: `ibox-icon ${iconCls}`, 'aria-hidden': 'true' }, iconEl),
  h('span', { class: 'ibox-main' },
    h('span', { class: 'ibox-kicker' }, kicker),
    h('span', { class: 'ibox-title' }, title),
    sub ? h('span', { class: 'ibox-sub' }, sub) : null),
  icon(['M4 6l4 4 4-4'], 'chev ibox-chev'));
  return h('section', { class: 'ibox' }, h('h2', { class: 'ibox-h' }, btn), panel);
}
const boxIcon = (paths) => icon(paths, '', '0 0 24 24');

// The strike map and the forces night for Idag, fetched at most every ten minutes.
let idagSide = { at: 0, p: null };
function loadIdagSide() {
  if (!idagSide.p || Date.now() - idagSide.at > 600000) {
    idagSide = { at: Date.now(), p: Promise.all([loadStrikes().catch(() => null), loadForces().catch(() => null), loadIncidents().catch(() => null)]) };
  }
  return idagSide.p;
}
const recent = (iso, days = 2) => !!iso && iso >= new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const KIND_PLURAL = { 'drönare': 'drönare', kryssningsrobot: 'kryssningsrobotar', 'ballistisk robot': 'ballistiska robotar' };

function strikesBox(data) {
  const day = data && Array.isArray(data.days) ? data.days[0] : null;
  if (!day || !recent(day.date)) return null;
  const totals = Object.entries(day.totals || {});
  const launched = totals.reduce((n, [, t]) => n + (Number(t.launched) || 0), 0);
  const destroyed = totals.reduce((n, [, t]) => n + (Number(t.destroyed) || 0), 0);
  const partial = totals.some(([, t]) => t.destroyed_partial);
  if (!launched) return null;
  const today = new Date().toLocaleDateString('sv-SE');
  return infoBox('ua', {
    iconCls: 'blue', iconEl: droneIcon('drone-ic'),
    kicker: day.date === today ? 'Anfall mot Ukraina i natt' : `Anfall mot Ukraina, natten till ${dateShort(day.date)}`,
    title: totals.map(([k, t]) => `${t.launched} ${KIND_PLURAL[k] || k}`).join(', '),
    sub: [partial ? `minst ${destroyed} av ${launched} nedskjutna` : `${destroyed} av ${launched} nedskjutna`, 'Ukrainas flygvapen', day.preliminary ? 'preliminärt' : null].filter(Boolean).join(' · '),
    body: frag(
      (day.rows || []).filter((r) => !r.hidden).map((r) => h('div', { class: 'wrow' },
        h('span', null, r.model), h('span', null, `${r.launched} avfyrade${r.destroyed != null ? ` · ${r.destroyed} ned` : ''}`))),
      h('a', { class: 'btn', href: '#/styrkor?s=anfall' }, 'Visa på anfallskartan')),
  });
}

function forcesNightBox(data) {
  const night = data && Array.isArray(data.nights) ? data.nights.at(-1) : null;
  if (!night || !recent(night.date)) return null;
  const items = [...(night.attacks || []), ...(night.follow_ups || []), ...(night.other || [])];
  if (!items.length && !night.summary_sv) return null;
  // "Proton-fabriken i Orjol, Orjol oblast" -> "Proton-fabriken i Orjol": the headline stays short.
  const places = [...new Set((night.other || []).map((o) => String(o.place || '').split(',')[0].trim()).filter(Boolean))];
  const baseHits = (night.attacks || []).length;
  const title = places.length
    ? `${places.slice(0, 2).join(', ')}${places.length > 2 ? ` och ${places.length - 2} till` : ''}`
    : baseHits ? plural(baseHits, 'bas anfallen', 'baser anfallna') : firstSentence(night.summary_sv, 90);
  return infoBox('ru', {
    iconCls: 'amber', iconEl: boxIcon(['M12 3l8 4v5c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V7l8-4z']),
    kicker: `Anfall i Ryssland, natten till ${dateShort(night.date)}`,
    title,
    sub: items.length ? plural(items.length, 'notering', 'noteringar') + (baseHits ? ` · ${plural(baseHits, 'bas', 'baser')}` : '') : null,
    body: frag(
      night.summary_sv ? h('p', { class: 'body-sm' }, night.summary_sv) : null,
      h('a', { class: 'btn', href: '#/styrkor' }, 'Öppna Styrkor')),
  });
}

// The Swedish 30-day line from "Kort om allt" ("30 dagar (4,2): ..."), for the box's headline.
function outlookSv(sections) {
  for (const sec of sections) {
    const it = (sec.items || []).find((x) => /^30\s*dagar/i.test(x.label || ''));
    if (it && it.text) return it.text;
  }
  return null;
}

async function viewReport(date, q) {
  const index = await loadIndex();
  if (!index.length) return emptyState('Inga rapporter ännu.');
  ensureScope(index);
  const latest = index[0].date;
  const d = date || latest;
  const archived = d !== latest;
  // Only this report: the filter bar counts the events listed below, and a
  // first visit costs a handful of requests (review K1).
  const [r, brief, courses, side] = await Promise.all([loadReport(d),
    archived ? null : loadAuthorities().catch(() => null), archived ? null : loadCourses().catch(() => null),
    archived ? [null, null, null] : loadIdagSide()]);
  const [strikesData, forcesData, incidentData] = side || [null, null, null];
  const reports = loadedReports();
  const top = (r.executive_sv && r.executive_sv.top) || r.top_development;
  const selected = parseFacets(q);
  const facetEvents = r.events;
  const events = r.events.filter((e) => matchesFacets(e, selected));
  if (selected.length) openBoxes.add('ev');

  // Updates shown with this report: today's (or, for an archived report,
  // that day's); with none today, the latest few so the section is never stale.
  const dayOf = (ts) => new Date(ts).toLocaleDateString('sv-SE');
  const todayLocal = new Date().toLocaleDateString('sv-SE');
  let feedTitle = archived ? 'Löpande den dagen' : 'Löpande i dag';
  let feed = store.updates.filter((u) => (archived ? u.ts && u.ts.slice(0, 10) === d : dayOf(u.ts) === todayLocal));
  if (!archived && !feed.length && store.updates.length) { feed = store.updates.slice(0, 3); feedTitle = 'Senaste uppdateringar'; }
  if (selected.length) feed = feed.filter((u) => textMatchesFacets(`${u.title_sv || ''} ${u.summary_sv || ''} ${u.thread_label || ''}`, selected));

  const admin = isAdmin();
  const share = {
    title: `Hotläget ${dateLong(d)} · Hotmonitor`,
    text: `Hotindex ${fmt1(r.threat_index)} av 10. ${firstSentence(top || '', 140)} (AI-sammanfattning · Hotmonitor)`,
    url: shareDayUrl(d),
  };
  const best = events.reduce((m, e) => (Number(e.score) > Number(m) ? e.score : m), 0);
  const fresh = events.filter((e) => eventState(r.date, e) === 'new').length;
  const lastUpd = feed[0];
  const updTime = lastUpd && !Number.isNaN(new Date(lastUpd.ts).getTime())
    ? new Date(lastUpd.ts).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) : null;
  const ex = r.executive_sv;
  const exParts = ex && Array.isArray(ex.sections) ? ex.sections : [];

  const eventsBox = infoBox('ev', {
    iconCls: 'dark', iconEl: String(events.length),
    kicker: archived ? 'Dagens händelser' : 'Dygnets händelser',
    title: events.length ? `${events[0].title_sv || events[0].title}${events.length > 1 ? `, och ${events.length - 1} till` : ''}`
      : selected.length ? `Inga händelser för ${selected.map(facetLabel).join(' + ')}` : 'Inga händelser registrerade',
    sub: [best ? `Högsta trovärdighet ${fmtScore(best)}` : null, fresh ? `${fresh} nya` : null,
      selected.length ? `Filter: ${selected.map(facetLabel).join(' + ')}` : null].filter(Boolean).join(' · '),
    body: frag(
      // Into the Narrativ tab's Russian side, which still asks first.
      archived ? null : h('a', { class: 'ru-link', href: '#/narrativ?s=ru' },
        h('span', { class: 'ru-label' }, 'Rysk sida'), ' Visa det ryska narrativet', chevRight()),
      filterBar(topFacets(facetEvents, selected), selected, setFacets),
      events.length
        ? h('div', { class: 'card list' }, events.map((e) => eventRow(r.date, e)))
        : selected.length
          ? h('a', { class: 'btn', href: `#/arkiv?f=${encodeURIComponent(selected.join(','))}&r=30` }, 'Visa i arkivet')
          : null,
      alsoReported(r, archived)),
  });

  const liveBox = feed.length || !archived ? infoBox('live', {
    iconCls: 'amber', iconEl: boxIcon(['M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M12 8v4l3 2']),
    kicker: updTime ? `${feedTitle} · senast ${updTime}` : feedTitle,
    title: lastUpd ? (lastUpd.title_sv || firstSentence(lastUpd.summary_sv, 90) || 'Uppdatering')
      : selected.length ? 'Inga uppdateringar för filtret' : 'Inga uppdateringar ännu i dag',
    sub: feed.length ? plural(feed.length, 'uppdatering', 'uppdateringar') : null,
    body: frag(
      feed.length ? h('div', { class: 'card list' }, (showAllFeed ? feed : feed.slice(0, FEED_PREVIEW)).map((u) => updateRow(u, reports))) : null,
      h('div', { class: 'sec-head' },
        feed.length > FEED_PREVIEW
          ? h('button', { class: 'linkbtn', type: 'button', onclick: () => { showAllFeed = !showAllFeed; rerender(); } },
            showAllFeed ? 'Visa färre' : `Visa alla ${feed.length}`) : h('span'),
        archived ? null : h('button', { class: 'linkbtn', type: 'button', onclick: () => doRefresh() }, 'Uppdatera'))),
  }) : null;

  const authRow = archived ? null : authoritiesRow(brief);
  const coaRow = null;   // Version 3.33: a small link under the index instead
  const assessBox = infoBox('as', {
    iconEl: boxIcon(['M5 6h14', 'M5 12h14', 'M5 18h9']),
    kicker: 'Bedömning',
    title: firstSentence(outlookSv(exParts) || (ex && ex.index_line) || 'Hotbedömning, signaler, källor och metod', 110),
    sub: [exParts.length ? plural(exParts.length, 'avsnitt', 'avsnitt') : null, authRow ? 'myndigheter' : null, coaRow ? 'handlingsalternativ' : null]
      .filter(Boolean).join(' · '),
    body: frag(authRow, coaRow, executiveBlock(ex), indexNotes(r)),
  });

  return frag(
    date ? backLink('#/arkiv', 'Arkiv') : null,
    h('header', { class: `page-head${archived ? '' : ' page-head-today'}` },
      archived ? h('div', null,
        h('div', { class: 'kicker' }, dateLong(d)),
        h('h1', { class: 'title-xl' }, 'Rapport'))
        : h('div', null,
          h('h1', { class: 'title-xl' }, 'Hotläget'),
          h('div', { class: 'kicker head-date' }, dateLong(d))),
      h('div', { class: 'head-actions' },
        date ? null : inviteButton(),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': archived ? 'Dela rapporten' : 'Dela dagens läge', title: 'Dela', onclick: () => shareLink(share) }, shareIcon()),
        date ? null : h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Notiser och hemskärm', title: 'Notiser och hemskärm', onclick: openSettings }, bellIcon()),
        isGuest() && !date && !noAccount() ? h('a', { class: 'head-link', href: '/login' }, 'Logga in') : null,
        admin ? h('a', { class: 'icon-btn', href: '#/admin', 'aria-label': 'Status och administration', title: 'Status och administration' }, gearIcon()) : null)),
    archived ? null : noticeCards(),
    archived ? null : noAccountCard(),
    heroCard(r),
    archived ? null : quickTiles(courses, brief, incidentData),
    archived ? null : whatsNewCard(),
    archived ? null : newBox(latest, r),
    top ? topBox(r, top, d, archived) : null,
    eventsBox,
    liveBox,
    archived ? null : strikesBox(strikesData),
    archived ? null : forcesNightBox(forcesData),
    assessBox,
    admin ? h('div', { class: 'btn-row' },
      h('a', { class: 'btn primary', href: '#/bedom' }, 'Bedöm artiklar'),
      h('a', { class: 'btn', href: '#/mina' }, 'Mina bedömningar')) : null,
    archived ? null : pushNudge(),
    archived ? null : inviteNudge(),
    aiLine(),
    archived ? null : siteFooter(),
  );
}

// U7: signed in with a verified address that has no account. /api/me says
// so (verified_no_account); explain it, and offer to ask for access.
const ACCESS_KEY = 'hm.accessRequested';
const noAccount = () => !!(store.me && store.me.verified_no_account);
function noAccountCard() {
  if (!noAccount()) return null;
  let asked = false;
  try { asked = !!localStorage.getItem(ACCESS_KEY); } catch { /* private mode */ }
  const msg = h('p', { class: 'small', role: 'status' }, asked ? 'Tack! Vi har fått din förfrågan och hör av oss.' : '');
  const btn = asked ? null : h('button', {
    class: 'btn', type: 'button',
    onclick: async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      try {
        await adminSend('POST', '/api/access-request', null);
        try { localStorage.setItem(ACCESS_KEY, new Date().toISOString()); } catch { /* the thanks shows anyway */ }
        b.remove();
        msg.textContent = 'Tack! Vi har fått din förfrågan och hör av oss.';
      } catch (e) {
        b.disabled = false;
        msg.textContent = e instanceof OfflineError ? 'Ingen anslutning – försök igen.' : friendlyError(e)[1];
      }
    },
  }, 'Vill du hjälpa till att bedöma källor?');
  return h('section', { class: 'card card-pad nudge', 'aria-labelledby': 'noacc-title' },
    h('h2', { class: 'kicker', id: 'noacc-title' }, 'Inget konto'),
    h('p', { class: 'small' }, 'Du är inloggad men har inget konto. Du kan läsa allt som gäst.'),
    btn, msg);
}

// Version 3.55: "Viktigast i dag" is a button. It opens the events the
// sentence is about (matched on words against the day's events, Swedish and
// English), each with its summary, and the original links behind a second tap.
const TOP_STOP = new Set(['samtidigt', 'medan', 'efter', 'inför', 'under', 'mellan', 'också', 'while', 'after', 'following', 'against', 'their', 'which', 'with', 'from', 'that', 'this', 'have', 'been', 'were', 'över', 'genom', 'trots', 'kring', 'sedan', 'denna', 'detta'].map(norm));
function topWords(text) {
  return new Set(norm(text || '').split(/[^a-z0-9åäö]+/).filter((w) => w.length >= 4 && !TOP_STOP.has(w)).map((w) => w.slice(0, 5)));
}
function topEvents(r, top) {
  const evs = (r.events || []).filter((e) => e && e.id);
  if (!evs.length) return [];
  const sv = topWords(top);
  const en = topWords(r.top_development && r.top_development !== top ? r.top_development : '');
  const scored = evs.map((e) => {
    const a = topWords(`${e.title_sv || ''} ${e.summary_sv || ''}`);
    const b = topWords(`${e.title || ''} ${e.detail || ''}`);
    let n = 0;
    sv.forEach((w) => { if (a.has(w)) n += 1; });
    en.forEach((w) => { if (b.has(w)) n += 1; });
    return { e, n };
  }).sort((x, y) => y.n - x.n || (Number(y.e.score) || 0) - (Number(x.e.score) || 0));
  const best = scored[0].n;
  if (best < 2) return [scored.slice().sort((x, y) => (Number(y.e.score) || 0) - (Number(x.e.score) || 0))[0].e];
  return scored.filter((x) => x.n >= Math.max(2, best * 0.5)).slice(0, 3).map((x) => x.e);
}
function topBox(r, top, date, archived) {
  const evs = topEvents(r, top);
  const id = 'top';
  const bodyId = 'ibox-top-body';
  const open = openBoxes.has(id);
  const srcList = (e) => {
    const arts = (e.articles || []).filter((a) => a && a.url && hostOf(a.url));
    if (!arts.length) return e.sources ? h('p', { class: 'small muted' }, `Källor: ${e.sources}`) : null;
    return h('details', { class: 'top-src' },
      h('summary', null, `Originallänkar (${arts.length})`, chevRight()),
      h('ul', { class: 'top-src-list' }, arts.map((a) => h('li', null,
        h('button', { class: 'top-src-link', type: 'button', onclick: () => openExternal(a.url, { outlet: a.outlet, tier: a.tier, date: a.fetched_at || a.date }) },
          h('b', null, a.outlet || hostOf(a.url)),
          a.title ? h('span', null, a.title) : null)))));
  };
  const panel = h('div', { class: 'ibox-body', id: bodyId, hidden: !open || null },
    evs.map((e) => h('article', { class: 'top-ev' },
      h('a', { class: 'top-ev-title', href: eventHref(date, e.id) }, e.title_sv || e.title, chevRight()),
      e.summary_sv || e.detail ? h('p', { class: 'top-ev-sum' }, e.summary_sv || e.detail) : null,
      srcList(e))));
  const btn = h('button', { class: 'ibox-head top-head', type: 'button', 'aria-expanded': String(open), 'aria-controls': bodyId,
    onclick: () => {
      const now = !openBoxes.has(id);
      if (now) openBoxes.add(id); else openBoxes.delete(id);
      btn.setAttribute('aria-expanded', String(now));
      panel.hidden = !now;
    } },
  h('span', { class: 'ibox-main' },
    h('span', { class: 'ibox-kicker amber' }, archived ? 'Viktigast den dagen' : 'Viktigast i dag'),
    h('span', { class: 'lead top-lead' }, top),
    evs.length ? h('span', { class: 'ibox-sub top-hint' }, evs.length > 1 ? `Sammanfattning av ${evs.length} händelser och originallänkar` : 'Sammanfattning och originallänkar') : null),
  icon(['M4 6l4 4 4-4'], 'chev ibox-chev'));
  return h('section', { class: 'ibox ibox-top' }, h('h2', { class: 'ibox-h' }, btn), evs.length ? panel : null);
}

function gearIcon() {
  const s = icon(['M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z',
    'M19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7.5 7.5 0 0 1-2 1.2l-.3 2h-4l-.3-2a7.5 7.5 0 0 1-2-1.2l-1.9.7-2-3.4 1.6-1.2a7.6 7.6 0 0 1 0-2.4L2.6 9.9l2-3.4 1.9.7a7.5 7.5 0 0 1 2-1.2l.3-2h4l.3 2a7.5 7.5 0 0 1 2 1.2l1.9-.7 2 3.4-1.6 1.2a7.6 7.6 0 0 1 0 2.4z'], '', '0 0 24 24');
  return s;
}

function newBox(latest, r) {
  const newEvents = r.events.filter((e) => eventState(latest, e) === 'new');
  const ups = unreadUpdates();
  const older = badgeCounts.arkiv;
  const total = newEvents.length + ups.length + older;
  if (!total) {
    return store.refreshedAt ? h('p', { class: 'small muted' }, `Allt är läst · uppdaterat ${tsFmt(store.refreshedAt)}`) : null;
  }
  const parts = [
    newEvents.length ? plural(newEvents.length, 'ny händelse', 'nya händelser') : null,
    ups.length ? plural(ups.length, 'uppdatering', 'uppdateringar') : null,
    older ? `${older} olästa i arkivet` : null,
  ].filter(Boolean);
  const markAll = async () => {
    const index = await loadIndex();
    const ids = [...ups.map((u) => u.id)];
    for (const item of index) {
      if (item.date < scopeStart) break;
      const rep = await loadReport(item.date);
      for (const e of rep.events) ids.push(e.id);
    }
    markRead(ids);
    computeBadges().then(rerender);
  };
  return h('div', { class: 'newline', role: 'status', 'aria-label': 'Nytt sedan senast' },
    h('span', null, h('b', null, 'Nytt: '), parts.join(' · ')),
    h('button', { class: 'linkbtn', type: 'button', onclick: markAll }, 'Markera som läst'));
}

function updateRow(u, reports) {
  const read = !updateIsNew(u);
  const open = openUpdates.has(u.id);
  const t = new Date(u.ts);
  const time = Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  const threadEvent = u.thread_id
    ? reports.flatMap((r) => r.events.map((e) => ({ r, e }))).find(({ e }) => e.thread_id === u.thread_id)
    : null;
  const outlets = Array.isArray(u.outlets) ? u.outlets : [];
  const toggle = () => {
    if (openUpdates.has(u.id)) openUpdates.delete(u.id); else { openUpdates.add(u.id); markRead([u.id]); computeBadges(); }
    rerender();
  };
  return h('div', { class: `upd-wrap${read ? '' : ' unread'}` },
    h('button', { class: 'row rowbtn', type: 'button', 'aria-expanded': String(open), onclick: toggle },
      h('span', { class: 'upd-time' }, time),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-sub' }, u.thread_label || 'Tråd'),
        h('span', { class: 'row-title' }, u.title_sv || firstSentence(u.summary_sv, 90) || 'Uppdatering')),
      read ? null : h('span', { class: 'nbadge' }, 'Ny'),
      chevDown()),
    open ? h('div', { class: 'expand' },
      u.summary_sv ? h('p', { class: 'body-sm' }, u.summary_sv) : null,
      outlets.length ? h('p', { class: 'small muted' }, 'Källor: ', outlets.map((o, i) => frag(i ? ', ' : '', h('a', { href: `#/kalla/${encodeURIComponent(o)}` }, o)))) : null,
      u.classification ? h('p', { class: 'small muted' }, classLabel(u.classification)) : null,
      threadEvent ? h('a', { class: 'btn', href: eventHref(threadEvent.r.date, threadEvent.e.id) }, 'Visa tråden') : null) : null);
}

const CLASS_SV = { NEW_DEVELOPMENT: 'Ny utveckling', CORRECTION: 'Rättelse', NARRATIVE_SHIFT: 'Ändrad berättelse', NO_CHANGE: 'Ingen förändring' };
function classLabel(c) { return CLASS_SV[c] || c; }

// EU AI Act art. 50.4: text an AI wrote to inform the public is marked
// where it is shown, not only on Om.
function aiTag() { return h('span', { class: 'ai-tag' }, 'AI-sammanfattning'); }
function aiLine() {
  return h('p', { class: 'ai-line' }, 'AI-genererad sammanställning ur öppna källor. Kan innehålla fel. ',
    h('a', { href: '#/om' }, 'Läs mer'));
}

// Marks the pipeline puts in the data (shown, never computed here).
const isUnverified = (e) => e.unverified === true;
const noLinkedSources = (e) => !e.articles.some((a) => a && a.url && hostOf(a.url));
function markTag(text) { return h('span', { class: 'mark-tag' }, text); }
const hasCorrection = (e) => !!(e && e.correction && typeof e.correction.note_sv === 'string' && e.correction.note_sv.trim());

// How many independent origins the sources have, and why the score was
// held down (src/app_data.py credibility_cap), shown at the score.
function credibilityNote(e) {
  const n = Number.isInteger(e.independent_sources) ? e.independent_sources : null;
  let reason = typeof e.score_capped_reason === 'string' ? e.score_capped_reason.trim() : '';
  // "en oberoende källa: högst 6" reads "Högst 6: en oberoende källa".
  const m = /^(.*?):\s*(högst \d+)(.*)$/i.exec(reason);
  if (m) reason = `${m[2]}: ${m[1]}${m[3]}`;
  const text = reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.`
    : n == null ? '' : n === 0 ? 'Ingen oberoende källa.' : `${plural(n, 'oberoende källa', 'oberoende källor')}.`;
  if (!text) return null;
  return h('p', { class: 'cred-note small' }, reason ? h('b', null, text) : text, ' ', h('a', { href: '#/om?s=index' }, 'Hur trovärdighet sätts'));
}

// A correction the pipeline made to an earlier version of the event.
function correctionBox(e) {
  if (!hasCorrection(e)) return null;
  const c = e.correction;
  return h('section', { class: 'correction', role: 'note', 'aria-label': 'Rättelse' },
    h('h2', { class: 'kicker' }, `Rättelse${c.date ? ` ${dateShort(c.date)}` : ''}`),
    h('p', null, c.note_sv, refLinks(c.refs, e)));
}

function heroCard(r) {
  const hasF = r.threat_index_30d != null;
  const pct = (v) => `${Math.max(0, Math.min(100, Number(v) * 10))}%`;
  return h('section', { class: 'hero', 'aria-label': 'Hotindex' },
    h('div', { class: 'hero-grid' },
      h('div', null,
        h('div', { class: 'hero-label' }, 'I DAG'),
        h('div', { class: 'hero-value' }, fmt1(r.threat_index), h('small', null, ' /10')),
        h('div', { class: 'hero-sub' }, [r.index_band ? `Band ${r.index_band}` : null, TREND[r.trend_label] || r.trend_label].filter(Boolean).join(' · '))),
      hasF ? h('div', null,
        h('div', { class: 'hero-label amber' }, 'PROGNOS 30 DAGAR'),
        h('div', { class: 'hero-value amber' }, fmt1(r.threat_index_30d), h('small', null, ' /10')),
        h('div', { class: 'hero-sub' }, r.index_band_30d ? `Band ${r.index_band_30d}` : '')) : null,
      heroActions(r)),
    h('div', { class: 'scale', role: 'img', 'aria-label': `Skala 0 till 10: i dag ${fmt1(r.threat_index)}${hasF ? `, prognos ${fmt1(r.threat_index_30d)}` : ''}` },
      h('div', { class: 'scale-fill', style: `width:${pct(r.threat_index)}` }),
      hasF ? h('div', { class: 'scale-tick', style: `left:${pct(r.threat_index_30d)}` }) : null),
    // Version 3.39: the figures only. How the index came about (reserve
    // model, review, the code's checks, the forecast's record) is under
    // "Om indexet" in the assessment box (indexNotes).
  );
}

// Version 3.60: the Super Executive that is mailed every morning, one tap
// from the index: a small chip right of "/10" that opens it in a sheet.
function sentenceCase(t) {
  const s = String(t || '').trim();
  return s === s.toUpperCase() ? s.charAt(0) + s.slice(1).toLowerCase() : s;
}
// Version 3.64: Dagens brief and Gör rapport side by side, stacked to the
// right of the figures.
function heroActions(r) {
  const brief = dayBriefButton(r);
  const make = h('a', { class: 'hero-brief hero-make', href: '#/veckorapport', 'aria-label': 'Gör en egen underrättelserapport', title: 'Gör egen rapport' },
    icon(['M3 2.5h7l3 3v8H3z', 'M10 2.5v3h3', 'M8 7.5v4', 'M6 9.5h4'], 'hero-brief-ic'),
    h('span', null, 'Gör rapport'));
  return h('div', { class: 'hero-actions' }, brief, make);
}
function dayBriefButton(r) {
  const ex = r.executive_sv;
  if (!ex || !(ex.top || ex.index_line || (ex.sections || []).length)) return null;
  return h('button', { class: 'hero-brief', type: 'button', 'aria-label': 'Dagens brief, kort om allt', title: 'Dagens brief',
    onclick: () => openSheet((close) => frag(
      h('div', { class: 'db-head' },
        h('div', null, h('div', { class: 'db-kicker' }, `Dagens brief · ${dateShort(r.date)}`),
          h('h2', { class: 'db-title', tabindex: '-1', autofocus: true }, 'Super Executive')),
        h('button', { class: 'db-close', type: 'button', 'aria-label': 'Stäng', onclick: close }, '✕')),
      ex.index_line ? h('p', { class: 'db-index' }, ex.index_line) : null,
      ex.top ? h('p', { class: 'db-top' }, ex.top) : null,
      (ex.sections || []).map((sec) => h('section', { class: 'db-sec' },
        h('h3', null, sentenceCase(sec.heading)),
        h('ul', null, (sec.items || []).map((it) => h('li', null,
          it.label ? h('b', null, String(it.label).replace(/:$/, '')) : null, it.text))))),
      h('p', { class: 'small muted' }, 'Samma sammanfattning som mejlas varje morgon.'),
      makeReportCta(() => { close(); location.hash = '#/veckorapport'; }),
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Stäng'))), { label: 'Dagens brief' }) },
    icon(['M3 2.5h7l3 3v8H3z', 'M10 2.5v3h3', 'M5.5 8h5', 'M5.5 10.5h5'], 'hero-brief-ic'),
    h('span', null, 'Dagens brief'));
}

// Version 3.39: what used to sit under the figures, for the assessment box.
function indexNotes(r) {
  const oi = r.operator_influence;
  const notes = [
    r.index_preliminary
      ? h('div', { class: 'hero-note' }, h('strong', null, 'Preliminärt: '),
        `Reservmodellen skrev svepet och gav ${fmt1(r.index_preliminary.model_index)}; indexet hålls nära bedömningen ${dateShort(r.index_preliminary.held_from)} och räknas om kl. 12 eller 16.`)
      : null,
    r.index_review && r.index_review.note_sv
      ? h('div', { class: 'hero-note' }, h('strong', null, `Granskat ${dateShort(r.index_review.date)}: `), r.index_review.note_sv) : null,
    // Version 3.45: the band held up by the week's evidence.
    r.index_floor && r.index_floor.band
      ? h('div', { class: 'hero-note' }, h('strong', null, `Band ${r.index_floor.band} hålls: `),
        `villkoren från ${dateShort(r.index_floor.from)} gäller fortfarande. Dagens nyheter ensamma gav ${fmt1(r.index_floor.model_index)} (band ${r.index_floor.model_band}).`) : null,
    ...(heroMore(r, oi, true) || []),
    h('a', { class: 'small', href: '#/om?s=index' }, 'Vad betyder siffran?'),
  ].filter(Boolean);
  return h('details', { class: 'card idx-notes' }, h('summary', null, h('span', { class: 'acc-h' }, 'Om indexet'), chevRight()),
    h('div', { class: 'idx-notes-body' }, notes));
}

// Operator influence, the code's checks and the forecast's track record:
// folded away under the figures, open on a tap.
function heroMore(r, oi, list = false) {
  const notes = [
    oi && Number(oi.index_delta)
      ? h('div', { class: 'hero-note' },
        h('strong', null, 'Mänsklig justering: '),
        `${signed(oi.index_delta)} på index. `,
        oi.note_sv || '',
        Array.isArray(oi.trace) && oi.trace.length
          ? h('details', null, h('summary', null, 'Visa spår'), traceList(oi.trace))
          : null)
      : null,
    checksNote(r),
    forecastNote(r),
  ].filter(Boolean);
  if (list) return notes;
  if (!notes.length) return null;
  return h('details', { class: 'hero-more' }, h('summary', null, 'Kontroller och prognos'), ...notes);
}

// What the code changed in the model's index (index_checks). Reports
// from before the rules (no index_band) show nothing.
function checksNote(r) {
  const checks = Array.isArray(r.index_checks) ? r.index_checks : [];
  if (!checks.length && r.index_band == null) return null;
  return h('div', { class: 'hero-note' },
    h('strong', null, 'Kodens kontroller: '),
    checks.length
      ? h('ul', { class: 'hero-list' }, checks.map((c) => h('li', null, c)))
      : 'Inga ingrepp. Modellens index följde reglerna för band och placering.');
}

// The 30-day forecast scored against the general index that followed.
function forecastNote(r) {
  if (r.threat_index_30d == null || r.index_band == null) return null;
  const fa = r.forecast_accuracy;
  if (!fa) {
    return h('div', { class: 'hero-note' },
      h('strong', null, 'Prognosens träffsäkerhet: '),
      'Utvärderas när de första prognosernas 30 dagar har passerat.');
  }
  const lean = fa.bias > 0.05 ? 'högt' : fa.bias < -0.05 ? 'lågt' : null;
  return h('div', { class: 'hero-note' },
    h('strong', null, 'Prognosens träffsäkerhet: '),
    `I snitt ${fmt1(fa.mae)} fel över ${fa.evaluated} ${fa.evaluated === 1 ? 'prognos' : 'prognoser'}`,
    lean ? `, med en tendens att ligga ${lean} (${signed(fa.bias)}).` : '.',
    Array.isArray(fa.recent) && fa.recent.length
      ? h('details', null, h('summary', null, 'Visa senaste'),
        h('ul', { class: 'hero-list' }, fa.recent.slice().reverse().map((x) => h('li', null,
          `${dateShort(x.date)}: prognos ${fmt1(x.forecast)}, utfall ${fmt1(x.actual_mean)} (${signed(x.error)})`))))
      : null);
}

// Stories the model saw but did not make events of (report.also_reported).
function alsoReported(r, archived) {
  const items = Array.isArray(r.also_reported) ? r.also_reported.filter((x) => x && x.title_sv) : [];
  if (!items.length) return null;
  const pool = { articles: r.events.flatMap((e) => e.articles || []) };
  return h('details', { class: 'card also' },
    h('summary', null, h('span', { class: 'acc-h' }, `Fler händelser ${archived ? 'den dagen' : 'i dag'} (${items.length})`), chevRight()),
    h('ul', { class: 'bullets also-body' }, items.map((x) => h('li', null, x.title_sv, refLinks(x.refs, pool, false)))));
}

function eventRow(date, e) {
  const sub = [e.topics.join(' · '), e.countries.map(countryName).join(', ')].filter(Boolean).join(' · ');
  const state = eventState(date, e);
  return h('a', { class: `row${state ? ' unread' : ''}`, href: eventHref(date, e.id) },
    h('span', { class: scoreClass(e.score) }, h('span', { class: 'sr-only' }, 'Trovärdighet '), fmtScore(e.score), h('span', { class: 'sr-only' }, ' av 10')),
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, e.title_sv || e.title),
      sub ? h('span', { class: 'row-sub' }, sub) : null,
      isUnverified(e) ? h('span', { class: 'row-sub mark-text' }, 'Obekräftad – ingen hämtad källa') : null,
      hasCorrection(e) ? h('span', { class: 'row-sub mark-text' }, `Rättad ${e.correction.date ? dateShort(e.correction.date) : ''}`.trim()) : null),
    stateBadge(state),
    chevRight());
}

function executiveBlock(ex) {
  if (!ex || !Array.isArray(ex.sections) || !ex.sections.length) return null;
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, 'Kort om allt'),
    ex.index_line ? h('p', { class: 'small muted' }, ex.index_line) : null,
    h('div', { class: 'card acc' }, ex.sections.map((s, i) => h('details', i === 0 ? { open: true } : null,
      h('summary', null,
        h('span', { class: 'acc-h' }, s.heading),
        h('span', { class: 'small muted' }, String((s.items || []).length)),
        chevRight()),
      h('div', { class: 'acc-body' }, (s.items || []).map((it) => h('div', null,
        it.label ? h('b', null, `${it.label}${/[:)]$/.test(it.label) ? '' : ':'} `) : null,
        it.text)))))));
}

function traceList(trace) {
  return h('ul', { class: 'trace' }, trace.map((t) => h('li', null,
    h('div', { class: 't-top' },
      t.outlet ? h('a', { href: `#/kalla/${encodeURIComponent(t.outlet)}` }, h('b', null, t.outlet)) : h('b', null, 'Okänd källa'),
      t.value != null && VERDICT[t.value] ? verdictPill(t.value) : null,
      t.date ? h('span', { class: 'muted small' }, dateShort(t.date)) : null),
    h('div', { class: 'small' },
      h('span', { class: 'effect' }, `Effekt ${signed(t.effect)}`),
      t.weight != null ? ` · vikt ${fmt1(t.weight)}` : '',
      t.assessment_id ? h('span', { class: 'muted' }, ` · bedömning #${String(t.assessment_id).slice(0, 8)}`) : null))));
}

// ---------------------------------------------------------------- Händelse
const RELATION = { bekräftar: 'Bekräftar', motsäger: 'Motsäger', tillför: 'Tillför' };
function relationChip(rel) { return RELATION[rel] ? h('span', { class: `rel rel-${rel === 'bekräftar' ? 'ok' : rel === 'motsäger' ? 'no' : 'add'}` }, RELATION[rel]) : null; }

async function viewEvent(date, id) {
  // The event's own report and the two after it (where its re-check lands);
  // thread and related events come from what is already loaded.
  const [r, , index] = await Promise.all([loadReport(date), loadReportsRange(date, addDays(date, 2)), loadIndex(), assessmentsReady]);
  const reports = loadedReports();
  ensureScope(index);
  const e = r.events.find((x) => x.id === id);
  const isLatest = index.length && index[0].date === date;
  const back = isLatest ? backLink('#/', 'Idag') : backLink(`#/rapport/${encodeURIComponent(date)}`, dateShort(date));
  if (!e) return frag(back, emptyState('Händelsen finns inte i rapporten.'));

  const threadUpdates = e.thread_id ? store.updates.filter((u) => u.thread_id === e.thread_id) : [];
  const state = eventState(date, e);
  // Opening the event reads it, and the thread updates shown below with it.
  setTimeout(() => {
    const ids = [e.id, ...threadUpdates.map((u) => u.id)].filter((x) => !isRead(x));
    if (ids.length) { markRead(ids); computeBadges(); }
  }, 0);

  const detailP = h('p', { class: 'body-serif', hidden: !!e.summary_sv }, e.detail || '');
  const toggle = e.summary_sv && e.detail
    ? h('button', {
      class: 'btn', type: 'button', 'aria-expanded': 'false',
      onclick: (ev) => {
        detailP.hidden = !detailP.hidden;
        ev.currentTarget.setAttribute('aria-expanded', String(!detailP.hidden));
        ev.currentTarget.textContent = detailP.hidden ? 'Visa originaltext' : 'Dölj originaltext';
      },
    }, 'Visa originaltext')
    : null;

  const op = e.operator || null;
  const trace = op && Array.isArray(op.trace) ? op.trace : [];
  const changed = e.model_score != null && Number(e.model_score) !== Number(e.score);
  const known = knownItems(e);
  const unknown = Array.isArray(e.unknown_sv) ? e.unknown_sv.filter(Boolean) : [];
  const reportHref = isLatest ? '#/' : `#/rapport/${encodeURIComponent(date)}`;
  const outcome = laterOutcome(e, date, reports);

  return frag(
    back,
    correctionBox(e),
    h('div', { class: 'section' },
      h('div', { class: 'chips' },
        e.topics.map((t) => h('a', { class: 'chip', href: facetHref('#/amnen', t) }, t)),
        e.countries.map((c) => h('a', { class: 'chip', href: `#/karta?p=all&c=${encodeURIComponent(c)}` }, countryName(c)))),
      h('h1', { class: 'title-l' }, e.title_sv || e.title),
      h('div', { class: 'small muted meta-line' },
        h('span', { class: scoreClass(e.score), style: 'width:auto;height:auto;padding:3px 8px;border-radius:8px;font-size:13px' }, `Trovärdighet ${fmtScore(e.score)}/10`),
        changed ? h('span', null, `Modellens poäng ${fmtScore(e.model_score)}`) : null,
        h('a', { href: reportHref }, dateLong(date)),
        stateBadge(state),
        aiTag(),
        isUnverified(e) ? markTag('Obekräftad – ingen hämtad källa') : null),
      credibilityNote(e),
      outcome ? h('p', { class: 'outcome' },
        h('span', { class: `rel rel-${OUTCOME[outcome.outcome][1]}` }, OUTCOME[outcome.outcome][0]),
        ' ', outcome.note || '',
        h('span', { class: 'small muted' }, ` · självkontroll ${dateShort(outcome.checked)}`)) : null),
    e.summary_sv ? h('p', { class: 'body-serif' }, e.summary_sv) : null,
    detailP,
    h('div', { class: 'btn-row' }, toggle,
      shareButton({ title: e.title_sv || e.title, text: `${firstSentence(e.summary_sv || e.detail || '', 160)} (AI-sammanfattning · Hotmonitor)`, url: shareEventUrl(date, e.id) })),
    known.length || unknown.length ? h('section', { class: 'kv2' },
      known.length ? h('div', { class: 'card card-pad' },
        h('h2', { class: 'kicker' }, 'Vad vi vet'),
        h('ul', { class: 'bullets' }, known.map((k) => h('li', null, k.text, refLinks(k.refs, e))))) : null,
      unknown.length ? h('div', { class: 'card card-pad' },
        h('h2', { class: 'kicker amber' }, 'Vad vi inte vet'),
        h('ul', { class: 'bullets' }, unknown.map((k) => h('li', null, k)))) : null) : null,
    eventMetaSection(e),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Källor och artiklar'),
      e.articles.length && noLinkedSources(e) ? h('p', { class: 'small muted' }, 'Äldre format: källor utan länk') : null,
      e.articles.length
        ? h('div', { class: 'srcp-list' }, e.articles.map((a) => articleRow({ article: a, event: e, date }, r.favicons)))
        : h('p', { class: 'muted small' }, e.sources || 'Inga källor registrerade.')),
    threadSection(e, date, reports, threadUpdates),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Varför denna poäng?'),
      h('div', { class: 'card card-pad' },
        op && op.divergent ? h('span', { class: 'divergent' }, 'Operatören avviker') : null,
        trace.length
          ? frag(
            h('p', { class: 'small' }, changed
              ? `Modellens poäng ${fmtScore(e.model_score)} blev ${fmtScore(e.score)} efter operatörens bedömningar (${signed(op.delta)}).`
              : `Operatörens bedömningar vägdes in (${signed(op.delta)}).`),
            traceList(trace))
          : h('p', { class: 'small' }, 'Modellens bedömning utan operatörspåverkan.'),
        e.articles.length && e.sources ? h('p', { class: 'small muted' }, `Källunderlag: ${e.sources}`) : null)),
    relatedSection(e, date, reports),
  );
}

// Version 3.75: when it happened, who is pointed out, weapons, casualties,
// statements and the actors involved (src/event_meta.py). Older events have none.
const ATTR_BY = { regering: 'regeringen', 'underrättelsetjänst': 'underrättelsetjänst', 'åklagare': 'åklagare', polis: 'polisen',
  'militär': 'militären', 'internationell organisation': 'en internationell organisation', medier: 'medier', 'självtillskrivet': 'aktören själv' };
const STATEMENT_KIND = { hot: 'Hot', anklagelse: 'Anklagelse', attribution: 'Utpekande', 'förnekelse': 'Förnekelse', besked: 'Besked', varning: 'Varning', krav: 'Krav' };
function eventMetaSection(e) {
  const rows = [];
  if (e.occurred) rows.push(['Inträffade', dateLong(e.occurred)]);
  const a = e.attribution;
  if (a && (a.attributed_to || a.by_name || a.by)) {
    rows.push(['Utpekad', [a.attributed_to || 'ingen namngiven', a.confidence && a.confidence !== 'ingen' ? `(${a.confidence})` : null,
      a.by_name ? `enligt ${a.by_name}` : a.by && ATTR_BY[a.by] ? `enligt ${ATTR_BY[a.by]}` : null].filter(Boolean).join(' ')]);
  }
  if (Array.isArray(e.weapons) && e.weapons.length) rows.push(['Vapen', e.weapons.join(', ')]);
  const c = e.casualties;
  if (c && (c.killed != null || c.injured != null)) {
    rows.push(['Dödade/skadade', [c.killed != null ? `${c.killed} dödade` : null, c.injured != null ? `${c.injured} skadade` : null].filter(Boolean).join(', ')]);
  }
  // Named people stay with the admins, as on the actor page (Version 3.66).
  const actors = isAdmin() && Array.isArray(e.actors) ? e.actors : [];
  if (actors.length) {
    rows.push(['Inblandade', actors.map((x) => [x.name, x.role ? `(${x.role})` : null,
      x.organisation ? `– ${x.organisation}` : null, x.imo ? `IMO ${x.imo}` : null, x.flag ? `flagg ${x.flag}` : null,
      (x.sanctioned_by || []).length ? `sanktionerad av ${x.sanctioned_by.join(', ')}` : null].filter(Boolean).join(' ')).join('; ')]);
  }
  const st = Array.isArray(e.statements) ? e.statements : [];
  if (!rows.length && !st.length) return null;
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, 'Uppgifter'),
    h('div', { class: 'card card-pad' },
      rows.length ? h('dl', { class: 'meta-dl' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])) : null,
      st.length ? h('div', null, h('h3', { class: 'kicker' }, 'Uttalanden'),
        h('ul', { class: 'bullets' }, st.map((s) => h('li', null,
          h('b', null, `${STATEMENT_KIND[s.kind] || 'Uttalande'} – ${s.who}`), s.role ? h('span', { class: 'muted' }, `, ${s.role}`) : null,
          s.date ? h('span', { class: 'muted' }, ` (${dateShort(s.date)})`) : null, ': ',
          h('q', null, s.quote), ' ', refLinks(s.refs, e))))) : null,
      h('p', { class: 'small muted' }, 'Läst ur artiklarna av AI. Inte verifierat.')));
}

// known_sv is [{text, refs: [article id]}] since #9, or plain strings in
// older reports; both are shown, refs as small links to the event's articles.
function knownItems(e) {
  if (!Array.isArray(e.known_sv)) return [];
  return e.known_sv.map((k) => (typeof k === 'string' ? { text: k, refs: [] }
    : k && typeof k.text === 'string' ? { text: k.text, refs: Array.isArray(k.refs) ? k.refs : [] } : null))
    .filter((k) => k && k.text.trim());
}

function refLinks(refs, e, numbered = true) {
  const all = e.articles || [];
  const arts = [...new Set(refs || [])].map((id) => all.findIndex((a) => a && a.id === id)).filter((i) => i >= 0);
  if (!arts.length) return null;
  return h('span', { class: 'refs' }, arts.map((i) => {
    const a = all[i];
    const label = `${numbered ? `[${i + 1}] ` : ''}${a.outlet || hostOf(a.url) || 'källa'}`;
    return a.url && hostOf(a.url)
      ? h('button', { class: 'ref', type: 'button', 'aria-label': `Källa: ${a.outlet || hostOf(a.url)}`, onclick: () => openExternal(a.url, { outlet: a.outlet, tier: a.tier, date: a.fetched_at || a.date }) }, label)
      : h('span', { class: 'ref' }, label);
  }));
}

function threadSection(e, date, reports, threadUpdates) {
  if (!e.thread_id) return null;
  const items = [];
  for (const r of reports) {
    for (const x of r.events) {
      if (x.thread_id === e.thread_id) items.push({ key: `${r.date}T05:00`, date: r.date, event: x, self: x.id === e.id && r.date === date });
    }
  }
  for (const u of threadUpdates) items.push({ key: u.ts || '', update: u });
  if (items.length < 2) return null;
  items.sort((a, b) => (a.key < b.key ? 1 : -1));
  const label = (threadUpdates[0] && threadUpdates[0].thread_label) || 'Tråden';
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, `Tråden · ${label}`),
    h('ol', { class: 'timeline' }, items.slice(0, 12).map((it) => h('li', { class: it.self ? 'self' : null },
      h('span', { class: 'tl-when' }, it.update ? tsFmt(it.update.ts) : dateShort(it.date)),
      it.update
        ? h('span', { class: 'tl-what' }, it.update.title_sv || firstSentence(it.update.summary_sv, 120), updateIsNew(it.update) ? h('span', { class: 'nbadge' }, 'Ny') : null)
        : it.self
          ? h('span', { class: 'tl-what' }, h('b', null, 'Denna händelse: '), it.event.title_sv || it.event.title)
          : h('a', { class: 'tl-what', href: eventHref(it.date, it.event.id) }, it.event.title_sv || it.event.title)))));
}

function relatedSection(e, date, reports) {
  const out = [];
  for (const r of reports) {
    for (const x of r.events) {
      if (x.id === e.id) continue;
      if (e.thread_id && x.thread_id === e.thread_id) continue; // already in the thread timeline
      const topic = x.topics.some((t) => e.topics.includes(t));
      const country = x.countries.some((c) => e.countries.includes(c));
      if (topic && country) out.push({ r, x });
    }
  }
  if (!out.length) return null;
  out.sort((a, b) => (a.r.date < b.r.date ? 1 : -1));
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, 'Relaterat'),
    h('div', { class: 'card list' }, out.slice(0, 5).map(({ r, x }) => h('a', { class: 'row', href: eventHref(r.date, x.id) },
      h('span', { class: 'small muted date-col' }, dateShort(r.date)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, x.title_sv || x.title),
        h('span', { class: 'row-sub' }, [x.topics.join(' · '), x.countries.map(countryName).join(', ')].filter(Boolean).join(' · '))),
      chevRight()))));
}

function verdictButtons(onPick, middle) {
  const b = (cls, label, aria, fn, disabled) => h('button', { class: cls, type: 'button', 'aria-label': aria, onclick: fn, disabled: !!disabled }, label);
  return h('div', { class: 'actions' },
    b('a--2', 'Inte trovärdig', 'Inte trovärdig', () => onPick(-2)),
    b('a--1', 'Tveksam', 'Tveksam', () => onPick(-1)),
    middle,
    b('a-1', 'Trovärdig', 'Trovärdig', () => onPick(1)),
    b('a-2', 'Mycket trovärdig', 'Mycket trovärdig', () => onPick(2)));
}

// What each value means (review 2): the claim as the source states it,
// not the outlet's reputation.
const VERDICT_SCALE = [
  [2, 'Mycket trovärdig', 'Källan visar själv att det stämmer: egna uppgifter, dokument, bild eller namngivna vittnen. Cyber: intrång, datastöld, överbelastningsattacker mot webbplatser, hackergruppers egna påståenden.'],
  [1, 'Trovärdig', 'Källan återger påståendet sakligt och med stöd, men utan egen bekräftelse.'],
  [-1, 'Tveksam', 'Källan ger svagt stöd: anonyma uppgifter, andrahandsuppgifter eller en rubrik som säger mer än texten.'],
  [-2, 'Inte trovärdig', 'Källan stöder inte påståendet, motsäger det eller har uppenbart fel.'],
];
function verdictScale() {
  return h('details', { class: 'vscale' }, h('summary', null, 'Vad betyder värdena?'),
    h('dl', null, VERDICT_SCALE.map(([v, name, text]) => frag(
      h('dt', null, h('span', { class: `vpill v${v < 0 ? 'n' : 'p'}` }, `${v > 0 ? '+' : '−'}${Math.abs(v)}`), ' ', name),
      h('dd', null, text)))));
}

function assessSheet(target) {
  const a = target.article;
  openSheet((close) => {
    const cur = currentByArticle().get(a.id);
    const apply = (v) => {
      const now = currentByArticle().get(a.id);
      if (v === 0 && (!now || now.value === 0)) { close(); return; }
      if (!(now && now.value === v)) { assess(target, v, now || null); vibrate(); }
      close();
    };
    return frag(
      h('h2', { class: 'title-m' }, `Bedöm ${a.outlet || 'källan'}`),
      h('p', { class: 'small muted' }, target.event.title_sv || target.event.title || ''),
      cur && cur.value !== 0 ? h('p', { class: 'small' }, 'Nuvarande: ', verdictPill(cur.value, cur.pending)) : null,
      h('p', { class: 'small muted' }, 'Bedöm om påståendet stämmer enligt källan, inte om utgivaren är seriös.'),
      verdictButtons(apply, h('button', { class: 'a-skip', type: 'button', disabled: !cur || cur.value === 0, onclick: () => apply(0) }, 'Återkalla')),
      verdictScale(),
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, 'Avbryt')));
  }, { label: `Bedöm ${a.outlet || 'källan'}` });
}

// ---------------------------------------------------------------- source previews
// One look for a source everywhere (event page and Bedöm): favicon or a
// monogram, outlet, tier, domain, date, the article's own title and summary.
// Tapping the preview always reads - through the leave-the-app warning.
const FAVICON_RE = /^data:image\/(png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
function sourceFavicon(a, favicons) {
  const host = a.url ? hostOf(a.url) : null;
  const src = host && favicons ? favicons[host] : null;
  if (typeof src === 'string' && src.length < 12000 && FAVICON_RE.test(src)) {
    return h('img', { class: 'fav', src, alt: '', width: '20', height: '20', loading: 'lazy', decoding: 'async' });
  }
  const tier = Math.min(4, Math.max(1, Number(a.tier) || 4));
  const letter = String(a.outlet || host || '?').trim().charAt(0).toUpperCase() || '?';
  return h('span', { class: `fav mono tier-bg-${tier}`, 'aria-hidden': 'true' }, letter);
}

function sourcePreview(a, { date, favicons, footer } = {}) {
  const host = a.url ? hostOf(a.url) : null;
  const meta = [host, a.published ? dateShort(a.published) : null].filter(Boolean).join(' · ');
  const inner = [
    h('span', { class: 'srcp-head' },
      sourceFavicon(a, favicons),
      h('span', { class: 'srcp-outlet' }, a.outlet || host || 'Okänd källa'),
      tierBadge(a.tier),
      relationChip(a.relation)),
    meta ? h('span', { class: 'srcp-meta' }, meta) : null,
    a.title ? h('span', { class: 'srcp-title' }, a.title) : null,
  ];
  const main = host
    ? h('button', {
      class: 'srcp-main', type: 'button', 'aria-label': `Läs ${a.outlet || host} i original`,
      onclick: (ev) => { ev.stopPropagation(); openExternal(a.url, { tier: a.tier, date, outlet: a.outlet }); },
    }, ...inner, h('span', { class: 'srcp-open' }, 'Läs originalet', extIcon()))
    : h('div', { class: 'srcp-main static' }, ...inner);
  let summary = null;
  if (a.summary_sv) {
    const text = h('p', { class: 'srcp-sum' }, a.summary_sv);
    const long = a.summary_sv.length > 150;
    const more = long ? h('button', {
      class: 'linkbtn srcp-more', type: 'button', 'aria-expanded': 'false',
      onclick: (ev) => {
        ev.stopPropagation();
        const open = text.classList.toggle('open');
        more.textContent = open ? 'Visa mindre' : 'Visa mer';
        more.setAttribute('aria-expanded', String(open));
      },
    }, 'Visa mer') : null;
    summary = h('div', { class: 'srcp-sumwrap' }, text, more);
  }
  return h('div', { class: 'srcp' }, main, summary, footer || null);
}

// Event page: the same preview, with my verdict and the per-source actions.
// Only linked articles can be assessed - without the original there is
// nothing to judge the credibility on.
function articleRow(target, favicons) {
  const a = target.article;
  const cur = currentByArticle().get(a.id);
  return sourcePreview(a, {
    date: target.date,
    favicons,
    footer: h('div', { class: 'srcp-foot' },
      cur && cur.value !== 0 ? verdictPill(cur.value, cur.pending) : null,
      a.outlet ? h('a', { class: 'linkbtn', href: `#/kalla/${encodeURIComponent(a.outlet)}` }, 'Om källan') : null,
      isAdmin() && a.url && hostOf(a.url)
        ? h('button', { class: 'linkbtn', type: 'button', onclick: () => assessSheet(target) }, cur && cur.value !== 0 ? 'Ändra bedömning' : 'Bedöm')
        : null,
      !a.url ? h('span', { class: 'small muted' }, 'Ingen länk sparad – bedöms inte') : null),
  });
}

// ---------------------------------------------------------------- Källa
function currentAllByOperator() {
  const superseded = new Set(store.assessments.map((r) => r.supersedes).filter(Boolean));
  const cur = new Map();
  for (const r of store.assessments) {
    if (superseded.has(r.id)) continue;
    const k = `${r.operator}|${r.article_id}`;
    const prev = cur.get(k);
    if (!prev || r.ts > prev.ts) cur.set(k, r);
  }
  return [...cur.values()].filter((r) => r.value !== 0);
}

async function viewSource(name) {
  const [reports] = await Promise.all([searchableReports(), assessmentsReady]);
  const key = norm(name);
  const hits = [];
  for (const r of reports) for (const e of r.events) for (const a of e.articles) if (norm(a.outlet) === key) hits.push({ r, e, a });
  const back = h('a', { class: 'back', href: '#/', onclick: (ev) => { if (history.length > 1) { ev.preventDefault(); history.back(); } } }, icon(['M12.5 4l-6 6 6 6'], '', '0 0 20 20'), 'Tillbaka');
  if (!hits.length) return frag(back, emptyState(`Ingen källa som heter ”${name}” finns i rapporterna.`), olderReportsNote());
  const tiers = new Map();
  for (const { a } of hits) if (a.tier) tiers.set(a.tier, (tiers.get(a.tier) || 0) + 1);
  const tier = [...tiers.entries()].sort((x, y) => y[1] - x[1])[0];
  const dates = hits.map((x) => x.r.date).sort();
  const ids = new Set(hits.map((x) => x.a.id));
  const mine = currentByArticle();
  const myHere = [...mine.values()].filter((v) => ids.has(v.article_id) && v.value !== 0);
  const me = store.me && store.me.email;
  const others = currentAllByOperator().filter((v) => v.operator !== me && ids.has(v.article_id));
  const countBy = (rows) => [2, 1, -1, -2].map((v) => [v, rows.filter((x) => x.value === v).length]).filter(([, n]) => n);
  const events = new Map();
  for (const x of hits) events.set(`${x.r.date}|${x.e.id}`, x);
  const displayName = hits[0].a.outlet;

  return frag(
    back,
    h('header', null,
      h('div', { class: 'kicker' }, 'Källa'),
      h('h1', { class: 'title-xl' }, displayName)),
    h('section', { class: 'stat-grid' },
      statTile('Källnivå', tier ? `Nivå ${tier[0]}` : '–'),
      statTile('Artiklar', String(hits.length)),
      statTile('Händelser', String(events.size)),
      statTile('Period', dates[0] === dates[dates.length - 1] ? dateShort(dates[0]) : `${dateShort(dates[0])} – ${dateShort(dates[dates.length - 1])}`)),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Bedömningar av källan'),
      h('div', { class: 'card card-pad' },
        h('p', { class: 'small' }, h('b', null, 'Mina: '),
          myHere.length ? countBy(myHere).map(([v, n], i) => frag(i ? ' ' : '', verdictPill(v), ` ${n}`)) : 'inga ännu'),
        h('p', { class: 'small' }, h('b', null, 'Andra administratörer: '),
          others.length ? countBy(others).map(([v, n], i) => frag(i ? ' ' : '', verdictPill(v), ` ${n}`)) : 'inga ännu'))),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Förekommer i'),
      olderReportsNote(),
      h('div', { class: 'card list' }, [...events.values()].sort((x, y) => (x.r.date < y.r.date ? 1 : -1)).map(({ r, e, a }) => {
        const v = mine.get(a.id);
        return h('div', { class: 'row' },
          h('span', { class: 'small muted date-col' }, dateShort(r.date)),
          h('a', { class: 'row-main plain', href: eventHref(r.date, e.id) },
            h('span', { class: 'row-title' }, e.title_sv || e.title),
            a.title ? h('span', { class: 'row-sub' }, a.title) : null),
          v && v.value !== 0 ? verdictPill(v.value, v.pending) : null,
          a.url ? h('button', { class: 'out-link', type: 'button', 'aria-label': `Läs originalet hos ${displayName}`, onclick: () => openExternal(a.url, { tier: a.tier, date: r.date, outlet: a.outlet }) }, extIcon()) : null);
      }))));
}

function statTile(label, value, cls = '') {
  return h('div', { class: `stat ${cls}` }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
}

// The label under a swiped row (Mina bedömningar).
function paintUnder(under, value, dx, text) {
  under.className = `under${value != null ? ` v-${value}` : ''}`;
  const [left, right] = under.children;
  const label = text || (value != null ? VERDICT[value] : '');
  left.textContent = dx > 0 ? label : '';
  right.textContent = dx < 0 ? label : '';
}

// ---------------------------------------------------------------- Arkiv
async function viewArchive(q) {
  const index = await loadIndex();
  if (!index.length) return emptyState('Inga rapporter ännu.');
  ensureScope(index);
  const latest = await loadReport(index[0].date);
  // The latest report carries the recalibrated history; older report files
  // may still hold the values they were first published with.
  const hist = new Map((latest.threat_index_history || []).map((x) => [x.date, x]));
  const byDate = new Map(index.map((x) => [x.date, x]));
  const valueOf = (d) => { const hh = hist.get(d); const it = byDate.get(d); return hh && hh.value != null ? hh.value : it ? it.threat_index : null; };
  const forecastOf = (d) => { const hh = hist.get(d); const it = byDate.get(d); return hh && hh.value_30d != null ? hh.value_30d : it ? it.threat_index_30d : null; };

  const range = ['7', '14', '30', 'all'].includes(q.get('r')) ? q.get('r') : '14';
  const last = index[0].date;
  const first = index[index.length - 1].date;
  const windowStart = range === 'all' ? first : addDays(last, -(Number(range) - 1));
  const start = windowStart < first ? first : windowStart;
  const days = [];
  for (let d = start; d <= last; d = addDays(d, 1)) days.push(d);

  const selected = parseFacets(q);
  const filtering = selected.length > 0;
  // The bars come from the index; reports are loaded for the period shown
  // (the filter bar), and older days are listed from the index alone until
  // the reader picks a longer period (review K1).
  await loadReportsRange(start, last);
  const reports = loadedReports();
  const byReport = new Map(reports.map((r) => [r.date, r]));
  const inRange = reports.filter((r) => r.date >= start);
  const matchesOn = (d) => { const r = byReport.get(d); return r ? r.events.filter((e) => matchesFacets(e, selected)) : []; };

  let lo; let hi; let px;
  if (filtering) {
    const maxN = Math.max(1, ...days.map((d) => matchesOn(d).length));
    lo = 0; hi = maxN;
    px = (v) => `${Math.round((v / maxN) * 110)}px`;
  } else {
    const present = days.map(valueOf).concat(days.map(forecastOf)).filter((v) => v != null);
    lo = present.length ? Math.max(0, Math.floor(Math.min(...present)) - 1) : 0;
    hi = present.length ? Math.min(10, Math.ceil(Math.max(...present)) + 1) : 10;
    if (hi - lo < 2) { lo = Math.max(0, lo - 1); hi = Math.min(10, hi + 1); }
    px = (v) => `${Math.round(((v - lo) / (hi - lo)) * 110)}px`;
  }
  const every = Math.ceil(days.length / 14);

  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Period' },
    [['7', '7 dagar'], ['14', '14 dagar'], ['30', '30 dagar'], ['all', 'Allt']].map(([k, label]) => h('button', {
      type: 'button', 'aria-pressed': String(k === range),
      onclick: () => updateHash((qq) => qq.set('r', k)),
    }, label)));

  const bars = days.map((d) => {
    const hasReport = byDate.has(d);
    if (filtering) {
      const n = matchesOn(d).length;
      return h('div', { class: 'bar-slot', title: `${dateShort(d)}: ${hasReport ? plural(n, 'händelse', 'händelser') : 'ingen rapport'}` },
        !hasReport ? h('div', { class: 'bar missing', style: 'height:60px' }) : n ? h('div', { class: 'bar amberbar', style: `height:${px(n)}` }) : null);
    }
    const v = valueOf(d);
    const f = forecastOf(d);
    return h('div', { class: 'bar-slot', title: `${dateShort(d)}: ${v == null ? 'ingen rapport' : fmt1(v)}${f != null ? ` / ${fmt1(f)}` : ''}` },
      v == null ? h('div', { class: 'bar missing', style: 'height:60px' }) : h('div', { class: 'bar', style: `height:${px(v)}` }),
      f != null ? h('div', { class: 'bar-f', style: `bottom:${px(f)}` }) : null);
  });

  const chart = h('section', { class: 'card card-pad', 'aria-label': filtering ? 'Antal händelser per dag för filtret' : 'Hotindex över tid' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px' },
      h('h2', { style: 'font-size:15px;font-weight:600' }, filtering ? `Händelser: ${selected.map(facetLabel).join(' + ')}` : 'Hotindex'),
      filtering ? null : h('div', { class: 'chart-legend' },
        h('span', null, h('i', { class: 'lg-bar' }), 'I dag'),
        h('span', null, h('i', { class: 'lg-tick' }), '30 dagar'))),
    h('div', { class: 'chart', role: 'img', 'aria-label': days.map((d) => `${dateShort(d)}: ${filtering ? matchesOn(d).length : valueOf(d) == null ? 'ingen rapport' : fmt1(valueOf(d))}`).join(', ') }, bars),
    h('div', { class: 'chart-days', 'aria-hidden': 'true' },
      days.map((d, i) => h('span', null, (days.length - 1 - i) % every === 0 ? String(toDate(d).getUTCDate()) : ''))),
    h('p', { class: 'small muted' }, filtering ? `Antal händelser per dag, 0–${hi}` : `Skala ${lo}–${hi}`,
      !filtering && days.some((d) => { const hh = hist.get(d); return hh && hh.original_value != null; })
        ? h('span', { class: 'mark-tag', title: 'Värdena räknades om med dagens metod; rapporten visade först ett annat värde.' }, 'äldre värden omräknade') : null));

  const rows = [];
  for (let d = last; d >= first; d = addDays(d, -1)) {
    if (filtering && d < start) break;
    const it = byDate.get(d);
    const dayBox = h('span', { class: 'day' }, h('b', null, String(toDate(d).getUTCDate())), h('span', null, weekdayShort(d)));
    if (!it) {
      if (!filtering) rows.push(h('div', { class: 'row', style: 'color:var(--muted)' }, dayBox, h('span', { class: 'row-main' }, h('span', { class: 'small' }, 'Ingen rapport'))));
      continue;
    }
    const r = byReport.get(d);
    const unread = r ? r.events.filter((e) => eventState(d, e) === 'new').length : 0;
    const f = forecastOf(d);
    const href = d === last ? '#/' : `#/rapport/${d}`;
    if (filtering) {
      const hits = matchesOn(d);
      if (!hits.length) continue;
      rows.push(h('a', { class: 'row', href: `${href}?f=${encodeURIComponent(selected.join(','))}` },
        dayBox,
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title', style: 'font-size:14px' }, hits[0].title_sv || hits[0].title),
          hits.length > 1 ? h('span', { class: 'row-sub' }, `+ ${plural(hits.length - 1, 'händelse till', 'händelser till')}`) : null),
        h('span', { class: 'vals' }, h('b', null, String(hits.length)), h('span', null, 'träffar'))));
      continue;
    }
    rows.push(h('a', { class: `row${unread ? ' unread' : ''}`, href },
      dayBox,
      h('span', { class: 'row-main' }, h('span', { style: 'font-size:14px;line-height:1.35' }, firstSentence(it.top_sv || '', 110) || dateLong(d))),
      unread ? h('span', { class: 'nbadge' }, `${unread} nya`) : null,
      h('span', { class: 'vals' }, h('b', null, fmt1(valueOf(d))), f != null ? h('span', null, `30d ${fmt1(f)}`) : null)));
  }

  return frag(
    h('header', null, h('div', { class: 'kicker' }, `${dateShort(first)} – ${dateShort(last)}`), h('h1', { class: 'title-xl' }, 'Arkiv')),
    seg,
    filterBar(topFacets(inRange.flatMap((r) => r.events), selected), selected, setFacets),
    chart,
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, filtering ? 'Dagar med träffar' : 'Rapporter'),
      rows.length ? h('div', { class: 'card list' }, rows) : h('p', { class: 'muted' }, 'Inga träffar i perioden.')));
}

// ---------------------------------------------------------------- Ämnen
function highlight(text, terms) {
  const s = String(text || '');
  const lower = s.toLowerCase();
  const hits = [];
  for (const t of terms) {
    const tl = t.toLowerCase();
    if (!tl) continue;
    let i = lower.indexOf(tl);
    while (i >= 0) { hits.push([i, i + tl.length]); i = lower.indexOf(tl, i + tl.length); }
  }
  if (!hits.length) return s;
  hits.sort((a, b) => a[0] - b[0]);
  const out = [];
  let pos = 0;
  for (const [a, b] of hits) {
    if (a < pos) continue;
    out.push(s.slice(pos, a), h('mark', null, s.slice(a, b)));
    pos = b;
  }
  out.push(s.slice(pos));
  return out;
}

async function viewTopics(q) {
  const [reports, index] = await Promise.all([searchableReports(), loadIndex()]);
  ensureScope(index);
  let query = q.get('q') || '';
  let selected = parseFacets(q);

  const all = [];
  for (const r of reports) {
    for (const e of r.events) {
      const outlets = e.articles.map((a) => a.outlet).filter(Boolean);
      all.push({
        r, e, outlets,
        hay: norm([e.title_sv, e.summary_sv, e.title, e.detail, outlets.join(' '), e.sources, e.countries.map(countryName).join(' '),
          e.articles.map((a) => `${a.title || ''} ${a.summary_sv || ''}`).join(' ')].join(' ')),
      });
    }
  }
  const facets = () => topFacets(all.map((x) => x.e), selected);

  const input = h('input', { id: 'sok', type: 'search', value: query, placeholder: 't.ex. Milrem, Rumänien, skuggflotta', autocomplete: 'off', enterkeyhint: 'search' });
  const results = h('section', { class: 'section', 'aria-live': 'polite' });
  const barHolder = h('div');

  // Filters and search update in place, so the search field keeps focus.
  function setSelected(sel) { selected = sel; update(); }

  function update() {
    barHolder.replaceChildren(filterBar(facets(), selected, setSelected));
    const qs = new URLSearchParams();
    if (query) qs.set('q', query);
    if (selected.length) qs.set('f', selected.join(','));
    // Only while this view is still the one on screen: a slow first render
    // must not rewrite the address after the user has moved on.
    if (currentRoute === 'amnen' && parseHash().parts[0] === 'amnen') {
      history.replaceState(null, '', `#/amnen${qs.toString() ? `?${qs}` : ''}`);
    }
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (!terms.length && !selected.length) {
      results.replaceChildren(h('p', { class: 'hint' }, 'Välj ett eller flera områden ovan, eller sök i rapporterna.'), olderReportsNote() || '');
      return;
    }
    const nterms = terms.map(norm);
    const hits = all.filter((x) => matchesFacets(x.e, selected) && nterms.every((t) => x.hay.includes(t)));
    results.replaceChildren(frag(
      h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px' },
        h('h2', { class: 'title-m' }, selected.length ? selected.map(facetLabel).join(' + ') : 'Sökträffar'),
        h('span', { class: 'small muted' }, plural(hits.length, 'träff', 'träffar'))),
      olderReportsNote(),
      hits.length ? null : h('p', { class: 'muted' }, 'Inga träffar.'),
      hits.slice(0, 100).map(({ r, e, outlets }) => {
        const state = eventState(r.date, e);
        return h('a', { class: `card result${state ? ' unread' : ''}`, href: eventHref(r.date, e.id) },
          h('span', { class: 'result-top' }, h('b', null, dateShort(r.date)), stateBadge(state), h('span', { class: 'grow-right' }, e.countries.map(countryName).join(', '))),
          h('span', { class: 'result-title' }, highlight(e.title_sv || e.title, terms)),
          h('span', { class: 'result-text' }, highlight(firstSentence(e.summary_sv || e.detail), terms)),
          outlets.length || e.sources ? h('span', { class: 'result-src' }, firstSentence(outlets.join(', ') || e.sources, 90)) : null);
      })));
  }

  let timer = 0;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { query = input.value; update(); }, 150); });
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { query = input.value; update(); input.blur(); } });
  update();

  return frag(
    h('header', null, h('div', { class: 'kicker' }, 'Alla rapporter'), h('h1', { class: 'title-xl' }, 'Ämnen')),
    h('div', { class: 'section', style: 'gap:4px' },
      h('label', { class: 'search-label', for: 'sok' }, 'Sök i alla rapporter'),
      h('div', { class: 'search' }, searchIcon(), input)),
    barHolder,
    results);
}

// ---------------------------------------------------------------- courses of action (Version 3.11)
// Russia's most likely, possible and most dangerous course of action, with
// a schematic map, signs to watch and the likelihood over time. Written by
// src/courses.py after the 03:00 report, from the report, the thread checks
// and the authorities' and NATO brief - never from the Russian side.
const COA_TILES = {
  // col, row, width, height on a 6 x 7 grid; sea areas drawn lighter.
  NO: [0, 0, 1, 1, 'Norge'], SE: [1, 0, 1, 1, 'Sverige'], FI: [2, 0, 1, 1, 'Finland'], RU: [3, 0, 3, 3, 'Ryssland', 'ru'],
  DK: [0, 1, 1, 1, 'Danmark'], BALT: [1, 1, 1, 2, 'Östersjön', 'sea'], EE: [2, 1, 1, 1, 'Estland'],
  LV: [2, 2, 1, 1, 'Lettland'], DE: [0, 3, 1, 1, 'Tyskland'], KG: [1, 3, 1, 1, 'Kaliningrad', 'ru'],
  LT: [2, 3, 1, 1, 'Litauen'], BY: [3, 3, 1, 2, 'Belarus', 'ru'], PL: [1, 4, 2, 1, 'Polen'],
  MD: [2, 5, 1, 1, 'Moldavien'], UA: [3, 5, 2, 1, 'Ukraina'], RO: [2, 6, 1, 1, 'Rumänien'],
  BLACK: [3, 6, 2, 1, 'Svarta havet', 'sea'],
};
// Map symbols, drawn as text in a small circle.
// Version 3.39: a drone is a flying wing seen from above (nose up, a fin
// at each wing tip), not an airliner; centred on 0,0, about 12 wide.
const DRONE_PATH = 'M0 -6.6L0.9 -4.6V-1.4L6.6 3.1V5.6H5.6V4.6L1.3 4.2L0 5.6L-1.3 4.2L-5.6 4.6V5.6H-6.6V3.1L-0.9 -1.4V-4.6Z';
function droneIcon(cls) {
  const svg = svgEl('svg', { viewBox: '-7 -7 14 14', width: 12, height: 12, 'aria-hidden': 'true', ...(cls ? { class: cls } : {}) });
  svg.appendChild(svgEl('path', { d: DRONE_PATH, fill: 'currentColor' }));
  return svg;
}
const COA_SYMBOLS = { military: '▲', naval: '⚓', drone: '✈', sabotage: '✕', info: '!', proxy: '◆', nuclear: '☢', cable: '≈' };
const COA_SYMBOL_SV = {
  military: 'Militär styrka', naval: 'Örlogs- eller fartygsrörelse', drone: 'Drönare', sabotage: 'Sabotage',
  info: 'Påverkan och desinformation', proxy: 'Marionett eller ombud', nuclear: 'Kärnvapensignalering', cable: 'Kablar och infrastruktur',
};
const COA_ARROW_SV = { military: 'Militärt', hybrid: 'Hybrid', political: 'Politiskt' };

// The courses come from src/courses.py (GET /api/courses), updated after
// the 03:00 report; these are only their colours and the likelihood scale.
const COA_TONE = { troligast: 'likely', mojligt: 'possible', farligast: 'dangerous' };
const COA_LEVELS = ['låg', 'måttlig', 'hög'];
const COA_STATUS = { observerat: 'obs', delvis: 'part', 'inte observerat': 'none' };

function svgEl(tag, attrs, text) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}

function coaMap(c) {
  const U = 52, PAD = 4;
  const centre = (code) => { const [x, y, w, hh] = COA_TILES[code]; return [(x + w / 2) * U, (y + hh / 2) * U]; };
  const svg = svgEl('svg', { viewBox: `0 0 ${6 * U} ${7 * U}`, class: 'coa-map', role: 'img',
    'aria-label': `Karta: ${c.title}` });
  const defs = svgEl('defs');
  for (const kind of Object.keys(COA_ARROW_SV)) {
    const m = svgEl('marker', { id: `coa-head-${kind}`, viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '5', markerHeight: '5', orient: 'auto-start-reverse' });
    m.appendChild(svgEl('path', { d: 'M0 0L10 5L0 10z', class: `coa-head ${kind}` }));
    defs.appendChild(m);
  }
  svg.appendChild(defs);
  const hit = new Set([...c.arrows.flatMap(([a, b]) => [a, b]), ...c.marks.map(([t]) => t)]);
  for (const [code, [x, y, w, hh, name, kind]] of Object.entries(COA_TILES)) {
    svg.appendChild(svgEl('rect', { x: x * U + PAD / 2, y: y * U + PAD / 2, width: w * U - PAD, height: hh * U - PAD, rx: 7,
      class: `coa-tile ${kind || ''} ${hit.has(code) ? 'hit' : ''}` }));
    svg.appendChild(svgEl('text', { x: (x + w / 2) * U, y: y * U + 13, class: 'coa-name' }, name));
  }
  for (const [from, to, kind] of c.arrows) {
    const [x1, y1] = centre(from); const [x2, y2] = centre(to);
    const len = Math.hypot(x2 - x1, y2 - y1) || 1; const sh = 16 / len;
    // A slight curve, so arrows between neighbours do not hide the labels.
    const mx = (x1 + x2) / 2 - (y2 - y1) * 0.18; const my = (y1 + y2) / 2 + (x2 - x1) * 0.18;
    svg.appendChild(svgEl('path', { d: `M${x1 + (x2 - x1) * sh} ${y1 + (y2 - y1) * sh} Q${mx} ${my} ${x2 - (x2 - x1) * sh} ${y2 - (y2 - y1) * sh}`,
      class: `coa-arrow ${kind}`, 'marker-end': `url(#coa-head-${kind})` }));
  }
  const used = {};
  for (const [code, sym] of c.marks) {
    const [cx, cy] = centre(code); const n = used[code] = (used[code] || 0) + 1;
    const x = cx + (n - 1) * 20 - 6; const y = cy + 8;
    svg.appendChild(svgEl('circle', { cx: x, cy: y, r: 9, class: `coa-sym ${sym}` }));
    if (sym === 'drone') svg.appendChild(svgEl('path', { d: DRONE_PATH, class: 'coa-drone', transform: `translate(${x} ${y}) scale(1.15)` }));
    else svg.appendChild(svgEl('text', { x, y: y + 4, class: 'coa-sym-t' }, COA_SYMBOLS[sym]));
  }
  return svg;
}

function coaLegend(c) {
  const kinds = [...new Set(c.arrows.map((a) => a[2]))];
  const syms = [...new Set(c.marks.map((m) => m[1]))];
  return h('div', { class: 'coa-legend' },
    kinds.map((k) => h('span', null, h('i', { class: `coa-line ${k}` }), COA_ARROW_SV[k])),
    syms.map((sname) => h('span', null, h('b', { class: `coa-dot ${sname}` }, sname === 'drone' ? droneIcon() : COA_SYMBOLS[sname]), COA_SYMBOL_SV[sname])));
}

// Version 3.33: a small link on Idag, under the index: each course's
// likelihood in a word, a tap to the page.
function coursesLink(a) {
  if (!a || !Array.isArray(a.courses) || !a.courses.length) return null;
  const moved = a.courses.some((c) => c.previous_likelihood && c.previous_likelihood !== c.likelihood);
  // Version 3.39: a card of its own, each course on a line, so it is seen.
  return h('a', { class: 'coa-link', href: '#/handlingsalternativ' },
    h('span', { class: 'coa-link-main' },
      h('span', { class: 'coa-link-label' }, 'Rysslands handlingsalternativ',
        moved ? h('span', { class: 'coa-link-new' }, 'ändrat') : null),
      h('span', { class: 'coa-link-vals' }, a.courses.map((c) => h('span', { class: 'coa-link-val' },
        c.label, ' ', h('b', null, c.likelihood))))),
    chevRight());
}

function coursesRow(a) {
  if (!a || !Array.isArray(a.courses)) return null;
  const moved = a.courses.filter((c) => c.previous_likelihood && c.previous_likelihood !== c.likelihood).length;
  return h('a', { class: 'menurow coa-row', href: '#/handlingsalternativ' },
    h('span', { class: 'coa-row-icon', 'aria-hidden': 'true' }, '▲'),
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, 'Rysslands handlingsalternativ'),
      h('span', { class: 'row-sub' }, a.courses.map((c) => `${c.label} ${c.likelihood}`).join(' · '))),
    moved ? h('span', { class: 'nbadge' }, `${moved} ändrad${moved === 1 ? '' : 'e'}`) : null,
    chevRight());
}

function coaLevel(c) {
  const up = c.previous_likelihood && COA_LEVELS.indexOf(c.likelihood) > COA_LEVELS.indexOf(c.previous_likelihood);
  const down = c.previous_likelihood && COA_LEVELS.indexOf(c.likelihood) < COA_LEVELS.indexOf(c.previous_likelihood);
  return h('span', { class: `coa-level l${COA_LEVELS.indexOf(c.likelihood)}` },
    `Sannolikhet: ${c.likelihood}`, up ? ' ↑' : down ? ' ↓' : '',
    up || down ? h('span', { class: 'coa-was' }, ` (${c.previous_likelihood} i går)`) : null);
}

// The last 30 days' likelihood of one course, as small bars.
function coaHistory(history, id) {
  const days = history.slice(-30);
  if (days.length < 2) return null;
  return h('div', { class: 'coa-hist', role: 'img', 'aria-label': `Sannolikheten de senaste ${days.length} dagarna` },
    days.map((d) => h('i', { class: `l${COA_LEVELS.indexOf(d.likelihood[id])}`, title: `${dateShort(d.date)}: ${d.likelihood[id]}` })));
}

function coaSign(s) {
  const ev = (s.refs || []).find((r) => r.kind === 'event');
  return h('li', { class: `coa-sign ${COA_STATUS[s.status] || 'none'}` },
    h('i', { 'aria-hidden': 'true' }),
    h('span', null, s.text,
      h('span', { class: 'coa-sign-sub' }, ` · ${s.status}${s.first_seen ? `, först ${dateShort(s.first_seen)}` : ''}`),
      ev ? frag(' ', h('a', { href: eventHref(ev.date, ev.id) }, 'händelsen')) : null));
}

function coaSection(c, i, history) {
  const tone = COA_TONE[c.id];
  return h('section', { class: `card card-pad coa-card ${tone}`, id: `coa-${c.id}` },
    h('div', { class: 'coa-head-row' },
      h('span', { class: `coa-badge ${tone}` }, `${i + 1}. ${c.label}`), coaLevel(c)),
    h('h2', { class: 'coa-title' }, c.title),
    c.likelihood_reason_sv ? h('p', { class: 'small muted' }, c.likelihood_reason_sv) : null,
    coaHistory(history, c.id),
    coaMap(c),
    coaLegend(c),
    h('p', { class: 'body-sm' }, c.text.join(' ')),
    h('div', { class: 'kicker' }, 'Tecken att bevaka'),
    h('ul', { class: 'coa-signs' }, c.signs.map(coaSign)));
}

async function viewCourses() {
  const a = await loadCourses();
  const back = backLink('#/', 'Idag');
  if (!a) return frag(back, emptyState('Ingen bedömning ännu. Den görs efter morgonrapporten kl. 03.'));
  const jump = (id) => (ev) => { ev.preventDefault(); document.getElementById(`coa-${id}`).scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  return frag(back,
    h('header', { class: 'page-head' }, h('div', null,
      h('div', { class: 'kicker' }, `Bedömt ${dateShort(a.date)} `, aiTag()),
      h('h1', { class: 'title-l' }, 'Rysslands handlingsalternativ'))),
    h('p', { class: 'hint' }, 'Hur Ryssland kan flytta fram sina positioner, splittra Europa och skapa buffertzoner – med våld, hot eller ombud.'),
    a.changed_sv ? h('p', { class: 'newline' }, h('span', null, h('b', null, 'Sedan i går: '), a.changed_sv)) : null,
    h('nav', { class: 'card list coa-toc', 'aria-label': 'Alternativen' }, a.courses.map((c, i) =>
      h('a', { class: 'row', href: `#coa-${c.id}`, onclick: jump(c.id) },
        h('span', { class: `coa-badge ${COA_TONE[c.id]}` }, `${i + 1}. ${c.label}`),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, c.title),
          h('span', { class: 'row-sub' }, `Sannolikhet: ${c.likelihood}`)),
        chevDown()))),
    a.courses.map((c, i) => coaSection(c, i, a.history || [])),
    h('p', { class: 'notice' }, 'AI-bedömning som uppdateras varje dag efter morgonrapporten, utifrån rapporten, trådbevakningen och sammanställningen Sverige och Nato. Den ryska sidan i Narrativ används inte. Sannolikheten ändras högst ett steg per dygn. Påverkar inte index. Kartan är schematisk.'));
}

// ---------------------------------------------------------------- the weekly brief (Version 3.59)
// "Veckoorientering": period and recipient, focus, then each section of the
// app one at a time with buttons for what to include, a look at what goes on
// the three pages, and the PDF (written by .github/workflows/brief.yml).
const BRIEF_KEY = 'hm.brief';
const BRIEF_SECTIONS = [
  { key: 'index', label: 'Hotindex och prognos', page: 1, image: 'Diagram över perioden', pick: 99, hint: 'Indexet varje dag. Hamnar på sida 1.' },
  { key: 'events', label: 'Händelser under perioden', page: 2, image: 'Karta', pick: 6, hint: 'Alla händelser från periodens morgonrapporter, varje dag, och det som även rapporterades. Högst trovärdighet först; byt till datumordning nedan.' },
  { key: 'cyber', label: 'Cyberbedömning', page: 2, image: null, pick: 5, hint: 'Periodens cyberangrepp och myndigheternas cyberbesked, var och en med nivå enligt hotindexets cyberskala: verkan avgör, och bara ett utpekat angrepp når sin verkans band. Nivån läses ur texten och är preliminär.' },
  { key: 'statements', label: 'Uttalanden', page: 2, image: null, pick: 5, hint: 'Vem som sa vad och när under perioden: hot, anklagelser, utpekanden, förnekelser och besked, med citat och källa. Händelsernas uppgifter (när det hände, vem som pekas ut, vapen, döda) följer med händelserna. Finns från 28 december 2026.' },
  { key: 'incidents', label: 'Incidenter i Europa', page: 2, image: 'Karta', pick: 5, hint: 'Sabotage, drönare, kablar, spionage och GPS-störning.' },
  { key: 'forces', label: 'Styrkor: anfall mot ryska baser', page: 2, image: 'Karta', pick: 4, hint: 'Nätternas anfall mot baser och andra mål i Ryssland.' },
  { key: 'strikes', label: 'Anfall mot Ukraina', page: 2, image: 'Diagram per natt', pick: 99, hint: 'Avfyrade och nedskjutna drönare och robotar per natt.' },
  { key: 'authorities', label: 'Myndigheter och Nato', page: 2, image: null, pick: 4, hint: 'Svenska myndigheters och Natos besked.' },
  { key: 'updates', label: 'Löpande', page: 2, image: null, pick: 0, hint: 'Timuppdateringarna. Har redaktionernas namn men inga egna länkar.' },
  { key: 'assessment', label: 'Bedömningar under perioden', page: 2, image: null, pick: 0, hint: 'Varje dags bedömning i korthet.' },
  { key: 'narratives', label: 'Ryska narrativ och vilseledning', page: 2, image: null, pick: 3, hint: 'Den större sammanfattningen av ryska narrativ med citerade inlägg, och påståenden som rapporten pekat ut. Citaten står som påståenden med kanal och länk, aldrig som källa.' },
  { key: 'courses', label: 'Handlingsalternativ', page: 3, image: null, pick: 99, hint: 'Rysslands handlingsalternativ och indikatorerna. Hamnar på sida 3.' },
];
const BRIEF_DEFAULT_MODE = { index: 'med', events: 'fokus', cyber: 'med', statements: 'med', incidents: 'med', forces: 'med', strikes: 'med', authorities: 'med', updates: 'ut', assessment: 'ut', narratives: 'ut', courses: 'med' };
const FOCUS_AREAS = [
  { id: 'ostersjon', label: 'Östersjön', words: ['östersjö', 'baltic', 'finska viken', 'gotland', 'kaliningrad', 'bornholm', 'skuggflott', 'shadow fleet'] },
  { id: 'sverige', label: 'Sverige', cc: ['SE'], words: ['sverige', 'svensk', 'swed', 'gotland', 'stockholm'] },
  { id: 'norden', label: 'Norden och Arktis', cc: ['NO', 'FI', 'DK', 'IS'], words: ['arktis', 'arctic', 'norden', 'nordic', 'finland', 'norge', 'norway'] },
  { id: 'baltikum', label: 'Baltikum', cc: ['EE', 'LV', 'LT'], words: ['baltikum', 'estland', 'lettland', 'litauen', 'estonia', 'latvia', 'lithuania'] },
  { id: 'polen', label: 'Polen', cc: ['PL'], words: ['polen', 'polsk', 'poland', 'polish'] },
  { id: 'ukraina', label: 'Ukraina', cc: ['UA'], words: ['ukrain', 'kiev', 'kyiv'] },
  { id: 'sabotage', label: 'Sabotage och infrastruktur', words: ['sabotage', 'kabel', 'cable', 'brand', 'arson', 'ledning', 'pipeline', 'infrastruktur', 'järnväg'] },
  { id: 'luftrum', label: 'Drönare och luftrum', words: ['drönare', 'drone', 'luftrum', 'airspace', 'jaktplan', 'kränk', 'spaningsplan'] },
  { id: 'karnvapen', label: 'Kärnvapen', words: ['kärnvap', 'nuclear', 'nukle', 'iskander', 'oresjnik'] },
  { id: 'paverkan', label: 'Påverkan och desinformation', words: ['desinform', 'påverkan', 'propaganda', 'narrativ', 'valpåverk', 'influence'] },
  { id: 'spionage', label: 'Spionage och agenter', words: ['spion', 'spy', 'agent', 'gripen', 'arrest', 'åtal', 'underrättelse'] },
];
const AUDIENCES = [['egen', 'Egen läsning'], ['ledning', 'Ledning'], ['grupp', 'Arbetsgrupp']];
const BRIEF_STEPS = ['Start', 'Fokus', 'Underlag', 'Granska', 'Klar'];

const isoDay = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => isoDay(new Date(Date.now() - n * 86400000));
function lastWeek() {   // Monday to Sunday before this week
  const now = new Date();
  const dow = (now.getUTCDay() + 6) % 7;
  const sun = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow - 1));
  return [isoDay(new Date(sun.getTime() - 6 * 86400000)), isoDay(sun)];
}
const BRIEF_PERIODS = [
  ['Senaste 7 dagarna', () => [daysAgo(6), daysAgo(0)]],
  ['Förra veckan', lastWeek],
  ['Senaste 14 dagarna', () => [daysAgo(13), daysAgo(0)]],
  ['Senaste 30 dagarna', () => [daysAgo(29), daysAgo(0)]],
];

// The choices last used, so next week only the period changes (a "mall").
function briefTemplate() {
  try { return JSON.parse(localStorage.getItem(BRIEF_KEY)) || {}; } catch { return {}; }
}
function saveBriefTemplate(b) {
  const sec = {};
  for (const [k, v] of Object.entries(b.sec)) sec[k] = { mode: v.mode, image: v.image, articles: v.articles };
  try { localStorage.setItem(BRIEF_KEY, JSON.stringify({ audience: b.audience, focus: b.focus, sec, deliver: b.deliver, format: b.format })); } catch { /* private mode */ }
  // Version 3.61: the address is kept on this device only, and only if asked.
  try {
    if (b.remember && b.mailTo && b.deliver !== 'download') localStorage.setItem(BRIEF_MAIL_KEY, b.mailTo);
    else if (!b.remember) localStorage.removeItem(BRIEF_MAIL_KEY);
  } catch { /* private mode */ }
}
const BRIEF_MAIL_KEY = 'hm.briefMail';
function rememberedMail() { try { return localStorage.getItem(BRIEF_MAIL_KEY) || ''; } catch { return ''; } }
const BRIEF_DELIVER = [['download', 'Ladda ner'], ['mail', 'Maila'], ['both', 'Båda']];

let briefState = null;
function newBrief() {
  const t = briefTemplate();
  const [from, to] = BRIEF_PERIODS[0][1]();
  const sec = {};
  for (const s of BRIEF_SECTIONS) {
    const saved = (t.sec || {})[s.key] || {};
    sec[s.key] = { mode: saved.mode || BRIEF_DEFAULT_MODE[s.key], image: saved.image ?? !!s.image, articles: saved.articles ?? true };
  }
  return {
    step: 0, from, to, audience: t.audience || 'egen', focus: Array.isArray(t.focus) ? t.focus.slice(0, 3) : [],
    question: '', title: '', sec, picked: {}, source: null, sourceKey: '', secIdx: 0, created: null, error: '',
    format: t.format === 'pptx' ? 'pptx' : 'pdf',
    deliver: ['download', 'mail', 'both'].includes(t.deliver) ? t.deliver : t.mail ? 'both' : 'download',
    mailTo: rememberedMail() || (store.me && store.me.email) || '', remember: !!rememberedMail(),
  };
}

function itemFocus(it, b) {
  const hay = `${it.title} ${it.text} ${(it.tags || []).join(' ')} ${(it.places || []).join(' ')}`.toLowerCase();
  const cc = new Set(it.countries || []);
  let score = 0;
  for (const id of b.focus) {
    const a = FOCUS_AREAS.find((x) => x.id === id);
    if (!a) continue;
    if (a.words.some((w) => hay.includes(w))) score += 2;
    else if ((a.cc || []).some((c) => cc.has(c))) score += 1;
  }
  for (const w of (b.question.toLowerCase().match(/[a-zåäö]{6,}/g) || [])) if (hay.includes(w.slice(0, 6))) score += 1;
  return score;
}

function briefItems(b, key) {
  const list = ((b.source && b.source.sections[key]) || []).map((it) => ({ it, f: itemFocus(it, b) }));
  if (key === 'index' || key === 'strikes') return list.sort((x, y) => (x.it.date < y.it.date ? -1 : 1));
  if (b.byDay) return list.sort((x, y) => (x.it.date < y.it.date ? 1 : x.it.date > y.it.date ? -1 : y.f - x.f || (y.it.score || 0) - (x.it.score || 0)));
  return list.sort((x, y) => y.f - x.f || (y.it.score || 0) - (x.it.score || 0) || (x.it.date < y.it.date ? 1 : -1));
}

function preselect(b) {
  b.picked = {};
  for (const s of BRIEF_SECTIONS) {
    const list = briefItems(b, s.key);
    const n = Math.max(s.pick, list.filter((x) => x.f >= 2).length > s.pick && s.pick ? Math.min(s.pick + 2, list.length) : s.pick);
    b.picked[s.key] = new Set(list.slice(0, n || (b.sec[s.key].mode !== 'ut' ? 3 : 0)).map((x) => x.it.id));
  }
}

async function viewBrief() {
  const head = h('header', { class: 'page-head' }, h('div', null,
    h('div', { class: 'kicker amber' }, 'Riktad underrättelseorientering'),
    h('h1', { class: 'title-l' }, 'Egen underrättelserapport')));
  // Version 3.61: open to guests too; they type the address to mail to.
  if (!briefState) briefState = newBrief();
  const box = h('div', { class: 'brief' });
  const draw = () => {
    box.replaceChildren(briefStepper(briefState), briefBody(briefState, draw));
  };
  draw();
  return frag(backLink('#/', 'Idag'), head,
    h('p', { class: 'hint' }, 'Välj rapport eller presentation, period och fokus, gå igenom underlaget avsnitt för avsnitt och välj med knappar vad som ska med. Rapporten blir en PDF på högst tre sidor, presentationen 6–9 bilder i PowerPoint; båda med numrerade källor och originallänkar, att ladda ner eller få mailad.'),
    box);
}

function briefStepper(b) {
  // Version 3.61: a bar under the steps that also moves through the ten
  // sections of step 3, so it never looks stuck.
  const within = b.step === 2 ? b.secIdx / BRIEF_SECTIONS.length : 0;
  const pct = Math.min(100, ((b.step + within) / (BRIEF_STEPS.length - 1)) * 100);
  return h('div', { class: 'brief-stepper' },
    h('div', { class: 'brief-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)),
      'aria-label': 'Hur långt du har kommit' }, h('span', { style: `width:${pct}%` })),
    h('ol', { class: 'brief-steps', 'aria-label': 'Steg' }, BRIEF_STEPS.map((label, i) =>
      h('li', { class: i < b.step ? 'done' : i === b.step ? 'on' : null, 'aria-current': i === b.step ? 'step' : null },
        h('span', { class: 'n' }, i < b.step ? '✓' : String(i + 1)), h('span', { class: 'l' }, label)))));
}

function briefNav(b, draw, { back = true, next, nextLabel, disabled = false }) {
  const go = (d) => () => { b.step += d; b.error = ''; draw(); window.scrollTo(0, 0); };
  return h('div', { class: 'brief-nav' },
    back ? h('button', { class: 'btn', type: 'button', onclick: go(-1) }, 'Tillbaka') : h('span'),
    h('button', { class: 'btn primary', type: 'button', disabled, onclick: next || go(1) }, h('span', { class: 'lbl' }, nextLabel || 'Nästa')));
}

function briefBody(b, draw) {
  if (b.step === 0) return briefPeriod(b, draw);
  if (b.step === 1) return briefFocus(b, draw);
  if (b.step === 2) return briefSectionsStep(b, draw);
  if (b.step === 3) return briefReview(b, draw);
  return briefResult(b, draw);
}

function briefPeriod(b, draw) {
  // Version 3.61: a date change updates the hint and the button in place.
  // Redrawing on change replaced the button under the finger, so the first
  // tap on Nästa after picking a date was lost.
  const spanOf = () => Math.round((Date.parse(b.to) - Date.parse(b.from)) / 86400000) + 1;
  const isBad = () => { const n = spanOf(); return !b.from || !b.to || !(n >= 1 && n <= 31); };
  const hintEl = h('p', null);
  const paintHint = () => {
    const n = spanOf();
    hintEl.className = isBad() ? 'notice err' : 'hint';
    hintEl.textContent = isBad() ? 'Välj en period på 1 till 31 dagar.' : `${n} ${n === 1 ? 'dag' : 'dagar'}.`;
    const btn = navEl.querySelector('.btn.primary');
    if (btn && !btn.dataset.busy) btn.disabled = isBad();
    for (const c of chipsEl.querySelectorAll('button')) c.setAttribute('aria-pressed', String(c.dataset.f === b.from && c.dataset.t === b.to));
  };
  const dateInput = (key, label) => h('label', { class: 'field' }, h('span', null, label),
    h('input', { type: 'date', value: b[key], max: daysAgo(0), oninput: (e) => { b[key] = e.target.value; paintHint(); }, onchange: (e) => { b[key] = e.target.value; paintHint(); } }));
  const bad = isBad();
  const fromIn = dateInput('from', 'Från'); const toIn = dateInput('to', 'Till');
  const chipsEl = h('div', { class: 'chips' }, BRIEF_PERIODS.map(([label, fn]) => {
    const [f, t] = fn();
    return h('button', { type: 'button', class: 'chip big', 'data-f': f, 'data-t': t, 'aria-pressed': String(b.from === f && b.to === t),
      onclick: () => { b.from = f; b.to = t; fromIn.querySelector('input').value = f; toIn.querySelector('input').value = t; paintHint(); } }, label);
  }));
  const navEl = briefNav(b, draw, { back: false, disabled: bad, nextLabel: 'Nästa: fokus', next: nextStep() });
  const past = h('div', { class: 'brief-past' });
  if (!isGuest()) listBriefs().then((rows) => {
    if (!rows.length) return;
    past.replaceChildren(h('h2', { class: 'title-m' }, 'Tidigare orienteringar'),
      h('div', { class: 'card list' }, rows.map((r) => briefRow(r))));
  }).catch(() => {});
  return frag(
    h('section', { class: 'card card-pad brief-card' },
      h('h2', { class: 'title-m' }, '1. Vad, period och mottagare'),
      h('div', { class: 'field' }, h('span', null, 'Vad vill du skapa?'),
        h('div', { class: 'seg seg-format' }, [['pdf', 'Rapport', 'PDF, högst 3 sidor'], ['pptx', 'Presentation', '6–9 bilder, PowerPoint']].map(([id, label, sub]) =>
          h('button', { type: 'button', 'aria-pressed': String((b.format || 'pdf') === id), onclick: () => { b.format = id; draw(); } },
            h('b', null, label), h('small', null, sub))))),
      chipsEl,
      h('div', { class: 'brief-dates' }, fromIn, toIn),
      hintEl,
      h('div', { class: 'field' }, h('span', null, 'Till vem'),
        h('div', { class: 'seg' }, AUDIENCES.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(b.audience === id), onclick: () => { b.audience = id; draw(); } }, label)))),
      h('p', { class: 'hint' }, b.audience === 'ledning' ? 'Kortare, slutsatser först, bara det som påverkar beslut.' : b.audience === 'grupp' ? 'Något mer detalj om händelser och indikatorer.' : 'Fullständig men kort.')),
    b.error ? h('p', { class: 'notice err' }, b.error) : null,
    navEl,
    past);
  function nextStep() {
    return async (e) => {
        const btn = e.currentTarget;
        if (isBad() || btn.dataset.busy) return;
        const key = `${b.from}:${b.to}`;
        if (b.sourceKey !== key) {
          btn.dataset.busy = '1';
          btn.disabled = true;
          btn.textContent = 'Hämtar underlaget…';
          try {
            b.source = await briefSource(b.from, b.to);
            b.sourceKey = key;
            b.secIdx = 0;
            b.picked = {};
          } catch (err) {
            b.error = err instanceof HttpError && err.status === 400 ? 'Perioden gick inte att läsa. Välj 1 till 31 dagar.' : 'Underlaget kunde inte hämtas. Försök igen om en stund.';
            draw();
            return;
          }
        }
        b.step = 1; b.error = ''; draw(); window.scrollTo(0, 0);
    };
  }
}

function briefFocus(b, draw) {
  const toggle = (id) => () => {
    const i = b.focus.indexOf(id);
    if (i >= 0) b.focus.splice(i, 1); else if (b.focus.length < 3) b.focus.push(id);
    draw();
  };
  return frag(
    h('section', { class: 'card card-pad brief-card' },
      h('h2', { class: 'title-m' }, '2. Fokus och fråga'),
      h('p', { class: 'hint' }, 'Välj upp till tre områden. Det som rör dem hamnar först i varje avsnitt och får mest plats i PDF:en.'),
      h('div', { class: 'chips' }, FOCUS_AREAS.map((a) => h('button', {
        type: 'button', class: 'chip big', 'aria-pressed': String(b.focus.includes(a.id)),
        disabled: !b.focus.includes(a.id) && b.focus.length >= 3, onclick: toggle(a.id),
      }, a.label))),
      h('label', { class: 'field' }, h('span', null, 'Frågan orienteringen ska svara på (valfritt)'),
        h('textarea', { rows: '2', maxlength: '400', placeholder: 'Till exempel: Hur påverkar läget i Östersjön Sveriges säkerhet?', oninput: (e) => { b.question = e.target.value; } }, b.question)),
      h('label', { class: 'field' }, h('span', null, 'Egen rubrik (valfritt, annars skriver modellen en)'),
        h('input', { type: 'text', maxlength: '140', value: b.title, oninput: (e) => { b.title = e.target.value; } }))),
    briefNav(b, draw, { nextLabel: 'Nästa: underlaget', next: () => { preselect(b); b.secIdx = 0; b.step = 2; draw(); window.scrollTo(0, 0); } }));
}

function briefSectionsStep(b, draw) {
  const secs = BRIEF_SECTIONS;
  const s = secs[b.secIdx];
  const st = b.sec[s.key];
  const list = briefItems(b, s.key);
  const picked = b.picked[s.key] || (b.picked[s.key] = new Set());
  const chosenTotal = secs.reduce((n, x) => n + (b.sec[x.key].mode !== 'ut' ? (b.picked[x.key] || new Set()).size : 0), 0);
  const setMode = (m) => () => { st.mode = m; if (m !== 'ut' && !picked.size) for (const x of list.slice(0, Math.min(3, list.length))) picked.add(x.it.id); draw(); };
  const togglePick = (id) => () => { if (picked.has(id)) picked.delete(id); else picked.add(id); draw(); };
  const move = (d) => () => {
    const n = b.secIdx + d;
    if (n < 0) { b.step = 1; } else if (n >= secs.length) { b.step = 3; } else b.secIdx = n;
    draw(); window.scrollTo(0, 0);
  };
  const off = st.mode === 'ut';
  const extra = s.key === 'incidents' && b.source.incidents_before != null ? ` · ${b.source.incidents_before} perioden innan` : '';
  return frag(
    h('div', { class: 'brief-progress' },
      h('span', null, `Avsnitt ${b.secIdx + 1} av ${secs.length}`),
      h('span', null, h('b', null, String(chosenTotal)), ' poster valda')),
    // Version 3.61: the dots fill as you go and take you to a section.
    h('div', { class: 'brief-dots' }, secs.map((x, i) => h('button', {
      type: 'button', 'aria-label': `Avsnitt ${i + 1}: ${x.label}`, 'aria-current': i === b.secIdx ? 'step' : null, title: x.label,
      class: `${i < b.secIdx ? 'done' : ''} ${i === b.secIdx ? 'on' : ''} ${b.sec[x.key].mode === 'ut' ? 'off' : b.sec[x.key].mode === 'fokus' ? 'fok' : ''}`,
      onclick: () => { b.secIdx = i; draw(); window.scrollTo(0, 0); },
    }))),
    h('section', { class: 'card card-pad brief-card' },
      h('div', { class: 'kicker' }, `Sida ${s.page} i PDF:en`),
      h('h2', { class: 'title-m' }, s.label),
      h('p', { class: 'hint' }, `${s.hint} ${list.length} ${list.length === 1 ? 'post' : 'poster'} under perioden${extra}.`),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Hela avsnittet' },
        [['med', 'Med'], ['fokus', 'Fokus'], ['ut', 'Utelämna']].map(([m, label]) => h('button', {
          type: 'button', 'aria-pressed': String(st.mode === m), class: m === 'fokus' ? 'seg-fokus' : null, onclick: setMode(m), disabled: !list.length && m !== 'ut',
        }, label))),
      h('p', { class: 'hint' }, off ? 'Avsnittet tas inte med.' : st.mode === 'fokus' ? 'Fokus: avsnittet kommer först på sin sida, med text till varje post.' : 'Med: posterna tas med som rubriker med källa.'),
      !off ? h('div', { class: 'chips' },
        s.image ? h('button', { type: 'button', class: 'chip big', 'aria-pressed': String(st.image), onclick: () => { st.image = !st.image; draw(); } }, `Bild: ${s.image.toLowerCase()}`) : null,
        list.some((x) => (x.it.refs || []).length > 1) ? h('button', { type: 'button', class: 'chip big', 'aria-pressed': String(st.articles), onclick: () => { st.articles = !st.articles; draw(); } },
          st.articles ? 'Artiklar: alla originallänkar' : 'Artiklar: en länk per post') : null) : null,
      !off && list.some((x) => (x.it.refs || []).length) ? h('p', { class: 'hint' }, 'Originalartiklarna kommer alltid med som numrerade källor med länk; minst en per post.') : null),
    !off && list.length ? h('section', { class: 'card brief-items' },
      h('div', { class: 'brief-items-head' },
        h('span', null, `${picked.size} av ${list.length} valda`),
        s.key !== 'index' && s.key !== 'strikes' && s.key !== 'courses' ? h('button', { class: 'linkbtn inline', type: 'button', onclick: () => { b.byDay = !b.byDay; draw(); } },
          b.byDay ? 'Viktigast först' : 'Per dag') : null,
        h('span', { class: 'btn-row' },
          h('button', { class: 'linkbtn', type: 'button', onclick: () => { for (const x of list) picked.add(x.it.id); draw(); } }, 'Alla'),
          h('button', { class: 'linkbtn', type: 'button', onclick: () => { picked.clear(); draw(); } }, 'Inga'))),
      list.slice(0, 80).map(({ it, f }, i, arr) => {
        const on = picked.has(it.id);
        const dayHead = b.byDay && s.key !== 'index' && s.key !== 'strikes' && (i === 0 || arr[i - 1].it.date !== it.date)
          ? h('div', { class: 'brief-day' }, dateShort(it.date)) : null;
        const nref = (it.refs || []).filter((r) => r.url).length;
        return [dayHead, h('button', { type: 'button', class: 'brief-item', role: 'checkbox', 'aria-checked': String(on), onclick: togglePick(it.id) },
          h('span', { class: `chk${on ? ' on' : ''}`, 'aria-hidden': 'true' }, on ? '✓' : ''),
          h('span', { class: 'row-main' },
            h('span', { class: 'row-title' }, it.title),
            h('span', { class: 'row-sub' }, [dateShort(it.date), (s.key === 'cyber' || s.key === 'statements') && (it.tags || [])[0] ? it.tags[0] : null, s.key === 'events' && it.facts ? it.facts : null, (it.tags || []).includes('Även rapporterat') ? 'även rapporterat' : null,
              (it.quotes || []).length ? `${it.quotes.length} ${it.quotes.length === 1 ? 'citat' : 'citat'}` : null, f >= 2 ? 'fokus' : null, nref ? `${nref} ${nref === 1 ? 'källa' : 'källor'}` : (s.key === 'updates' && (it.refs || []).length ? 'redaktioner utan länk' : null)].filter(Boolean).join(' · '))))];
      })) : null,
    !list.length ? h('p', { class: 'hint' }, 'Inget i det här avsnittet under perioden.') : null,
    h('div', { class: 'brief-nav' },
      h('button', { class: 'btn', type: 'button', onclick: move(-1) }, 'Tillbaka'),
      h('button', { class: 'btn primary', type: 'button', onclick: move(1) },
        h('span', { class: 'lbl' }, b.secIdx + 1 < secs.length ? 'Nästa' : 'Nästa: granska'),
        b.secIdx + 1 < secs.length ? h('span', { class: 'sub' }, secs[b.secIdx + 1].label) : null)));
}

function briefSpec(b) {
  const sections = {};
  for (const s of BRIEF_SECTIONS) {
    const st = b.sec[s.key];
    if (st.mode === 'ut') continue;
    const picked = b.picked[s.key] || new Set();
    const items = briefItems(b, s.key).filter((x) => picked.has(x.it.id)).slice(0, 40).map(({ it, f }) => ({ ...it, focus: f >= 2 }));
    if (items.length) sections[s.key] = { mode: st.mode, image: !!(s.image && st.image), articles: st.articles, items };
  }
  const focus = b.focus.map((id) => (FOCUS_AREAS.find((a) => a.id === id) || {}).label).filter(Boolean);
  return {
    from: b.from, to: b.to, audience: b.audience, title: b.title.trim(), question: b.question.trim(), focus, mail: b.deliver !== 'download', sections,
    format: b.format === 'pptx' ? 'pptx' : 'pdf',
    courses_changed: (b.source && b.source.courses_changed) || '', incidents_before: b.source ? b.source.incidents_before : null,
  };
}

function briefReview(b, draw) {
  const spec = briefSpec(b);
  const secs = BRIEF_SECTIONS.filter((s) => spec.sections[s.key]);
  const count = (k) => spec.sections[k].items.length;
  const refs = new Set();
  for (const s of Object.values(spec.sections)) for (const it of s.items) for (const r of (it.refs || []).slice(0, s.articles ? 3 : 1)) refs.add(r.url || r.outlet);
  const p2 = secs.filter((s) => s.page === 2).sort((x, y) => (b.sec[x.key].mode === 'fokus' ? 0 : 1) - (b.sec[y.key].mode === 'fokus' ? 0 : 1));
  const p2items = p2.reduce((n, s) => n + count(s.key), 0);
  const tight = p2items > 22;
  const page = (n, title, rows) => h('div', { class: 'brief-page' },
    h('div', { class: 'kicker' }, typeof n === 'number' ? `Sida ${n}` : n), h('h3', null, title), h('ul', null, rows.filter(Boolean).map((r) => h('li', null, r))));
  const none = !secs.length;
  return frag(
    h('section', { class: 'card card-pad brief-card' },
      h('h2', { class: 'title-m' }, '4. Granska'),
      h('p', { class: 'hint' }, `${dateShort(b.from)} – ${dateShort(b.to)} · ${AUDIENCES.find((a) => a[0] === b.audience)[1]}${spec.focus.length ? ` · Fokus: ${spec.focus.join(', ')}` : ''}`),
      b.format === 'pptx' ? h('div', { class: 'brief-pages' }, page('Presentation', 'Bilderna, var och en när dess underlag är valt', [
        'Titel och slutsats',
        spec.sections.index ? 'Hotindex under perioden, diagram' : null,
        'Tre huvudbedömningar med sannolikhetsord',
        ['events', 'incidents', 'forces', 'strikes'].some((k) => spec.sections[k]) ? 'Karta över var det hände' : null,
        spec.sections.events || spec.sections.incidents ? 'Händelser i fokus' : null,
        spec.sections.strikes ? 'Anfall mot Ukraina, natt för natt' : null,
        spec.sections.cyber ? 'Cyberbedömning med nivå enligt cyberskalan' : null,
        spec.sections.statements ? 'Uttalanden med citat och källa' : null,
        spec.sections.narratives ? 'Ryska narrativ med citat (påståenden, inte källor)' : null,
        'Vad vi vet, inte vet och bevakar',
        `Källor: omkring ${refs.size} originalartiklar med länk`])) : h('div', { class: 'brief-pages' },
        page(1, 'Läget i korthet', [
          'Slutsatsen först, i två eller tre meningar',
          spec.sections.index ? `Hotindex med ${spec.sections.index.image ? 'diagram' : 'siffror'} för perioden` : null,
          'Tre huvudbedömningar med sannolikhetsord och källor',
          'Vad vi vet och vad vi inte vet',
          'Kommande vecka']),
        page(2, 'Utvecklingen', p2.length ? p2.map((s) => `${s.label}${b.sec[s.key].mode === 'fokus' ? ' (fokus)' : ''}: ${count(s.key)} ${count(s.key) === 1 ? 'post' : 'poster'}${spec.sections[s.key].image ? ', med bild' : ''}`) : ['Inga avsnitt valda']),
        page(3, 'Framåt och källor', [
          spec.sections.courses ? `Handlingsalternativ: ${count('courses')}` : null,
          'Indikatorer att bevaka',
          `Källor: omkring ${refs.size} originalartiklar med länk, numrerade [1], [2] …`,
          'Metod och märkning: öppna källor, AI-sammanställd'])),
      tight && b.format !== 'pptx' ? h('p', { class: 'notice' }, `Du har valt ${p2items} poster till sida 2. Får inte allt plats kortas texterna först och sedan antalet poster, fokus behålls längst. Resten nämns som "fler i appen".`) : null,
      briefDelivery(b, draw),
      h('label', { class: 'brief-check' },
        h('input', { type: 'checkbox', checked: b.share !== false, onchange: (e) => { b.share = e.target.checked; } }),
        h('span', null, 'Lägg den i det gemensamma rapportarkivet, så att andra kan läsa den. Utan ditt namn och din adress.'))),
    none ? h('p', { class: 'notice err' }, 'Inget är valt. Gå tillbaka och välj minst ett avsnitt.') : null,
    b.error ? h('p', { class: 'notice err' }, b.error) : null,
    h('div', { class: 'brief-nav' },
      h('button', { class: 'btn', type: 'button', onclick: () => { b.step = 2; b.secIdx = BRIEF_SECTIONS.length - 1; draw(); } }, 'Tillbaka'),
      h('button', {
        class: 'btn primary', type: 'button', disabled: none, onclick: async (e) => {
          const btn = e.currentTarget;
          const wantsMail = b.deliver !== 'download';
          b.mailTo = (b.mailTo || '').trim();
          if (wantsMail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(b.mailTo)) {
            b.error = 'Skriv e-postadressen filen ska till, eller välj Ladda ner.';
            draw(); return;
          }
          btn.disabled = true;
          btn.textContent = 'Skickar…';
          try {
            const r = await createBrief({ ...briefSpec(b), mail_to: wantsMail ? b.mailTo : undefined, share: b.share !== false });
            saveBriefTemplate(b);
            b.created = { id: r.id, status: r.status || 'queued' };
            b.step = 4; b.error = '';
          } catch (err) {
            b.error = err instanceof HttpError && (err.status === 429 || err.status === 400 || err.status === 413) ? err.message
              : 'Orienteringen kunde inte startas. Försök igen om en stund.';
          }
          draw(); window.scrollTo(0, 0);
        },
      }, b.format === 'pptx' ? 'Skapa presentation' : 'Skapa PDF')));
}

// Version 3.61: download, mail or both. A guest types the address; it can be
// remembered on this device, and an account keeps it for good (only the address).
function briefDelivery(b, draw) {
  const wantsMail = b.deliver !== 'download';
  const own = !isGuest() && store.me && store.me.email;
  return h('div', { class: 'brief-deliver' },
    h('div', { class: 'field' }, h('span', null, b.format === 'pptx' ? 'Hur vill du få presentationen?' : 'Hur vill du få PDF:en?'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Leverans' }, BRIEF_DELIVER.map(([id, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(b.deliver === id), onclick: () => { b.deliver = id; b.error = ''; draw(); } }, label)))),
    wantsMail ? h('label', { class: 'field' }, h('span', null, 'Maila till'),
      h('input', { type: 'email', inputmode: 'email', autocomplete: 'email', placeholder: 'namn@exempel.se', value: b.mailTo || '',
        oninput: (e) => { b.mailTo = e.target.value; if (b.error) { b.error = ''; const n = e.target.closest('.brief').querySelector('.notice.err'); if (n) n.remove(); } } })) : null,
    wantsMail && !own ? h('label', { class: 'brief-check' },
      h('input', { type: 'checkbox', checked: b.remember, onchange: (e) => { b.remember = e.target.checked; } }),
      h('span', null, 'Kom ihåg adressen på den här enheten')) : null,
    wantsMail && !own ? h('p', { class: 'hint' }, 'Adressen används bara för att skicka filen och raderas när mailet har gått. ',
      'Vill du slippa skriva den? ', h('a', { href: '/login' }, 'Registrera dig'),
      ': logga in med adressen och be om ett konto. Då sparas bara din e-postadress, inget annat.') : null,
    wantsMail && own ? h('p', { class: 'hint' }, 'Ditt kontos adress är ifylld. Du kan skriva en annan.') : null);
}

// ---------------------------------------------------------------- the report archive (Version 3.63)
const ARCHIVE_SORT = [['new', 'Senast skapade'], ['period', 'Senaste perioden'], ['popular', 'Mest lästa']];
const ARCHIVE_FORMAT = [['', 'Alla'], ['pdf', 'Rapporter'], ['pptx', 'Presentationer']];
async function viewBriefArchive(q) {
  const st = { q: (q && q.get && q.get('q')) || '', sort: 'new', format: '' };
  const list = h('div', { class: 'card list' });
  const count = h('p', { class: 'hint', role: 'status' });
  let seq = 0;
  const load = async () => {
    const mine = ++seq;
    let rows = [];
    try { rows = await briefArchive(st); } catch { count.textContent = 'Arkivet kunde inte hämtas. Försök igen om en stund.'; return; }
    if (mine !== seq) return;
    count.textContent = rows.length ? `${rows.length} ${rows.length === 1 ? 'rapport' : 'rapporter'}${st.q ? ` som matchar "${st.q}"` : ''}` : '';
    list.replaceChildren(...(rows.length ? rows.map(archiveRow) : [h('div', { class: 'row' }, h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, st.q ? 'Inget matchar sökningen.' : 'Arkivet är tomt än.'),
      h('span', { class: 'row-sub' }, 'Rapporter som skapas och delas hamnar här.')))]));
  };
  let timer = null;
  const input = h('input', { type: 'search', class: 'feat-search', placeholder: 'Sök på rubrik, fokus, fråga eller datum …', 'aria-label': 'Sök i rapportarkivet',
    value: st.q, oninput: (e) => { st.q = e.target.value; clearTimeout(timer); timer = setTimeout(load, 250); } });
  const seg = (opts, key) => h('div', { class: 'seg', role: 'group' }, opts.map(([id, label]) => h('button', {
    type: 'button', 'aria-pressed': String(st[key] === id),
    onclick: (e) => { st[key] = id; for (const btn of e.currentTarget.parentNode.children) btn.setAttribute('aria-pressed', String(btn === e.currentTarget)); load(); },
  }, label)));
  load();
  return frag(backLink('#/', 'Idag'),
    h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'kicker amber' }, 'Egna rapporter och presentationer'), h('h1', { class: 'title-l' }, 'Rapportarkiv'))),
    h('p', { class: 'hint' }, 'Alla rapporter och presentationer som skapats i appen och delats. Utan namn och adresser.'),
    h('a', { class: 'btn primary', href: '#/veckorapport' }, 'Skapa egen rapport'),
    input, seg(ARCHIVE_FORMAT, 'format'), seg(ARCHIVE_SORT, 'sort'), count, list);
}

function archiveRow(r) {
  const deck = r.format === 'pptx';
  const sub = [`${dateShort(r.period_from)} – ${dateShort(r.period_to)}`, deck ? `presentation${r.pages ? `, ${r.pages} bilder` : ''}` : `rapport${r.pages ? `, ${r.pages} sidor` : ''}`,
    (r.focus || []).length ? `fokus ${r.focus.join(', ')}` : null, `skapad ${dateShort(r.created_at.slice(0, 10))}`, r.downloads ? `${r.downloads} ${r.downloads === 1 ? 'läsning' : 'läsningar'}` : null].filter(Boolean).join(' · ');
  return h('a', deck ? { class: 'row', href: briefPdfUrl(r.id), download: `Hotmonitor-presentation-${r.period_from}-${r.period_to}.pptx` }
    : { class: 'row', href: briefPdfUrl(r.id), target: '_blank', rel: 'noopener' },
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, r.title || 'Underrättelserapport'),
      r.question ? h('span', { class: 'body-sm muted' }, `Fråga: ${r.question}`) : null,
      h('span', { class: 'row-sub' }, sub)),
    h('span', { class: 'nbadge' }, deck ? 'PPTX' : 'PDF'));
}

function briefPdfUrl(id) { return `/api/brief/${encodeURIComponent(id)}/pdf`; }

function briefRow(r) {
  const label = r.title || 'Veckoorientering';
  const sub = `${dateShort(r.period_from)} – ${dateShort(r.period_to)} · ${r.status === 'done' ? `${r.pages || 3} sidor${r.mailed_at ? ' · mailad' : ''}` : r.status === 'failed' ? 'misslyckades' : 'skrivs…'}`;
  const main = h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, label), h('span', { class: 'row-sub' }, sub));
  return r.status === 'done'
    ? h('a', { class: 'row', href: briefPdfUrl(r.id), target: '_blank', rel: 'noopener' }, main, h('span', { class: 'nbadge' }, r.format === 'pptx' ? 'PPTX' : 'PDF'))
    : h('div', { class: 'row' }, main);
}

function briefResult(b, draw) {
  const c = b.created || {};
  const box = h('section', { class: 'card card-pad brief-card' });
  const paint = () => {
    const done = c.status === 'done';
    const failed = c.status === 'failed';
    box.replaceChildren(...[
      h('h2', { class: 'title-m' }, done ? '5. Klar' : failed ? 'Det gick inte' : '5. Sammanställer'),
      done ? h('p', null, h('b', null, c.title || 'Veckoorientering'), b.format === 'pptx' ? ` · ${c.pages || ''} bilder` : ` · ${c.pages || 3} sidor`) : null,
      !done && !failed ? h('p', { class: 'hint brief-wait' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }),
        'Modellen skriver slutsatsen och PDF:en sätts ihop. Det tar oftast två till fyra minuter. Du kan lämna sidan; orienteringen sparas under Tidigare orienteringar.') : null,
      failed ? h('p', { class: 'notice err' }, c.error || 'Sammanställningen misslyckades.') : null,
      done && c.error ? h('p', { class: 'notice err' }, c.error) : null,
      done && c.mailed_at ? h('p', { class: 'notice' }, `Mailad till ${b.mailTo}.`) : null,
      done && b.deliver === 'mail' && !c.mailed_at && !c.error ? h('p', { class: 'hint' }, 'Mailet skickas …') : null,
      done ? h('div', { class: 'btn-row' },
        b.format === 'pptx'
          ? h('a', { class: 'btn primary', href: briefPdfUrl(c.id), download: `Hotmonitor-presentation-${b.from}-${b.to}.pptx` }, 'Ladda ner presentationen')
          : h('a', { class: 'btn primary', href: briefPdfUrl(c.id), target: '_blank', rel: 'noopener' }, 'Öppna PDF'),
        b.format === 'pptx' ? null : h('a', { class: 'btn', href: briefPdfUrl(c.id), download: `Hotmonitor-veckoorientering-${b.from}-${b.to}.pdf` }, 'Ladda ner')) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => { b.step = 3; draw(); } }, 'Ändra valen'),
        h('button', { class: 'btn', type: 'button', onclick: () => { briefState = newBrief(); briefState.from = b.from; briefState.to = b.to; draw(); } }, 'Ny orientering')),
      done && b.share !== false ? h('p', { class: 'hint' }, 'Den ligger nu i ', h('a', { href: '#/rapportarkiv' }, 'rapportarkivet'), ' för alla att läsa.') : null,
    ].filter(Boolean));
  };
  paint();
  const poll = async () => {
    if (!box.isConnected || !b.created || b.created.id !== c.id) return;
    try {
      Object.assign(c, await getBrief(c.id));
    } catch { /* try again */ }
    paint();
    // The mail goes after the PDF is stored: keep asking a little longer.
    const mailPending = c.status === 'done' && b.deliver !== 'download' && !c.mailed_at && !c.error && (c.mailPolls = (c.mailPolls || 0) + 1) < 10;
    if (c.status === 'queued' || c.status === 'running' || mailPending) setTimeout(poll, 6000);
  };
  if (c.status !== 'failed' && !(c.status === 'done' && (c.mailed_at || c.error || b.deliver === 'download'))) setTimeout(poll, 4000);
  return box;
}

// ---------------------------------------------------------------- authorities (Version 3.10)
// What Swedish authorities say: a row on Idag and a page of its own. Read
// by nothing else; marked as an AI summary, and "via" when the word comes
// from media rather than the authority itself.
function authoritiesRow(brief) {
  if (!brief || !Array.isArray(brief.items)) return null;
  const fresh = [...brief.items, ...((brief.nato && brief.nato.items) || [])].filter((i) => i.fresh).length;
  return h('a', { class: 'menurow', href: '#/myndigheter' },
    h('span', { class: 'se-flag', 'aria-hidden': 'true' }),
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, 'Sverige och Nato'),
      h('span', { class: 'row-sub' }, 'Vad myndigheterna och alliansen säger · senaste dygnet')),
    fresh ? h('span', { class: 'nbadge' }, `${fresh} ${fresh === 1 ? 'ny' : 'nya'}`) : null,
    chevRight());
}

function authorityRow(it) {
  return h('div', { class: 'row auth-row' },
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title' }, it.agency),
      h('span', { class: 'body-sm' }, it.text_sv),
      h('span', { class: 'row-sub' }, `${it.via ? `Via ${it.via}` : 'Egen kanal'} · ${dateShort(it.date)}`),
      it.url ? h('span', null, externalButton(it.url, { outlet: it.via || it.agency }, 'Källan')) : null),
    it.fresh ? h('span', { class: 'nbadge' }, '24 h') : null);
}

// Two tabs: the Swedish authorities, and NATO (?s=nato), from the same brief.
async function viewAuthorities(q) {
  const brief = await loadAuthorities();
  const back = backLink('#/', 'Idag');
  if (!brief) return frag(back, emptyState('Ingen sammanställning ännu. Den görs kl. 07 och 16.'));
  const isNato = q.get('s') === 'nato';
  const part = isNato ? (brief.nato || { overall_sv: null, items: [] }) : brief;
  const fresh = part.items.filter((i) => i.fresh);
  const older = part.items.filter((i) => !i.fresh);
  return frag(back,
    h('header', { class: 'page-head' }, h('div', null,
      h('div', { class: 'kicker' }, `Sammanställt ${tsFmt(new Date(brief.generated_at))} `, aiTag()),
      h('h1', { class: 'title-l' }, 'Sverige och Nato'))),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Vems uppgifter' },
      h('button', { type: 'button', 'aria-pressed': String(!isNato), onclick: () => { location.hash = '#/myndigheter'; } }, 'Svenska myndigheter'),
      h('button', { type: 'button', 'aria-pressed': String(isNato), onclick: () => { location.hash = '#/myndigheter?s=nato'; } }, 'Nato')),
    part.overall_sv ? h('section', { class: 'card card-pad' },
      h('div', { class: 'kicker amber' }, isNato ? 'Natos linje' : 'Läget överlag'),
      h('p', { class: 'body-sm' }, part.overall_sv)) : null,
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Senaste dygnet'),
      fresh.length ? h('div', { class: 'card list' }, fresh.map(authorityRow))
        : h('p', { class: 'small muted' }, isNato ? 'Inget nytt från Nato det senaste dygnet.' : 'Inget nytt från myndigheterna det senaste dygnet.')),
    older.length ? h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Senaste veckan'),
      h('div', { class: 'card list' }, older.map(authorityRow))) : null,
    !isNato && brief.quiet && brief.quiet.length ? h('p', { class: 'small muted' }, h('b', null, 'Inget nytt hittat: '), brief.quiet.join(', ')) : null,
    h('p', { class: 'notice' }, isNato
      ? 'AI-sammanfattning, översatt till svenska, av Natos egna kanaler och internationell rapportering. '
      : 'AI-sammanfattning av myndigheternas egna kanaler och svensk nyhetsrapportering. ',
    '"Via" betyder att uppgiften kommer från medier. Påverkar inte index eller rapportens bedömningar. Uppdateras kl. 07 och 16.'));
}

// ---------------------------------------------------------------- trends (Version 3.9)
// What spreads, apart from the analysis: open sources, and - only when the
// reader chooses to see it - the Russian side, marked on every item.
const SHOW_RU_KEY = 'hm.showRussianSide';
const TREND_SOURCE = {
  wikipedia: 'Wikipedia', google_trends: 'Google-sökningar', reddit: 'Reddit',
  mastodon: 'Mastodon', bluesky: 'Bluesky', telegram: 'Telegram',
};
const openTrends = new Set();
function showRussian() { try { return localStorage.getItem(SHOW_RU_KEY) === '1'; } catch { return false; } }
function setShowRussian(on) {
  try { if (on) localStorage.setItem(SHOW_RU_KEY, '1'); else localStorage.removeItem(SHOW_RU_KEY); } catch { /* private mode */ }
}

function russianGate() {
  return h('section', { class: 'card card-pad ru-gate' },
    h('div', { class: 'ru-label' }, 'Rysk sida · utesluten källa'),
    h('h2', { class: 'title-m' }, 'Vill du se den ryska sidan?'),
    h('p', { class: 'body-sm' }, 'Inlägg från rysk statsmedia, ryska försvarsministeriet och prokremlska krigsbloggare på Telegram. ',
      'Det är propaganda och påståenden, och i metoden en utesluten källa. Det visas för att du ska se vilka berättelser som drivs – aldrig som belägg för att något har hänt.'),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => { setShowRussian(true); rerender(); } }, 'Visa rysk sida'),
      h('a', { class: 'btn', href: '#/narrativ' }, 'Tillbaka till öppna källor')));
}

function trendRow(t, ru, threadEvents) {
  const open = openTrends.has(t.id);
  const toggle = () => { if (open) openTrends.delete(t.id); else openTrends.add(t.id); rerender(); };
  // A Russian post the translation has not reached yet (Gemini overloaded):
  // no Russian headline in the list; the original only when opened.
  const untranslated = ru && !t.title_sv && !t.summary_sv;
  const title = untranslated ? 'Översättning kommer' : (t.title_sv || t.title);
  const threadEvent = t.thread_id ? threadEvents.find(({ e }) => e.thread_id === t.thread_id) : null;
  return h('div', { class: `upd-wrap${ru ? ' trend-ru' : ''}` },
    h('button', { class: 'row rowbtn', type: 'button', 'aria-expanded': String(open), onclick: toggle },
      h('span', { class: 'row-main' },
        h('span', { class: 'row-sub' }, ru ? h('span', { class: 'ru-label' }, 'Rysk sida') : null, ru ? ' ' : null,
          `${TREND_SOURCE[t.source] || t.source}${t.place ? ` · ${t.place}` : ''}`),
        h('span', { class: `row-title${untranslated ? ' muted' : ''}` }, title),
        t.metric_sv ? h('span', { class: 'row-sub' }, t.metric_sv) : null),
      t.spike && t.spike >= 2 ? h('span', { class: 'nbadge' }, `${String(t.spike).replace('.', ',')}×`) : null,
      chevDown()),
    open ? h('div', { class: 'expand' },
      t.summary_sv ? h('p', { class: 'body-sm' }, t.summary_sv) : null,
      // The original: open when there is no Swedish, folded away when there is.
      !t.title && !t.detail ? null
      : t.title_sv || t.summary_sv
        ? h('details', { class: 'small muted' }, h('summary', null, ru ? 'Originalet på ryska' : 'Originalet'),
          h('p', { lang: ru ? 'ru' : null }, t.title), t.detail ? h('p', { lang: ru ? 'ru' : null }, t.detail) : null)
        : t.detail ? frag(untranslated ? h('p', { class: 'small muted' }, 'Originalet på ryska. Den svenska översättningen kommer vid nästa körning.') : null,
          h('p', { class: 'body-sm', lang: ru ? 'ru' : null }, t.detail)) : null,
      ru ? h('p', { class: 'small muted' }, 'Ett påstående från den ryska sidan, inte bekräftat.') : null,
      h('p', { class: 'small muted' }, `Sågs först ${tsFmt(t.first_seen)}${t.last_seen !== t.first_seen ? `, senast ${tsFmt(t.last_seen)}` : ''}`),
      h('div', { class: 'btn-row' },
        t.url ? externalButton(t.url, { outlet: t.place }, ru ? 'Öppna på Telegram' : 'Öppna källan') : null,
        threadEvent ? h('a', { class: 'btn', href: eventHref(threadEvent.r.date, threadEvent.e.id) }, 'Bevakad tråd') : null)) : null);
}

async function viewTrends(q) {
  if (q.get('s') === 'kanaler') return viewChannels();
  const ru = q.get('s') === 'ru';
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Vilken sida' },
    h('button', { type: 'button', 'aria-pressed': String(!ru), onclick: () => { location.hash = '#/narrativ'; } }, 'Öppna källor'),
    h('button', { type: 'button', 'aria-pressed': String(ru), class: 'seg-ru', onclick: () => { location.hash = '#/narrativ?s=ru'; } }, 'Rysk sida'),
    h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { location.hash = '#/narrativ?s=kanaler'; } }, 'Kanaler'));
  const head = frag(
    h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'kicker' }, aiTag()), h('h1', { class: 'title-l' }, 'Narrativ'))),
    h('p', { class: 'hint' }, 'Det som sprids just nu. Inte bedömt och inte bekräftat – påverkar inte rapporten, trådarna eller index.'),
    seg);
  if (ru && !showRussian()) return frag(head, russianGate());

  const [data, index] = await Promise.all([loadTrends(ru ? 'ru' : 'open'), loadIndex()]);
  const latest = index.length ? await loadReport(index[0].date) : null;
  const threadEvents = latest ? latest.events.map((e) => ({ r: latest, e })) : [];
  const items = data.items || [];
  const summary = (data.summaries || [])[0];
  const dayAgo = new Date(Date.now() - 86400000).toISOString();
  const fresh = items.filter((t) => t.last_seen >= dayAgo);
  const older = items.filter((t) => t.last_seen < dayAgo);
  const status = data.sources ? Object.entries(data.sources)
    .filter(([name]) => (name === 'telegram') === ru)
    .map(([name, s]) => `${TREND_SOURCE[name] || name}${s.error ? ' (svarade inte)' : ''}`) : [];

  return frag(head,
    ru ? h('div', { class: 'notice err ru-banner', role: 'note' },
      h('b', null, 'Rysk sida · utesluten källa. '),
      'Propaganda och påståenden från rysk statsmedia och prokremlska kanaler – inte belägg. ',
      h('button', { class: 'linkbtn', type: 'button', onclick: () => { setShowRussian(false); location.hash = '#/narrativ'; } }, 'Dölj den ryska sidan')) : null,
    summary && summary.text ? h('section', { class: `card card-pad${ru ? ' trend-ru' : ''}` },
      h('div', { class: 'kicker' }, `Dygnets sammanfattning · ${dateShort(summary.date)}`),
      h('p', { class: 'body-sm' }, summary.text)) : null,
    ru && data.brief ? ruBriefCard(data.brief) : null,
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Senaste dygnet'),
      fresh.length ? h('div', { class: 'card list' }, fresh.map((t) => trendRow(t, ru, threadEvents)))
        : emptyState(ru ? 'Inga inlägg om Nato, Europa eller grannländerna det senaste dygnet.' : 'Inget på ämnet sticker ut det senaste dygnet.')),
    older.length ? h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Tidigare'),
      h('div', { class: 'card list' }, older.map((t) => trendRow(t, ru, threadEvents)))) : null,
    status.length ? h('p', { class: 'small muted' }, `Källor: ${status.join(', ')}`) : null);
}

// Version 3.60: the longer summary of the Russian side, folded out on demand:
// the narratives, what they aim at, and quoted posts (Swedish first, the
// original below, with the channel and a link). Claims, never evidence.
function ruBriefCard(b) {
  const quote = (x) => h('figure', { class: 'ru-quote' },
    x.quote_sv ? h('blockquote', null, `”${x.quote_sv}”`) : null,
    x.quote ? h('blockquote', { class: 'orig', lang: 'ru' }, `«${x.quote}»`) : null,
    h('figcaption', null,
      h('span', null, [x.where, x.published ? dateShort(x.published.slice(0, 10)) : null, x.metric_sv].filter(Boolean).join(' · ')),
      x.url ? externalButton(x.url, { outlet: x.where }, 'Inlägget') : null));
  return h('details', { class: 'card ru-brief trend-ru' },
    h('summary', null,
      h('span', { class: 'row-main' },
        h('span', { class: 'kicker' }, `Större sammanfattning · ${dateShort(b.date)}`),
        h('span', { class: 'row-title' }, `Ryska narrativ: ${(b.themes || []).length} teman med citerade exempel`)),
      chevDown()),
    h('div', { class: 'ru-brief-body' },
      h('p', { class: 'body-sm' }, b.summary_sv),
      (b.themes || []).map((t, i) => h('section', { class: 'ru-theme' },
        h('h3', null, `${i + 1}. ${t.title_sv}`),
        t.text_sv ? h('p', { class: 'body-sm' }, t.text_sv) : null,
        (t.examples || []).map(quote))),
      h('p', { class: 'small muted' }, 'AI-sammanfattning av ryska statsmediers och prokremlska kanalers inlägg. Citaten är kontrollerade mot inläggen; originalet visas bara när det stämmer ord för ord. Påståenden, inte belägg. Kan väljas in i veckoorienteringen.')));
}

// ---------------------------------------------------------------- channels (Version 3.30)
// The Telegram channels Hotmonitor logs (src/telegram_log.py), judged as
// channels: rhythm, forwarding, copied text, views, and their strike posts
// against the strikes known from the news and the Ukrainian Air Force.
const CHANNEL_KIND = { stat: 'Statlig', propaganda: 'Propagandamedia', milblogg: 'Militärbloggare', ua: 'Ukrainsk officiell',
  oberoende: 'Oberoende', region: 'Regional' };
const CHANNEL_SORT = [['bot_likeness', 'Botlikhet'], ['firsthand', 'Förstahand'], ['accuracy', 'Träffsäkerhet'], ['per_day', 'Inlägg/dygn']];
let channelSort = 'bot_likeness';
const indVal = (c, k) => (k === 'per_day' ? c.per_day : c.indicators && c.indicators[k] ? c.indicators[k].value : null);
const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)} %`);
const num = (x) => (x == null ? '–' : Number(x).toLocaleString('sv-SE'));

// Bot-likeness high is a warning (amber); first-hand and accuracy high are good (blue).
function scorePill(label, v, good = false) {
  const level = v == null ? 'none' : v >= 6.5 ? 'hi' : v >= 3.5 ? 'mid' : 'lo';
  const cls = `cs-pill ${level}${good && level !== 'none' ? ' good' : ''}`;
  return h('span', { class: cls, title: label }, `${label} ${v == null ? '–' : String(v).replace('.', ',')}`);
}

function hoursBars(hours) {
  const max = Math.max(1, ...hours);
  return h('div', { class: 'cs-hours', role: 'img', 'aria-label': `Inlägg per timme (svensk tid), flest kl. ${hours.indexOf(max)}` },
    hours.map((n, i) => h('span', { style: `height:${Math.round((n / max) * 100)}%`, title: `kl. ${i}: ${n}` })),
    h('div', { class: 'cs-hours-axis small muted' }, h('span', null, '00'), h('span', null, '06'), h('span', null, '12'), h('span', null, '18'), h('span', null, '24')));
}

function channelBox(name, c) {
  const ind = c.indicators || {};
  const v = (k) => (ind[k] ? ind[k].value : null);
  const parts = (k, labels) => (ind[k] && ind[k].parts ? Object.entries(ind[k].parts).map(([p, x]) => `${labels[p] || p} ${String(x).replace('.', ',')}`).join(' · ') : null);
  const row = (label, value) => h('div', { class: 'wrow' }, h('span', null, label), h('span', null, value));
  return infoBox(`ch-${name}`, {
    iconCls: c.kind === 'oberoende' || c.kind === 'ua' ? 'blue' : 'amber',
    iconEl: (CHANNEL_KIND[c.kind] || '?').slice(0, 1),
    kicker: `${CHANNEL_KIND[c.kind] || c.kind} · ${c.per_day != null ? `${String(c.per_day).replace('.', ',')} inlägg/dygn` : `${c.posts} inlägg`}`,
    title: `@${name}`,
    sub: c.indicators ? frag(scorePill('Bot', v('bot_likeness')), ' ', scorePill('Förstahand', v('firsthand'), true), ' ', scorePill('Träff', v('accuracy'), true))
      : `För få inlägg för betyg (${c.posts} av minst 30)`,
    body: frag(
      row('Prenumeranter', num(c.subscribers)),
      row('Visningar per inlägg (median)', num(c.median_views)),
      row('Visningar per prenumerant', c.views_per_subscriber == null ? '–' : pct(c.views_per_subscriber)),
      row('Visningar 1 → 24 h', c.views_growth_1_24h == null ? '–' : `×${String(c.views_growth_1_24h).replace('.', ',')}`),
      c.hours ? h('div', null, h('div', { class: 'small muted' }, 'När kanalen postar (svensk tid)'), hoursBars(c.hours)) : null,
      row('Andel på natten (01–05)', pct(c.night_share)),
      row('Vidarebefordrat', pct(c.forwarded_share)),
      c.top_forwarded && c.top_forwarded.length ? h('p', { class: 'small' }, h('b', null, 'Vidarebefordrar oftast: '),
        c.top_forwarded.map(([n, k]) => `${n} (${k})`).join(', ')) : null,
      row('Egna bilder/video', pct(c.own_media_share)),
      row('Kopierad text från andra kanaler', `${c.copied || 0} (${pct(c.copied_share)})`),
      row('Text som andra kopierat härifrån', String(c.origin_of_copies || 0)),
      h('h3', { class: 'fsub' }, 'Anfall'),
      row('Kända anfall den nämnt', String(c.strikes_reported || 0)),
      row('Först av kanalerna', String(c.strikes_first || 0)),
      row('Inom en timme från den första', String(c.strikes_within_hour || 0)),
      row('Med egna bilder', String(c.strikes_own_media || 0)),
      row('Tid efter den första (median)', c.median_lead_min == null ? '–' : `${c.median_lead_min} min`),
      row('Anfallsinlägg som stämde', `${c.strike_posts_matched || 0} av ${c.strike_posts || 0}`),
      c.indicators ? h('p', { class: 'small muted' },
        h('b', null, 'Botlikhet: '), parts('bot_likeness', { dygnet_runt: 'dygnet runt', natt: 'natt', jamn_takt: 'jämn takt', kopierad_text: 'kopierad text', jamna_visningar: 'jämna visningar' }), h('br'),
        h('b', null, 'Förstahand: '), parts('firsthand', { forst: 'först', inom_en_timme: 'inom en timme', egna_bilder: 'egna bilder' })) : null,
      h('button', { class: 'btn', type: 'button', onclick: () => openExternal(`https://t.me/s/${name}`, { outlet: 'Telegram' }) }, 'Öppna kanalen på Telegram')),
  });
}

async function viewChannels() {
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Vilken sida' },
    h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { location.hash = '#/narrativ'; } }, 'Öppna källor'),
    h('button', { type: 'button', 'aria-pressed': 'false', class: 'seg-ru', onclick: () => { location.hash = '#/narrativ?s=ru'; } }, 'Rysk sida'),
    h('button', { type: 'button', 'aria-pressed': 'true' }, 'Kanaler'));
  const head = frag(
    h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'kicker' }, 'Telegram'), h('h1', { class: 'title-l' }, 'Narrativ'))),
    seg);
  const data = await loadChannels().catch(() => null);
  if (!data || !data.channels) return frag(head, emptyState('Inga kanalsiffror ännu. De räknas varje morgon vid första körningen ur loggen av kanalerna.'));
  const list = Object.entries(data.channels);
  const sorted = list.slice().sort(([, a], [, b]) => (indVal(b, channelSort) ?? -1) - (indVal(a, channelSort) ?? -1));
  // Who forwards whom, across the channels: the strongest links.
  const links = list.flatMap(([n, c]) => (c.top_forwarded || []).map(([src, k]) => ({ from: src, to: n, k })))
    .filter((l) => l.from !== l.to).sort((a, b) => b.k - a.k).slice(0, 12);
  return frag(head,
    h('div', { class: 'notice', role: 'note' },
      h('b', null, 'Grova indikatorer, inte bevis. '),
      'Telegram är aldrig källa i rapporten. Botlikhet: postar dygnet runt i jämn takt, kopierar text, jämna visningar. ',
      'Förstahand: först och med egna bilder om anfall som senare bekräftats. Träffsäkerhet: andel av kanalens anfallsinlägg med ort som stämmer med ett känt anfall. ',
      'Var avsändaren befinner sig syns inte på Telegram.'),
    h('p', { class: 'small muted' }, `Senaste ${data.days} dagarna · ${num(data.posts)} inlägg · ${data.known_strikes} kända anfall, ${data.strikes_mentioned} nämnda i kanalerna · uppdaterad ${tsFmt(data.generated_at)}`),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Sortera' }, CHANNEL_SORT.map(([k, label]) => h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(channelSort === k), onclick: () => { channelSort = k; rerender(); } }, label))),
    sorted.map(([n, c]) => channelBox(n, c)),
    links.length ? h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Vem förstärker vem'),
      h('div', { class: 'card card-pad' }, links.map((l) => h('div', { class: 'wrow' },
        h('span', null, `@${l.to} vidarebefordrar ${l.from}`), h('span', null, `${l.k} gånger`))))) : null);
}

// ---------------------------------------------------------------- forces map (Version 3.12)
// Russia's (and Belarus's) known bases on a zoomable map of Europe and
// Russia, drawn here from Natural Earth outlines (no map tiles, nothing
// from other hosts). Far out the bases gather into clusters; closer in each
// base shows with its branch and status; tap one for what is there. The
// search filters as you type ("su" lists every Su type, "su34" the Su-34).
// Data: /api/forces, from src/forces.py every night after the 03:00 report
// (Wikidata + a hand-kept list, and the night's attacks and changes).
const FORCE_BRANCH = {
  flyg: ['Flyg', 'F', '#2D5B8C'], marin: ['Marin', 'M', '#1F6E7A'], 'armé': ['Armé', 'A', '#5B6B3A'],
  luftvärn: ['Luftvärn', 'L', '#6B4E8B'], robot: ['Robot', 'R', '#8A3B12'], fallskärm: ['Fallskärm', 'V', '#7A5A1F'],
};
const FORCE_STATUS = { anfallen: 'Anfallen senaste 30 dagarna', aktiv: 'Aktiv', 'okänd': 'Status okänd' };
const FORCE_CHANGE = { 'tillfört': 'Tillfört', flyttat: 'Flyttat', borta: 'Borta', 'ändrat': 'Ändrat', uppgift: 'Uppgift' };
// 'uppgift': a removal or move with one independent source, kept as a claim
// (src/forces.py); the lists stay as they were.
function forceChangeText(c) {
  if (c.kind !== 'uppgift') return `${FORCE_CHANGE[c.kind] || c.kind} ${c.what}`;
  const claimed = FORCE_CHANGE[c.claimed_kind] ? `: ${FORCE_CHANGE[c.claimed_kind].toLowerCase()}` : '';
  return `Uppgift${claimed} ${c.what} (en källa, listan oförändrad)`;
}
const FX = (lon) => (lon + 25) * 5.3;      // equirectangular, squeezed for latitude ~58
const FY = (lat) => (82 - lat) * 10;
const FULL = { x: 0, y: 0, w: FX(192), h: FY(34) };
const fnorm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9åäöа-я]+/g, '');
let forcesLand = null;
// The view's state, kept here: the app redraws the view when fresh data
// comes in, and the search, zoom and chosen base must survive that.
const forcesUi = { vb: null, query: '', branch: null, onlyHit: false, selected: null };

async function loadForcesView() {
  const [land, data, cat] = await Promise.all([
    forcesLand || fetch('/forces/countries.json').then((r) => { if (!r.ok) throw new Error(`countries: ${r.status}`); return r.json(); }),
    loadForces(), loadForceCatalogue()]);
  forcesLand = land;
  if (!data) return null;
  for (const b of data.bases) {
    b.x = FX(b.lon); b.y = FY(b.lat);
    if (/[\u0400-\u04FF]/.test(b.name)) { b.name_ru = b.name_ru || b.name; b.name = latin(b.name); }
    const sv = b.survey || {};
    const names = [...(b.system_ids || []).map((id) => cat.systems.get(id)?.name), ...(b.unit_ids || []).map((id) => cat.units.get(id)?.name_sv)];
    b.hay = [b.name, b.name_ru, FORCE_BRANCH[b.branch]?.[0], ...b.units, ...b.equipment, ...(sv.units || []), ...(sv.equipment || []), ...names]
      .filter(Boolean).map(fnorm);
  }
  return { land: land.countries, bases: data.bases, byId: new Map(data.bases.map((b) => [b.id, b])), data, cat };
}

// ---------------------------------------------------------------- actors in the incidents (Version 3.66)
// Admins only, reached from the function list: the people, companies,
// organisations and vessels open reporting names as involved in suspected
// hostile activity (src/entities.py), ranked by how many incidents and
// events in a period name them; the chosen ones exported as a file for
// look-up in another system.
const ACTOR_TYPE = { person: 'Person', foretag: 'Företag', organisation: 'Organisation', fartyg: 'Fartyg' };
const ACTOR_ROLE_ORDER = ['dömd', 'åtalad', 'gripen', 'sanktionerad', 'misstänkt', 'kopplad'];
const actorUi = { from: null, to: null, type: '', min: 1, q: '', off: new Set() };

function actorGroups(mentions, from, to) {
  const by = new Map();
  for (const m of mentions) {
    if (m.date < from || m.date > to) continue;
    let g = by.get(m.key);
    if (!g) { g = { key: m.key, names: new Map(), types: new Map(), nats: new Set(), roles: new Set(), items: new Map(),
      orgs: new Set(), imo: null, mmsi: null, flag: null, sanc: new Set() }; by.set(m.key, g); }
    g.names.set(m.name, (g.names.get(m.name) || 0) + 1);
    for (const al of m.aliases || []) if (!g.names.has(al)) g.names.set(al, 0);
    if (m.organisation) g.orgs.add(m.organisation);
    g.imo = g.imo || m.imo || null; g.mmsi = g.mmsi || m.mmsi || null; g.flag = g.flag || m.flag || null;
    for (const s of m.sanctioned_by || []) g.sanc.add(s);
    g.types.set(m.type, (g.types.get(m.type) || 0) + 1);
    if (m.nationality) g.nats.add(m.nationality);
    g.roles.add(m.role);
    if (!g.items.has(m.item)) g.items.set(m.item, m);
  }
  const top = (map) => [...map].sort((a, b) => b[1] - a[1])[0][0];
  return [...by.values()].map((g) => {
    const items = [...g.items.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
    return { key: g.key, name: top(g.names), aliases: [...g.names.keys()].filter((n) => n !== top(g.names)), type: top(g.types),
      nats: [...g.nats], roles: ACTOR_ROLE_ORDER.filter((r) => g.roles.has(r)), count: items.length,
      orgs: [...g.orgs], imo: g.imo, mmsi: g.mmsi, flag: g.flag, sanctioned_by: [...g.sanc],
      first: items.at(-1).date, last: items[0].date, items };
  }).sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1) || a.name.localeCompare(b.name));
}

function actorExport(rows, from, to, format) {
  const entities = rows.map((g) => ({
    name: g.name, aliases: g.aliases, type: g.type, nationalities: g.nats, roles: g.roles,
    organisations: g.orgs || [], imo: g.imo || null, mmsi: g.mmsi || null, flag: g.flag || null, sanctioned_by: g.sanctioned_by || [],
    mentions: g.count, first_seen: g.first, last_seen: g.last,
    appearances: g.items.map((m) => ({ date: m.date, kind: m.kind, title: m.title, role: m.role, basis_sv: m.basis_sv,
      sources: (m.sources || []).map((x) => ({ outlet: x.outlet, title: x.title, url: x.url })) })),
  }));
  let body; let type; let ext;
  if (format === 'csv') {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['namn', 'alias', 'typ', 'nationalitet', 'roller', 'organisation', 'imo', 'mmsi', 'flagg', 'sanktionerad_av', 'antal', 'forst_sedd', 'senast_sedd', 'kallor'].join(';')];
    for (const e of entities) {
      const urls = [...new Set(e.appearances.flatMap((a) => a.sources.map((x) => x.url)))];
      lines.push([e.name, e.aliases.join(' | '), e.type, e.nationalities.join(' '), e.roles.join(' '), e.organisations.join(' | '),
        e.imo, e.mmsi, e.flag, e.sanctioned_by.join(' '), e.mentions, e.first_seen, e.last_seen, urls.join(' ')].map(cell).join(';'));
    }
    body = '﻿' + lines.join('\r\n'); type = 'text/csv;charset=utf-8'; ext = 'csv';
  } else {
    body = JSON.stringify({ schema: 'hotmonitor.actors/2', generated_at: new Date().toISOString(), period: { from, to },
      note: 'Aktörer som öppna källor nämner i samband med misstänkt verksamhet. Misstanke är inte skuld; uppgifterna är inte verifierade.',
      entities }, null, 2);
    type = 'application/json'; ext = 'json';
  }
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = h('a', { href: url, download: `hotmonitor-aktorer-${from}-${to}.${ext}` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  adminSend('POST', '/api/admin/entities/export', { from, to, count: entities.length, format }).catch(() => {});
}

async function viewActors() {
  if (!isAdmin()) return adminOnly();
  const data = await adminGet('/api/admin/entities');
  const head = h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'kicker' }, 'Administratörer'), h('h1', { class: 'title-xl' }, 'Aktörer i incidenter')));
  if (!data || !(data.mentions || []).length) {
    return frag(head, emptyState('Inga aktörer inlästa ännu. De läses ur incidenterna och händelserna varje morgon.'));
  }
  const mentions = data.mentions;
  const latest = mentions.reduce((d, m) => (m.date > d ? m.date : d), '');
  actorUi.to = actorUi.to || latest;
  actorUi.from = actorUi.from || addDays(actorUi.to, -89);
  const list = h('div');
  const info = h('p', { class: 'small muted' });
  const exportBar = h('div', { class: 'actor-export' });
  let shown = [];

  const inp = (k) => h('input', { type: 'date', value: actorUi[k], 'aria-label': k === 'from' ? 'Från' : 'Till',
    onchange: (ev) => { actorUi[k] = ev.target.value || actorUi[k]; draw(); } });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Typ' });
  const paintSeg = () => seg.replaceChildren(...[['', 'Alla'], ...Object.entries(ACTOR_TYPE)].map(([id, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(actorUi.type === id), onclick: () => { actorUi.type = id; draw(); } }, label)));
  const minSel = h('select', { 'aria-label': 'Minst antal', onchange: (ev) => { actorUi.min = Number(ev.target.value); draw(); } },
    [1, 2, 3, 5].map((n) => h('option', { value: String(n), selected: actorUi.min === n || null }, n === 1 ? 'Minst 1 incident' : `Minst ${n} incidenter`)));
  const search = h('input', { type: 'search', class: 'feat-search', placeholder: 'Sök namn …', value: actorUi.q,
    oninput: (ev) => { actorUi.q = ev.target.value; draw(); } });

  function draw() {
    paintSeg();
    const q = fnorm(actorUi.q);
    shown = actorGroups(mentions, actorUi.from, actorUi.to)
      .filter((g) => (!actorUi.type || g.type === actorUi.type) && g.count >= actorUi.min
        && (!q || fnorm([g.name, ...g.aliases].join(' ')).includes(q)));
    const chosen = () => shown.filter((g) => !actorUi.off.has(g.key));
    const paintBar = () => {
      const n = chosen().length;
      exportBar.replaceChildren(
        h('span', { class: 'small' }, `${n} av ${shown.length} valda`),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: n ? null : true, onclick: () => actorExport(chosen(), actorUi.from, actorUi.to, 'json') }, 'Exportera (JSON)'),
        h('button', { class: 'btn', type: 'button', disabled: n ? null : true, onclick: () => actorExport(chosen(), actorUi.from, actorUi.to, 'csv') }, 'CSV'));
    };
    info.textContent = `${shown.length} aktörer nämns i incidenter och händelser ${dateShort(actorUi.from)}–${dateShort(actorUi.to)}, flest nämnanden först.`;
    list.replaceChildren(shown.length ? h('div', { class: 'card list' }, shown.map((g) => {
      const box = h('input', { type: 'checkbox', checked: !actorUi.off.has(g.key) || null, 'aria-label': `Välj ${g.name}`,
        onchange: (ev) => { if (ev.target.checked) actorUi.off.delete(g.key); else actorUi.off.add(g.key); paintBar(); } });
      const more = h('details', { class: 'actor-more' },
        h('summary', { class: 'small' }, 'Incidenter och källor'),
        h('ul', { class: 'fosint-list' }, g.items.map((m) => h('li', null,
          h('b', null, `${dateShort(m.date)} ${m.date.slice(0, 4)}: `), m.title, m.basis_sv ? h('span', { class: 'muted' }, ` – ${m.basis_sv}`) : null, ' ',
          (m.sources || []).map((x) => [externalButton(x.url, { outlet: x.outlet }, x.outlet || 'Källa'), ' '])))));
      return h('div', { class: 'row actor-row' },
        box,
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, g.name),
          h('span', { class: 'row-sub' }, [ACTOR_TYPE[g.type], g.nats.map(countryName).join(', ') || null, g.roles.join(', '),
            `senast ${dateShort(g.last)}`, g.orgs.length ? g.orgs.join(', ') : null, g.imo ? `IMO ${g.imo}` : null,
            g.sanctioned_by.length ? `sanktionerad av ${g.sanctioned_by.join(', ')}` : null, g.aliases.length ? `även ${g.aliases.slice(0, 3).join(', ')}` : null].filter(Boolean).join(' · ')),
          more),
        h('span', { class: 'fkit-n' }, String(g.count)));
    })) : emptyState('Inga aktörer i perioden med de valen.'));
    paintBar();
    if (statements) statements.redraw();
  }
  const statements = statementSection(data.statements || []);
  draw();
  return frag(head,
    h('p', { class: 'body-sm' }, 'Personer, företag, organisationer och fartyg som öppna källor nämner i samband med misstänkt verksamhet (sabotage, spionage, sanktionsbrott, skuggflottan, påverkan), alla nationaliteter. Välj period och vilka som ska med, och exportera dem för vidare sökning i ett annat system.'),
    h('div', { class: 'actor-tools' }, h('label', { class: 'small' }, 'Från ', inp('from')), h('label', { class: 'small' }, 'Till ', inp('to')), minSel),
    seg, search, info, exportBar, list, statements,
    h('p', { class: 'notice' }, 'Namnen kommer ur rapporteringen och läses ut av AI. De är inte verifierade, och att någon nämns som misstänkt betyder inte att hen är skyldig. Offer, vittnen, journalister och tjänstemän tas inte med. Varje export loggas.'));
}

// Version 3.75: statements on the record (src/event_meta.py) - who said what,
// when, with the article - searchable within the chosen period and exported.
function statementSection(all) {
  if (!all.length) return null;
  const list = h('div');
  const bar = h('div', { class: 'actor-export' });
  const search = h('input', { type: 'search', class: 'feat-search', placeholder: 'Sök person eller ord i uttalandena …',
    oninput: () => draw() });
  function rowsNow() {
    const q = fnorm(search.value);
    return all.filter((s) => s.date >= actorUi.from && s.date <= actorUi.to
      && (!q || fnorm([s.who, s.role, s.quote, s.event_title_sv].join(' ')).includes(q)));
  }
  function exportRows(format) {
    const rows = rowsNow();
    let body; let type; let ext;
    if (format === 'csv') {
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      body = '\ufeff' + [['datum', 'vem', 'roll', 'land', 'typ', 'citat', 'handelse', 'kallor'].join(';'),
        ...rows.map((s) => [s.date, s.who, s.role, s.country, s.kind, s.quote, s.event_title_sv,
          (s.sources || []).map((x) => x.url).join(' ')].map(cell).join(';'))].join('\r\n');
      type = 'text/csv;charset=utf-8'; ext = 'csv';
    } else {
      body = JSON.stringify({ schema: 'hotmonitor.statements/1', generated_at: new Date().toISOString(),
        period: { from: actorUi.from, to: actorUi.to }, note: 'Uttalanden ur öppna källor, lästa av AI. Inte verifierat.', statements: rows }, null, 2);
      type = 'application/json'; ext = 'json';
    }
    const url = URL.createObjectURL(new Blob([body], { type }));
    const a = h('a', { href: url, download: `hotmonitor-uttalanden-${actorUi.from}-${actorUi.to}.${ext}` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    adminSend('POST', '/api/admin/entities/export', { from: actorUi.from, to: actorUi.to, count: rows.length, format }).catch(() => {});
  }
  function draw() {
    const rows = rowsNow();
    bar.replaceChildren(h('span', { class: 'small' }, `${rows.length} uttalanden i perioden`),
      h('button', { class: 'btn', type: 'button', disabled: rows.length ? null : true, onclick: () => exportRows('json') }, 'Exportera (JSON)'),
      h('button', { class: 'btn', type: 'button', disabled: rows.length ? null : true, onclick: () => exportRows('csv') }, 'CSV'));
    list.replaceChildren(rows.length ? h('ul', { class: 'fosint-list' }, rows.slice(0, 200).map((s) => h('li', null,
      h('b', null, `${dateShort(s.date)} – ${s.who}`), s.role ? h('span', { class: 'muted' }, `, ${s.role}`) : null, ': ',
      h('q', null, s.quote), ' ', h('span', { class: 'muted small' }, `(${STATEMENT_KIND[s.kind] || 'uttalande'}; ${s.event_title_sv || ''})`), ' ',
      (s.sources || []).map((x) => [externalButton(x.url, { outlet: x.outlet }, x.outlet || 'Källa'), ' '])))) : emptyState('Inga uttalanden i perioden.'));
  }
  const sec = h('section', { class: 'section' }, h('h2', { class: 'kicker' }, 'Uttalanden'),
    h('p', { class: 'small muted' }, 'Vem som sa vad och när, ur morgonrapporternas händelser sedan 28 december 2026. Följer perioden ovan.'),
    search, bar, list);
  sec.redraw = draw;
  return sec;
}

// ---------------------------------------------------------------- satellite fire (Version 3.18)
// NASA FIRMS's own map, opened at the place and on the attack day and the
// next, so anyone can look at the fire detections themselves.
function firmsMapUrl(lat, lon, day) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !/^\d{4}-\d{2}-\d{2}/.test(day || '')) return null;
  const start = day.slice(0, 10);
  const next = new Date(`${start}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return `https://firms.modaps.eosdis.nasa.gov/map/#d:${start}..${next.toISOString().slice(0, 10)};@${lon.toFixed(3)},${lat.toFixed(3)},12z`;
}

function firmsLine(f) {
  return f ? h('span', { class: 'small' }, h('br'), h('b', null, 'Brand sedd av satellit (NASA FIRMS)'),
    `: ${plural(f.count, 'brandpunkt', 'brandpunkter')} inom ${String(f.radius_km || 3).replace('.', ',')} km från ${dateShort(f.date)}, konfidens ${f.confidence}.`,
    f.baseline && Number.isFinite(Number(f.baseline.count))
      ? ` Normalt ${plural(Number(f.baseline.count), 'brandpunkt', 'brandpunkter')} ${Number(f.baseline.days) === 7 || !f.baseline.days ? 'veckan' : `de ${f.baseline.days} dagarna`} före.` : null) : null;
}

function firmsButton(lat, lon, day) {
  return externalButton(firmsMapUrl(lat, lon, day), { outlet: 'NASA FIRMS' }, 'Satellitkarta, bränder');
}

// An attack away from the listed bases: a refinery, a depot, a port ...
function otherStrikeRow(o) {
  return h('li', { class: 'coa-sign part' }, h('i'), h('span', null,
    h('b', null, `${o.place}${o.target_sv ? ` (${o.target_sv})` : ''}${o.date ? `, ${dateShort(o.date)}` : ''}: `), o.text_sv,
    firmsLine(o.firms),
    o.lat != null && o.precision === 'town' ? h('span', { class: 'small muted' }, h('br'), 'Platsen är orten, inte själva målet.') : null,
    ' ', forceSources(o.sources), ' ', o.lat != null ? firmsButton(o.lat, o.lon, o.date) : null));
}

// ---------------------------------------------------------------- how old a status is
// Version 3.29: an attack NASA FIRMS saw as fire says so (src/forces_firms.py);
// every unit and base card says when its status was last
// updated; a status older than STALE_DAYS is toned down and marked
// "ej bekräftad sedan". Dates may be a day, a month ("2026-11") or a year.
const STALE_DAYS = 60;
function statusDate(s) {
  const m = String(s || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  return m ? `${m[1]}-${m[2] || '01'}-${m[3] || '01'}` : null;
}
function ageNote(asOf) {
  const d = statusDate(asOf);
  if (!d) return null;
  const stale = (Date.now() - Date.parse(`${d}T00:00:00Z`)) / 864e5 > STALE_DAYS;
  const s = String(asOf);
  const label = /^\d{4}-\d{2}-\d{2}/.test(s) ? `${dateShort(d)} ${d.slice(0, 4)}` : s;
  return { stale, text: stale ? `ej bekräftad sedan ${label}` : `uppdaterad ${label}` };
}
function statusLine(label, text, asOf, extra) {
  if (!text) return null;
  const a = ageNote(asOf);
  return h('p', { class: `small${a?.stale ? ' muted' : ''}`, style: a?.stale ? 'opacity:.6' : null },
    h('b', null, label), text, a ? h('span', { class: 'muted' }, ` · ${a.text}`) : null, extra ? [' ', extra] : null);
}

// ---------------------------------------------------------------- the forces catalogue (grunddata)
// Weapon systems and units from config/forces_db, served as static files
// (/forces/systems.json, /forces/units.json) and read once. A base's
// equipment and units are display strings; these resolve them to entries.
let forceCatalogue = null;
async function loadForceCatalogue() {
  if (forceCatalogue) return forceCatalogue;
  const get = (name) => fetch(`/forces/${name}.json`).then((r) => (r.ok ? r.json() : { [name]: [] })).catch(() => ({ [name]: [] }));
  const [sys, units, obs] = await Promise.all([get('systems'), get('units'), get('observed')]);
  // Version 3.56: counts seen on satellite images (forces/observed.json), newest per base.
  const observed = new Map();
  for (const o of (obs.observed || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))) if (o.base && !observed.has(o.base)) observed.set(o.base, o);
  const systems = new Map((sys.systems || []).map((x) => [x.id, x]));
  const unitMap = new Map((units.units || []).map((x) => [x.id, x]));
  const sysByName = new Map();
  for (const x of systems.values()) {
    // Version 3.27: the other spellings too (Yak-130, Yars, Oniks, Su-35 ...).
    for (const k of [x.id, x.name, x.name.split(' ')[0], ...x.name.split(' / '), ...(x.aliases || [])]) if (!sysByName.has(fnorm(k))) sysByName.set(fnorm(k), x.id);
  }
  const unitByName = new Map([...unitMap.values()].map((u) => [fnorm(u.name_sv), u.id]));
  const children = new Map();
  for (const u of unitMap.values()) if (u.parent) { if (!children.has(u.parent)) children.set(u.parent, []); children.get(u.parent).push(u.id); }
  forceCatalogue = { systems, units: unitMap, sysByName, unitByName, children, observed };
  return forceCatalogue;
}
// A display string ("Su-34", "Borej-klass", "Iskander") to a system id, or null.
// Makers' names before a model ("Sukhoi Su-34", "Mil Mi-8") say nothing the model does not.
const MAKERS = /^(sukhoi|mikoyan(?:-gurevich)?|mig|mil|kamov|antonov|ilyushin|iljusjin|tupolev|yakovlev|jakovlev|beriev|aero|irkut|almaz-antey)\s+/i;
function systemFor(cat, text, ids = []) {
  const t = fnorm(String(text || '').replace(MAKERS, ''));
  if (cat.sysByName.has(t)) return cat.sysByName.get(t);
  const hit = ids.find((id) => { const n = fnorm(cat.systems.get(id)?.name); return n && (n.startsWith(t) || t.startsWith(n.split(/[^a-z0-9а-я]/)[0] || n)); });
  if (hit) return hit;
  for (const [k, id] of cat.sysByName) if (k.length > 2 && t.startsWith(k)) return id;
  return null;
}
function unitFor(cat, text) { return cat.unitByName.get(fnorm(text)) || null; }

// Version 3.54: what a base holds, from every source the app has - the
// base's own list, the weekly Wikipedia reading and the equipment of the
// units based there - one row per system, with the number where the
// reading found one (survey.counts).
function baseUnits(b, cat) {
  const out = new Map();
  const add = (id, name) => { const k = id || fnorm(name); if (k && !out.has(k)) out.set(k, { id, name: id ? (cat.units.get(id)?.name_sv || name) : name }); };
  for (const id of b.unit_ids || []) add(id, id);
  if (b.db_id) for (const u of cat.units.values()) if ((u.garrison || []).includes(b.db_id)) add(u.id, u.name_sv);
  for (const t of b.units || []) add(unitFor(cat, t), t);
  const sv = b.survey && !b.survey.none ? b.survey : null;
  for (const t of (sv && sv.units) || []) { const id = unitFor(cat, t); if (!id || !out.has(id)) add(id, t); }
  // The same unit named twice in different words ("929:e statliga ..." and
  // "929:a statliga ..."): its number and the next word's start; the
  // catalogue's name wins.
  const key = (n) => { const m = String(n).match(/(\d+)\D*?\s+([a-zåäö]{4})/i); return m ? `${m[1]}${m[2].toLowerCase()}` : fnorm(n).slice(0, 12); };
  const seen = new Map();
  for (const u of out.values()) { const k = key(u.name); if (!seen.has(k) || (u.id && !seen.get(k).id)) seen.set(k, u); }
  return [...seen.values()];
}
const observedFor = (b, cat) => (cat.observed && (cat.observed.get(b.db_id) || cat.observed.get(b.id))) || null;
const MONTHS_SV = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const monthYear = (iso) => (iso && /^\d{4}-\d{2}/.test(iso) ? `${MONTHS_SV[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '');
function baseKit(b, cat) {
  const out = new Map();
  const add = (text, via) => {
    const id = systemFor(cat, text, b.system_ids || []) || (cat.systems.has(text) ? text : null);
    const k = id || fnorm(String(text).replace(MAKERS, ''));
    if (!k) return;
    if (!out.has(k)) out.set(k, { id, sys: id ? cat.systems.get(id) : null, name: id ? cat.systems.get(id).name : String(text), via: [], count: null });
    const e = out.get(k);
    if (via && !e.via.includes(via)) e.via.push(via);
  };
  for (const id of b.system_ids || []) add(id, null);
  for (const t of b.equipment || []) add(t, null);
  const sv = b.survey && !b.survey.none ? b.survey : null;
  for (const t of (sv && sv.equipment) || []) add(t, null);
  for (const u of baseUnits(b, cat)) {
    const unit = u.id && cat.units.get(u.id);
    for (const id of (unit && unit.equipment) || []) add(id, unit.name_sv);
  }
  for (const [t, n] of Object.entries((sv && sv.counts) || {})) {
    const id = systemFor(cat, t, b.system_ids || []);
    const e = out.get(id || fnorm(String(t).replace(MAKERS, '')));
    if (e && n) e.count = String(n).slice(0, 24);
  }
  // Satellite counts come first: dated, with their source.
  const obs = observedFor(b, cat);
  for (const [id, n] of Object.entries((obs && obs.counts) || {})) {
    if (!out.has(id)) add(id, null);
    const e = out.get(id);
    if (e && n) { e.obs = String(n).slice(0, 24); e.obsDate = obs.date; }
  }
  return [...out.values()].sort((a, c) => (c.obs ? 1 : 0) - (a.obs ? 1 : 0) || (c.count ? 1 : 0) - (a.count ? 1 : 0) || (c.sys ? 1 : 0) - (a.sys ? 1 : 0) || a.name.localeCompare(c.name));
}
const COUNTRY_FORCES = { RU: 'Ryssland', BY: 'Belarus', UA: 'Ukraina (ockuperat)', SY: 'Syrien', AM: 'Armenien', TJ: 'Tadzjikistan',
  KG: 'Kirgizistan', GE: 'Georgien (utbrytarregion)', MD: 'Moldavien (Transnistrien)' };
// Open the map at a base (by app id or database id).
function showBaseOnMap(b) {
  const w = FULL.w / 8; const hh = w * FULL.h / FULL.w;
  forcesUi.vb = { x: FX(b.lon) - w / 2, y: FY(b.lat) - hh / 2, w, h: hh };
  forcesUi.selected = b.id; forcesUi.query = ''; forcesUi.branch = null; forcesUi.onlyHit = false;
  location.hash = '#/styrkor';
}
function baseLink(b) { return h('button', { class: 'chip', type: 'button', onclick: () => showBaseOnMap(b) }, b.name); }
function sysChip(cat, id) { const x = cat.systems.get(id); return x ? h('a', { class: 'chip', href: `#/styrkor?sys=${encodeURIComponent(id)}` }, x.name) : null; }
function unitChip(cat, id) { const u = cat.units.get(id); return u ? h('a', { class: 'chip', href: `#/styrkor?unit=${encodeURIComponent(id)}` }, u.name_sv) : null; }
function catSources(list) {
  return (list || []).length ? h('div', null, h('h3', { class: 'fsub' }, 'Källor'), h('div', { class: 'chips' },
    list.map((s) => externalButton(s.url, { outlet: s.outlet, date: s.accessed }, s.outlet || 'Källa')))) : null;
}
function forceHead(kicker, title, sub) {
  return h('header', { class: 'page-head' }, h('div', null, backLink('#/styrkor', 'Styrkor'),
    h('div', { class: 'kicker' }, kicker), h('h1', { class: 'title-xl' }, title), sub ? h('p', { class: 'small muted' }, sub) : null));
}

// A weapon system: image with attribution, figures, where it is based.
async function viewForceSystem(id) {
  const [cat, data] = await Promise.all([loadForceCatalogue(), loadForces().catch(() => null)]);
  const x = cat.systems.get(id);
  if (!x) return frag(forceHead('Vapensystem', 'Okänt system'), emptyState('Systemet finns inte i grunddatabasen.'));
  const bases = (data?.bases || []).filter((b) => (b.system_ids || []).includes(id) || b.equipment.some((t) => systemFor(cat, t, b.system_ids) === id))
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  const units = [...cat.units.values()].filter((u) => (u.equipment || []).includes(id)).sort((a, b) => a.name_sv.localeCompare(b.name_sv, 'sv'));
  const img = x.image;
  return frag(
    forceHead(x.category_sv, x.name, [x.name_ru, x.role_sv].filter(Boolean).join(' · ')),
    h('section', { class: 'card card-pad fsys' },
      img ? h('figure', { class: 'ffig' },
        zoomableImg({ class: 'fimg', src: `/forces/img/${img.file}`, alt: x.name, loading: 'lazy' }, `${x.name} · Bild: ${latin(img.author)} · ${img.license}`),
        h('figcaption', { class: 'small muted' }, `Bild: ${latin(img.author)} · ${img.license} · `,
          externalButton(img.source_url, { outlet: 'Wikimedia Commons' }, 'Wikimedia Commons'))) : null,
      h('p', { class: 'body-sm' }, x.description_sv),
      Object.keys(x.key_figures || {}).length ? h('dl', { class: 'fkv' },
        Object.entries(x.key_figures).map(([k, v]) => [h('dt', null, k), h('dd', null, v)])) : null),
    h('section', { class: 'card card-pad' },
      h('h2', { class: 'fsub' }, bases.length ? `Finns på ${plural(bases.length, 'bas', 'baser')}` : 'Baser'),
      bases.length ? h('div', { class: 'chips' }, bases.map(baseLink)) : h('p', { class: 'small muted' }, 'Ingen bas i underlaget anger systemet.'),
      units.length ? [h('h3', { class: 'fsub' }, 'Förband'), h('div', { class: 'chips' }, units.map((u) => unitChip(cat, u.id)))] : null,
      catSources(x.sources)),
    h('p', { class: 'notice' }, 'Uppgifterna kommer från öppna källor och anges som de publicerats. Prestandauppgifter är ofta osäkra.'));
}

// A unit: status, parent, garrisons, equipment.
async function viewForceUnit(id) {
  const [cat, data] = await Promise.all([loadForceCatalogue(), loadForces().catch(() => null)]);
  const u = cat.units.get(id);
  if (!u) return frag(forceHead('Förband', 'Okänt förband'), emptyState('Förbandet finns inte i grunddatabasen.'));
  const all = data?.bases || [];
  const garrisons = all.filter((b) => (b.unit_ids || []).includes(id) || (u.garrison || []).includes(b.db_id));
  const parent = u.parent ? cat.units.get(u.parent) : null;
  const kids = (cat.children.get(id) || []).map((k) => cat.units.get(k)).filter(Boolean);
  const live = data?.units?.[id] || null;   // the nightly ISW reading (src/forces_isw.py)
  return frag(
    forceHead(`${u.type.charAt(0).toUpperCase()}${u.type.slice(1)} · ${FORCE_BRANCH[u.branch]?.[0] || u.branch}`, u.name_sv,
      [u.name_ru, u.name_en].filter(Boolean).join(' · ')),
    h('section', { class: 'card card-pad' },
      statusLine('Status: ', live?.status_sv || u.status_sv, live?.status_as_of || u.as_of,
        live?.status_source?.[0]?.url ? externalButton(live.status_source[0].url, { outlet: live.status_source[0].outlet, date: live.status_as_of }, 'ISW') : null),
      (live?.status_source || []).length > 1 ? h('details', { class: 'small muted' }, h('summary', null, 'Tidigare lägen enligt ISW'),
        h('ul', null, live.status_source.slice(1).map((p) => h('li', null, `${dateShort(p.date)} ${p.date.slice(0, 4)}: ${p.status_sv} `,
          externalButton(p.url, { outlet: p.outlet, date: p.date }, 'ISW'))))) : null,
      h('p', { class: 'body-sm' }, u.description_sv),
      parent ? h('p', { class: 'body-sm' }, h('b', null, 'Ingår i: '), unitChip(cat, parent.id)) : null,
      kids.length ? [h('h3', { class: 'fsub' }, 'Underställda förband'), h('div', { class: 'chips' }, kids.map((k) => unitChip(cat, k.id)))] : null,
      h('h3', { class: 'fsub' }, 'Garnison'),
      garrisons.length ? h('div', { class: 'chips' }, garrisons.map(baseLink)) : h('p', { class: 'small muted' }, 'Ingen bas i underlaget.'),
      (u.equipment || []).length ? [h('h3', { class: 'fsub' }, 'Materiel som nämns i källorna'), h('div', { class: 'chips' }, u.equipment.map((s) => sysChip(cat, s)))] : null,
      catSources(u.sources)),
    h('p', { class: 'notice' }, 'Uppgifterna kommer från öppna källor (främst Wikipedia) och kan vara inaktuella. Inte verifierat.'));
}

// The weekly Wikipedia survey of a base (src/forces_survey.py).
// The survey's equipment as chips: a link to the system's card when the
// database has it, else plain text (Version 3.27).
function surveyChips(list) {
  const cat = forceCatalogue;
  const seen = new Set();
  return list.map((t) => {
    const sid = cat ? systemFor(cat, t) : null;
    if (sid) {
      if (seen.has(sid)) return null;
      seen.add(sid);
      return sysChip(cat, sid);
    }
    return h('span', { class: 'chip chip-plain' }, t);
  });
}

function surveyBlock(sv) {
  if (!sv || sv.none || !(sv.summary_sv || (sv.units || []).length || (sv.equipment || []).length)) return null;
  return h('div', { class: 'fsurvey' },
    h('h3', { class: 'fsub' }, 'Om basen'),
    sv.summary_sv ? h('p', { class: 'body-sm' }, sv.summary_sv) : null,
    (sv.units || []).length ? h('p', { class: 'body-sm' }, h('b', null, 'Förband enligt Wikipedia: '), sv.units.join(', ')) : null,
    (sv.equipment || []).length ? h('div', null, h('p', { class: 'body-sm' }, h('b', null, 'Materiel enligt Wikipedia:')),
      h('div', { class: 'chips' }, surveyChips(sv.equipment))) : null,
    h('p', { class: 'small muted' }, `Veckosökning ${dateShort(sv.date)}`, sv.as_of ? `, uppgifterna avser ${sv.as_of}` : '', '. ',
      sv.source ? externalButton(sv.source.url, { outlet: sv.source.outlet }, sv.source.outlet) : null));
}

// Version 3.65: the base's other open sources (src/forces_osint.py):
// Wikidata's facts and news of satellite images, strikes, analysis and
// nuclear weapons, each with outlet and date; Ukrainian outlets marked.
const OSINT_KIND = { satellit: 'Satellitbilder', anfall: 'Anfall', analys: 'Analys', karnvapen: 'Kärnvapen' };
function osintBlock(o) {
  if (!o) return null;
  const wd = o.wikidata || {};
  const facts = [wd.operators && wd.operators.length ? `Drivs av ${wd.operators.join(', ')}` : null,
    wd.occupants && wd.occupants.length ? `Förband: ${wd.occupants.join(', ')}` : null,
    wd.inception ? `Sedan ${wd.inception}` : null].filter(Boolean);
  const items = o.items || [];
  if (!facts.length && !items.length) return null;
  const groups = Object.keys(OSINT_KIND).map((k) => [k, items.filter((x) => x.kind === k)]).filter(([, l]) => l.length);
  return h('div', { class: 'fosint' },
    h('h3', { class: 'fsub' }, 'Fler källor'),
    facts.length ? h('p', { class: 'small' }, h('b', null, 'Wikidata: '), facts.join(' · ')) : null,
    groups.map(([k, l]) => h('div', null,
      h('p', { class: 'small fosint-k' }, OSINT_KIND[k]),
      h('ul', { class: 'fosint-list' }, l.map((x) => h('li', null,
        h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer' }, x.title),
        h('span', { class: 'small muted' }, ` · ${x.outlet}${x.date ? `, ${dateShort(x.date)} ${x.date.slice(0, 4)}` : ''}`),
        x.partisan ? h('span', { class: 'small muted' }, ' · partsinlaga') : null))))),
    h('p', { class: 'small muted' }, `Läst ${o.date ? dateShort(o.date) : '–'}: Wikidata, Militarnyi, FAS samt nyheter om satellitbilder och analyser (OSW, RUSI, IISS, CSIS, FOI, ISW). Rubriker från öppna källor, inte verifierat.`));
}

// Russia's photo-confirmed equipment losses (Oryx), on Styrkor.
function oryxCard(o) {
  if (!o || !(o.categories || []).length) return null;
  const top = o.categories.slice().sort((a, b) => b.total - a.total).slice(0, 12);
  return foldCard('oryx', 'Ryska materielförluster (Oryx)', o.total ? `${o.total.toLocaleString('sv-SE')} st` : null,
    h('p', { class: 'small muted' }, 'Förluster som styrkts med foto eller video: ett golv, inte hela antalet. Förstörda, skadade, övergivna och tagna.'),
    h('div', { class: 'card list' }, top.map((c) => h('div', { class: 'row' },
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, c.name_sv || c.name),
        h('span', { class: 'row-sub' }, [c.destroyed ? `${c.destroyed} förstörda` : null, c.captured ? `${c.captured} tagna` : null].filter(Boolean).join(' · '))),
      h('span', { class: 'fkit-n' }, c.total.toLocaleString('sv-SE'))))),
    h('p', { class: 'small muted' }, `Läst ${dateShort(o.date)}. `, externalButton(o.url, { outlet: 'Oryx' }, 'Oryx')));
}

function forcesSeg(strikes) {
  return h('div', { class: 'seg', role: 'group', 'aria-label': 'Visa' },
    h('button', { type: 'button', 'aria-pressed': String(!strikes), onclick: () => { location.hash = '#/styrkor'; } }, 'Ryska baser'),
    h('button', { type: 'button', 'aria-pressed': String(strikes), onclick: () => { location.hash = '#/styrkor?s=anfall'; } }, 'Anfall mot Ukraina'));
}

// Cyrillic names (Russian or Ukrainian) in Latin letters, Swedish-style
// (Sjojgu, Tjeljabinsk), so nothing in Styrkor shows untranslated; the
// Russian original stays beside a base's name. No model call.
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', ё: 'jo', є: 'je', ж: 'zj', з: 'z', и: 'i', і: 'i', ї: 'ji', й: 'j',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'ch', ц: 'ts', ч: 'tj', ш: 'sj', щ: 'sjtj',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'ju', я: 'ja' };
const CYR_WORDS = [[/Министерство обороны Российской Федерации|Минобороны России|Минобороны РФ/gi, 'Rysslands försvarsministerium']];
function latin(t) {
  if (!t || !/[\u0400-\u04FF]/.test(t)) return t;
  let out = String(t);
  for (const [re, sv] of CYR_WORDS) out = out.replace(re, sv);
  return out.replace(/[\u0400-\u04FF]/g, (ch) => {
    const lo = ch.toLowerCase(); const l = CYR[lo] ?? ch;
    return ch === lo ? l : l.charAt(0).toUpperCase() + l.slice(1);
  });
}

function forceSources(list) {
  return (list || []).length ? h('span', { class: 'fsrc' }, list.map((s) => externalButton(s.url, { outlet: latin(s.outlet) }, latin(s.outlet) || 'Källa'))) : null;
}

// ---------------------------------------------------------------- shared map helpers (Version 3.15)
// Both maps (bases, strikes) share these: the land with a graticule, the
// names of countries and a few cities for orientation, pan and pinch,
// smooth wheel zoom, double tap to zoom in, and no stray tap on a base
// after a drag.
const MAP_PLACES = [
  ['Ryssland', 60, 61, 'land'], ['Belarus', 28, 53.6, 'land'], ['Ukraina', 31.5, 49.2, 'land'], ['Finland', 26, 63.5, 'land'],
  ['Sverige', 15.5, 62.5, 'land'], ['Norge', 9, 61.5, 'land'], ['Estland', 25.8, 58.7, 'land'], ['Lettland', 25.5, 56.9, 'land'],
  ['Litauen', 23.9, 55.3, 'land'], ['Polen', 19.5, 52, 'land'], ['Tyskland', 10.5, 51, 'land'], ['Rumänien', 25, 45.9, 'land'],
  ['Moldavien', 28.6, 47.2, 'land'], ['Georgien', 43.5, 42.2, 'land'], ['Turkiet', 35, 39, 'land'], ['Kazakstan', 67, 48, 'land'],
  ['Mongoliet', 103, 46.8, 'land'], ['Kina', 110, 38, 'land'], ['Danmark', 9.3, 56, 'land'],
  ['Moskva', 37.62, 55.75, 'city'], ['S:t Petersburg', 30.32, 59.94, 'city'], ['Kaliningrad', 20.5, 54.71, 'city'],
  ['Murmansk', 33.08, 68.97, 'city'], ['Minsk', 27.56, 53.9, 'city'], ['Kyiv', 30.52, 50.45, 'city'], ['Stockholm', 18.07, 59.33, 'city'],
  ['Helsingfors', 24.94, 60.17, 'city'], ['Sevastopol', 33.52, 44.6, 'city'], ['Vladivostok', 131.9, 43.12, 'city'],
  ['Novosibirsk', 82.92, 55.03, 'city'], ['Rostov', 39.7, 47.23, 'city'], ['Charkiv', 36.23, 49.99, 'city'], ['Riga', 24.1, 56.95, 'city'],
  ['Tallinn', 24.75, 59.44, 'city'], ['Vilnius', 25.28, 54.69, 'city'], ['Warszawa', 21.01, 52.23, 'city'], ['Odesa', 30.72, 46.48, 'city'],
];

// Fine coastlines and borders (Natural Earth 1:10m), fetched the first
// time a map is zoomed in; until then, and when zoomed out, the light
// 1:50m outlines serve.
let detailLand = null;
function loadDetailLand() {
  if (!detailLand) {
    detailLand = fetch('/forces/countries-10m.json').then((r) => (r.ok ? r.json() : null)).then((j) => j?.countries || null).catch(() => null);
  }
  return detailLand;
}

// Lakes, major rivers, and the regional borders of Russia, Belarus and
// Ukraine (Natural Earth): orientation inside the large countries.
let mapFeatures = null;
function loadMapFeatures() {
  if (!mapFeatures) mapFeatures = fetch('/forces/features.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return mapFeatures;
}
const linePath = (lines, close) => lines.map((l) => `M${l.map(([lon, lat]) => `${FX(lon).toFixed(2)} ${FY(lat).toFixed(2)}`).join('L')}${close ? 'Z' : ''}`).join('');

// A land layer that switches to the fine outlines when zoomed in, and
// shows only the countries in view. update(vb, px) after each draw.
function landLayers(countries, cls, onReady) {
  const coarse = mapLand(countries, cls);
  const fine = svgEl('g', { class: 'fland-fine' });
  fine.style.display = 'none';
  let paths = null; let asked = false;
  const g = svgEl('g');
  const regions = svgEl('path', { class: 'fregion' });
  const water = svgEl('g');
  g.append(coarse, fine, regions, water);
  loadMapFeatures().then((f) => {
    if (!f) return;
    regions.setAttribute('d', linePath(f.regions, false));
    water.append(svgEl('path', { class: 'flake', d: linePath(f.lakes, true) }), svgEl('path', { class: 'friver', d: linePath(f.rivers, false) }));
  });
  return {
    g,
    update(vb, px) {
      regions.style.display = px < 1.6 ? '' : 'none';
      const near = px < 1.1;
      if (near && !asked) {
        asked = true;
        loadDetailLand().then((list) => {
          if (!list) return;
          paths = list.map((c) => {
            let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
            const d = c.rings.map((r) => `M${r.map(([lon, lat]) => {
              const x = FX(lon); const y = FY(lat);
              if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
              return `${x.toFixed(2)} ${y.toFixed(2)}`;
            }).join('L')}Z`).join('');
            const el = svgEl('path', { d, class: `fland ${cls(c)}` });
            fine.appendChild(el);
            return { el, box: [x0, y0, x1, y1] };
          });
          onReady();
        });
      }
      const useFine = near && paths;
      fine.style.display = useFine ? '' : 'none';
      coarse.style.display = useFine ? 'none' : '';
      if (useFine) {
        for (const { el, box } of paths) {
          const inView = box[2] >= vb.x && box[0] <= vb.x + vb.w && box[3] >= vb.y && box[1] <= vb.y + vb.h;
          el.style.display = inView ? '' : 'none';
        }
      }
    },
  };
}

// A small overview in the corner while zoomed in: where the view is, and a
// tap moves there.
function miniMap(countries, full, onJump) {
  const svg = svgEl('svg', { class: 'fmini', viewBox: `${full.x} ${full.y} ${full.w} ${full.h}`, 'aria-hidden': 'true' });
  const g = svgEl('g');
  for (const c of countries) {
    const d = c.rings.filter((r) => r.length > 12).map((r) => `M${r.filter((_, i) => i % 3 === 0).map(([lon, lat]) => `${FX(lon).toFixed(0)} ${FY(lat).toFixed(0)}`).join('L')}Z`).join('');
    if (d) g.appendChild(svgEl('path', { d, class: `fmini-land${c.name === 'Russia' || c.name === 'Belarus' ? ' ru' : ''}` }));
  }
  const rect = svgEl('rect', { class: 'fmini-view' });
  svg.append(g, rect);
  svg.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const r = svg.getBoundingClientRect();
    onJump(full.x + (ev.clientX - r.left) / r.width * full.w, full.y + (ev.clientY - r.top) / r.height * full.h);
  });
  svg.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  return {
    svg,
    update(vb) {
      const show = vb.w < full.w * 0.55;
      svg.style.display = show ? '' : 'none';
      if (!show) return;
      // At least a few map units, so a deep zoom still shows a mark.
      const mw = Math.max(vb.w, full.w / 60); const mh = Math.max(vb.h, full.w / 90);
      rect.setAttribute('x', vb.x + vb.w / 2 - mw / 2); rect.setAttribute('y', vb.y + vb.h / 2 - mh / 2);
      rect.setAttribute('width', mw); rect.setAttribute('height', mh);
    },
  };
}

function mapLand(countries, cls = (c) => '') {
  const g = svgEl('g');
  const grid = [];
  for (let lon = -20; lon <= 190; lon += 10) grid.push(`M${FX(lon)} ${FY(82)}V${FY(34)}`);
  for (let lat = 35; lat <= 80; lat += 5) grid.push(`M${FX(-25)} ${FY(lat)}H${FX(192)}`);
  g.appendChild(svgEl('path', { d: grid.join(''), class: 'fgrid' }));
  for (const c of countries) {
    const d = c.rings.map((r) => `M${r.map(([lon, lat]) => `${FX(lon).toFixed(1)} ${FY(lat).toFixed(1)}`).join('L')}Z`).join('');
    g.appendChild(svgEl('path', { d, class: `fland ${cls(c)}` }));
  }
  return g;
}

// Country and city names at a constant screen size; px = map units per pixel.
function mapPlaces(g, px, vb) {
  g.replaceChildren();
  for (const [name, lon, lat, kind] of MAP_PLACES) {
    const x = FX(lon); const y = FY(lat);
    if (x < vb.x || x > vb.x + vb.w || y < vb.y || y > vb.y + vb.h) continue;
    if (kind === 'city' && px > 0.9) continue;
    if (kind === 'city') {
      g.append(svgEl('circle', { class: 'fcity', cx: x, cy: y, r: px * 2.2 }),
        svgEl('text', { class: 'fcity-l', x: x + px * 4, y: y + px * 3.5, 'font-size': px * 10, 'stroke-width': px * 2.5 }, name));
    } else g.append(svgEl('text', { class: 'fcountry', x, y, 'font-size': px * 12, 'text-anchor': 'middle' }, name.toUpperCase()));
  }
}

// The map's height over its width as shown, so the view fills the box.
const boxRatio = (svg) => (svg.clientHeight && svg.clientWidth ? svg.clientHeight / svg.clientWidth : 0.75);

// Keep the view's shape that of the box, around the same centre.
function fitView(vb, svg) {
  const want = vb.w * boxRatio(svg);
  return Math.abs(vb.h - want) < 1e-6 ? vb : { ...vb, y: vb.y + (vb.h - want) / 2, h: want };
}

function attachPanZoom(svg, opt) {
  const clampW = (w) => Math.max(opt.minW, Math.min(opt.maxW || opt.full.w, w));
  const toMap = (cx, cy) => {
    const r = svg.getBoundingClientRect(); const vb = opt.get();
    return [vb.x + (cx - r.left) / r.width * vb.w, vb.y + (cy - r.top) / r.height * vb.h];
  };
  const zoomAt = (mx, my, w) => {
    const vb = opt.get(); w = clampW(w);
    opt.set({ x: mx - (mx - vb.x) * w / vb.w, y: my - (my - vb.y) * w / vb.w, w, h: w * boxRatio(svg) });
  };
  const zoomTo = (x, y, w) => { w = clampW(w); const hh = w * boxRatio(svg); opt.set({ x: x - w / 2, y: y - hh / 2, w, h: hh }); };
  const ptrs = new Map();
  let start = null; let moved = false; let lastTap = null;
  svg.addEventListener('pointerdown', (ev) => {
    if (!ptrs.size) moved = false;
    ptrs.set(ev.pointerId, [ev.clientX, ev.clientY]);
    start = { vb: { ...opt.get() }, ptrs: new Map(ptrs) };
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!ptrs.has(ev.pointerId) || !start) return;
    ptrs.set(ev.pointerId, [ev.clientX, ev.clientY]);
    const r = svg.getBoundingClientRect();
    if (ptrs.size === 1 && start.ptrs.size === 1) {
      const [sx, sy] = [...start.ptrs.values()][0];
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      if (!moved) { moved = true; svg.setPointerCapture(ev.pointerId); }
      const dx = (ev.clientX - sx) / r.width * start.vb.w; const dy = (ev.clientY - sy) / r.height * start.vb.h;
      opt.set({ ...start.vb, x: start.vb.x - dx, y: start.vb.y - dy });
    } else if (ptrs.size === 2 && start.ptrs.size === 2) {
      moved = true;
      const [a, b] = [...ptrs.values()]; const [a0, b0] = [...start.ptrs.values()];
      const k = Math.hypot(a0[0] - b0[0], a0[1] - b0[1]) / (Math.hypot(a[0] - b[0], a[1] - b[1]) || 1);
      const cx = start.vb.x + ((a0[0] + b0[0]) / 2 - r.left) / r.width * start.vb.w;
      const cy = start.vb.y + ((a0[1] + b0[1]) / 2 - r.top) / r.height * start.vb.h;
      const w = clampW(start.vb.w * k);
      // Follow the fingers' midpoint as well as their spread.
      const ratio = boxRatio(svg);
      const mx = ((a[0] + b[0]) / 2 - r.left) / r.width * w; const my = ((a[1] + b[1]) / 2 - r.top) / r.height * w * ratio;
      opt.set({ x: cx - mx, y: cy - my, w, h: w * ratio });
    }
  });
  const end = (ev) => {
    if (ev.type === 'pointerup' && ev.pointerType !== 'mouse' && !moved && ptrs.size === 1) {
      // Double tap on the map zooms in there.
      const now = Date.now();
      if (lastTap && now - lastTap.t < 320 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) < 30) {
        const [mx, my] = toMap(ev.clientX, ev.clientY); zoomAt(mx, my, opt.get().w / 2.5); lastTap = null;
      } else lastTap = { t: now, x: ev.clientX, y: ev.clientY };
    }
    ptrs.delete(ev.pointerId);
    start = ptrs.size ? { vb: { ...opt.get() }, ptrs: new Map(ptrs) } : null;
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  // A drag that ends over a base must not select it.
  svg.addEventListener('click', (ev) => { if (moved) { ev.stopPropagation(); ev.preventDefault(); } }, true);
  svg.addEventListener('dblclick', (ev) => { ev.preventDefault(); const [mx, my] = toMap(ev.clientX, ev.clientY); zoomAt(mx, my, opt.get().w / 2.5); });
  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const [mx, my] = toMap(ev.clientX, ev.clientY);
    // Trackpad pinch comes as ctrl+wheel with small deltas; scale smoothly.
    zoomAt(mx, my, opt.get().w * Math.exp(Math.max(-0.5, Math.min(0.5, ev.deltaY * (ev.ctrlKey ? 0.012 : 0.0018)))));
  }, { passive: false });
  return { zoomAt, zoomTo };
}

// One redraw per frame, however many pointer events come in.
function frameThrottle(fn) {
  let queued = false;
  return () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fn(); }); };
}

// An image that grows to full screen when held down (or tapped).
function zoomableImg(attrs, caption) {
  const img = h('img', { ...attrs, class: `${attrs.class || ''} zoomable`, draggable: 'false' });
  let timer = null;
  const open = () => {
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (ev) => { if (ev.key === 'Escape') close(); };
    const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-label': attrs.alt || 'Bild', onclick: close },
      h('img', { src: attrs.src, alt: attrs.alt || '' }),
      caption ? h('div', { class: 'lightbox-cap', onclick: (ev) => ev.stopPropagation() }, caption) : null,
      h('button', { class: 'lightbox-x', type: 'button', 'aria-label': 'Stäng', onclick: close }, '×'));
    document.body.appendChild(box);
    document.addEventListener('keydown', onKey);
  };
  img.addEventListener('pointerdown', () => { timer = setTimeout(() => { timer = null; open(); }, 380); });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  img.addEventListener('pointerup', cancel); img.addEventListener('pointerleave', cancel); img.addEventListener('pointercancel', cancel);
  img.addEventListener('contextmenu', (ev) => ev.preventDefault());
  img.addEventListener('click', (ev) => { ev.stopPropagation(); open(); });
  return img;
}

async function viewForces() {
  const loaded = await loadForcesView();
  if (!loaded) {
    return frag(h('header', { class: 'page-head' }, h('div', null, h('h1', { class: 'title-xl' }, 'Styrkor'))),
      forcesSeg(false), emptyState('Ingen lägesbild ännu. Den görs varje natt efter morgonrapporten kl. 03.'));
  }
  const { land, bases, byId, data, cat } = loaded;
  let vb = forcesUi.vb || { ...FULL };
  let { query, branch, onlyHit } = forcesUi;
  // The chosen base by id: the bases are new objects after each load.
  let selected = forcesUi.selected ? byId.get(forcesUi.selected) || null : null;

  const svg = svgEl('svg', { class: 'fmap', role: 'img', 'aria-label': 'Karta över ryska baser' });
  const lands = landLayers(land, (c) => (c.name === 'Russia' || c.name === 'Belarus' ? 'ru' : c.name === 'Sweden' ? 'se' : ''), () => redraw());
  const landG = lands.g;
  // Names under the bases, so a name never covers a base or takes its tap.
  const placesG = svgEl('g', { class: 'fplaces' });
  const labelsG = svgEl('g', { class: 'flabels' });
  const ptsG = svgEl('g');
  svg.append(landG, placesG, labelsG, ptsG);

  const search = h('input', { type: 'search', class: 'fsearch', placeholder: 'Sök: Su, Su-34, Iskander, S-400, marin …', autocomplete: 'off', enterkeyhint: 'search' });
  const sugg = h('div', { class: 'chips fsugg' });
  const chips = h('div', { class: 'chips fchips' });
  const info = h('p', { class: 'small muted' });
  const detail = h('div');
  const list = h('div');

  const matches = () => {
    const q = fnorm(query);
    return bases.filter((b) => (!branch || b.branch === branch) && (!onlyHit || b.status === 'anfallen')
      && (!q || b.hay.some((t) => t.includes(q))));
  };

  // Equipment, units and branches that match what is typed, with counts.
  function suggestions(hit) {
    const q = fnorm(query);
    if (!q) return [];
    const count = new Map();
    for (const b of hit) for (const t of b.equipment) if (fnorm(t).includes(q)) count.set(t, (count.get(t) || 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12);
  }

  // Version 3.54: down to ~8 km across, so bases at one airfield come apart.
  const MIN_W = FULL.w / 2000;
  const redraw = frameThrottle(() => draw());
  const pz = attachPanZoom(svg, { get: () => vb, set: (v) => { vb = v; redraw(); }, full: FULL, minW: MIN_W });
  const zoomTo = (x, y, w) => { pz.zoomTo(x, y, w); };
  const mini = miniMap(land, FULL, (x, y) => zoomTo(x, y, vb.w));
  const EUROPE = () => zoomTo(FX(36), FY(56), FX(68) - FX(4));

  function draw() {
    vb = fitView(vb, svg);
    Object.assign(forcesUi, { vb, query, branch, onlyHit, selected: selected?.id || null });
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    const hit = matches();
    // Sizes in screen pixels: px is map units per pixel.
    const px = vb.w / (svg.clientWidth || 360);
    lands.update(vb, px);
    mini.update(vb);
    mapPlaces(placesG, px, vb);
    ptsG.replaceChildren(); labelsG.replaceChildren();
    // Bases closer than ~30 px on screen gather into a group; the groups
    // come apart as you zoom in.
    const cell = px * 44;
    const groups = new Map();
    const pad = px * 40;
    for (const b of hit) {
      if (b.x < vb.x - pad || b.x > vb.x + vb.w + pad || b.y < vb.y - pad || b.y > vb.y + vb.h + pad) continue;
      const k = `${Math.floor(b.x / cell)}:${Math.floor(b.y / cell)}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(b);
    }
    const singles = []; const groupBoxes = [];
    for (const g of groups.values()) {
      if (g.length === 1 || vb.w <= MIN_W * 6) { singles.push(...g); continue; }
      const x = g.reduce((s2, b) => s2 + b.x, 0) / g.length; const y = g.reduce((s2, b) => s2 + b.y, 0) / g.length;
      const r = px * (9 + Math.sqrt(g.length) * 2.2);
      groupBoxes.push([x - r, y - r, x + r, y + r]);
      const node = svgEl('g', { class: `fclu${g.some((b) => b.status === 'anfallen') ? ' hit' : ''}`, tabindex: '0', role: 'button',
        'aria-label': `${g.length} baser, zooma in` });
      node.append(svgEl('circle', { cx: x, cy: y, r }), svgEl('text', { x, y: y + px * 4, 'font-size': px * 11 }, String(g.length)));
      node.addEventListener('click', () => zoomTo(x, y, Math.max(MIN_W, vb.w / 3)));
      ptsG.appendChild(node);
    }
    // Version 3.54: bases on (nearly) the same spot spread on a small ring
    // with a line to the true point, so each can be tapped.
    const spread = new Map();
    const near = px * 16;
    const used = new Set();
    for (const b of singles) {
      if (used.has(b)) continue;
      const bunch = singles.filter((o) => !used.has(o) && Math.hypot(o.x - b.x, o.y - b.y) < near);
      if (bunch.length < 2) continue;
      const cx = bunch.reduce((t, o) => t + o.x, 0) / bunch.length; const cy = bunch.reduce((t, o) => t + o.y, 0) / bunch.length;
      const rr = px * (14 + 3 * bunch.length);
      bunch.forEach((o, k) => {
        used.add(o);
        const a = (2 * Math.PI * k) / bunch.length - Math.PI / 2;
        spread.set(o, [cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
        ptsG.appendChild(svgEl('line', { class: 'fspider', x1: o.x, y1: o.y, x2: cx + rr * Math.cos(a), y2: cy + rr * Math.sin(a), 'stroke-width': px * 1.2 }));
      });
    }
    const at = (b) => spread.get(b) || [b.x, b.y];
    // Labels where they fit: the chosen base first, then attacked ones,
    // then those with known forces; never over another base or label.
    const rank = (b) => (b === selected ? 0 : b.status === 'anfallen' ? 1 : (b.curated || b.db_id) ? 2 : 3);
    const boxes = [...groupBoxes, ...singles.map((b) => { const [x, y] = at(b); return [x - px * 7, y - px * 7, x + px * 7, y + px * 7]; })];
    const free = (bx) => !boxes.some((o) => bx[0] < o[2] && bx[2] > o[0] && bx[1] < o[3] && bx[3] > o[1]);
    const labelled = new Set();
    for (const b of [...singles].sort((a, c) => rank(a) - rank(c))) {
      if (labelled.size >= 80) break;
      const [bxx, byy] = at(b);
      const w = px * (b.name.length * 6.4 + 4); const x0 = bxx + px * 9; const y0 = byy - px * 7;
      const bx = [x0, y0, x0 + w, y0 + px * 14];
      if (!free(bx)) continue;
      boxes.push(bx); labelled.add(b);
      labelsG.appendChild(svgEl('text', { class: 'flab', x: x0, y: byy + px * 4, 'font-size': px * 11.5, 'stroke-width': px * 3 }, b.name));
    }
    for (const b of singles) {
      const [, letter, colour] = FORCE_BRANCH[b.branch] || ['', '?', '#555'];
      const node = svgEl('g', { class: `fpt${b.status === 'anfallen' ? ' hit' : ''}${b === selected ? ' sel' : ''}${b.curated || b.db_id ? ' cur' : ''}`,
        tabindex: '0', role: 'button', 'aria-label': b.name });
      // A larger invisible circle makes the base easy to hit with a finger.
      const [bx2, by2] = at(b);
      node.append(svgEl('circle', { class: 'fhit', cx: bx2, cy: by2, r: px * (spread.has(b) ? 9 : 14) }),
        svgEl('circle', { cx: bx2, cy: by2, r: px * (b.curated || b.db_id ? 7 : 5), fill: colour }));
      if (b.curated || b.db_id) node.append(svgEl('text', { x: bx2, y: by2 + px * 3.3, 'font-size': px * 8.5 }, letter));
      node.addEventListener('click', () => select(b));
      ptsG.appendChild(node);
    }
    info.textContent = `${hit.length} av ${bases.length} baser · tryck på en grupp eller dubbeltryck för att zooma in`;
    const sg = suggestions(hit);
    sugg.replaceChildren(...sg.map(([t, n]) => h('button', { class: 'chip', type: 'button', onclick: () => { query = t; search.value = t; draw(); } }, `${t} · ${n}`)));
    list.replaceChildren(fnorm(query) && hit.length <= 40 ? h('div', { class: 'card list' }, hit.map((b) =>
      h('button', { class: 'row rowbtn', type: 'button', onclick: () => select(b) },
        h('span', { class: `fdot ${b.status}` }),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, b.name),
          h('span', { class: 'row-sub' }, [FORCE_BRANCH[b.branch]?.[0], b.equipment.join(', ')].filter(Boolean).join(' · '))),
        chevRight()))) : '');
    chips.replaceChildren(
      ...Object.entries(FORCE_BRANCH).map(([k, [label]]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(branch === k),
        onclick: () => { branch = branch === k ? null : k; draw(); } }, label)),
      h('button', { class: 'chip', type: 'button', 'aria-pressed': String(onlyHit), onclick: () => { onlyHit = !onlyHit; draw(); } }, 'Anfallna'));
  }

  function select(b, zoom = true) {
    selected = b;
    if (zoom && vb.w > FULL.w / 12) zoomTo(b.x, b.y, FULL.w / 16); else draw();
    const events = [...b.events].sort((a, c) => (a.date < c.date ? 1 : -1));
    const changes = [...b.changes].sort((a, c) => (a.date < c.date ? 1 : -1));
    const orig = b.original || { units: [], equipment: [] };
    const same = (x, y) => x.length === y.length && x.every((t) => y.includes(t));
    const changed = !same(orig.units, b.units) || !same(orig.equipment, b.equipment);
    const otherBase = (id) => byId.get(id)?.name || id;
    const age = ageNote([b.updated, statusDate(b.status_as_of)].filter(Boolean).sort().pop());
    // Version 3.54: short facts, status and attacks first; then what is
    // there - each system with a small picture and the number where a
    // source gives one - and the units; the links last.
    const kit = baseKit(b, cat);
    const obsB = observedFor(b, cat);
    const units = baseUnits(b, cat);
    const sv = b.survey && !b.survey.none ? b.survey : null;
    const about = b.description_sv || (sv && sv.summary_sv) || null;
    const attacks = events.filter((e) => e.kind === 'anfallen');
    const lastHit = attacks[0];
    const srcUrls = new Set((b.sources || []).map((x) => decodeURIComponent(x.url || '').toLowerCase()));
    const links = [...(b.sources || []).map((x) => externalButton(x.url, { outlet: x.outlet, date: x.accessed }, x.outlet || 'Källa')),
      sv && sv.source && !srcUrls.has(decodeURIComponent(sv.source.url || '').toLowerCase()) ? externalButton(sv.source.url, { outlet: sv.source.outlet }, sv.source.outlet) : null,
      b.source ? externalButton(b.source, { outlet: 'Wikidata' }, 'Wikidata') : null,
      b.image?.source_url ? externalButton(b.image.source_url, { outlet: 'Wikimedia Commons' }, 'Bild: Wikimedia Commons') : null].filter(Boolean);
    detail.replaceChildren(h('section', { class: 'card card-pad fdetail' },
      h('div', { class: 'fd-top' },
        h('div', { class: 'fd-head' },
          h('div', { class: 'coa-head-row' },
            h('span', { class: `fstatus ${b.status}`, style: age?.stale ? 'opacity:.55' : null }, FORCE_STATUS[b.status]),
            age ? h('span', { class: 'small muted' }, age.text) : null),
          h('h2', { class: 'coa-title' }, b.name, b.name_ru ? h('span', { class: 'small muted' }, ` · ${b.name_ru}`) : null),
          h('p', { class: 'small muted' }, [FORCE_BRANCH[b.branch]?.[0], COUNTRY_FORCES[b.country] || countryName(b.country), b.military_district].filter(Boolean).join(' · '))),
        b.image?.file ? zoomableImg({ class: 'fd-thumb', src: `/forces/img/${b.image.file}`, alt: b.name, loading: 'lazy' },
          `${b.name} · Bild: ${latin(b.image.author) || 'okänd'} · ${b.image.license || ''}`) : null),
      about ? h('p', { class: 'body-sm' }, about) : null,
      h('div', { class: 'fd-facts' },
        h('div', null, h('span', { class: 'fd-k' }, 'Status'), h('span', null, b.status === 'anfallen' && lastHit ? `Anfallen ${dateShort(lastHit.date)}` : (b.status_sv && !/^anfallen/.test(b.status_sv) ? b.status_sv : FORCE_STATUS[b.status]))),
        h('div', null, h('span', { class: 'fd-k' }, 'Senaste anfall'), h('span', null, lastHit ? `${dateShort(lastHit.date)} ${lastHit.date.slice(0, 4)}` : 'Inget känt')),
        h('div', null, h('span', { class: 'fd-k' }, 'Bestyckning'), h('span', null, kit.length ? plural(kit.length, 'system', 'system') : 'Okänd')),
        h('div', null, h('span', { class: 'fd-k' }, 'Förband'), h('span', null, units.length ? String(units.length) : 'Okända'))),
      events.length ? h('div', null, h('h3', { class: 'fsub' }, 'Anfall och uppföljningar'),
        h('ul', { class: 'coa-signs' }, events.map((e) => h('li', { class: `coa-sign ${e.kind === 'anfallen' ? 'obs' : 'part'}` },
          h('i'), h('span', null, h('b', null, `${dateShort(e.date)} ${e.date.slice(0, 4)}${e.kind === 'uppföljning' ? ', uppföljning' : ''}: `), e.text_sv,
            firmsLine(e.firms),
            ' ', forceSources(e.sources), e.kind === 'anfallen' ? [' ', firmsButton(b.lat, b.lon, e.date)] : null))))) : null,
      h('div', null, h('h3', { class: 'fsub' }, 'Bestyckning'),
        kit.length ? h('div', { class: 'card list fkit' }, kit.map((k) => {
          const img = k.sys && k.sys.image && k.sys.image.file;
          const inner = [img ? h('img', { class: 'fkit-img', src: `/forces/img/${img}`, alt: '', loading: 'lazy' }) : h('span', { class: 'fkit-img fkit-none', 'aria-hidden': 'true' }, (k.name || '?').slice(0, 2)),
            h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, k.name),
              h('span', { class: 'row-sub' }, [k.sys && (k.sys.role_sv || k.sys.category_sv), k.via.length ? `via ${k.via.join(', ')}` : null].filter(Boolean).join(' · '))),
            k.obs ? h('span', { class: 'fkit-n fkit-obs', title: `Satellitbild ${k.obsDate}` }, k.obs, h('small', null, `satellit ${monthYear(k.obsDate)}`))
              : h('span', { class: 'fkit-n' }, k.count ? k.count : '–', k.count && sv && sv.as_of ? h('small', null, `Wikipedia ${sv.as_of}`) : null),
            k.id ? chevRight() : null];
          return k.id ? h('a', { class: 'row fkit-row', href: `#/styrkor?sys=${encodeURIComponent(k.id)}` }, ...inner)
            : h('button', { class: 'row fkit-row', type: 'button', onclick: () => { query = k.name; search.value = k.name; draw(); } }, ...inner);
        })) : h('p', { class: 'small muted' }, 'Ingen bestyckning känd från källorna än.'),
        obsB ? h('p', { class: 'small fd-obs' }, h('b', null, `Satellitbild ${dateShort(obsB.date)} ${obsB.date.slice(0, 4)}: `),
          obsB.note ? `${obsB.note} ` : '', externalButton(obsB.source.url, { outlet: obsB.source.outlet, date: obsB.date }, obsB.source.outlet),
          obsB.partisan ? h('span', { class: 'muted' }, ' · partsinlaga') : null) : null,
        kit.length ? h('p', { class: 'small muted' }, 'Antal från satellitbilder (datum och källa ovan) eller Wikipedia via veckoläsningen; annars –. Ögonblicksbilder från öppna källor: planen flyttas ofta mellan baser.') : null),
      units.length ? h('div', null, h('h3', { class: 'fsub' }, 'Förband'), h('div', { class: 'chips' }, units.map((u) => u.id
        ? h('a', { class: 'chip', href: `#/styrkor?unit=${encodeURIComponent(u.id)}` }, u.name)
        : h('span', { class: 'chip static' }, u.name)))) : null,
      changed ? h('p', { class: 'small muted' }, h('b', null, 'Ursprungligt underlag: '),
        [orig.units.join(', '), orig.equipment.join(', ')].filter(Boolean).join(' · ') || 'inget') : null,
      changes.length ? h('div', null, h('h3', { class: 'fsub' }, 'Ändringar i styrkan'),
        h('ul', { class: 'coa-signs' }, changes.map((c) => h('li', { class: 'coa-sign part' }, h('i'),
          h('span', null, h('b', null, `${dateShort(c.date)}: ${forceChangeText(c)}`),
            c.to_base ? ` → ${otherBase(c.to_base)}` : '', c.from_base ? ` (från ${otherBase(c.from_base)})` : '',
            h('br'), c.text_sv, ' ', forceSources(c.sources)))))) : null,
      osintBlock(b.osint),
      !about && !kit.length && !units.length
        ? h('p', { class: 'small muted' }, sv ? 'Bara position och typ är kända.' : 'Bara position och typ är kända än. Veckosökningen läser basens Wikipedia-artikel inom en vecka.') : null,
      h('div', null, h('h3', { class: 'fsub' }, 'Länkar'),
        h('p', { class: 'small muted' }, `${b.lat.toFixed(3)}° N, ${b.lon.toFixed(3)}° E`, sv ? ` · Wikipedia läst ${dateShort(sv.date)}${sv.as_of ? `, uppgifterna avser ${sv.as_of}` : ''}` : ''),
        links.length ? h('div', { class: 'chips' }, links) : null,
        h('p', { class: 'small muted' }, 'Från öppna källor, inte verifierat.'))));
    if (zoom) detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  search.value = query;
  search.addEventListener('input', () => { query = search.value; draw(); });
  const centre = () => [vb.x + vb.w / 2, vb.y + vb.h / 2];
  const tools = h('div', { class: 'fmap-tools' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma in', onclick: () => zoomTo(...centre(), vb.w / 1.6) }, '+'),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma ut', onclick: () => zoomTo(...centre(), vb.w * 1.6) }, '−'),
    h('button', { class: 'chip', type: 'button', onclick: EUROPE }, 'Europa'),
    h('button', { class: 'chip', type: 'button', onclick: () => zoomTo(FULL.x + FULL.w / 2, FULL.y + FULL.h / 2, FULL.w) }, 'Hela kartan'));
  if (selected) select(selected, false); else draw();
  requestAnimationFrame(() => draw());

  // The latest night: what was found, each base a tap away.
  const night = (data.nights || []).at(-1);
  const baseBtn = (id) => { const b = byId.get(id); return b ? h('a', { href: '#/styrkor', onclick: (ev) => { ev.preventDefault(); select(b); } }, b.name) : id; };
  const nightRows = night ? [
    ...night.attacks.map((e) => h('li', { class: 'coa-sign obs' }, h('i'), h('span', null, h('b', null, 'Anfall: '), baseBtn(e.base), ` (${dateShort(e.date)}). `, e.text_sv, ' ', forceSources(e.sources)))),
    ...night.follow_ups.map((e) => h('li', { class: 'coa-sign part' }, h('i'), h('span', null, h('b', null, 'Uppföljning: '), baseBtn(e.base), '. ', e.text_sv, ' ', forceSources(e.sources)))),
    ...night.changes.map((c) => h('li', { class: 'coa-sign part' }, h('i'), h('span', null, h('b', null, `${forceChangeText(c)}: `), baseBtn(c.base),
      c.to_base ? [' → ', baseBtn(c.to_base)] : '', '. ', c.text_sv, ' ', forceSources(c.sources)))),
    ...night.other.map(otherStrikeRow),
  ] : [];
  // The week's other strikes, the latest night's already above.
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const otherWeek = (data.nights || []).slice(0, -1).filter((n) => n.date >= weekAgo).reverse().flatMap((n) => n.other || []);
  const counts = { anfallen: 0, aktiv: 0, 'okänd': 0 };
  for (const b of bases) counts[b.status] += 1;

  return frag(
    h('header', { class: 'page-head' }, h('div', null,
      h('div', { class: 'kicker' }, `Lägesbild ${dateShort(data.date)}`),
      h('h1', { class: 'title-xl' }, 'Ryska styrkor'))),
    forcesSeg(false),
    // Folded to their headings so the map fits on the first screen; a tap opens them.
    night ? foldCard('night', `Senaste dygnet (natten till ${dateShort(night.date)})`, nightRows.length ? plural(nightRows.length, 'notering', 'noteringar') : null,
      night.summary_sv ? h('p', { class: 'body-sm' }, night.summary_sv) : null,
      nightRows.length ? h('ul', { class: 'coa-signs' }, nightRows) : h('p', { class: 'small muted' }, 'Inget nytt rapporterat om baserna eller styrkorna.')) : null,
    otherWeek.length ? foldCard('other', 'Andra anfall i Ryssland och ockuperade områden, senaste veckan', String(otherWeek.length),
      h('p', { class: 'small muted' }, 'Raffinaderier, depåer, fabriker, hamnar och andra mål utanför baslistan. Satellitkartan visar NASA:s brandpunkter på platsen dagen för anfallet och dagen efter.'),
      h('ul', { class: 'coa-signs' }, otherWeek.map(otherStrikeRow))) : null,
    oryxCard(data.oryx),
    h('p', { class: 'small muted' }, `${bases.length} baser: ${counts.anfallen} anfallna senaste 30 dagarna, ${counts.aktiv} med kända förband, ${counts['okänd']} bara position.`),
    search, sugg, chips,
    h('div', { class: 'fmap-wrap card' }, svg, tools, mini.svg),
    h('div', { class: 'flegend small muted' },
      Object.values(FORCE_BRANCH).map(([label, letter, colour]) => h('span', null, h('b', { class: 'fdot', style: `background:${colour}` }, letter), label)),
      h('span', null, h('b', { class: 'fdot anfallen' }), 'Anfallen senaste 30 dagarna')),
    info, detail, list,
    h('p', { class: 'notice' }, 'Uppdateras varje natt efter morgonrapporten. AI läser senaste dygnets öppna rapportering (inte rysk statsmedia) och noterar anfall mot baser, uppföljningar och ändringar i förband och materiel, alltid med källa. ',
      'Baspositioner från Wikidata och grunddatabasen; förband och materiel utgår från öppna källor (Wikipedia, ukrainska och västliga medier). Tryck på ett förband eller ett system för mer. Bilder från Wikimedia Commons under fri licens. Inte verifierat. Påverkar inte index.'));
}

// A card folded to its heading (Styrkor); remembers being open while the app runs.
const foldOpen = new Set();
function foldCard(key, title, count, ...body) {
  const d = h('details', { class: 'card fold', open: foldOpen.has(key) || null,
    ontoggle: (ev) => { if (ev.currentTarget.open) foldOpen.add(key); else foldOpen.delete(key); } },
  h('summary', null, h('h2', { class: 'fsub fold-h' }, title), count ? h('span', { class: 'small muted' }, count) : null, chevDown()),
  h('div', { class: 'fold-body' }, ...body));
  return d;
}

// ---------------------------------------------------------------- strike map (Version 3.13)
// Russia's air attacks on Ukraine, night by night, from the Kaggle dataset
// built on the Ukrainian Air Force's reports (src/strikes.py). Schematic:
// a curved trail from each launch area to each target region, coloured by
// weapon kind and as wide as the number launched. The real flight paths
// are not in the data.
const STRIKE_KIND = { 'drönare': ['Drönare', '#C2410C'], kryssningsrobot: ['Kryssningsrobotar', '#7C3AED'], 'ballistisk robot': ['Ballistiska robotar', '#B91C1C'], 'övrigt': ['Övrigt', '#6B7280'] };
const strikesUi = { date: null, kind: null, vb: null };

// The weapon catalogue (webapp/public/forces/systems.json): pictures and
// performance. Missing until the database is in; the cards then show text.
let systemsCat = null;
async function loadSystems() {
  if (!systemsCat) {
    try {
      const r = await fetch('/forces/systems.json');
      const j = r.ok ? await r.json() : [];
      systemsCat = new Map((Array.isArray(j) ? j : j.systems || []).map((x) => [x.id, x]));
    } catch { systemsCat = new Map(); }
  }
  return systemsCat;
}

// Version 3.35: one card per weapon line of the Air Force's report, not
// per weapon type: a line often names several types with one figure
// ("S-400 and Iskander-M/KN-23 and 3M22 Zircon: 4"), and counting it under
// each type made 16 out of 4. Lines with the same weapons in a night (two
// waves) are added together; the figure shows once, the types beside it.
function weaponGroups(rows) {
  const groups = new Map();
  for (const r of rows) {
    const ids = r.systems || [];
    const key = ids.length ? ids.slice().sort().join('+') : `model:${r.model}`;
    const g = groups.get(key) || { ids, model: r.model, kind: r.kind, launched: 0, destroyed: 0, destroyedKnown: true };
    g.launched += r.launched || 0;
    if (r.destroyed == null) g.destroyedKnown = false; else g.destroyed += r.destroyed;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.launched - a.launched);
}

function weaponCard(g, systems) {
  const syss = g.ids.map((id) => systems.get(id)).filter(Boolean);
  const name = syss.length ? syss.map((x) => x.name).join(' · ') : (g.model === 'Unknown UAV' ? 'Okänd drönare' : g.model);
  const withImg = syss.find((x) => x.image && x.image.file);
  const img = withImg ? (withImg.image.file.startsWith('/') ? withImg.image.file : `/forces/img/${withImg.image.file}`) : null;
  const more = h('div', { class: 'swmore', hidden: true },
    syss.length > 1 ? h('p', { class: 'small muted' }, 'Rapporten anger ett antal för typerna tillsammans; fördelningen mellan dem anges inte.') : null,
    syss.length ? syss.map((x) => h('div', null,
      syss.length > 1 ? h('h4', { class: 'fsub' }, x.name) : null,
      x.description_sv ? h('p', { class: 'body-sm' }, x.description_sv) : h('p', { class: 'small muted' }, 'Ingen beskrivning än.'),
      Object.keys(x.key_figures || {}).length ? h('dl', { class: 'swfig' }, Object.entries(x.key_figures).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])) : null,
      x.image ? h('p', { class: 'small muted' }, `Bild: ${latin(x.image.author) || 'okänd'}, ${x.image.license || ''}. `,
        x.image.source_url ? externalButton(x.image.source_url, { outlet: 'Wikimedia Commons' }, 'Commons') : null) : null))
      : h('p', { class: 'small muted' }, 'Typen anges inte i rapporten.'));
  const toggle = () => { more.hidden = !more.hidden; };
  const figure = `${g.launched} avfyrade${g.destroyedKnown ? ` · ${g.destroyed} nedskjutna` : ''}`;
  return h('div', { class: 'swcard card', role: 'button', tabindex: '0', onclick: toggle, onkeydown: (ev) => { if (ev.key === 'Enter') toggle(); } },
    img ? zoomableImg({ src: img, alt: withImg.name, loading: 'lazy' }, `${withImg.name} · Bild: ${latin(withImg.image.author) || 'okänd'} · ${withImg.image.license || ''}`)
      : h('div', { class: 'swnoimg' }, name.slice(0, 2)),
    h('div', { class: 'swbody' },
      h('div', { class: 'row-title' }, name),
      h('div', { class: 'small' }, h('b', null, figure)),
      h('div', { class: 'small muted' }, [syss.length === 1 ? syss[0].category_sv : (STRIKE_KIND[g.kind] || [])[0], syss.length > 1 ? `${syss.length} typer, ett antal` : null].filter(Boolean).join(' · ')),
      more));
}

async function viewStrikes() {
  const [land, data, systems] = await Promise.all([
    forcesLand || fetch('/forces/countries.json').then((r) => { if (!r.ok) throw new Error(`countries: ${r.status}`); return r.json(); }),
    loadStrikes(), loadSystems()]);
  forcesLand = land;
  const head = h('header', { class: 'page-head' }, h('div', null,
    h('div', { class: 'kicker' }, data ? `Uppdaterad ${dateShort(data.date)}` : 'Anfall mot Ukraina'),
    h('h1', { class: 'title-xl' }, 'Ryska styrkor')));
  if (!data || !data.days.length) return frag(head, forcesSeg(true), emptyState('Inga anfallsdata ännu. De hämtas varje morgon efter rapporten kl. 03.'));

  let day = data.days.find((d) => d.date === strikesUi.date) || data.days[0];
  let kind = strikesUi.kind;
  const view = { x: FX(21), y: FY(57.5), w: FX(50) - FX(21), h: FY(42.5) - FY(57.5) };
  const svg = svgEl('svg', { class: 'fmap smap', role: 'img', 'aria-label': 'Karta över nattens anfall', viewBox: `${view.x} ${view.y} ${view.w} ${view.h}` });
  const lands = landLayers(land.countries, (c) => (c.name === 'Russia' || c.name === 'Belarus' ? 'ru' : c.name === 'Ukraine' ? 'ua' : ''), () => redraw());
  const landG = lands.g;
  const placesG = svgEl('g', { class: 'fplaces' });
  const trailsG = svgEl('g');
  svg.append(landG, placesG, trailsG);
  let vb = strikesUi.vb || { ...view };
  let u = vb.w / 100;
  const redraw = frameThrottle(() => draw());
  const pz = attachPanZoom(svg, { get: () => vb, set: (v) => { vb = v; redraw(); }, full: view, minW: view.w / 12, maxW: view.w * 1.6 });
  const nights = h('div', { class: 'chips seg-tight' });
  const kinds = h('div', { class: 'chips' });
  const totals = h('div', { class: 'stotals' });
  const prelim = h('div');
  let assumedFrom = null;   // the night whose launch areas were borrowed (Version 3.34)
  const list = h('div');
  const weapons = h('div');

  function draw() {
    vb = fitView(vb, svg);
    Object.assign(strikesUi, { date: day.date, kind, vb });
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    u = vb.w / 100;
    lands.update(vb, vb.w / (svg.clientWidth || 360));
    mapPlaces(placesG, vb.w / (svg.clientWidth || 360), vb);
    trailsG.replaceChildren();
    const rows = day.rows.filter((r) => !kind || r.kind === kind);
    const launches = new Map(); const targets = new Map();
    // The Air Force's report often splits one attack over rows: one with
    // the launch areas and target "Ukraine", regional ones with the target
    // regions and no launch area. Within a night and weapon kind, a row
    // missing one side takes the other rows' places - drawn as inferred.
    const byKind = {};
    for (const r of rows) {
      const k = byKind[r.kind] ||= { from: new Map(), to: new Map() };
      for (const a of r.from) k.from.set(a.name, a);
      for (const b of r.to) k.to.set(b.name, b);
    }
    // Version 3.34: a night with no launch area at all for a weapon kind
    // (the preliminary nights from news, 8-12 Nov) draws its trails from the
    // launch areas of the latest night that has them, as assumed (dashed),
    // and says so under the map - rather than drawing nothing.
    assumedFrom = null;
    for (const [k, v] of Object.entries(byKind)) {
      if (v.from.size) continue;
      const src = data.days.find((d) => d !== day && d.date < day.date && d.rows.some((x) => x.kind === k && x.from.length));
      if (!src) continue;
      for (const x of src.rows) if (x.kind === k) for (const a of x.from) v.from.set(a.name, a);
      assumedFrom = src.date;
    }
    rows.forEach((r, i) => {
      const inferred = !r.from.length || !r.to.length;
      r = { ...r, from: r.from.length ? r.from : [...byKind[r.kind].from.values()], to: r.to.length ? r.to : [...byKind[r.kind].to.values()] };
      const colour = (STRIKE_KIND[r.kind] || STRIKE_KIND['övrigt'])[1];
      const width = u * (0.15 + Math.min(0.7, Math.sqrt((r.launched || 1) / Math.max(1, r.from.length * Math.max(1, r.to.length))) * 0.06));
      for (const b of r.to) targets.set(b.name, b);
      for (const a of r.from) {
        launches.set(a.name, a);
        // No target region in the report: a short fading trail pointing
        // into Ukraine, not a line to a made-up target.
        if (!r.to.length) {
          const [x1, y1] = [FX(a.lon), FY(a.lat)];
          const [ux, uy] = [FX(31.4), FY(49.0)];
          const k = Math.min(0.55, (u * 22) / (Math.hypot(ux - x1, uy - y1) || 1));
          const d = `M${x1} ${y1}L${x1 + (ux - x1) * k} ${y1 + (uy - y1) * k}`;
          trailsG.append(svgEl('path', { d, class: 'strail open', stroke: colour, 'stroke-width': width, style: `animation-delay:${(i % 6) * 0.35}s` }));
          continue;
        }
        for (const b of r.to) {
          const [x1, y1, x2, y2] = [FX(a.lon), FY(a.lat), FX(b.lon), FY(b.lat)];
          const len = Math.hypot(x2 - x1, y2 - y1);
          const bend = (i % 2 ? 1 : -1) * len * 0.18;
          const cx = (x1 + x2) / 2 - (y2 - y1) / len * bend; const cy = (y1 + y2) / 2 + (x2 - x1) / len * bend;
          const d = `M${x1} ${y1}Q${cx} ${cy} ${x2} ${y2}`;
          trailsG.append(svgEl('path', { d, class: 'strail-bg', stroke: colour, 'stroke-width': width * 2.4 }),
            svgEl('path', { d, class: `strail${inferred ? ' inferred' : ''}`, stroke: colour, 'stroke-width': width, style: `animation-delay:${(i % 6) * 0.35}s` }));
        }
      }
    });
    for (const b of targets.values()) trailsG.append(svgEl('circle', { class: 'starget', cx: FX(b.lon), cy: FY(b.lat), r: u * 1.1 }));
    for (const a of launches.values()) {
      const [x, y] = [FX(a.lon), FY(a.lat)];
      trailsG.append(svgEl('path', { class: 'slaunch', d: `M${x} ${y - u * 1.2}L${x + u} ${y + u * 0.7}L${x - u} ${y + u * 0.7}Z` }),
        svgEl('text', { class: 'flab', x: x + u * 1.4, y: y + u * 0.4, 'font-size': u * 1.6, 'stroke-width': u * 0.4 }, a.name));
    }
    nights.replaceChildren(...data.days.map((d) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(d === day),
      title: d.preliminary ? 'Preliminär, ur nyhetsrubriker' : null,
      onclick: () => { day = d; draw(); } }, dateShort(d.date) + (d.preliminary ? '*' : ''))));
    // A night the dataset does not cover yet (it is updated about weekly):
    // read from news headlines quoting the Air Force, totals only.
    prelim.replaceChildren(day.preliminary ? h('p', { class: 'notice' },
      'Preliminär natt (*): siffrorna kommer ur nyheter som citerar ukrainska flygvapnet och ersätts av den fullständiga rapporten när Kaggle-datasetet uppdateras. ',
      assumedFrom ? h('b', null, `Startplatserna nämndes inte – de streckade spåren utgår från de senast kända startområdena (${dateShort(assumedFrom)}) och är antagna. `) : null,
      ...(day.sources || []).slice(0, 4).map((src, i) => frag(i ? ', ' : 'Källor: ', externalButton(src.url, { outlet: src.outlet }, src.outlet || 'källa'))))
      : '');
    kinds.replaceChildren(...Object.entries(STRIKE_KIND).filter(([k]) => day.totals[k]).map(([k, [label, colour]]) =>
      h('button', { class: 'chip', type: 'button', 'aria-pressed': String(kind === k), onclick: () => { kind = kind === k ? null : k; draw(); } },
        h('b', { class: 'fdot', style: `background:${colour}` }), ` ${label}`)));
    totals.replaceChildren(...Object.entries(day.totals).map(([k, t]) => h('div', { class: 'stotal' },
      h('div', { class: 'stotal-n', style: `color:${(STRIKE_KIND[k] || STRIKE_KIND['övrigt'])[1]}` }, String(t.launched)),
      h('div', { class: 'small' }, (STRIKE_KIND[k] || STRIKE_KIND['övrigt'])[0]),
      h('div', { class: 'small muted' }, t.launched ? (t.destroyed_partial ? `minst ${t.destroyed} nedskjutna` : `${t.destroyed} nedskjutna (${Math.round(100 * t.destroyed / t.launched)} %)`) : ''))));
    const groups = weaponGroups(rows);
    weapons.replaceChildren(groups.length ? h('section', null, h('h2', { class: 'fsub' }, 'Vapnen den här natten'),
      h('div', { class: 'swgrid' }, groups.map((g) => weaponCard(g, systems)))) : '');
    list.replaceChildren(h('div', { class: 'card list' }, rows.map((r) => h('div', { class: 'row' },
      h('b', { class: 'fdot', style: `background:${(STRIKE_KIND[r.kind] || STRIKE_KIND['övrigt'])[1]}` }),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, `${r.launched ?? '?'} × ${r.model}`, r.destroyed != null ? h('span', { class: 'muted' }, ` · ${r.destroyed} nedskjutna`) : ''),
        h('span', { class: 'row-sub' }, `Från ${r.launch_place || 'okänt'}${r.carrier ? ` (${r.carrier})` : ''} → `
          + (r.unspecified ? 'mål ej angivet (hela Ukraina)' : (r.target_main || r.target || 'okänt'))
          + (r.hits != null ? ` · träff på ${r.hits} platser` : '') + (r.hidden ? ' · antal ej angivet' : '')))))));
  }
  draw();
  requestAnimationFrame(() => draw());

  return frag(head, forcesSeg(true),
    h('p', { class: 'hint' }, 'Natt för natt: vad Ryssland avfyrade mot Ukraina, varifrån och mot vilka regioner. Spåren är schematiska.'),
    nights, totals, prelim, kinds,
    h('div', { class: 'fmap-wrap card' }, svg, h('div', { class: 'fmap-tools' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma in', onclick: () => pz.zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w / 1.6) }, '+'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma ut', onclick: () => pz.zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w * 1.6) }, '−'),
      h('button', { class: 'chip', type: 'button', onclick: () => pz.zoomTo(view.x + view.w / 2, view.y + view.h / 2, view.w) }, 'Hela Ukraina'))),
    weapons,
    h('div', { class: 'flegend small muted' }, h('span', null, h('b', { class: 'slegend-launch' }), 'Avfyrningsområde'),
      h('span', null, h('b', { class: 'fdot starget-dot' }), 'Målregion'),
      h('span', null, h('b', { class: 'slegend-open' }), 'Mål ej angivet i rapporten'),
      h('span', null, h('b', { class: 'slegend-inf' }), 'Härlett: avfyrning och mål från olika rader i rapporten')),
    list,
    h('p', { class: 'notice' }, 'Källa: ukrainska flygvapnets dagliga rapporter, sammanställda i ', externalButton(data.source.url, { outlet: 'Kaggle' }, 'Kaggle-datasetet'),
      '. Visar de senaste 30 nätterna och uppdateras varje morgon. Siffrorna är Ukrainas egna och inte oberoende verifierade. Platserna är ungefärliga och spåren visar riktning, inte verklig flygväg. Påverkar inte index.'));
}

// ---------------------------------------------------------------- Karta
// Version 3.40: a heat map of the logged events on a real map of Europe.
// A country is coloured by how many events named it in the chosen period
// (from-to, or moved with the slider); a tap lists its events, each a link
// to the event and its articles. Events name countries (ISO alpha-2), not
// places, so this is step 1: countries, not points.
const A2_NUM = {
  NO: '578', SE: '752', FI: '246', DK: '208', EE: '233', LV: '428', LT: '440', PL: '616', DE: '276', BY: '112',
  UA: '804', RU: '643', SK: '703', RO: '642', MD: '498', GB: '826', FR: '250', BE: '056', NL: '528', IS: '352',
  BG: '100', HU: '348', CZ: '203', AT: '040', IT: '380', ES: '724', TR: '792', GE: '268', AM: '051', AZ: '031',
  GR: '300', PT: '620', IE: '372', CH: '756', HR: '191', RS: '688', SI: '705', GL: '304', BA: '070', ME: '499',
  MK: '807', AL: '008', LU: '442', CY: '196', MT: '470', KZ: '398',
};
const NUM_A2 = Object.fromEntries(Object.entries(A2_NUM).map(([a, n]) => [n, a]));
Object.assign(COUNTRY, { CA: 'Kanada', IL: 'Israel', SA: 'Saudiarabien', AU: 'Australien', KR: 'Sydkorea', SY: 'Syrien', QA: 'Qatar', EG: 'Egypten', PK: 'Pakistan', BR: 'Brasilien', VE: 'Venezuela', CU: 'Kuba', ZA: 'Sydafrika', LY: 'Libyen', SD: 'Sudan', ML: 'Mali', BA: 'Bosnien och Hercegovina', ME: 'Montenegro', MK: 'Nordmakedonien', AL: 'Albanien', LU: 'Luxemburg', CY: 'Cypern', MT: 'Malta' });
const HEAT_VIEW = { x: FX(-12), y: FY(71.5), w: FX(46) - FX(-12), h: FY(34) - FY(71.5) };
const mapUi = { from: null, to: null, sel: null, place: null, mode: 'land', vb: null };

// ---- Version 3.41: places for the points. Events name countries, not
// places, so the places are found in the event's own text: a town from
// Natural Earth (forces/places.json) in one of the event's countries,
// named in its title, summary or facts. A capital counts only where the
// text puts something in or at it ("i Moskva", "attack on Kyiv"), since
// "Moscow says" is the government, not the place. A name inside a longer
// one found in the same text ("Rostov" in "Rostov-on-Don") is dropped.
let placesData = null;
function loadPlaces() {
  if (!placesData) {
    placesData = fetch('/forces/places.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j) return null;
      const byC = new Map();
      j.places.forEach(([names, iso, lat, lon, pop, cap], i) => {
        if (!byC.has(iso)) byC.set(iso, []);
        byC.get(iso).push({ id: `p${i}`, name: names[0], names, iso, lat, lon, pop, cap: !!cap,
          res: names.map((n) => new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu')) });
      });
      return byC;
    }).catch(() => null);
  }
  return placesData;
}
const LOCATIVE = /(?:\b(?:in|at|near|outside|over|on|against|around|into|toward|towards|i|vid|nära|utanför|över|mot|kring|runt)\s+$)/i;
const LOCATIVE_AFTER = /^(?:[- ]?(?:region|oblast|area|airport|harbou?r|port|regionen|området|flygplats|hamn)|s?\b(?:-regionen|-området))/i;
const eventPlaceCache = new WeakMap();
function eventPlaces(e, byC) {
  if (eventPlaceCache.has(e)) return eventPlaceCache.get(e);
  // Version 3.44: the sweep names the places (e.places) since 16 Nov; those
  // that the place list knows are used as they are, the text only when none is.
  if (Array.isArray(e.places) && e.places.length) {
    const found = [];
    for (const p of e.places) {
      const name = String(p && p.name || '').toLowerCase();
      const pool = byC.get(String(p && p.country || '').toUpperCase()) || [...byC.values()].flat();
      const pl = name && pool.find((x) => x.names.some((n) => n.toLowerCase() === name));
      if (pl && !found.includes(pl)) found.push(pl);
    }
    if (found.length) { eventPlaceCache.set(e, found); return found; }
  }
  const known = Array.isArray(e.known_sv) ? e.known_sv.map((k) => (typeof k === 'string' ? k : k && k.text) || '') : [];
  const text = [e.title, e.title_sv, e.summary_sv, e.detail, ...known].filter(Boolean).join(' \n ');
  const hits = [];
  for (const c of new Set(e.countries)) {
    for (const pl of byC.get(c) || []) {
      for (const re of pl.res) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text))) {
          const at = m.index; const end = at + m[0].length;
          if (pl.cap && !LOCATIVE.test(text.slice(Math.max(0, at - 14), at)) && !LOCATIVE_AFTER.test(text.slice(end, end + 12))) continue;
          hits.push({ pl, at, end });
        }
      }
    }
  }
  const keep = hits.filter((x) => !hits.some((y) => y !== x && y.at <= x.at && y.end >= x.end && (y.end - y.at) > (x.end - x.at)));
  const out = [...new Map(keep.map((x) => [x.pl.id, x.pl])).values()];
  eventPlaceCache.set(e, out);
  return out;
}

async function viewMap(q) {
  const [index, land, byC] = await Promise.all([loadIndex(),
    forcesLand || fetch('/forces/countries.json').then((r) => (r.ok ? r.json() : null)).catch(() => null), loadPlaces()]);
  if (land) forcesLand = land;
  ensureScope(index);
  if (!index.length) return emptyState('Inga rapporter ännu.');
  const reports = await loadAllReports();
  if (!reports.length) return emptyState('Inga rapporter ännu.');
  const first = reports.at(-1).date; const last = reports[0].date;
  const dayIx = (d) => Math.round((Date.parse(d) - Date.parse(first)) / 864e5);
  const days = dayIx(last);
  const clampD = (d) => (d < first ? first : d > last ? last : d);
  const isD = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  // Old links: ?p=7|30|all&c=XX.
  const p = q.get('p');
  let from = isD(q.get('from')) ? q.get('from') : p === 'all' ? first : p === '30' ? addDays(last, -29) : mapUi.from || addDays(last, -29);
  let to = isD(q.get('to')) ? q.get('to') : (p ? last : mapUi.to || last);
  from = clampD(from); to = clampD(to); if (from > to) [from, to] = [to, from];
  let sel = q.get('c') || (q.get('pl') ? null : mapUi.sel);
  let selPlace = q.get('pl') || (q.get('c') ? null : mapUi.place);
  let mode = q.get('m') === 'p' || (!q.get('m') && mapUi.mode === 'p' && byC) ? 'p' : 'land';
  if (!byC) mode = 'land';

  const svg = svgEl('svg', { class: 'hmap fmap', role: 'img', 'aria-label': 'Karta över Europa med händelser',
    viewBox: `${HEAT_VIEW.x} ${HEAT_VIEW.y} ${HEAT_VIEW.w} ${HEAT_VIEW.h}` });
  const landG = svgEl('g'); const labels = svgEl('g', { class: 'hmap-labels' }); const dots = svgEl('g', { class: 'hdots' });
  svg.append(landG, labels, dots);
  const paths = new Map();   // alpha-2 -> [path]
  if (land) {
    for (const c of land.countries) {
      const a2 = NUM_A2[c.id];
      let best = null; let bestN = 0;
      const d = c.rings.map((r) => {
        if (r.length > bestN) { bestN = r.length; best = r; }
        return `M${r.map(([lon, lat]) => `${FX(lon).toFixed(1)} ${FY(lat).toFixed(1)}`).join('L')}Z`;
      }).join('');
      const el = svgEl('path', { d, class: 'hland' });
      if (a2) {
        el.setAttribute('tabindex', '0');
        el.setAttribute('role', 'button');
        el.addEventListener('click', () => pick(a2));
        el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(a2); } });
        if (!paths.has(a2)) paths.set(a2, []);
        paths.get(a2).push(el);
        if (best) {
          const xs = best.map(([lon]) => lon); const ys = best.map(([, lat]) => lat);
          let cx = (Math.min(...xs) + Math.max(...xs)) / 2; let cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          const fix = { RU: [38, 56], NO: [9, 61], SE: [15, 62.5], FI: [26, 63], GB: [-1.8, 53], HR: [15.6, 45.6], GL: [-40, 72] }[a2];
          if (fix) [cx, cy] = fix;
          const t = svgEl('text', { x: FX(cx).toFixed(1), y: FY(cy).toFixed(1), class: 'hcount' });
          t.dataset.c = a2;
          labels.appendChild(t);
        }
      }
      landG.appendChild(el);
    }
  }
  let vb = mapUi.vb || { ...HEAT_VIEW };
  const setVb = () => { svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`); mapUi.vb = vb; sizeDots(); };
  const pz = attachPanZoom(svg, { get: () => vb, set: (v) => { vb = v; redrawVb(); }, full: HEAT_VIEW, minW: HEAT_VIEW.w / 10, maxW: HEAT_VIEW.w * 1.2 });
  const redrawVb = frameThrottle(setVb);

  const kicker = h('div', { class: 'kicker' });
  const fromIn = h('input', { type: 'date', min: first, max: last, 'aria-label': 'Från datum' });
  const toIn = h('input', { type: 'date', min: first, max: last, 'aria-label': 'Till datum' });
  // Two handles on one track: the start and the end of the period.
  const rFrom = h('input', { type: 'range', class: 'hr hr-from', min: 0, max: days, step: 1, 'aria-label': 'Periodens början' });
  const rTo = h('input', { type: 'range', class: 'hr hr-to', min: 0, max: days, step: 1, 'aria-label': 'Periodens slut' });
  const track = h('div', { class: 'hr-fill' });
  const presets = h('div', { class: 'seg' });
  const modeSeg = h('div', { class: 'seg' });
  const outside = h('div', { class: 'chips' });
  const list = h('section', { class: 'section' });
  const total = h('span', { class: 'small muted' });
  const foot = h('span', { class: 'small muted' });

  let byCountry = new Map(); let byPlace = new Map(); let unplaced = 0;
  function compute() {
    byCountry = new Map(); byPlace = new Map(); unplaced = 0;
    let n = 0;
    for (const r of reports) {
      if (r.date < from || r.date > to) continue;
      for (const e of r.events) {
        n += 1;
        for (const c of new Set(e.countries)) {
          if (!byCountry.has(c)) byCountry.set(c, []);
          byCountry.get(c).push({ r, e });
        }
        if (byC) {
          const pls = eventPlaces(e, byC);
          if (!pls.length) unplaced += 1;
          for (const pl of pls) {
            if (!byPlace.has(pl.id)) byPlace.set(pl.id, { pl, items: [] });
            byPlace.get(pl.id).items.push({ r, e });
          }
        }
      }
    }
    return n;
  }
  const count = (c) => (byCountry.get(c) || []).length;

  function sizeDots() {
    const k = vb.w / HEAT_VIEW.w;
    for (const el of dots.children) el.setAttribute('r', (Number(el.dataset.r) * Math.max(0.35, k)).toFixed(2));
  }

  function draw() {
    const n = compute();
    Object.assign(mapUi, { from, to, sel, place: selPlace, mode });
    const qs = [`from=${from}`, `to=${to}`, mode === 'p' ? 'm=p' : null, sel ? `c=${encodeURIComponent(sel)}` : null, selPlace ? `pl=${encodeURIComponent(selPlace)}` : null].filter(Boolean).join('&');
    history.replaceState(null, '', `#/karta?${qs}`);
    const span = dayIx(to) - dayIx(from) + 1;
    kicker.textContent = `${dateShort(from)} – ${dateShort(to)} · ${plural(span, 'dag', 'dagar')}`;
    total.textContent = plural(n, 'händelse', 'händelser');
    fromIn.value = from; toIn.value = to;
    rFrom.value = String(dayIx(from)); rTo.value = String(dayIx(to));
    const pc = (v) => (days ? (100 * v) / days : 0);
    // When the handles meet, the one that can still move goes on top.
    rFrom.style.zIndex = dayIx(from) === dayIx(to) && dayIx(to) > days / 2 ? '3' : '1'; rTo.style.zIndex = '2';
    track.style.left = `${pc(dayIx(from))}%`; track.style.width = `${pc(dayIx(to)) - pc(dayIx(from))}%`;
    const max = Math.max(1, ...[...byCountry.keys()].map(count));
    // Square-root steps, so one very busy country does not wash out the rest.
    const level = (k, m = max) => (k ? Math.min(4, Math.max(1, Math.ceil(4 * Math.sqrt(k / m)))) : 0);
    svg.classList.toggle('pmode', mode === 'p');
    for (const [a2, els] of paths) {
      const k = count(a2);
      for (const el of els) {
        el.setAttribute('class', `hland hland-x h${level(k)}${a2 === sel ? ' hsel' : ''}`);
        el.setAttribute('aria-label', `${countryName(a2)}, ${plural(k, 'händelse', 'händelser')}`);
      }
    }
    for (const t of labels.children) {
      const k = mode === 'p' ? 0 : count(t.dataset.c);
      t.textContent = k ? String(k) : ''; t.setAttribute('class', `hcount${level(k) >= 3 ? ' on-dark' : ''}`);
    }
    // Points: one per place, as large as its events, the busiest drawn first so small ones stay on top.
    dots.replaceChildren();
    if (mode === 'p') {
      const pmax = Math.max(1, ...[...byPlace.values()].map((x) => x.items.length));
      for (const { pl, items } of [...byPlace.values()].sort((a, b) => b.items.length - a.items.length)) {
        const k = items.length;
        const c = svgEl('circle', { cx: FX(pl.lon).toFixed(1), cy: FY(pl.lat).toFixed(1),
          class: `hdot h${level(k, pmax)}${pl.id === selPlace ? ' hsel' : ''}`, tabindex: '0', role: 'button',
          'aria-label': `${pl.name}, ${plural(k, 'händelse', 'händelser')}` });
        c.dataset.r = String(2.2 + 6.5 * Math.sqrt(k / pmax));
        c.appendChild(svgEl('title', {}, `${pl.name}: ${plural(k, 'händelse', 'händelser')}`));
        c.addEventListener('click', (ev) => { ev.stopPropagation(); pickPlace(pl.id); });
        c.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickPlace(pl.id); } });
        dots.appendChild(c);
      }
      sizeDots();
    }
    foot.textContent = mode === 'p'
      ? `${plural(byPlace.size, 'plats', 'platser')}${unplaced ? ` · ${unplaced} utan ort syns bara i landvyn` : ''}`
      : 'Färgen visar hur många händelser som nämner landet.';
    const span7 = from === addDays(to, -6); const span30 = from === addDays(to, -29); const all = from === first && to === last;
    presets.replaceChildren(...[['7', '7 dagar', span7 && !all], ['30', '30 dagar', span30 && !all], ['all', 'Allt', all]].map(([k, label, on]) =>
      h('button', { type: 'button', 'aria-pressed': String(!!on), onclick: () => {
        if (k === 'all') { from = first; to = last; } else { to = last; from = clampD(addDays(last, -(Number(k) - 1))); }
        draw();
      } }, label)));
    modeSeg.replaceChildren(...[['land', 'Länder'], ['p', 'Platser']].map(([k, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(mode === k), disabled: k === 'p' && !byC ? true : null,
        onclick: () => { mode = k; if (k === 'land') selPlace = null; draw(); } }, label)));
    const offMap = [...byCountry.keys()].filter((c) => !paths.has(c)).sort((a, b) => count(b) - count(a));
    outside.replaceChildren(...(offMap.length ? [h('span', { class: 'small muted', style: 'align-self:center' }, 'Utanför kartan:'),
      ...offMap.map((c) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(c === sel), onclick: () => pick(c) }, `${countryName(c)} ${count(c)}`))] : []));
    drawList();
  }

  const eventList = (items) => h('div', { class: 'card list' }, items.slice().sort((a, b) => (a.r.date < b.r.date ? 1 : -1)).map(({ r, e }) => {
    const srcs = linkedArticles(e).length;
    return h('a', { class: 'row', href: eventHref(r.date, e.id) },
      h('span', { class: 'small muted', style: 'width:46px;flex-shrink:0;font-weight:600' }, dateShort(r.date)),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, e.title_sv || e.title),
        h('span', { class: 'row-sub' }, [e.topics.join(' · '), srcs ? plural(srcs, 'artikel', 'artiklar') : null].filter(Boolean).join(' · '))),
      stateBadge(eventState(r.date, e)),
      chevRight());
  }));

  function drawList() {
    const backAll = h('button', { class: 'linkbtn', type: 'button', onclick: () => { sel = null; selPlace = null; draw(); } }, 'Alla');
    if (selPlace && byPlace.has(selPlace)) {
      const { pl, items } = byPlace.get(selPlace);
      list.replaceChildren(h('div', { class: 'hlist-head' }, h('h2', { class: 'title-m' }, pl.name),
        h('span', { class: 'small muted' }, `${countryName(pl.iso)} · ${plural(items.length, 'händelse', 'händelser')}`), backAll), eventList(items));
      return;
    }
    if (sel) {
      const evs = byCountry.get(sel) || [];
      list.replaceChildren(h('div', { class: 'hlist-head' }, h('h2', { class: 'title-m' }, countryName(sel)),
        h('span', { class: 'small muted' }, evs.length ? plural(evs.length, 'händelse', 'händelser') : 'Inga händelser'), backAll),
      evs.length ? eventList(evs) : h('p', { class: 'muted' }, 'Inga händelser för landet i perioden.'));
      return;
    }
    const topRows = mode === 'p'
      ? [...byPlace.values()].sort((a, b) => b.items.length - a.items.length).slice(0, 10)
        .map(({ pl, items }) => [pl.name, countryName(pl.iso), items.length, () => pickPlace(pl.id)])
      : [...byCountry.keys()].sort((a, b) => count(b) - count(a)).slice(0, 8).map((c) => [countryName(c), null, count(c), () => pick(c)]);
    list.replaceChildren(h('h2', { class: 'title-m' }, mode === 'p' ? 'Platser med flest händelser' : 'Flest händelser'),
      topRows.length ? h('div', { class: 'card list' }, topRows.map(([name, sub, k, fn]) => h('button', { class: 'row hrow', type: 'button', onclick: fn },
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, name), sub ? h('span', { class: 'row-sub' }, sub) : null),
        h('span', { class: 'nbadge' }, String(k)), chevRight()))) : h('p', { class: 'muted' }, 'Inga händelser i perioden.'),
      h('p', { class: 'small muted' }, mode === 'p' ? 'Tryck på en punkt för platsens händelser. Nyp eller dubbeltryck för att zooma.' : 'Tryck på ett land för dess händelser.'));
  }

  function pick(c) { sel = c; selPlace = null; draw(); if (c) list.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  function pickPlace(id) { selPlace = id; sel = null; draw(); list.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  const setFrom = (d) => { if (!isD(d)) return; from = clampD(d); if (from > to) to = from; draw(); };
  const setTo = (d) => { if (!isD(d)) return; to = clampD(d); if (to < from) from = to; draw(); };
  for (const ev of ['input', 'change']) {
    fromIn.addEventListener(ev, () => setFrom(fromIn.value));
    toIn.addEventListener(ev, () => setTo(toIn.value));
  }
  rFrom.addEventListener('input', () => { const v = Math.min(Number(rFrom.value), dayIx(to)); from = addDays(first, v); draw(); });
  rTo.addEventListener('input', () => { const v = Math.max(Number(rTo.value), dayIx(from)); to = addDays(first, v); draw(); });

  const node = frag(
    mapKindSeg('events'),
    h('header', { class: 'page-head' },
      h('div', null, kicker, h('h1', { class: 'title-xl' }, 'Karta')),
      h('div', { class: 'heat-legend', 'aria-hidden': 'true' }, 'Få',
        h('i', { style: 'background:var(--heat-1)' }), h('i', { style: 'background:var(--heat-2)' }),
        h('i', { style: 'background:var(--heat-3)' }), h('i', { style: 'background:var(--heat-4)' }), 'Många')),
    modeSeg,
    presets,
    h('div', { class: 'hdates' }, h('label', null, 'Från', fromIn), h('label', null, 'Till', toIn)),
    h('div', { class: 'hslide' }, h('span', { class: 'small muted' }, dateShort(first)),
      h('div', { class: 'hrange' }, h('div', { class: 'hr-track' }), track, rFrom, rTo),
      h('span', { class: 'small muted' }, dateShort(last))),
    h('section', { class: 'card hmap-wrap', 'aria-label': 'Värmekarta' }, land ? svg : h('p', { class: 'muted card-pad' }, 'Kartan kunde inte laddas.'),
      land ? h('div', { class: 'fmap-tools' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma in', onclick: () => pz.zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w / 1.6) }, '+'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma ut', onclick: () => pz.zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w * 1.6) }, '−'),
        h('button', { class: 'chip', type: 'button', onclick: () => { vb = { ...HEAT_VIEW }; setVb(); } }, 'Hela kartan')) : null,
      h('div', { class: 'hmap-foot' }, total, foot)),
    outside,
    list);
  draw();
  setVb();
  return node;
}

// ---------------------------------------------------------------- Incidenter
// Version 3.48: physical, subversive incidents in Europe outside Russia and
// Belarus (src/incidents.py): a heat map with kinds, a period on a two-handled
// slider over monthly bars, a comparison with the period before, hot spots,
// the incidents with their sources, and the CSIS/IISS history.
const INC_CAT = {
  sabotage: ['Sabotage och brand', '#C2410C'], kabel: ['Kablar och infrastruktur', '#0E7490'],
  dronare: ['Drönare och luftrum', '#7C3AED'], spionage: ['Spionage och gripanden', '#334155'],
  hot: ['Hot och våld', '#BE123C'], gps: ['GPS-störning', '#65A30D'], paverkan: ['Fysisk påverkan', '#B45309'],
};
const INC_ATTR = { 'bekräftad': ['Bekräftad rysk', 'b-s'], 'misstänkt': ['Misstänkt rysk', 'b-m'], oklar: ['Oklar', 'b-o'] };
const incUi = { from: null, to: null, cats: null, ua: false, compare: false, sel: null, spot: null, vb: null };

function mapKindSeg(kind) {
  return h('div', { class: 'seg seg-kind', role: 'group', 'aria-label': 'Karta' },
    h('a', { href: '#/karta', 'aria-pressed': String(kind === 'events'), class: 'segbtn' }, 'Händelser'),
    h('a', { href: '#/karta?v=inc', 'aria-pressed': String(kind === 'inc'), class: 'segbtn' }, 'Incidenter'));
}

async function viewIncidents(q) {
  const [data, land] = await Promise.all([loadIncidents().catch(() => null),
    forcesLand || fetch('/forces/countries.json').then((r) => (r.ok ? r.json() : null)).catch(() => null)]);
  if (land) forcesLand = land;
  const head = (k) => h('header', { class: 'page-head' }, h('div', null, k || h('div', { class: 'kicker' }, 'Europa utom Ryssland och Belarus'),
    h('h1', { class: 'title-xl' }, 'Incidenter')));
  if (!data || !Array.isArray(data.incidents) || !data.incidents.length) {
    return frag(mapKindSeg('inc'), head(), emptyState('Inga incidenter loggade ännu. Loggen fylls varje morgon efter rapporten.'));
  }
  const all = data.incidents.filter((i) => i && i.country !== 'RU' && i.country !== 'BY');
  const today = data.date || new Date().toISOString().slice(0, 10);
  const first = all.reduce((m, i) => (i.date < m ? i.date : m), today);
  const ix = (d) => Math.round((Date.parse(d) - Date.parse(first)) / 864e5);
  const days = Math.max(1, ix(today));
  const isD = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  const clampD = (d) => (d < first ? first : d > today ? today : d);
  let from = clampD(isD(q.get('from')) ? q.get('from') : incUi.from || addDays(today, -29));
  let to = clampD(isD(q.get('to')) ? q.get('to') : incUi.to || today);
  if (from > to) [from, to] = [to, from];
  const cats = new Set(incUi.cats || Object.keys(INC_CAT));
  let ua = q.get('ua') === '1' || incUi.ua;
  let compare = q.get('j') === '1' || incUi.compare;
  let sel = q.get('c') || incUi.sel;
  let spot = incUi.spot;
  // Version 3.52: ACLED's regions as a layer (data.acled_agg)
  const agg = data.acled_agg && Array.isArray(data.acled_agg.rows) ? data.acled_agg : null;
  let acledOn = !!agg && (q.get('a') === '1' || !!incUi.acled);
  let acledPick = null;

  // ---- the map
  const VB0 = { ...HEAT_VIEW };
  const svg = svgEl('svg', { class: 'hmap fmap', role: 'img', 'aria-label': 'Karta över incidenter i Europa', viewBox: `${VB0.x} ${VB0.y} ${VB0.w} ${VB0.h}` });
  const landG = svgEl('g'); const heatG = svgEl('g', { class: 'iheat' }); const dotG = svgEl('g');
  const acledG = svgEl('g', { class: 'iacled' });
  svg.append(svgEl('defs', {}), landG, heatG, acledG, dotG);
  svg.firstChild.innerHTML = '<filter id="iblur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter>'
    + '<pattern id="ihatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="var(--heat-0)"/><line x1="0" y1="0" x2="0" y2="6" stroke="var(--line)" stroke-width="2"/></pattern>';
  heatG.setAttribute('filter', 'url(#iblur)');
  const paths = new Map();
  if (land) {
    for (const c of land.countries) {
      const d = c.rings.map((r) => `M${r.map(([lon, lat]) => `${FX(lon).toFixed(1)} ${FY(lat).toFixed(1)}`).join('L')}Z`).join('');
      const a2 = NUM_A2[c.id];
      const ex = c.name === 'Russia' || c.name === 'Belarus';
      const el = svgEl('path', { d, class: ex ? 'iland iex' : 'iland' });
      if (a2 && !ex) {
        el.addEventListener('click', () => { sel = sel === a2 ? null : a2; spot = null; draw(); scrollList(); });
        if (!paths.has(a2)) paths.set(a2, []);
        paths.get(a2).push(el);
      }
      landG.appendChild(el);
    }
  }
  let vb = incUi.vb || { ...VB0 };
  const setVb = () => { svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`); incUi.vb = vb; sizeDots(); };
  const pz = attachPanZoom(svg, { get: () => vb, set: (v) => { vb = v; redraw(); }, full: VB0, minW: VB0.w / 10, maxW: VB0.w * 1.2 });
  const redraw = frameThrottle(setVb);
  function sizeDots() {
    const k = Math.max(0.35, vb.w / VB0.w);
    for (const el of dotG.children) el.setAttribute('r', (Number(el.dataset.r) * k).toFixed(2));
    for (const el of heatG.children) el.setAttribute('r', (Number(el.dataset.r) * k).toFixed(2));
    for (const el of acledG.children) { el.setAttribute('r', (Number(el.dataset.r) * k).toFixed(2)); el.setAttribute('stroke-width', (1.4 * k).toFixed(2)); }
  }

  // ---- controls
  const kicker = h('div', { class: 'kicker' });
  const chips = h('div', { class: 'chips' });
  const presets = h('div', { class: 'seg' });
  const rFrom = h('input', { type: 'range', class: 'hr hr-from', min: 0, max: days, step: 1, 'aria-label': 'Periodens början' });
  const rTo = h('input', { type: 'range', class: 'hr hr-to', min: 0, max: days, step: 1, 'aria-label': 'Periodens slut' });
  const fill = h('div', { class: 'hr-fill' });
  const prevBox = h('div', { class: 'ibar-prev' }); const curBox = h('div', { class: 'ibar-cur' });
  const bars = h('div', { class: 'ibars' });
  const axis = h('div', { class: 'iaxis' });
  const fromIn = h('input', { type: 'date', min: first, max: today, 'aria-label': 'Från datum' });
  const toIn = h('input', { type: 'date', min: first, max: today, 'aria-label': 'Till datum' });
  const uaBox = h('input', { type: 'checkbox', id: 'inc-ua' });
  const cmpBox = h('input', { type: 'checkbox', id: 'inc-cmp' });
  const acledBox = h('input', { type: 'checkbox', id: 'inc-acled' });
  const acledInfo = h('div', { class: 'small iacled-info', role: 'status', 'aria-live': 'polite' });
  const foot = h('div', { class: 'hmap-foot' });
  const comparePane = h('div');
  const hot = h('section', { class: 'section' });
  const list = h('section', { class: 'section' });

  // monthly bars over the whole log
  const months = [];
  for (let d = first.slice(0, 7); d <= today.slice(0, 7);) {
    months.push(d);
    const [y, m] = d.split('-').map(Number);
    d = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  const pct = (d) => (100 * ix(d)) / days;

  const shown = (i, a, b) => i.date >= a && i.date <= b && cats.has(i.cat) && (ua || i.country !== 'UA');
  const prevRange = () => { const len = ix(to) - ix(from); const pTo = addDays(from, -1); return [addDays(pTo, -len), pTo]; };

  function draw() {
    Object.assign(incUi, { from, to, cats: [...cats], ua, compare, sel, spot, acled: acledOn });
    history.replaceState(null, '', `#/karta?v=inc&from=${from}&to=${to}${ua ? '&ua=1' : ''}${compare ? '&j=1' : ''}${sel ? `&c=${sel}` : ''}${acledOn ? '&a=1' : ''}`);
    const cur = all.filter((i) => shown(i, from, to));
    const [pf, pt] = prevRange();
    const prev = all.filter((i) => shown(i, pf, pt));
    const span = ix(to) - ix(from) + 1;
    kicker.textContent = `${dateShort(from)} ${from.slice(0, 4) !== to.slice(0, 4) ? from.slice(0, 4) : ''} – ${dateShort(to)} ${to.slice(0, 4)} · ${plural(span, 'dag', 'dagar')}`;
    // chips
    chips.replaceChildren(...Object.entries(INC_CAT).map(([k, [name, col]]) => {
      const n = cur.filter((i) => i.cat === k).length + (cats.has(k) ? 0 : all.filter((i) => i.cat === k && i.date >= from && i.date <= to && (ua || i.country !== 'UA')).length);
      return h('button', { type: 'button', class: `chip ichip${cats.has(k) ? '' : ' off'}`, 'aria-pressed': String(cats.has(k)),
        onclick: () => { if (cats.has(k)) cats.delete(k); else cats.add(k); if (!cats.size) Object.keys(INC_CAT).forEach((c) => cats.add(c)); draw(); } },
      h('i', { style: `background:${col}` }), `${name} ${n}`);
    }));
    // presets
    const len = span;
    presets.replaceChildren(...[['30', '30 dagar', 30], ['90', '90 dagar', 90], ['365', '1 år', 365], ['all', 'Allt', 0]].map(([k, label, n]) =>
      h('button', { type: 'button', 'aria-pressed': String(n ? to === today && len === n : from === first && to === today),
        onclick: () => { to = today; from = n ? clampD(addDays(today, -(n - 1))) : first; draw(); } }, label)));
    // bars
    const per = months.map((m) => all.filter((i) => i.date.startsWith(m) && cats.has(i.cat) && (ua || i.country !== 'UA')));
    const max = Math.max(1, ...per.map((p) => p.length));
    bars.replaceChildren(...per.map((p, k) => h('div', { class: 'ibar', title: `${months[k]}: ${p.length}`, style: `height:${p.length ? Math.max(3, Math.round((56 * p.length) / max)) : 0}px` },
      ...Object.keys(INC_CAT).map((c) => { const n = p.filter((i) => i.cat === c).length; return n ? h('span', { style: `height:${(100 * n) / p.length}%;background:${INC_CAT[c][1]}` }) : null; }).filter(Boolean))), prevBox, curBox);
    curBox.style.left = `${pct(from)}%`; curBox.style.width = `${Math.max(0.6, pct(to) - pct(from))}%`;
    prevBox.hidden = !compare;
    if (compare) { prevBox.style.left = `${pct(clampD(pf))}%`; prevBox.style.width = `${Math.max(0.6, pct(clampD(pt)) - pct(clampD(pf)))}%`; }
    axis.replaceChildren(h('span', null, first.slice(0, 4)), h('span', null, months.length > 14 ? '' : dateShort(addDays(first, Math.round(days / 2)))), h('span', null, 'I dag'));
    rFrom.value = String(ix(from)); rTo.value = String(ix(to));
    rFrom.style.zIndex = ix(from) === ix(to) && ix(to) > days / 2 ? '3' : '1'; rTo.style.zIndex = '2';
    fill.style.left = `${pct(from)}%`; fill.style.width = `${pct(to) - pct(from)}%`;
    fromIn.value = from; toIn.value = to; uaBox.checked = ua; cmpBox.checked = compare; acledBox.checked = acledOn;
    // map: countries shaded by change when comparing, else by count
    const byC = (l) => l.reduce((m, i) => ((m[i.country] = (m[i.country] || 0) + 1), m), {});
    const cc = byC(cur); const pc = byC(prev);
    const cmax = Math.max(1, ...Object.values(cc));
    for (const [a2, els] of paths) {
      const n = cc[a2] || 0; const dlt = n - (pc[a2] || 0);
      const cls = compare ? (dlt > 0 ? (dlt > 2 ? 'iup2' : 'iup1') : dlt < 0 ? (dlt < -2 ? 'idn2' : 'idn1') : '')
        : (n ? `ih${Math.min(3, Math.ceil((3 * n) / cmax))}` : '');
      for (const el of els) el.setAttribute('class', `iland ${cls}${a2 === sel ? ' isel' : ''}`);
    }
    // points, aggregated by place
    const spots = new Map();
    for (const i of cur) {
      const key = `${i.lat.toFixed(2)},${i.lon.toFixed(2)}`;
      if (!spots.has(key)) spots.set(key, { key, lat: i.lat, lon: i.lon, items: [], approx: i.precision !== 'ort' });
      const s = spots.get(key); s.items.push(i); if (i.precision === 'ort') s.approx = false;
    }
    const smax = Math.max(1, ...[...spots.values()].map((s) => s.items.length));
    heatG.replaceChildren(); dotG.replaceChildren();
    for (const s of [...spots.values()].sort((a, b) => b.items.length - a.items.length)) {
      const x = FX(s.lon).toFixed(1); const y = FY(s.lat).toFixed(1);
      const hc = svgEl('circle', { cx: x, cy: y, fill: '#F97316', 'fill-opacity': '0.35' });
      hc.dataset.r = String(6 + 10 * Math.sqrt(s.items.length / smax));
      heatG.appendChild(hc);
      const dom = Object.keys(INC_CAT).map((c) => [c, s.items.filter((i) => i.cat === c).length]).sort((a, b) => b[1] - a[1])[0][0];
      const dot = svgEl('circle', { cx: x, cy: y, class: `idot${s.approx ? ' iapprox' : ''}${spot === s.key ? ' isel' : ''}`, fill: s.approx ? 'none' : INC_CAT[dom][1],
        stroke: s.approx ? INC_CAT[dom][1] : '#fff', tabindex: '0', role: 'button',
        'aria-label': `${s.items[0].place || countryName(s.items[0].country)}: ${plural(s.items.length, 'incident', 'incidenter')}` });
      dot.dataset.r = String(2.6 + 4.5 * Math.sqrt(s.items.length / smax));
      dot.appendChild(svgEl('title', {}, `${s.items[0].place || countryName(s.items[0].country)}: ${plural(s.items.length, 'incident', 'incidenter')}`));
      const pick = (ev) => { if (ev) ev.stopPropagation(); spot = spot === s.key ? null : s.key; sel = null; draw(); scrollList(); };
      dot.addEventListener('click', pick);
      dot.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } });
      dotG.appendChild(dot);
    }
    drawAcled();
    sizeDots();
    const exact = cur.filter((i) => i.precision === 'ort').length;
    foot.replaceChildren(h('span', null, `${plural(cur.length, 'incident', 'incidenter')}${compare ? ` (föregående period ${prev.length})` : ''}`),
      h('span', null, cur.length ? `${exact} med ort · ${cur.length - exact} bara land (ring)` : 'Inga i perioden'));
    // comparison maps
    comparePane.replaceChildren(...(compare ? [h('div', { class: 'imini' },
      h('div', { class: 'card' }, h('p', { class: 'imini-h' }, `Föregående · ${prev.length}`), miniMap(prev)),
      h('div', { class: 'card' }, h('p', { class: 'imini-h' }, `Vald period · ${cur.length}`), miniMap(cur))),
    h('p', { class: 'small muted' }, `Föregående period: ${dateShort(pf)} – ${dateShort(pt)}. På kartan ovan är länder med fler incidenter röda och färre blå.`)] : []));
    // hot spots
    const keys = [...new Set([...Object.keys(cc), ...Object.keys(pc)])].sort((a, b) => (cc[b] || 0) - (cc[a] || 0) || (pc[b] || 0) - (pc[a] || 0)).slice(0, 8);
    hot.replaceChildren(h('h2', { class: 'title-m' }, 'Oroshärdar'),
      keys.length ? h('div', { class: 'card list' }, keys.map((k) => {
        const n = cc[k] || 0; const dlt = n - (pc[k] || 0);
        const mine = cur.filter((i) => i.country === k);
        const dom = mine.length ? Object.keys(INC_CAT).map((c) => [c, mine.filter((i) => i.cat === c).length]).sort((a, b) => b[1] - a[1])[0][0] : null;
        return h('button', { class: 'row hrow', type: 'button', onclick: () => { sel = k; spot = null; draw(); scrollList(); } },
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, countryName(k)),
            h('span', { class: 'row-sub' }, [plural(n, 'incident', 'incidenter'), dom ? `mest ${INC_CAT[dom][0].toLowerCase()}` : null].filter(Boolean).join(' · '))),
          h('span', { class: `idelta ${dlt > 0 ? 'up' : dlt < 0 ? 'dn' : ''}` }, dlt > 0 ? `▲ +${dlt}` : dlt < 0 ? `▼ ${dlt}` : '±0'), chevRight());
      })) : h('p', { class: 'muted' }, 'Inga incidenter i perioden.'),
      h('p', { class: 'small muted' }, `Pilen jämför med lika lång period närmast före (${dateShort(pf)} – ${dateShort(pt)}).`));
    // the list
    let items = cur;
    let title = 'Incidenter i perioden';
    if (spot && spots.has(spot)) { items = spots.get(spot).items; title = items[0].place || countryName(items[0].country); }
    else if (sel) { items = cur.filter((i) => i.country === sel); title = countryName(sel); }
    items = items.slice().sort((a, b) => (a.date < b.date ? 1 : -1));
    const showN = incUi.more ? 200 : 10;
    list.replaceChildren(...[h('div', { class: 'hlist-head' }, h('h2', { class: 'title-m' }, title),
      h('span', { class: 'small muted' }, plural(items.length, 'incident', 'incidenter')),
      sel || spot ? h('button', { class: 'linkbtn', type: 'button', onclick: () => { sel = null; spot = null; draw(); } }, 'Alla') : null),
    items.length ? h('div', { class: 'card list' }, items.slice(0, showN).map(incidentRow)) : h('p', { class: 'muted' }, 'Inga incidenter.'),
    items.length > showN ? h('button', { class: 'btn', type: 'button', onclick: () => { incUi.more = true; draw(); } }, `Visa fler (${Math.min(items.length, 200) - showN} till)`) : null].filter(Boolean));
  }
  const scrollList = () => list.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // ACLED's regions in the period: a hollow ring per region, sized by the
  // number of events, coloured by the group with most. Months are whole:
  // a period that starts mid-month counts that month's events.
  function drawAcled() {
    acledG.replaceChildren();
    if (!agg || !acledOn) { acledInfo.replaceChildren(); return; }
    const m0 = from.slice(0, 7); const m1 = to.slice(0, 7);
    const per = new Map();
    for (const [m, , ri, c, n] of agg.rows) {
      if (ri < 0 || m < m0 || m > m1 || (acledCat !== 'all' && c !== acledCat)) continue;
      if (!per.has(ri)) per.set(ri, { n: 0, by: {} });
      const e = per.get(ri); e.n += n; e.by[c] = (e.by[c] || 0) + n;
    }
    const max = Math.max(1, ...[...per.values()].map((e) => e.n));
    let total = 0;
    for (const [ri, e] of [...per.entries()].sort((a, b) => b[1].n - a[1].n)) {
      const r = agg.regions[ri];
      if (!r || r[2] == null) continue;
      total += e.n;
      const dom = Object.entries(e.by).sort((a, b) => b[1] - a[1])[0][0];
      const label = `${r[1]} (${acledLand(r[0])}): ${plural(e.n, 'händelse', 'händelser')} enligt ACLED`;
      const c = svgEl('circle', { cx: FX(r[3]).toFixed(1), cy: FY(r[2]).toFixed(1), class: `adot${acledPick === ri ? ' isel' : ''}`,
        fill: ACLED_COL[dom] || '#475569', 'fill-opacity': '0.12', stroke: ACLED_COL[dom] || '#475569', tabindex: '0', role: 'button', 'aria-label': label });
      c.dataset.r = String(3 + 9 * Math.sqrt(e.n / max));
      c.appendChild(svgEl('title', {}, label));
      const pick = (ev) => {
        if (ev) ev.stopPropagation();
        acledPick = acledPick === ri ? null : ri;
        drawAcled(); sizeDots();
      };
      c.addEventListener('click', pick);
      c.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } });
      acledG.appendChild(c);
    }
    const picked = acledPick != null && per.get(acledPick);
    const r = picked && agg.regions[acledPick];
    acledInfo.replaceChildren(picked
      ? h('span', null, h('b', null, `${r[1]} (${acledLand(r[0])}): `), `${plural(picked.n, 'händelse', 'händelser')} ${m0 === m1 ? m0 : `${m0} – ${m1}`} – `,
        Object.entries(picked.by).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${(ACLED_SHORT[c] || c).toLowerCase()} ${n}`).join(', '))
      : h('span', null, `ACLED-ringar: ${plural(total, 'händelse', 'händelser')} i ${plural(per.size, 'region', 'regioner')}`,
        acledCat !== 'all' ? ` (${(ACLED_SHORT[acledCat] || acledCat).toLowerCase()})` : '', agg.through && to > agg.through ? ` · ACLED:s data slutar ${dateShort(agg.through)}` : '', '. Tryck på en ring.'));
  }
  acledHook = () => { if (acledOn) { drawAcled(); sizeDots(); } };

  function miniMap(l) {
    const m = svgEl('svg', { class: 'imini-map', viewBox: `${VB0.x} ${VB0.y} ${VB0.w} ${VB0.h}`, role: 'img', 'aria-hidden': 'true' });
    m.appendChild(svgEl('defs', {})).innerHTML = '<filter id="iblur2" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9"/></filter>';
    for (const p of landG.children) m.appendChild(svgEl('path', { d: p.getAttribute('d'), class: p.classList.contains('iex') ? 'iland iex' : 'iland' }));
    const g = svgEl('g', { filter: 'url(#iblur2)' });
    for (const i of l) g.appendChild(svgEl('circle', { cx: FX(i.lon).toFixed(1), cy: FY(i.lat).toFixed(1), r: 10, fill: '#F97316', 'fill-opacity': '0.4' }));
    m.appendChild(g);
    return m;
  }

  const setFrom = (d) => { if (!isD(d)) return; from = clampD(d); if (from > to) to = from; draw(); };
  const setTo = (d) => { if (!isD(d)) return; to = clampD(d); if (to < from) from = to; draw(); };
  for (const ev of ['input', 'change']) { fromIn.addEventListener(ev, () => setFrom(fromIn.value)); toIn.addEventListener(ev, () => setTo(toIn.value)); }
  rFrom.addEventListener('input', () => { from = addDays(first, Math.min(Number(rFrom.value), ix(to))); draw(); });
  rTo.addEventListener('input', () => { to = addDays(first, Math.max(Number(rTo.value), ix(from))); draw(); });
  uaBox.addEventListener('change', () => { ua = uaBox.checked; draw(); });
  cmpBox.addEventListener('change', () => { compare = cmpBox.checked; draw(); });
  acledBox.addEventListener('change', () => { acledOn = acledBox.checked; acledPick = null; draw(); });

  const hist = data.history || {};
  const csis = hist.csis || null;
  const node = frag(
    mapKindSeg('inc'),
    head(kicker),
    chips,
    presets,
    h('section', { class: 'card hmap-wrap', 'aria-label': 'Incidentkarta' }, land ? svg : h('p', { class: 'muted card-pad' }, 'Kartan kunde inte laddas.'),
      land ? h('div', { class: 'fmap-tools' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma in', onclick: () => pz.zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w / 1.6) }, '+'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zooma ut', onclick: () => pz.zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w * 1.6) }, '−'),
        h('button', { class: 'chip', type: 'button', onclick: () => { vb = { ...VB0 }; setVb(); } }, 'Hela kartan')) : null,
      foot, acledInfo),
    h('div', { class: 'card itl' }, h('div', { class: 'ibars-wrap' }, bars), axis,
      h('div', { class: 'hrange' }, h('div', { class: 'hr-track' }), fill, rFrom, rTo),
      h('div', { class: 'hdates' }, h('label', null, 'Från', fromIn), h('label', null, 'Till', toIn)),
      h('p', { class: 'small muted' }, 'Staplar: incidenter per månad, färgade efter slag. Ramen är vald period; streckad ram är jämförelsen.')),
    h('div', { class: 'card itoggles' },
      h('label', { class: 'check-row', for: 'inc-cmp' }, cmpBox, ' Jämför med lika lång period före'),
      h('label', { class: 'check-row', for: 'inc-ua' }, uaBox, ' Ta med Ukraina (ambassader, fartyg och gränsöverskridande)'),
      agg ? h('label', { class: 'check-row', for: 'inc-acled' }, acledBox, ' Visa ACLED:s regioner på kartan (bredare bakgrund, ringar)') : null),
    comparePane,
    hot,
    list,
    csis ? h('section', { class: 'section' }, h('h2', { class: 'title-m' }, 'Tidigare år enligt CSIS'),
      h('div', { class: 'card card-pad' },
        h('div', { class: 'gbars' }, Object.entries(csis.per_year || {}).map(([y, n]) => h('div', { class: 'gbar' },
          h('span', { class: 'gbar-n' }, String(n)), h('i', { style: `height:${Math.max(4, Math.round((56 * n) / Math.max(...Object.values(csis.per_year))))}px;background:#C2410C` }),
          h('span', { class: 'gbar-d' }, y === '2025' ? '2025*' : y)))),
        h('p', { class: 'small' }, `Ryska attacker och planer i Europa ${csis.period}, enligt CSIS databas: ${Object.values(csis.per_year).reduce((a, b) => a + b, 0)} st. `,
          'Mål: ', Object.entries(csis.targets || {}).map(([k, n]) => `${k.toLowerCase()} ${n}`).join(', '), '. *2025: januari–mars.'),
        hist.iiss ? h('p', { class: 'small' }, hist.iiss.finding) : null,
        h('p', { class: 'small muted' }, 'CSIS och IISS räknar med egna metoder; deras siffror går inte att jämföra rakt av med loggen här. Historiska fall på kartan: Wikipedias sammanställning och CSIS, med deras källor. Poster märkta ACLED kommer från ACLED (acleddata.com).'),
        h('div', { class: 'chips' }, (hist.sources || []).map((s) => externalButton(s.url, { outlet: s.outlet }, s.outlet))))) : null,
    acledSection(data.acled_agg),
    h('p', { class: 'notice' }, 'Bara faktiska händelser på marken, till sjöss och i luften i Europa utom Ryssland och Belarus: sabotage, intrång, gripanden, hot och fysisk påverkan. ',
      'Inte uttalanden, desinformation, beslut eller sanktioner. Varje incident vilar på artiklar ur öppna källor (inte rysk statsmedia) och har en bedömning av om Ryssland pekats ut. ',
      'Loggen förs av en AI-modell varje morgon och kan innehålla fel; en ring på kartan betyder att bara landet är känt.'));
  draw();
  setVb();
  return node;
}

function incidentRow(i) {
  const [cat, col] = INC_CAT[i.cat] || [i.cat, '#666'];
  const [attr, cls] = INC_ATTR[i.attribution] || INC_ATTR.oklar;
  const when = i.date_precision === 'månad' ? `${i.date.slice(0, 7)}` : i.date_precision === 'ungefär' ? `ca ${dateShort(i.date)} ${i.date.slice(0, 4)}` : `${dateShort(i.date)} ${i.date.slice(0, 4)}`;
  return h('details', { class: 'irow' },
    h('summary', null, h('i', { class: 'idotk', style: `background:${col}` }),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, i.title_sv),
        h('span', { class: 'row-sub' }, [when, i.place || countryName(i.country), cat, i.origin === 'historik' ? 'historik' : i.origin === 'acled' ? 'ACLED' : null].filter(Boolean).join(' · '))),
      h('span', { class: `ibadge ${cls}` }, attr)),
    h('div', { class: 'irow-body' }, i.summary_sv ? h('p', { class: 'small' }, i.summary_sv) : null,
      i.precision !== 'ort' ? h('p', { class: 'small muted' }, `Platsen är ungefärlig: ${i.place_named ? `”${i.place_named}” finns inte i ortslistan, så ` : ''}punkten står i landet.`) : null,
      h('div', { class: 'chips' }, (i.sources || []).map((s) => externalButton(s.url, { outlet: s.outlet }, s.outlet || hostOf(s.url) || 'Källa')))));
}

// Version 3.50: three tiles under the index - Russia's courses of action,
// the Swedish authorities and Nato, and the incidents - so each is one tap
// from Idag and takes a third of a row.
function dateCompact(d) {
  const t = new Date(`${d}T12:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '');
}
function quickTiles(courses, brief, inc) {
  const tiles = [];
  if (courses && Array.isArray(courses.courses) && courses.courses.length) {
    const moved = courses.courses.some((c) => c.previous_likelihood && c.previous_likelihood !== c.likelihood);
    tiles.push(h('a', { class: 'qtile qt-coa', href: '#/handlingsalternativ', 'aria-label': 'Rysslands handlingsalternativ' },
      h('span', { class: 'qt-k' }, 'Handlingsalt.', moved ? h('i', { class: 'qt-dot', title: 'ändrat' }) : null),
      h('span', { class: 'qt-lines' }, courses.courses.slice(0, 3).map((c) => h('span', null, c.label, ' ', h('b', null, c.likelihood))))));
  }
  if (brief && Array.isArray(brief.items)) {
    const fresh = [...brief.items, ...((brief.nato && brief.nato.items) || [])].filter((i) => i.fresh).length;
    tiles.push(h('a', { class: 'qtile qt-auth', href: '#/myndigheter', 'aria-label': 'Svenska myndigheter och Nato' },
      h('span', { class: 'qt-k' }, 'Myndigheter'),
      h('span', { class: 'qt-v' }, fresh ? String(fresh) : '–'),
      h('span', { class: 'qt-s' }, fresh ? (fresh === 1 ? 'ny senaste 24 h' : 'nya senaste 24 h') : 'Sverige och Nato')));
  }
  if (inc && Array.isArray(inc.incidents)) {
    const today = inc.date || new Date().toISOString().slice(0, 10);
    const list = inc.incidents.filter((i) => i.country !== 'UA' && i.origin !== 'historik');
    const wk = list.filter((i) => i.date > addDays(today, -7)).length;
    const before = list.filter((i) => i.date <= addDays(today, -7) && i.date > addDays(today, -14)).length;
    const d = wk - before;
    tiles.push(h('a', { class: 'qtile qt-inc', href: '#/karta?v=inc', 'aria-label': 'Incidenter i Europa' },
      h('span', { class: 'qt-k' }, 'Incidenter'),
      h('span', { class: 'qt-v' }, String(wk)),
      h('span', { class: `qt-s idelta ${d > 0 ? 'up' : d < 0 ? 'dn' : ''}` }, `7 dagar${d ? ` · ${d > 0 ? '▲ +' : '▼ '}${d}` : ''}`)));
  }
  return tiles.length ? h('nav', { class: `qtiles n${tiles.length}`, 'aria-label': 'Genvägar' }, tiles) : null;
}

// Version 3.51: ACLED's aggregated counts (src/acled.py aggregate) - a
// wider background apart from the log: by year, the countries and regions
// of the last 12 months against the 12 before. No event text, so not
// narrowed to Russian acts; said so beside the figures.
const ACLED_COL = { dronare: '#7C3AED', avvarjt: '#0E7490', sprang: '#B91C1C', skadegorelse: '#B45309' };
let acledCat = 'all';
let acledHook = null;   // the incident map's ACLED layer, redrawn when the group changes
const ACLED_SHORT = { dronare: 'Drönare', avvarjt: 'Avvärjda', sprang: 'Spräng', skadegorelse: 'Skadegörelse' };
const acledLand = (cc) => (cc === 'XK' ? 'Kosovo' : countryName(cc));
function acledSection(agg) {
  if (!agg || !Array.isArray(agg.rows) || !agg.rows.length) return null;
  const sec = h('section', { class: 'section', id: 'acled' });
  const cats = Object.keys(agg.cats || {});
  const through = agg.through || agg.rows[agg.rows.length - 1][0];
  const endM = through.slice(0, 7);
  const monthsBack = (m, n) => { let [y, mo] = m.split('-').map(Number); mo -= n; while (mo <= 0) { mo += 12; y -= 1; } return `${y}-${String(mo).padStart(2, '0')}`; };
  const curFrom = monthsBack(endM, 11); const prevFrom = monthsBack(endM, 23); const prevTo = monthsBack(endM, 12);
  const draw = () => {
    const rows = agg.rows.filter((r) => acledCat === 'all' || r[3] === acledCat);
    // years, stacked by group
    const years = {};
    for (const [m, , , c, n] of rows) { const y = m.slice(0, 4); years[y] = years[y] || {}; years[y][c] = (years[y][c] || 0) + n; }
    const ys = Object.keys(years).sort();
    const tot = (y) => Object.values(years[y]).reduce((a, b) => a + b, 0);
    const ymax = Math.max(1, ...ys.map(tot));
    // countries and regions, last 12 months against the 12 before
    const cur = {}; const prev = {}; const reg = {};
    for (const [m, cc, ri, , n] of rows) {
      if (m >= curFrom && m <= endM) { cur[cc] = (cur[cc] || 0) + n; if (ri >= 0) reg[ri] = (reg[ri] || 0) + n; }
      else if (m >= prevFrom && m <= prevTo) prev[cc] = (prev[cc] || 0) + n;
    }
    const top = Object.entries(cur).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const regTop = Object.entries(reg).sort((a, b) => b[1] - a[1]).slice(0, 6);
    sec.replaceChildren(
      h('h2', { class: 'title-m' }, 'Bredare bakgrund enligt ACLED'),
      h('div', { class: 'card card-pad' },
        h('div', { class: 'seg seg-wrap' }, [['all', 'Alla'], ...cats.map((c) => [c, ACLED_SHORT[c] || agg.cats[c]])].map(([k, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(acledCat === k), onclick: () => { acledCat = k; draw(); if (acledHook) acledHook(); } }, label))),
        h('div', { class: 'gbars' }, ys.map((y) => h('div', { class: 'gbar' },
          h('span', { class: 'gbar-n' }, String(tot(y))),
          h('i', { class: 'gstack', style: `height:${Math.max(4, Math.round((56 * tot(y)) / ymax))}px` },
            ...cats.filter((c) => years[y][c]).map((c) => h('span', { style: `height:${(100 * years[y][c]) / tot(y)}%;background:${ACLED_COL[c] || '#666'}` }))),
          h('span', { class: 'gbar-d' }, y === through.slice(0, 4) ? `${y}*` : y)))),
        acledCat === 'all' ? h('div', { class: 'chips' }, cats.map((c) => h('span', { class: 'chip ichip' }, h('i', { style: `background:${ACLED_COL[c]}` }), agg.cats[c]))) : null,
        h('h3', { class: 'feat-h' }, 'Senaste 12 månaderna mot 12 före'),
        top.length ? h('div', { class: 'list' }, top.map(([cc, n]) => {
          const d = n - (prev[cc] || 0);
          return h('div', { class: 'row srow' }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, acledLand(cc))),
            h('span', { class: 'row-num' }, String(n)), h('span', { class: `idelta ${d > 0 ? 'up' : d < 0 ? 'dn' : ''}` }, d > 0 ? `▲ +${d}` : d < 0 ? `▼ ${d}` : '±0'));
        })) : h('p', { class: 'small muted' }, 'Inga händelser av den typen.'),
        regTop.length ? h('p', { class: 'small' }, h('b', null, 'Flest i regionerna: '),
          regTop.map(([ri, n]) => { const r = agg.regions[ri]; return `${r[1]} (${acledLand(r[0])}) ${n}`; }).join(' · ')) : null,
        h('p', { class: 'small muted' }, `Antal händelser per vecka enligt ACLED:s aggregerade data, ${agg.since ? agg.since.slice(0, 4) : ''}–${dateShort(through)} ${through.slice(0, 4)}. *Hittills i år. `,
          'Utan Ukraina, Ryssland, Belarus och krigen i Kaukasus. Siffrorna saknar händelsetext och kan därför inte avgränsas till ryska eller subversiva handlingar – de visar den bredare nivån av våld och skadegörelse och blandas inte med incidentloggen ovan.'),
        h('div', { class: 'chips' }, externalButton('https://acleddata.com/', { outlet: 'ACLED' }, 'Källa: ACLED, acleddata.com'))));
  };
  draw();
  return sec;
}

// Idag: the incidents of the last 7 days against the 7 before (Version 3.48).
function incidentsCard(data) {
  if (!data || !Array.isArray(data.incidents)) return null;
  const today = data.date || new Date().toISOString().slice(0, 10);
  const inc = data.incidents.filter((i) => i.country !== 'UA' && i.origin !== 'historik');
  const wk = inc.filter((i) => i.date > addDays(today, -7)); const before = inc.filter((i) => i.date <= addDays(today, -7) && i.date > addDays(today, -14));
  if (!wk.length && !before.length) return null;
  const by = wk.reduce((m, i) => ((m[i.country] = (m[i.country] || 0) + 1), m), {});
  const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
  const d = wk.length - before.length;
  return h('a', { class: 'coa-link inc-link', href: '#/karta?v=inc' },
    h('span', { class: 'coa-link-main' },
      h('span', { class: 'coa-link-label' }, 'Incidenter i Europa'),
      h('span', { class: 'coa-link-vals' },
        h('span', { class: 'coa-link-val' }, 'Senaste 7 dagarna ', h('b', null, String(wk.length))),
        h('span', { class: `coa-link-val idelta ${d > 0 ? 'up' : d < 0 ? 'dn' : ''}` }, d > 0 ? `▲ +${d} mot veckan före` : d < 0 ? `▼ ${d} mot veckan före` : 'som veckan före'),
        top ? h('span', { class: 'coa-link-val' }, 'Mest i ', h('b', null, countryName(top[0]))) : null)),
    chevRight());
}

// ---------------------------------------------------------------- Bedöm
// One card per news item (event) with at least one linked article. A swipe
// is the verdict on the news; it is written as one row per linked article,
// each source taking its own value when the operator set one with "Ändra".
const SKIP_KEY = 'hm.skippedEvents';
const SKIP_DAYS = 7;
function loadSkipped() {
  try {
    const raw = JSON.parse(localStorage.getItem(SKIP_KEY) || '{}');
    const cutoff = Date.now() - SKIP_DAYS * 86400000;
    return new Map(Object.entries(raw).filter(([, t]) => typeof t === 'number' && t > cutoff));
  } catch { return new Map(); }
}
function saveSkipped(map) { try { localStorage.setItem(SKIP_KEY, JSON.stringify(Object.fromEntries(map))); } catch { /* private mode */ } }
const assessHistory = []; // this session's verdicts, newest last, for "Ångra"

function linkedArticles(e) {
  const seen = new Set();
  return e.articles.filter((a) => a.id && a.url && hostOf(a.url) && !seen.has(a.id) && seen.add(a.id));
}

async function viewAssess(q) {
  if (!isAdmin()) return adminOnly();
  await assessmentsReady;
  const reports = [...await loadAllReports()].sort((a, b) => (a.date < b.date ? 1 : -1));
  const skipped = loadSkipped();
  const selected = parseFacets(q);
  const facetStart = reports.length ? addDays(reports[0].date, -(FACET_DAYS - 1)) : '';
  const facetBar = filterBar(topFacets(reports.filter((r) => r.date >= facetStart).flatMap((r) => r.events), selected), selected, setFacets);

  const isDone = (t) => {
    const cur = currentByArticle();
    return t.linked.every((a) => { const c = cur.get(a.id); return c && c.value !== 0; });
  };
  const seenEvents = new Set();
  let targets = [];
  let unlinkedOnly = 0;
  for (const r of reports) {
    const events = [...r.events].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
    for (const e of events) {
      if (seenEvents.has(e.id) || !matchesFacets(e, selected)) continue;
      seenEvents.add(e.id);
      const linked = linkedArticles(e);
      if (!linked.length) { unlinkedOnly += 1; continue; }
      const t = { event: e, date: r.date, linked, unlinked: e.articles.filter((a) => !linked.includes(a)), favicons: r.favicons || {} };
      if (skipped.has(e.id) || isDone(t)) continue;
      targets.push(t);
    }
  }

  let overrides = new Map(); // article id -> own value, for the card on top
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const counter = h('span', { class: 'small muted nowrap', 'aria-live': 'polite' });
  const stack = h('div', { class: 'stack ev-stack' });
  const undoBtn = h('button', { class: 'btn', type: 'button', onclick: undoLast }, 'Ångra');
  const buttonsBox = h('div');

  function commit(value, cardEl) {
    const t = targets.shift();
    if (!t) return;
    if (value === 'skip') {
      skipped.set(t.event.id, Date.now());
      saveSkipped(skipped);
      assessHistory.push({ target: t, skip: true });
    } else {
      const cur = currentByArticle();
      const rows = [];
      for (const a of t.linked) {
        const v = overrides.has(a.id) ? overrides.get(a.id) : value;
        const now = cur.get(a.id);
        if (now && now.value === v) continue; // already my verdict
        const at = { article: a, event: t.event, date: t.date };
        rows.push({ row: assess(at, v, now || null), at });
      }
      assessHistory.push({ target: t, rows });
    }
    overrides = new Map();
    vibrate();
    if (cardEl && !reduceMotion()) {
      const dx = value === 'skip' ? 0 : value > 0 ? 1 : -1;
      cardEl.style.transform = `translate(${dx * 520}px, ${value === 'skip' ? -700 : 40}px) rotate(${dx * 18}deg)`;
      cardEl.style.opacity = '0';
      setTimeout(() => renderStack(true), 220);
    } else {
      renderStack(true);
    }
  }

  // Takes the whole news item back: unsent rows are dropped, sent ones get
  // a withdrawal (value 0) superseding them, so the history stays intact.
  function undoLast() {
    const item = assessHistory.pop();
    if (!item) return;
    if (item.skip) {
      skipped.delete(item.target.event.id);
      saveSkipped(skipped);
    } else {
      for (const { row, at } of item.rows) {
        const latest = store.assessments.find((x) => x.id === row.id)
          || store.assessments.find((x) => x.client_id && x.client_id === row.client_id)
          || row;
        undo(latest, at);
      }
    }
    targets = targets.filter((x) => x.event.id !== item.target.event.id);
    targets.unshift(item.target);
    overrides = new Map();
    renderStack(true);
  }

  function overrideControls(a) {
    const wrap = h('div', { class: 'srcp-foot' });
    let open = false;
    const previous = currentByArticle().get(a.id);
    const paint = () => {
      const v = overrides.get(a.id);
      wrap.replaceChildren(
        v != null
          ? h('span', { class: 'own' }, verdictPill(v), h('span', { class: 'small muted' }, ' egen bedömning'))
          : h('span', { class: 'small muted' }, previous && previous.value !== 0 ? `Tidigare: ${VERDICT[previous.value]}` : 'Får kortets bedömning'),
        h('button', {
          class: 'linkbtn', type: 'button', 'aria-expanded': String(open),
          onclick: (ev) => { ev.stopPropagation(); open = !open; paint(); },
        }, open ? 'Stäng' : 'Ändra'));
      if (open) {
        wrap.append(h('div', { class: 'mini-actions', role: 'group', 'aria-label': `Egen bedömning av ${a.outlet || 'källan'}` },
          ...STEPS.map((sv) => h('button', {
            class: `a-${sv}`, type: 'button', 'aria-pressed': String(overrides.get(a.id) === sv),
            onclick: (ev) => {
              ev.stopPropagation();
              if (overrides.get(a.id) === sv) overrides.delete(a.id); else overrides.set(a.id, sv);
              open = false;
              paint();
            },
          }, VERDICT[sv])),
          overrides.has(a.id) ? h('button', {
            class: 'a-skip', type: 'button',
            onclick: (ev) => { ev.stopPropagation(); overrides.delete(a.id); open = false; paint(); },
          }, 'Rensa') : null));
      }
    };
    paint();
    return wrap;
  }

  function card(t, behind, entering) {
    const e = t.event;
    const score = e.model_score != null ? e.model_score : e.score;
    const head = h('header', { class: 'ev-head' },
      h('span', { class: 'grip', 'aria-hidden': 'true' }),
      h('div', { class: 'kicker' }, [dateShort(t.date), ...e.topics].join(' · ')),
      h('h2', { class: 'sc-title' }, e.title_sv || e.title),
      h('div', { class: 'ev-meta' }, `Modellens poäng ${fmtScore(score)}/10 · ${plural(t.linked.length, 'källa', 'källor')} med länk`));
    if (behind) return h('article', { class: 'swipe-card ev-card behind', 'aria-hidden': 'true' }, head);

    const label = h('div', { class: 'drag-label', 'aria-hidden': 'true' });
    const body = h('div', { class: 'ev-body' },
      e.summary_sv || e.detail ? h('p', { class: 'ev-summary' }, e.summary_sv || e.detail) : null,
      h('h3', { class: 'kicker' }, 'Källor – tryck för att läsa originalet'),
      h('div', { class: 'srcp-list' }, t.linked.map((a) => sourcePreview(a, { date: t.date, favicons: t.favicons, footer: overrideControls(a) }))),
      t.unlinked.length ? h('div', { class: 'unlinked' },
        h('h3', { class: 'kicker' }, 'Utan länk'),
        h('p', { class: 'small muted' }, `${t.unlinked.map((a) => a.outlet).filter(Boolean).join(', ')} – bedöms inte.`)) : null,
      h('a', { class: 'linkbtn', href: eventHref(t.date, e.id) }, 'Öppna hela händelsen'));
    const el = h('article', { class: `swipe-card ev-card${entering && !reduceMotion() ? ' enter' : ''}`, 'aria-label': e.title_sv || e.title }, label, head, body);

    const handlers = {
      onDrag: (dx, dy) => {
        el.classList.add('dragging');
        el.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx / 18}deg)`;
        const v = verdictFor(dx, dy, true);
        label.textContent = v != null ? VERDICT[v] : '';
        label.className = `drag-label${v != null ? ` show v-${v}` : ''}`;
      },
      onEnd: (dx, dy) => {
        el.classList.remove('dragging');
        const v = verdictFor(dx, dy, true);
        if (v == null) { el.style.transform = ''; label.className = 'drag-label'; return; }
        commit(v, el);
      },
    };
    // The header takes every direction (up = skip); the sources list only
    // horizontal drags, so scrolling it never skips the news by mistake.
    gesture(head, { mode: 'free', ...handlers });
    gesture(body, { mode: 'row', ...handlers });
    return el;
  }

  function renderStack(entering = false) {
    counter.textContent = targets.length ? plural(targets.length, 'nyhet kvar', 'nyheter kvar') : '';
    undoBtn.hidden = !assessHistory.length;
    if (!targets.length) {
      stack.replaceChildren(emptyState(selected.length ? `Allt inom ${selected.map(facetLabel).join(' + ')} är bedömt.` : 'Allt är bedömt.',
        h('a', { class: 'btn', href: '#/mina' }, 'Mina bedömningar'),
        skipped.size ? h('button', {
          class: 'btn', type: 'button',
          onclick: () => { skipped.clear(); saveSkipped(skipped); route(); },
        }, `Visa ${plural(skipped.size, 'överhoppad', 'överhoppade')} igen`) : null,
        unlinkedOnly ? h('p', { class: 'small muted' }, `${plural(unlinkedOnly, 'nyhet', 'nyheter')} saknar länk till källan och kan inte bedömas.`) : null));
      stack.style.height = 'auto';
      buttonsBox.replaceChildren();
      return;
    }
    stack.style.height = '';
    stack.replaceChildren(...(targets[1] ? [card(targets[1], true)] : []), card(targets[0], false, entering));
    buttonsBox.replaceChildren(verdictButtons((v) => commit(v, stack.lastChild),
      h('button', { class: 'a-skip', type: 'button', onclick: () => commit('skip', stack.lastChild) }, 'Hoppa över')));
  }

  renderStack();
  return frag(
    h('header', { class: 'page-head' },
      h('div', null, h('div', { class: 'kicker' }, 'Operatörsbedömning'), h('h1', { class: 'title-xl' }, 'Bedöm')),
      h('a', { class: 'head-link', href: '#/mina' }, 'Mina bedömningar')),
    facetBar,
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
      h('p', { class: 'hint' }, 'Bedöm om påståendet stämmer enligt källan, inte om utgivaren är seriös. Svep höger: trovärdig (längre: mycket). Vänster: tveksam (längre: inte trovärdig). Uppåt i rubriken: hoppa över.'),
      verdictScale(),
      counter),
    stack,
    buttonsBox,
    h('div', { class: 'btn-row' }, undoBtn));
}

// ---------------------------------------------------------------- Mina bedömningar
const expanded = new Set();

function nextStep(value, dir) {
  if (!value) return dir === 'up' ? 1 : -1;
  const i = STEPS.indexOf(value);
  return STEPS[Math.max(0, Math.min(STEPS.length - 1, i + (dir === 'up' ? 1 : -1)))];
}

async function viewMine() {
  if (!isAdmin()) return adminOnly();
  await assessmentsReady;
  const reports = await loadAllReports();
  const events = new Map();
  const articles = new Map();
  for (const r of reports) {
    for (const e of r.events) {
      events.set(`${r.date}|${e.id}`, e);
      for (const a of e.articles) articles.set(a.id, a);
    }
  }
  const rows = [...currentByArticle().values()]
    .sort((a, b) => (a.report_date === b.report_date ? (a.ts < b.ts ? 1 : -1) : a.report_date < b.report_date ? 1 : -1));
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.report_date)) groups.set(r.report_date, []);
    groups.get(r.report_date).push(r);
  }

  const track = trackText((await trackRecords().catch(() => ({})))[store.me && store.me.email]);
  const head = frag(
    backLink('#/bedom', 'Bedöm'),
    h('header', null, h('div', { class: 'kicker' }, 'Operatörsbedömning'), h('h1', { class: 'title-xl' }, 'Mina bedömningar')),
    h('div', { class: 'card card-pad track' },
      h('p', { class: track ? 'track-main' : 'small' }, track ? `Din träffsäkerhet: ${track}` : 'Träffsäkerhet visas när utfall finns.'),
      h('p', { class: 'small muted' }, 'Jämför dina bedömningar med vad självkontrollen senare kom fram till. Visas bara – påverkar inte vikten ännu.')),
    h('p', { class: 'hint' }, 'Svep höger för att höja och vänster för att sänka ett steg. Håll kvar och svep uppåt för att återkalla. Tryck på pilen för historiken.'));
  if (!rows.length) return frag(head, emptyState('Inga bedömningar ännu.', h('a', { class: 'btn primary', href: '#/bedom' }, 'Börja bedöma')));

  return frag(head, [...groups.entries()].map(([date, list]) => h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, dateLong(date)),
    h('div', { class: 'card list' }, list.map((row) => mineRow(row, events.get(`${row.report_date}|${row.event_id}`), articles.get(row.article_id)))))));
}

function mineRow(row, event, article) {
  const target = { article: { id: row.article_id, outlet: row.outlet }, event: { id: row.event_id }, date: row.report_date };
  const apply = (v) => {
    if (v === row.value) return;
    assess(target, v, row);
    vibrate();
  };
  const under = h('div', { class: 'under', 'aria-hidden': 'true' }, h('span'), h('span'));
  const isOpen = expanded.has(row.article_id);
  const toggle = h('button', {
    class: 'out-link', type: 'button', 'aria-expanded': String(isOpen), 'aria-label': 'Visa historik och knappar',
    onclick: () => { if (expanded.has(row.article_id)) expanded.delete(row.article_id); else expanded.add(row.article_id); rerender(); },
  }, chevDown());
  const rowEl = h('div', { class: 'row' },
    h('div', { class: 'row-main' },
      h('span', { class: 'row-title' }, row.outlet || (article && article.outlet) || 'Okänd källa'),
      h('span', { class: 'row-sub' }, event ? (event.title_sv || event.title) : row.event_id)),
    verdictPill(row.value, row.pending),
    toggle);
  const wrap = h('div', { class: 'swipe-row' }, under, rowEl);
  gesture(rowEl, {
    mode: 'row',
    holdForVertical: true,
    onHold: (on) => {
      wrap.classList.toggle('held', on);
      if (on) { vibrate(); paintUnder(under, 0, 1, 'Svep uppåt för att återkalla'); } else { paintUnder(under, null, 0); }
    },
    onDrag: (dx, dy, g) => {
      rowEl.classList.add('dragging');
      rowEl.style.transform = g.axis === 'v' ? `translateY(${Math.max(-24, dy / 6)}px)` : `translateX(${dx}px)`;
      const step = stepFor(dx, dy, g.held);
      if (step === 'withdraw') paintUnder(under, 0, 1, 'Återkalla');
      else if (step) { const v = nextStep(row.value, step); paintUnder(under, v, dx, v === row.value ? 'Redan högst/lägst' : `Ändra till ${VERDICT[v]}`); }
      else paintUnder(under, null, dx || 1, g.axis === 'v' ? 'Svep uppåt för att återkalla' : '');
    },
    onEnd: (dx, dy, g) => {
      rowEl.classList.remove('dragging');
      rowEl.style.transform = '';
      paintUnder(under, null, 0);
      const step = stepFor(dx, dy, g.held);
      if (step === 'withdraw') { if (row.value !== 0) apply(0); } else if (step) apply(nextStep(row.value, step));
    },
  });
  const chain = chainOf(row);
  const panel = isOpen ? h('div', { class: 'expand' },
    h('ol', { class: 'chain', 'aria-label': 'Historik, senaste först' }, chain.map((c) => h('li', null,
      h('span', { class: 'when' }, c.pending ? 'Väntar på uppladdning' : tsFmt(c.ts)),
      verdictPill(c.value, c.pending),
      c.operator && store.me && c.operator !== store.me.email ? h('span', { class: 'small muted' }, c.operator) : null,
      !c.pending ? h('span', { class: 'small muted' }, `#${String(c.id).slice(0, 8)}`) : null))),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', type: 'button', onclick: () => apply(nextStep(row.value, 'down')) }, 'Sänk'),
      h('button', { class: 'btn', type: 'button', onclick: () => apply(nextStep(row.value, 'up')) }, 'Höj'),
      h('button', { class: 'btn', type: 'button', disabled: row.value === 0, onclick: () => apply(0) }, 'Återkalla'),
      event ? h('a', { class: 'btn', href: eventHref(row.report_date, row.event_id) }, 'Öppna händelsen') : null)) : null;
  return frag(wrap, panel);
}

// ---------------------------------------------------------------- Admin
const ADMIN_TABS = [['status', 'Status'], ['sources', 'Källor'], ['users', 'Användare'], ['notices', 'Meddelanden'], ['security', 'Säkerhet'], ['audit', 'Logg']];
const REASONS = [
  ['not_allowed', 'Ej behörig', 'Verifierad e-post som inte finns bland användarna'],
  ['invalid_jwt', 'Ogiltig inloggning', 'Förfalskad, utgången eller trasig inloggningsbiljett'],
  ['forbidden', 'Otillåten åtgärd', 'Rollen får inte göra detta, t.ex. läsare som bedömer'],
  ['bad_request', 'Felaktig data', 'Trasiga eller manipulerade anrop'],
  ['rate_limited', 'För många anrop', 'Anropsgränsen nåddes'],
  ['bad_origin', 'Fel ursprung', 'Ändring skickad från en annan webbplats'],
];
const REASON_SV = Object.fromEntries(REASONS.map(([k, l]) => [k, l]));
const ACTION_SV = {
  add_user: 'Lade till', user_add: 'Lade till', add: 'Lade till', reactivate: 'Återaktiverade', user_reactivate: 'Återaktiverade',
  role_change: 'Ändrade roll', set_role: 'Ändrade roll', user_role: 'Ändrade roll', change_role: 'Ändrade roll',
  deactivate: 'Tog bort', user_deactivate: 'Tog bort', remove_user: 'Tog bort', delete_user: 'Tog bort',
  notice: 'Skickade meddelande', notice_removed: 'Tog bort meddelande', alarm: 'Larm', alarm_cleared: 'Larm upphävt', seed: 'Startvärden',
  invite: 'Bjöd in', refresh: 'Uppdaterade alla appar', source: 'La till källa', source_removed: 'Tog bort källa',
};
const ROLE_SV = { admin: 'Administratör', reader: 'Läsare' };
const adminMsg = { text: '', error: false };

function rowsOf(body, key) { return Array.isArray(body) ? body : Array.isArray(body && body[key]) ? body[key] : Array.isArray(body && body.rows) ? body.rows : []; }
const whenFmt = (ts) => (ts ? tsFmt(ts) : '–');
const ago = (ts) => {
  if (!ts) return 'aldrig';
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (Number.isNaN(s)) return '–';
  if (s < 90) return 'nyss';
  if (s < 3600) return `${Math.round(s / 60)} min sedan`;
  if (s < 86400) return `${Math.round(s / 3600)} h sedan`;
  return tsFmt(ts);
};

async function viewAdmin(q) {
  if (!isAdmin()) return adminOnly();
  const tab = ADMIN_TABS.some(([k]) => k === q.get('s')) ? q.get('s') : 'status';
  let body;
  try {
    body = tab === 'users' ? await adminUsers()
      : tab === 'sources' ? await adminSources()
      : tab === 'notices' ? await adminNotices()
      : tab === 'security' ? await adminSecurity()
        : tab === 'status' ? await adminStatus()
          : await adminAudit();
  } catch (e) {
    if (e instanceof AuthError) throw e;
    body = h('div', { class: 'card card-pad' }, h('p', { class: 'small' }, `Kunde inte hämta: ${e.message || e}`),
      h('button', { class: 'btn', type: 'button', onclick: () => route({ keepScroll: true }) }, 'Försök igen'));
  }
  return frag(
    backLink('#/', 'Idag'),
    h('header', null, h('div', { class: 'kicker' }, 'Administration'), h('h1', { class: 'title-xl' }, 'Status')),
    h('div', { class: 'seg seg-tight', role: 'tablist', 'aria-label': 'Delar' },
      ADMIN_TABS.map(([k, label]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(k === tab), 'aria-pressed': String(k === tab),
        onclick: () => { adminMsg.text = ''; updateHash((qq) => qq.set('s', k)); },
      }, label))),
    adminMsg.text ? h('p', { class: `notice${adminMsg.error ? ' err' : ''}`, role: 'status' }, adminMsg.text) : null,
    body);
}

async function adminMutate(method, path, payload, okText) {
  try {
    await adminSend(method, path, payload);
    adminMsg.text = okText; adminMsg.error = false;
  } catch (e) {
    if (e instanceof AuthError) throw e;
    adminMsg.text = e instanceof OfflineError ? 'Ingen anslutning – ändringen gjordes inte.' : `Ändringen gjordes inte: ${e.message}`;
    adminMsg.error = true;
  }
  route({ keepScroll: true });
}

async function adminUsers() {
  const [usersBody, tracks, reqBody] = await Promise.all([adminGet('/api/admin/users'), trackRecords().catch(() => ({})),
    adminGet('/api/admin/access-requests?status=requested').catch(() => [])]);
  const requests = rowsOf(reqBody, 'requests');
  const users = rowsOf(usersBody, 'users');
  const me = store.me && store.me.email;
  const isOwnerRow = (u) => u.is_owner === true || u.owner === true || (store.me && store.me.is_owner && u.email === me);
  const activeAdmins = users.filter((u) => u.active !== false && u.active !== 0 && u.role === 'admin');
  users.sort((a, b) => (Number(b.active !== false && b.active !== 0) - Number(a.active !== false && a.active !== 0))
    || (a.role === b.role ? 0 : a.role === 'admin' ? -1 : 1) || String(a.email).localeCompare(String(b.email)));

  const email = h('input', { id: 'nu-email', type: 'email', required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'namn@exempel.se', inputmode: 'email' });
  const role = h('select', { id: 'nu-role' }, h('option', { value: 'reader' }, 'Läsare – kan inte bedöma'), h('option', { value: 'admin' }, 'Administratör'));
  const invite = h('input', { id: 'nu-invite', type: 'checkbox', checked: true });
  const addForm = h('form', {
    class: 'card card-pad form',
    onsubmit: (ev) => {
      ev.preventDefault();
      const v = email.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { adminMsg.text = 'Skriv en giltig e-postadress.'; adminMsg.error = true; route({ keepScroll: true }); return; }
      adminInvite('POST', '/api/admin/users', { email: v, role: role.value, invite: invite.checked },
        `${v} har lagts till som ${ROLE_SV[role.value].toLowerCase()}.`);
    },
  },
  h('h2', { class: 'kicker' }, 'Lägg till användare'),
  h('label', { class: 'search-label', for: 'nu-email' }, 'E-postadress'), email,
  h('label', { class: 'search-label', for: 'nu-role' }, 'Roll'), role,
  h('div', { class: 'check-row' }, invite, h('label', { for: 'nu-invite' }, 'Skapa en inbjudningslänk att skicka själv')),
  h('button', { class: 'btn primary', type: 'submit' }, 'Lägg till'),
  h('p', { class: 'small muted' }, 'Du får en länk att skicka med SMS, Signal eller eget mejl. Personen loggar in med en engångskod till adressen – inget lösenord, och länken ensam ger ingen åtkomst.'));

  const card = (u) => {
    const active = u.active !== false && u.active !== 0;
    const owner = isOwnerRow(u);
    const self = u.email === me;
    const lastAdmin = active && u.role === 'admin' && activeAdmins.length <= 1;
    const lockReason = owner ? 'Ägaren är alltid administratör och kan inte ändras eller tas bort.'
      : lastAdmin ? 'Sista administratören – lägg till en till innan du ändrar här.'
        : self ? 'Du kan inte ändra din egen roll eller ta bort dig själv.' : null;
    const n = u.assessments ?? u.assessment_count ?? u.assessments_count ?? u.n_assessments;
    const target = `/api/admin/users/${encodeURIComponent(u.email)}`;
    return h('div', { class: `ucard${active ? '' : ' inactive'}` },
      h('div', { class: 'ucard-top' },
        h('b', { class: 'uemail' }, u.email),
        h('span', { class: `pill ${u.role === 'admin' ? 'pill-admin' : ''}` }, ROLE_SV[u.role] || u.role),
        owner ? h('span', { class: 'pill pill-owner' }, 'Ägare') : null,
        active ? null : h('span', { class: 'pill pill-off' }, 'Borttagen')),
      h('p', { class: 'small muted' }, `Senast inne: ${ago(u.last_seen)}${n != null ? ` · ${plural(Number(n), 'bedömning', 'bedömningar')}` : ''}`),
      h('p', { class: 'small muted' },
        `Hemskärm: ${u.installed_at ? 'ja' : 'nej'}${u.platform ? ` · ${PLATFORM_SV[u.platform] || u.platform}` : ''}`,
        u.role === 'admin' ? ` · Träffsäkerhet: ${trackText(tracks[u.email]) || '–'}` : ''),
      active ? inviteLine(u) : null,
      lockReason ? h('p', { class: 'small lock' }, lockReason) : null,
      h('div', { class: 'btn-row' },
        active
          ? frag(
            u.last_seen ? null : inviteOpen(u)
              ? h('button', { class: 'btn', type: 'button', onclick: () => showInviteLink(u.email, u.invite_id, u.role) }, 'Visa inbjudningslänken')
              : h('button', {
                class: 'btn', type: 'button',
                onclick: () => adminInvite('POST', `${target}/invite`, {}, `Ny inbjudningslänk till ${u.email}.`),
              }, u.invite_status ? 'Ny inbjudningslänk' : 'Skapa inbjudningslänk'),
            h('button', {
              class: 'btn', type: 'button', disabled: !!lockReason,
              onclick: () => {
                const next = u.role === 'admin' ? 'reader' : 'admin';
                adminMutate('PATCH', target, { role: next }, `${u.email} är nu ${ROLE_SV[next].toLowerCase()}.`);
              },
            }, u.role === 'admin' ? 'Gör till läsare' : 'Gör till administratör'),
            h('button', {
              class: 'btn danger', type: 'button', disabled: !!lockReason,
              onclick: () => openSheet((close) => frag(
                h('h2', { class: 'title-m' }, `Ta bort ${u.email}?`),
                h('p', { class: 'small' }, 'Personen kommer inte längre in i appen. Historik och bedömningar sparas, och personen kan läggas till igen.'),
                h('div', { class: 'sheet-actions' },
                  h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, 'Avbryt'),
                  h('button', { class: 'btn danger', type: 'button', onclick: () => { close(); adminMutate('DELETE', target, null, `${u.email} har tagits bort.`); } }, 'Ta bort'))),
              { label: `Ta bort ${u.email}` }),
            }, 'Ta bort'))
          : h('button', { class: 'btn', type: 'button', onclick: () => adminMutate('POST', '/api/admin/users', { email: u.email, role: u.role || 'reader' }, `${u.email} är återaktiverad.`) }, 'Återaktivera')));
  };

  return frag(
    accessRequestsSection(requests),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, `Användare · ${users.filter((u) => u.active !== false && u.active !== 0).length} aktiva`),
      h('div', { class: 'ulist' }, users.map(card))),
    addForm);
}

// Version 3.32: people who logged in without an account and asked for one
// ("Vill du hjälpa till att bedöma källor?"). Approving makes them a reader
// and shows the invitation link; denying keeps them a guest.
function accessRequestsSection(requests) {
  if (!requests.length) return null;
  const decide = async (r, decision) => {
    let res = null;
    try {
      res = await adminSend('POST', `/api/admin/access-requests/${r.id}`, { decision, invite: decision === 'approve' });
      adminMsg.text = decision === 'approve' ? `${r.email} är nu läsare.` : `Förfrågan från ${r.email} avslogs.`;
      adminMsg.error = false;
    } catch (e) {
      if (e instanceof AuthError) throw e;
      adminMsg.text = e instanceof OfflineError ? 'Ingen anslutning – inget ändrades.' : `Inget ändrades: ${e.message}`;
      adminMsg.error = true;
    }
    await route({ keepScroll: true });
    const u = res && res.user;
    if (u && u.invite_id) showInviteLink(u.email, u.invite_id, u.role);
  };
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker amber' }, `Åtkomstförfrågningar · ${requests.length}`),
    h('p', { class: 'small muted' }, 'De har loggat in med sin adress och bett om ett konto. Godkänn gör dem till läsare och ger dig en inbjudningslänk att skicka.'),
    h('div', { class: 'ulist' }, requests.map((r) => h('div', { class: 'ucard' },
      h('div', { class: 'ucard-top' }, h('b', { class: 'uemail' }, r.email)),
      h('p', { class: 'small muted' }, `Frågade ${ago(r.ts)}`),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => decide(r, 'approve') }, 'Godkänn som läsare'),
        h('button', { class: 'btn', type: 'button', onclick: () => decide(r, 'deny') }, 'Avslå'))))));
}

// Version 3.31: invitations are links the admin shares; no mail.
const INVITE_DAYS = 7;
const inviteExpired = (u) => !u.invite_requested_at || Date.now() > Date.parse(u.invite_requested_at) + INVITE_DAYS * 86400000;
const inviteOpen = (u) => (u.invite_status === 'link' || u.invite_status === 'opened') && !inviteExpired(u) && !!u.invite_id;
function inviteLine(u) {
  const st = u.invite_status;
  if (!st || st === 'cancelled') {
    return u.last_seen ? null : h('p', { class: 'small muted invite-line' }, 'Ingen inbjudningslänk skapad.');
  }
  const text = st === 'used' ? `Inbjudan använd – inloggad ${whenFmt(u.invite_sent_at)}`
    : (st === 'link' || st === 'opened') && inviteExpired(u) ? `Inbjudningslänken gick ut (skapad ${ago(u.invite_requested_at)})`
      : st === 'link' ? `Inbjudningslänk skapad ${ago(u.invite_requested_at)} – inte öppnad än`
        : st === 'opened' ? `Inbjudningslänken öppnad – inte inloggad än (skapad ${ago(u.invite_requested_at)})`
          : st === 'sent' ? `Inbjudan mejlad ${whenFmt(u.invite_sent_at)}`
            : st === 'pending' ? 'Gammal mejlinbjudan som aldrig skickades – skapa en länk i stället'
              : `Inbjudan kunde inte skickas: ${u.invite_error || 'okänt fel'}`;
  return h('p', { class: `small muted invite-line${st === 'failed' || st === 'pending' ? ' warn' : ''}` }, text);
}

// Adds a user or makes a new link, then shows the link to pass on.
async function adminInvite(method, path, payload, okText) {
  let row = null;
  try {
    row = await adminSend(method, path, payload);
    adminMsg.text = okText; adminMsg.error = false;
  } catch (e) {
    if (e instanceof AuthError) throw e;
    adminMsg.text = e instanceof OfflineError ? 'Ingen anslutning – ändringen gjordes inte.' : `Ändringen gjordes inte: ${e.message}`;
    adminMsg.error = true;
  }
  await route({ keepScroll: true });
  if (row && row.invite_id && (row.invite_status === 'link' || row.invite_status === 'opened')) showInviteLink(row.email, row.invite_id, row.role);
}

function showInviteLink(email, id, role) {
  const link = `${location.origin}/#/valkommen?i=${id}`;
  const text = `Hej! Jag har bjudit in dig till Hotmonitor${role === 'admin' ? ' som administratör' : ''}. Öppna länken och logga in med din e-post (${email}) – du får en engångskod: ${link}`;
  openSheet((close) => {
    const status = h('p', { class: 'small muted', role: 'status', 'aria-live': 'polite' });
    const copy = async (what, label) => {
      try { await navigator.clipboard.writeText(what); status.textContent = `${label} kopierad.`; } catch { status.textContent = 'Kunde inte kopiera – markera texten och kopiera själv.'; }
    };
    return frag(
      h('h2', { class: 'title-m' }, 'Inbjudningslänk'),
      h('p', { class: 'small' }, `Till ${email}. Gäller i ${INVITE_DAYS} dagar. Skicka den själv – länken ensam ger ingen åtkomst; inloggningen kräver en engångskod till adressen.`),
      h('input', { class: 'share-url', type: 'text', readonly: true, value: link, onfocus: (ev) => ev.target.select() }),
      h('div', { class: 'btn-row' },
        navigator.share ? h('button', { class: 'btn primary', type: 'button',
          onclick: () => navigator.share({ title: 'Inbjudan till Hotmonitor', text }).catch(() => {}) }, 'Dela') : null,
        h('button', { class: 'btn', type: 'button', onclick: () => copy(text, 'Meddelandet') }, 'Kopiera meddelande'),
        h('button', { class: 'btn', type: 'button', onclick: () => copy(link, 'Länken') }, 'Kopiera länk')),
      status,
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Stäng')));
  }, { label: 'Inbjudningslänk' });
}

// The page an invitation link opens.
async function viewWelcome(q) {
  const id = q.get('i') || '';
  let inv = null;
  try {
    const res = await fetch(`/api/invite/${encodeURIComponent(id)}`, { cache: 'no-store', credentials: 'same-origin' });
    inv = await res.json().catch(() => null);
  } catch { inv = null; }
  const head = h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'kicker' }, 'Inbjudan'), h('h1', { class: 'title-xl' }, 'Välkommen till Hotmonitor')));
  const about = h('p', { class: 'body-sm' }, 'Hotmonitor sammanställer varje dag öppna uppgifter om ryska hybridhot mot Nato, EU och Ukraina: händelser, källor, styrkor och anfall. Ett privat projekt, ingen myndighet.');
  if (!inv || !inv.role) {
    return frag(head, about, h('div', { class: 'notice', role: 'note' }, 'Länken gäller inte längre. Be den som bjöd in dig om en ny – eller läs som gäst.'),
      h('a', { class: 'btn', href: '#/' }, 'Till Hotläget'));
  }
  const loggedIn = store.me && store.me.email;
  return frag(head, about,
    h('section', { class: 'card card-pad' },
      h('p', null, `Du är inbjuden som `, h('b', null, (ROLE_SV[inv.role] || inv.role).toLowerCase()), ` med adressen ${inv.email_hint}.`),
      inv.used || loggedIn ? h('p', { class: 'small muted' }, 'Inbjudan är redan använd – du är inloggad.')
        : !inv.valid ? h('p', { class: 'small warn' }, 'Länken har gått ut. Be om en ny.')
          : h('p', { class: 'small muted' }, `Logga in med den adressen. Du får en engångskod i mejlen – inget lösenord. Länken gäller till ${dateShort(inv.expires.slice(0, 10))}.`),
      loggedIn ? h('a', { class: 'btn primary', href: '#/' }, 'Till Hotläget')
        : inv.valid ? h('a', { class: 'btn primary', href: '/login' }, 'Logga in') : null),
    loggedIn ? null : h('a', { class: 'linkbtn', href: '#/' }, 'Läs som gäst i stället'));
}

const SOURCE_KIND_SV = { rss: 'RSS-flöde', article: 'Artikel' };

async function adminSources() {
  const sources = rowsOf(await adminGet('/api/admin/sources'), 'sources');
  const url = h('input', {
    id: 'src-url', type: 'url', required: true, inputmode: 'url', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', placeholder: 'https://…',
  });
  const kind = h('select', { id: 'src-kind' },
    h('option', { value: 'auto' }, 'Avgör automatiskt'), h('option', { value: 'article' }, 'Enskild artikel'),
    h('option', { value: 'rss' }, 'RSS-flöde (även en sajts startsida)'));
  const addBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Lägg till');
  const pasteBtn = navigator.clipboard && navigator.clipboard.readText ? h('button', {
    class: 'btn', type: 'button',
    onclick: async () => {
      try { url.value = (await navigator.clipboard.readText()).trim(); } catch { url.focus(); }
    },
  }, 'Klistra in') : null;
  const form = h('form', {
    class: 'card card-pad form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const u = url.value.trim();
      if (!u) { url.focus(); return; }
      addBtn.disabled = true; addBtn.textContent = 'Kontrollerar…';
      try {
        const res = await adminSend('POST', '/api/admin/sources', { url: u, kind: kind.value });
        const src = res && res.source;
        adminMsg.text = src
          ? `${SOURCE_KIND_SV[src.kind] || 'Källa'} tillagd: ${src.title || src.url}. ${src.kind === 'rss'
            ? 'Flödet läses från nästa körning.' : 'Artikeln läses av nästa körningar (i tre dygn).'}`
          : 'Källan är tillagd.';
        adminMsg.error = false;
      } catch (e) {
        if (e instanceof AuthError) throw e;
        adminMsg.text = e instanceof OfflineError ? 'Ingen anslutning – källan lades inte till.' : `Källan lades inte till: ${e.message}`;
        adminMsg.error = true;
      }
      route({ keepScroll: true });
    },
  },
  h('h2', { class: 'kicker' }, 'Lägg till källa'),
  h('p', { class: 'small' }, 'Klistra in en länk till en artikel eller ett RSS-flöde. Appen känner själv igen vilket det är; en sajts startsida blir dess RSS-flöde om du väljer det. Telegram och rysk statsmedia tas inte emot.'),
  h('label', { class: 'search-label', for: 'src-url' }, 'Länk'), url,
  h('label', { class: 'search-label', for: 'src-kind' }, 'Typ'), kind,
  h('div', { class: 'btn-row' }, pasteBtn, addBtn));

  const row = (x) => h('div', { class: 'ucard' },
    h('div', { class: 'ucard-top' }, h('b', null, x.title || hostOf(x.url) || x.url)),
    h('p', { class: 'small muted' }, `${SOURCE_KIND_SV[x.kind] || x.kind} · ${hostOf(x.url) || ''} · ${x.added_by || ''} · ${whenFmt(x.added_at)}`),
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: () => openSheet((close) => frag(
          h('h2', { class: 'title-m' }, `Ta bort "${x.title || hostOf(x.url)}"?`),
          h('p', { class: 'small' }, 'Källan läses inte längre av körningarna. Rapporter som redan använt den påverkas inte.'),
          h('div', { class: 'sheet-actions' },
            h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, 'Avbryt'),
            h('button', { class: 'btn danger', type: 'button', onclick: () => { close(); adminMutate('DELETE', `/api/admin/sources/${encodeURIComponent(x.id)}`, null, 'Källan är borttagen.'); } }, 'Ta bort'))),
        { label: 'Ta bort källan' }),
      }, 'Ta bort')));

  const feeds = sources.filter((x) => x.kind === 'rss');
  const articles = sources.filter((x) => x.kind === 'article');
  return frag(
    form,
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, `Tillagda RSS-flöden · ${feeds.length}`),
      feeds.length ? h('div', { class: 'ulist' }, feeds.map(row))
        : h('p', { class: 'small muted' }, 'Inga ännu. De 21 grundflödena (SVT, DN, BBC m.fl.) läses alltid.')),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, `Tillagda artiklar · ${articles.length}`),
      articles.length ? h('div', { class: 'ulist' }, articles.map(row))
        : h('p', { class: 'small muted' }, 'Inga ännu.')));
}

async function adminNotices() {
  const [statusBody, notices] = await Promise.all([adminGet('/api/admin/status').catch(() => ({})), loadNotices()]);
  const devices = statusBody && statusBody.push && Number(statusBody.push.subscriptions);
  const title = h('input', { id: 'nt-title', type: 'text', required: true, maxlength: 80, autocomplete: 'off', placeholder: 'T.ex. Ny version av appen' });
  const body = h('textarea', { id: 'nt-body', required: true, maxlength: 500, rows: 4, placeholder: 'Vad vill du säga?' });
  const link = h('select', { id: 'nt-link' },
    h('option', { value: '' }, 'Ingen länk'), h('option', { value: '#/' }, 'Idag'), h('option', { value: '#/bedom' }, 'Bedöm'));
  const push = h('input', { id: 'nt-push', type: 'checkbox', checked: true });
  const expiry = h('select', { id: 'nt-exp' },
    ...[[1, '1 dag'], [3, '3 dagar'], [7, '7 dagar'], [14, '14 dagar']].map(([v, l]) => h('option', { value: String(v), selected: v === 7 }, l)));
  const sendBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Skicka meddelande');
  const form = h('form', {
    class: 'card card-pad form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const t = title.value.trim(); const b = body.value.trim();
      if (!t || !b) { adminMsg.text = 'Skriv både rubrik och text.'; adminMsg.error = true; route({ keepScroll: true }); return; }
      sendBtn.disabled = true;
      try {
        const res = await adminSend('POST', '/api/admin/notices', {
          title: t, body: b, url: link.value || null, push: push.checked, expires_days: Number(expiry.value),
        });
        const n = Number(res && res.pushed) || 0;
        adminMsg.text = push.checked
          ? `Meddelandet är publicerat. Skickat som notis till ${plural(n, 'enhet', 'enheter')}${res && res.failed ? ` (${res.failed} misslyckades)` : ''}.`
          : 'Meddelandet är publicerat i appen (ingen notis).';
        adminMsg.error = false;
      } catch (e) {
        if (e instanceof AuthError) throw e;
        adminMsg.text = e instanceof OfflineError ? 'Ingen anslutning – meddelandet skickades inte.' : `Meddelandet skickades inte: ${e.message}`;
        adminMsg.error = true;
      }
      route({ keepScroll: true });
    },
  },
  h('h2', { class: 'kicker' }, 'Nytt meddelande'),
  h('label', { class: 'search-label', for: 'nt-title' }, 'Rubrik'), title,
  h('label', { class: 'search-label', for: 'nt-body' }, 'Text'), body,
  h('label', { class: 'search-label', for: 'nt-link' }, 'Länk i appen'), link,
  h('label', { class: 'search-label', for: 'nt-exp' }, 'Visas i'), expiry,
  h('div', { class: 'check-row' }, push, h('label', { for: 'nt-push' }, 'Skicka även som notis till alla som slagit på notiser')),
  h('p', { class: 'small muted' }, Number.isFinite(devices)
    ? `${plural(devices, 'enhet', 'enheter')} har notiser påslagna just nu.`
    : 'Antalet enheter med notiser kunde inte hämtas.'),
  sendBtn);

  const row = (n) => h('div', { class: 'ucard' },
    h('div', { class: 'ucard-top' }, h('b', null, n.title)),
    h('p', { class: 'small' }, n.body),
    h('p', { class: 'small muted' }, `${n.author || ''} · ${whenFmt(n.ts)} · visas till ${whenFmt(n.expires_at)}`),
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: () => openSheet((close) => frag(
          h('h2', { class: 'title-m' }, `Ta bort "${n.title}"?`),
          h('p', { class: 'small' }, 'Meddelandet försvinner från appen. Notiser som redan skickats går inte att ta tillbaka.'),
          h('div', { class: 'sheet-actions' },
            h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, 'Avbryt'),
            h('button', { class: 'btn danger', type: 'button', onclick: () => { close(); adminMutate('DELETE', `/api/admin/notices/${encodeURIComponent(n.id)}`, null, 'Meddelandet är borttaget.').then(() => loadNotices().catch(() => {})); } }, 'Ta bort'))),
        { label: 'Ta bort meddelandet' }),
      }, 'Ta bort')));

  const last = statusBody && statusBody.refresh;
  const rMsg = h('input', { id: 'rf-msg', type: 'text', maxlength: 200, autocomplete: 'off', placeholder: 'T.ex. Rättad poäng i dagens rapport' });
  const rBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Uppdatera alla appar');
  const refreshForm = h('form', {
    class: 'card card-pad form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      rBtn.disabled = true;
      try {
        const res = await adminSend('POST', '/api/admin/refresh', { message: rMsg.value.trim() || null });
        const n = Number(res && res.pushed) || 0;
        // This page sent it and is current: show the line instead of reloading.
        if (res && res.refresh) markRefreshSent(res.refresh);
        adminMsg.text = `Uppdateringen är skickad. Notis till ${plural(n, 'enhet', 'enheter')}${res && res.failed ? ` (${res.failed} misslyckades)` : ''}; öppna appar laddar om, övriga nästa gång de öppnas.`;
        adminMsg.error = false;
      } catch (e) {
        if (e instanceof AuthError) throw e;
        adminMsg.text = e instanceof OfflineError ? 'Ingen anslutning – uppdateringen skickades inte.' : `Uppdateringen skickades inte: ${e.message}`;
        adminMsg.error = true;
      }
      route({ keepScroll: true });
    },
  },
  h('h2', { class: 'kicker' }, 'Uppdatera alla appar'),
  h('p', { class: 'small' }, 'Skickar en notis och får alla öppna appar att ladda om, med ny version om en finns och färska data. Överst i appen står sedan "Appen har uppdaterats".'),
  h('label', { class: 'search-label', for: 'rf-msg' }, 'Vad har ändrats? (valfritt)'), rMsg,
  last && last.at ? h('p', { class: 'small muted' }, `Senast: ${whenFmt(last.at)} av ${last.by || '–'}${last.message ? ` – ${last.message}` : ''}`) : null,
  rBtn);

  return frag(
    refreshForm,
    form,
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, `Aktiva meddelanden · ${notices.length}`),
      notices.length ? h('div', { class: 'ulist' }, notices.map(row)) : h('p', { class: 'small muted' }, 'Inga aktiva meddelanden.')));
}

async function adminSecurity() {
  const data = await adminGet('/api/admin/security?days=7');
  const rows = rowsOf(data, 'rows').slice().sort((a, b) => (a.ts < b.ts ? 1 : -1));
  const now = Date.now();
  const fromRows = (reason, ms) => rows.filter((r) => r.reason === reason && now - new Date(r.ts).getTime() <= ms).length;
  const pick = (reason, win) => {
    const c = data && data.counts;
    const alt = data && data[`counts_${win}`];
    if (c && c[win] && c[win][reason] != null) return Number(c[win][reason]);
    if (c && c[reason] && typeof c[reason] === 'object' && c[reason][win] != null) return Number(c[reason][win]);
    if (alt && alt[reason] != null) return Number(alt[reason]);
    return fromRows(reason, win === '24h' ? 86400000 : 7 * 86400000);
  };
  const tiles = REASONS.map(([k, label, help]) => {
    const d1 = pick(k, '24h');
    const d7 = pick(k, '7d');
    const cls = d1 > 20 ? 'danger' : d1 || d7 ? 'warn' : '';
    return h('div', { class: `stat ${cls}`, title: help },
      h('div', { class: 'stat-label' }, label),
      h('div', { class: 'stat-value' }, String(d1)),
      h('div', { class: 'small' }, `senaste dygnet · ${d7} på 7 dygn`));
  });
  const total24 = REASONS.reduce((n, [k]) => n + pick(k, '24h'), 0);
  return frag(
    h('p', { class: 'small muted' }, total24 ? `${plural(total24, 'händelse', 'händelser')} det senaste dygnet.` : 'Inga misslyckade eller misstänkta försök det senaste dygnet.'),
    h('section', { class: 'stat-grid' }, tiles),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Senaste händelser'),
      rows.length ? h('div', { class: 'card list' }, rows.slice(0, 200).map((r) => h('div', { class: 'row srow' },
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, h('span', { class: `pill ${r.reason === 'not_allowed' || r.reason === 'invalid_jwt' ? 'pill-warn' : ''}` }, REASON_SV[r.reason] || r.reason || 'Okänt'), ' ', r.email || 'okänd avsändare'),
          h('span', { class: 'row-sub' }, [whenFmt(r.ts), r.ip_country, [r.method, r.path].filter(Boolean).join(' ')].filter(Boolean).join(' · ')),
          r.detail ? h('span', { class: 'row-sub' }, r.detail) : null)))) : h('p', { class: 'muted small' }, 'Inga registrerade händelser de senaste 7 dygnen.')));
}

// The scheduled runs (Version 3.4): one light per job and for the Mac, the
// worst of them on top. The Worker decides the lights; see runHealth there.
const LIGHT_SV = { green: 'Grönt', yellow: 'Gult', red: 'Rött' };
const HOST_SV = { cloud: 'GitHub Actions', mac: 'Macen' };
const RUNS_HEADLINE = { green: 'Allt snurrar', yellow: 'Något att hålla koll på', red: 'Något har gått fel' };

const lightDot = (light) => h('span', { class: `dot dot-${light}`, role: 'img', 'aria-label': LIGHT_SV[light] || light });
const runMinutes = (r) => (r.finished_at
  ? `${Math.max(1, Math.round((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 60000))} min` : 'pågår');
const runLight = (r) => (r.status === 'failed' ? 'red' : r.status === 'partial' || (r.status === 'ok' && r.warnings.length) ? 'yellow' : 'green');
const logLink = (r) => (r.log_url ? frag(' · ', h('a', { href: r.log_url, target: '_blank', rel: 'noopener' }, 'Logg')) : null);

// Version 3.63: how often it works, the last 30 days: each job's runs, each
// source's reads, and the own reports.
const JOB_SV = { daily: 'Morgonrapport', hourly: 'Trådbevakning', trends: 'Narrativ', authorities: 'Myndigheter', telegram: 'Telegramlogg',
  forces: 'Styrkor (extra)', strikes: 'Anfall', incidents: 'Incidenter', invites: 'Inbjudningar', acled: 'ACLED', models_check: 'Modellkoll' };
function relPct(ok, all) { return all ? Math.round((100 * ok) / all) : null; }
function rateCls(p) { return p == null ? '' : p >= 95 ? 'ok' : p >= 80 ? 'warn' : 'danger'; }
function reliabilitySection(rel) {
  if (!rel) return null;
  const bars = (p) => h('span', { class: `rel-bar ${rateCls(p)}`, 'aria-hidden': 'true' }, h('span', { style: `width:${p ?? 0}%` }));
  const runs = rel.runs || [];
  const srcs = rel.sources || [];
  const br = rel.briefs;
  const totalReads = srcs.reduce((n, x) => n + x.reads, 0);
  const failedReads = srcs.reduce((n, x) => n + x.failed, 0);
  const bad = srcs.filter((x) => x.failed > 0).slice(0, 12);
  return frag(
    h('h2', { class: 'kicker' }, `Hur ofta det fungerar · ${rel.days} dagar`),
    h('div', { class: 'card list' },
      runs.length ? runs.map((r) => {
        const p = relPct(r.ok + r.partial, r.runs);
        return h('div', { class: 'row srow' },
          h('div', { class: 'row-main' },
            h('span', { class: 'row-title' }, r.label || JOB_SV[r.job] || r.job, h('span', { class: 'muted' }, ` · ${r.runs} körningar`)),
            h('span', { class: 'row-sub' }, [`${r.ok} utan fel`, r.partial ? `${r.partial} delvis` : null, r.failed ? `${r.failed} misslyckade` : null,
              r.hung ? `${r.hung} hängde` : null, `senast ${tsFmt(r.last)}`].filter(Boolean).join(' · '))),
          h('span', { class: `rel-pct ${rateCls(p)}` }, p == null ? '–' : `${p} %`), bars(p));
      }) : h('div', { class: 'row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-sub' }, 'Inga körningar rapporterade än.')))),
    h('div', { class: 'card list' },
      h('div', { class: 'row srow' },
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, 'Läsningar av källor', h('span', { class: 'muted' }, ` · ${totalReads} läsningar av ${srcs.length} källor`)),
          h('span', { class: 'row-sub' }, totalReads ? `${failedReads} misslyckades. ${bad.length ? 'Sämst först:' : 'Alla källor svarade.'}` : 'Inga läsningar rapporterade än; de räknas från och med nu.')),
        h('span', { class: `rel-pct ${rateCls(relPct(totalReads - failedReads, totalReads))}` }, totalReads ? `${relPct(totalReads - failedReads, totalReads)} %` : '–')),
      bad.map((x) => h('div', { class: 'row srow' },
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, x.source, x.failing_now ? h('span', { class: 'rel-now' }, ' fallerar nu') : null),
          h('span', { class: 'row-sub' }, `${x.failed} av ${x.reads} misslyckades${x.last_error ? ` · ${x.last_error}` : ''}`)),
        h('span', { class: `rel-pct ${rateCls(relPct(x.reads - x.failed, x.reads))}` }, `${relPct(x.reads - x.failed, x.reads)} %`)))),
    br ? h('div', { class: 'card list' },
      h('div', { class: 'row srow' },
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, 'Egna rapporter', h('span', { class: 'muted' }, ` · ${br.made} beställda`)),
          h('span', { class: 'row-sub' }, [`${br.done} klara`, br.failed ? `${br.failed} misslyckade` : null, br.pptx ? `${br.pptx} presentationer` : null,
            br.guests ? `${br.guests} av gäster` : null, `${br.mailed} av ${br.mail_wanted} mailade`, br.mail_failed ? `${br.mail_failed} mail gick inte fram` : null,
            `${br.downloads} hämtningar`, `${br.shared} i arkivet`].filter(Boolean).join(' · '))),
        h('span', { class: `rel-pct ${rateCls(relPct(br.done, br.done + br.failed))}` }, br.made ? `${relPct(br.done, br.done + br.failed) ?? 0} %` : '–'))) : null);
}

function runsSection(runs) {
  if (!runs) return null;
  const lights = [...runs.jobs.map((j) => j.light), runs.mac.light];
  const worst = lights.includes('red') ? 'red' : lights.includes('yellow') ? 'yellow' : 'green';
  const labels = Object.fromEntries(runs.jobs.map((j) => [j.job, j.label]));
  return frag(
    h('section', { class: `run-hero run-${worst}` }, lightDot(worst),
      h('div', null,
        h('div', { class: 'title-m' }, RUNS_HEADLINE[worst]),
        h('div', { class: 'small' }, runs.runner ? `Jobben körs i ${HOST_SV[runs.runner] || runs.runner}` : 'Inga körningar rapporterade än'))),
    h('div', { class: 'card list' },
      runs.jobs.map((j) => h('div', { class: 'row srow' }, lightDot(j.light),
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, j.label, h('span', { class: 'muted' }, ` · kl. ${j.due.join(' och ')}`)),
          h('span', { class: 'row-sub run-state' }, j.text),
          j.last ? h('span', { class: 'row-sub' },
            `Senast ${tsFmt(j.last.started_at)} · ${HOST_SV[j.last.host] || j.last.host} · ${runMinutes(j.last)}`, logLink(j.last)) : null))),
      h('div', { class: 'row srow' }, lightDot(runs.mac.light),
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, 'Inbjudningsmejl', h('span', { class: 'muted' }, ' · var 5:e minut')),
          h('span', { class: 'row-sub run-state' }, runs.mac.text),
          runs.mac.last_seen_at ? h('span', { class: 'row-sub' }, `Hördes senast ${ago(runs.mac.last_seen_at)}`) : null))),
    runs.recent.length ? h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Senaste körningar'),
      h('div', { class: 'card list' }, runs.recent.slice(0, 15).map((r) => h('div', { class: 'row srow' }, lightDot(runLight(r)),
        h('div', { class: 'row-main' },
          h('span', { class: 'row-title' }, `${labels[r.job] || r.job} · ${tsFmt(r.started_at)}`),
          h('span', { class: 'row-sub' },
            [HOST_SV[r.host] || r.host, runMinutes(r),
              r.status === 'failed' ? `misslyckades, kod ${r.exit_code ?? '?'}` : r.status === 'partial' ? 'delvis: en del föll' : null,
              r.warnings.length ? plural(r.warnings.length, 'varning', 'varningar') : null].filter(Boolean).join(' · '),
            logLink(r)),
          r.warnings.slice(0, 3).map((w) => h('span', { class: 'row-sub run-warn' }, w.replace(/^!\s*/, '')))))))) : null);
}

// What has changed, newest first. Added to by hand with each change worth
// telling the admins about.
const RELEASE_NOTES = [
  ['2026-12-31', 'Uttalanden i veckoorienteringen', [
    'Nytt avsnitt i veckoorienteringen: periodens uttalanden med citat och källa. Valt som standard; kan väljas bort under Underlag.',
    'Händelserna i veckoorienteringen visar när de hände, vem som pekas ut, vapen och döda.',
  ]],
  ['2026-12-28', 'Uppgifter om händelserna och nya flöden', [
    'Varje händelse visar när den hände, vem som pekas ut och av vem, vapen, dödade och skadade samt uttalanden med citat och källa.',
    'Aktörslistan får organisation, alias, IMO, MMSI, flagg och sanktioner, och uttalandena kan sökas och exporteras.',
    'Nya flöden: Anadolu, Militarnyi, UK Defence Journal och Euromaidan Press. Politico Europe togs bort.',
  ]],
  ['2026-12-23', 'Stabilare morgonkörning', [
    'Externa störningar som återkommer varje morgon (begränsningar i Google News, ACLED:s tomma svar, uppslag i OpenStreetMap) markerar inte längre körningen som delvis.',
    'När NASA:s branddata (FIRMS) inte svarar ger morgonkörningen upp efter tre försök i stället för att vänta tills GitHub stoppar den.',
  ]],
  ['2026-12-15', 'Cyberbedömning i veckoorienteringen', [
    'Nytt avsnitt i veckoorienteringen: periodens cyberangrepp och myndigheternas cyberbesked med nivå enligt cyberskalan. Valt som standard; går att välja bort under Underlag.',
  ]],
  ['2026-12-15', 'Cyberangrepp i hotindexets skala', [
    'Cyberangrepp bedöms nu efter sin verkan: ett utpekat angrepp som slår ut kritisk infrastruktur väger som en kinetisk incident (band 7), ett som dödar som dödligt våld (band 8). Skalan under Om visar cyberraden i varje band.',
    'Statussidan: byte mellan Gemini-modeller och ACLED:s kända 403 räknas inte längre som delvis körning.',
  ]],
  ['2026-12-05', 'Säkrare driftsättning', [
    'GitHub-jobben är låsta till fasta versioner av sina tillägg och har minsta möjliga behörighet. Varje driftsättning stoppas om repot innehåller en nyckel eller en riktig e-postadress. Appen kräver HTTPS.',
  ]],
  ['2026-12-03', 'Telegramloggen varje timme', [
    'Telegramloggen körs nu varje timme 06–22 och syns på statussidan. Tidigare startade den bara ungefär en gång per dygn.',
  ]],
  ['2026-12-03', 'Aktörer i incidenter (administratörer)', [
    'Ny funktion för administratörer, nås från funktionslistan: personer, företag, organisationer och fartyg som nämns i samband med misstänkt verksamhet, rangordnade efter hur många incidenter som nämner dem i vald period, och export av urvalet som fil.',
  ]],
  ['2026-12-03', 'Fler källor om baserna och säkrare morgonrapport', [
    'Styrkor: varje bas har rutan Fler källor med Wikidata, nyheter om satellitbilder, Militarnyi (märkt partsinlaga), analysinstitut (OSW, RUSI, IISS, CSIS, FOI, ISW) och FAS om kärnvapen. Oryx visar Rysslands fotobekräftade materielförluster.',
    'En ny nattläsning kl. 01.30 håller källorna uppdaterade; alla baser lästes in en gång från början.',
    'Morgonrapporten provar fler Gemini-modeller innan reservmodellen tar över, och en reducerad rapport ger larm. Körningar som GitHub stoppar visas som misslyckade.',
  ]],
  ['2026-12-03', 'Gör rapport i hotindexrutan', [
    'Under Dagens brief i hotindexrutan finns nu Gör rapport, som tar dig direkt till Egen underrättelserapport. Rutan är något tätare.',
  ]],
  ['2026-12-03', 'Rapportarkiv och hur ofta det fungerar', [
    'Nytt rapportarkiv under Mer: alla egna rapporter och presentationer som delats, sökbara och sorterade. Du väljer själv om din rapport ska delas; namn och adress visas aldrig.',
    'Varje körning och varje läsning av en källa sparas nu, så statussidan visar hur ofta varje jobb och varje källa fungerar de senaste 30 dagarna, och hur det går med de egna rapporterna.',
  ]],
  ['2026-12-03', 'Egen underrättelserapport eller presentation', [
    'Skapa egen underrättelserapport ligger först i Mer och sist i Dagens brief.',
    'Välj Rapport (PDF, högst tre sidor) eller Presentation: 6–9 bilder i PowerPoint med slutsats, hotindex, huvudbedömningar, karta, händelser i fokus, anfall mot Ukraina, ryska narrativ, framåtblick och numrerade källor med länk.',
    'Märket med antal nya funktioner i Mer går att läsa igen.',
  ]],
  ['2026-12-03', 'Veckoorienteringen för alla, och en lättläst Dagens brief', [
    'Veckoorienteringen: välj om PDF:en ska laddas ner, mailas eller båda. Utan konto skriver du adressen; den raderas när mailet har gått och kan kommas ihåg på din enhet. Registrera dig om du vill slippa skriva den – då sparas bara e-postadressen.',
    'Nästa-knappen ligger kvar längst ner och svarar på första trycket även direkt efter att du valt datum. Förloppsraden följer med genom avsnitten, och prickarna tar dig till ett avsnitt.',
    'Dagens brief är lättare att läsa: färgade rubriker, indexraden i ett mörkt band och en rubrik som ligger kvar överst. Arket klipps inte längre av upptill på telefonen.',
  ]],
  ['2026-12-03', 'Dagens brief och ryska narrativ', [
    'Längst till höger i hotindexrutan på Idag finns knappen Dagens brief. Den öppnar samma korta sammanfattning som mejlas varje morgon.',
    'Rutan med nya funktioner är infälld vid start. Fäll ut den för att läsa; sedan räknas de som lästa och rutan försvinner.',
    'Narrativ, ryska sidan: en större, utfällbar sammanfattning av de ryska narrativen med teman och citerade inlägg, med svensk översättning, ryskt original och länk.',
    'De ryska narrativen med citat kan väljas in i veckoorienteringens PDF. De står där som påståenden med kanal och datum, aldrig som källor.',
  ]],
  ['2026-12-03', 'Veckoorientering som PDF', [
    'Ny sida under Mer: en riktad underrättelseorientering för en period på 1 till 31 dagar, till dig själv, ledningen eller en arbetsgrupp.',
    'Välj upp till tre fokusområden och en fråga. Gå sedan igenom avsnitten ett i taget och välj med knappar Med, Fokus eller Utelämna, om bild ska med och vilka poster.',
    'PDF:en har högst tre sidor: slutsatsen först och tre huvudbedömningar med sannolikhetsord, utvecklingen med karta och diagram, och framåt med indikatorer. Originalartiklarna står som numrerade källor med länk.',
    'Ladda ner PDF:en eller få den mailad. Valen sparas, så nästa vecka behöver du bara byta period.',
  ]],
  ['2026-12-02', 'Ingen rysk Wikipedia i styrkedatan', [
    'Ryska Wikipedia används inte längre. 99 baser där den var enda källan visar bara namn och position tills en annan källa finns; 175 förband med bara ryskt underlag är borttagna.',
    'Veckoläsningen läser engelska, ukrainska, polska, tyska, franska och svenska Wikipedia, och ryska Wikipedia är spärrad som källa överallt.',
  ]],
  ['2026-12-02', 'Morgonrapporten kl. 03', [
    'Morgonrapporten körs kl. 03 i stället för 04.',
    'När huvudmodellen är överbelastad väntar rapporten och försöker igen efter 4 och 8 minuter, i stället för att genast nöja sig med en mindre genomgång med högst fyra händelser. Det hände sex av de senaste elva morgnarna.',
    'Körningen får ta 90 minuter i stället för 60: tre morgnar stoppades den mitt i, och styrkekartan, anfallen och incidenterna uppdaterades inte. Saknas rapporten görs nya försök 04.30 och 06.00.',
    'Åtta nya nyhetsflöden: Svenska Yle, LRT (Litauen), Notes from Poland, OSW, Euractiv, Naval News, Breaking Defense och Ukrainska Pravda.',
  ]],
  ['2026-12-02', 'Antal från satellitbilder på styrkekartan', [
    'Basrutan visar antal flygplan sedda på satellitbilder, med bildens datum och källan, för sju flygbaser hittills. Ukrainska källor märks som partsinlaga.',
    'Antal från Wikipedia visar årtalet de avser.',
  ]],
  ['2026-12-02', 'Viktigast i dag och tydligare knappar', [
    'Viktigast i dag är en knapp: den öppnar sammanfattningen av händelserna meningen handlar om, med originallänkarna bakom en egen knapp.',
    'Allt som går att trycka på har en tydligare ram, en svag skugga och en rund pil.',
    'Ett fel som visade ordet ”null” i rutan om nya funktioner är rättat.',
  ]],
  ['2026-11-28', 'Basrutan och zoomen på styrkekartan', [
    'En bas visar kort info, status och anfall först, sedan bestyckning med miniatyrbilder och antal, förband och länkar.',
    'Bestyckningen samlar basens egen lista, Wikipedia-läsningen och förbandens materiel.',
    'Kartan zoomar djupare, och baser på samma plats sprids ut med en linje till den riktiga punkten.',
  ]],
  ['2026-11-21', 'Incidentkarta, ACLED och nyheter på Idag', [
    'Karta → Incidenter: faktiska sabotage, drönare, kabelskador, spionage och hot i Europa utom Ryssland och Belarus, med reglage, jämförelse och historik enligt CSIS och IISS.',
    'Incidenter har en bredare bakgrund enligt ACLED: drönarangrepp, avvärjda vapen, sprängladdningar och skadegörelse per land och år sedan 2018, och som ringar per region på kartan.',
    'Nya och ändrade funktioner visas med en lysande knapp och en förhandsvisning överst på Idag, och räknas på Mer, tills du har sett dem.',
    'Förstasidan är tätare: tre genvägar under indexet – handlingsalternativ, myndigheter och incidenter.',
    'Körningarna är glesare: inget på natten, kvällskörningen är flyttad till kl. 16.',
  ]],
  ['2026-10-15', 'RSS-förfilter i skuggläge', [
    'Timkollen hämtar nu först 21 RSS-flöden (bl.a. SVT, Ekot, DN, SvD, BBC, DW, Guardian, Kyiv Independent och Moscow Times) och ser vilka trådar som har nya artiklar sedan förra kollen.',
    'Skuggläge: alla trådar kollas fortfarande av Claude som förut. Förfiltret antecknar bara vilka anrop det skulle ha hoppat över, så att det kan prövas innan det får spara pengar.',
    'Ett flöde som slutar svara tre körningar i rad ger en varning under Körningar.',
  ]],
  ['2026-10-12', 'Körningarna i molnet', [
    'Morgonrapporten och timkollen körs i GitHub Actions i stället för på Macen.',
    'Körningarna visas här med grönt, gult och rött ljus.',
    'Den upplästa svenska sammanfattningen är borttagen.',
  ]],
  ['2026-10-10', 'Indexkontroller och prognosens träffsäkerhet', [
    'Rapporterna visar kontrollerna av hotindexet och hur väl 30-dagarsprognosen har stämt.',
    'Operatörens bedömningar påverkar indexet enligt fasta regler i koden.',
  ]],
];

function releaseNotesSection() {
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, 'Versionshistorik'),
    h('div', { class: 'card list' }, RELEASE_NOTES.map(([date, title, points]) => h('div', { class: 'row srow' },
      h('div', { class: 'row-main' },
        h('span', { class: 'row-title' }, title, h('span', { class: 'muted' }, ` · ${dateShort(date)}`)),
        points.map((p) => h('span', { class: 'row-sub' }, p)))))));
}

async function adminStatus() {
  const s = await adminGet('/api/admin/status');
  const c = (s && s.counts) || {};
  const tiles = [];
  // The morning report is due at about 05:05; after 05:30 today's should be in.
  const now = new Date();
  const todayLocal = now.toLocaleDateString('sv-SE');
  const up = s.last_report_uploaded_at ? new Date(s.last_report_uploaded_at) : null;
  let reportState = '';
  let reportCls = '';
  if (s.last_report_date) {
    const dueNow = now.getHours() > 5 || (now.getHours() === 5 && now.getMinutes() >= 30);
    if (s.last_report_date !== todayLocal && dueNow) { reportState = 'Dagens rapport saknas'; reportCls = 'danger'; }
    else if (up && up.toLocaleDateString('sv-SE') === s.last_report_date) {
      const onTime = up.getHours() < 5 || (up.getHours() === 5 && up.getMinutes() <= 30);
      reportState = onTime ? `I tid · ${up.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}` : `Sen · ${up.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}`;
      reportCls = onTime ? 'ok' : 'warn';
    } else if (up) { reportState = `Uppladdad ${tsFmt(up.toISOString())}`; }
  }
  tiles.push(h('div', { class: `stat ${reportCls}` }, h('div', { class: 'stat-label' }, 'Senaste rapport'),
    h('div', { class: 'stat-value' }, s.last_report_date ? dateShort(s.last_report_date) : '–'), reportState ? h('div', { class: 'small' }, reportState) : null));
  tiles.push(statTile('Senaste uppdatering', s.last_update_at ? ago(s.last_update_at) : '–'));
  const pullOld = s.last_machine_pull_at && Date.now() - new Date(s.last_machine_pull_at).getTime() > 36 * 3600000;
  tiles.push(h('div', { class: `stat ${pullOld ? 'warn' : ''}` }, h('div', { class: 'stat-label' }, 'Bedömningar hämtades senast'),
    h('div', { class: 'stat-value' }, s.last_machine_pull_at ? ago(s.last_machine_pull_at) : 'aldrig'),
    pullOld ? h('div', { class: 'small' }, 'Mer än ett och ett halvt dygn sedan') : null));
  const exp = s.service_token_expires ? new Date(s.service_token_expires) : null;
  const daysLeft = exp ? Math.floor((exp.getTime() - Date.now()) / 86400000) : null;
  tiles.push(h('div', { class: `stat ${daysLeft == null ? '' : daysLeft < 0 ? 'danger' : daysLeft <= 30 ? 'warn' : ''}` },
    h('div', { class: 'stat-label' }, 'Maskinnyckeln går ut'),
    h('div', { class: 'stat-value' }, exp ? exp.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' }) : '–'),
    daysLeft == null ? null : h('div', { class: 'small' }, daysLeft < 0 ? 'Har gått ut – körningarna kan inte ladda upp' : daysLeft <= 30 ? `Om ${plural(daysLeft, 'dag', 'dagar')} – förnya nyckeln` : `Om ${daysLeft} dagar`)));
  const inv = s.invites || {};
  if (inv.pending) {
    const stuck = !inv.last_pull_at || Date.now() - new Date(inv.last_pull_at).getTime() > 30 * 60000;
    tiles.push(h('div', { class: `stat ${stuck ? 'warn' : ''}` }, h('div', { class: 'stat-label' }, 'Inbjudningar som väntar'),
      h('div', { class: 'stat-value' }, String(inv.pending)),
      h('div', { class: 'small' }, `Macen hämtade senast ${inv.last_pull_at ? ago(inv.last_pull_at) : 'aldrig'}`)));
  }
  const alarm = s.alarm && s.alarm.missing_report;
  return frag(
    alarm ? h('section', { class: 'alarm-card', role: 'alert' },
      h('div', { class: 'kicker' }, 'Larm'),
      h('p', { class: 'title-m' }, `Morgonrapporten för ${dateLong(alarm)} har inte kommit`),
      h('p', { class: 'small' }, s.alarm.checked_at ? `Senast kontrollerad ${tsFmt(s.alarm.checked_at)}. ` : '',
        'Se Morgonrapport under Körningar nedan, och dess logg i GitHub Actions.')) : null,
    runsSection(s.runs),
    reliabilitySection(s.reliability),
    h('h2', { class: 'kicker' }, 'Appen'),
    h('section', { class: 'stat-grid' }, tiles),
    h('section', { class: 'section' },
      h('h2', { class: 'kicker' }, 'Innehåll'),
      h('section', { class: 'stat-grid' },
        statTile('Rapporter', String(c.reports ?? '–')),
        statTile('Händelser', String(c.events ?? '–')),
        statTile('Bedömningar', String(c.assessments ?? '–')),
        statTile('Användare', String(c.users ?? '–')))),
    guestsSection(s.guests),
    inviteStatsSection(s.invites_shared),
    releaseNotesSection());
}

// Version 3.43: how "Bjud in" is used.
function inviteStatsSection(st) {
  const HOW = { share: 'delningsmenyn', sms: 'SMS', whatsapp: 'WhatsApp', mail: 'mejl', copy: 'kopierat' };
  const z = st || { opened: { d7: 0, d30: 0 }, sent: { d7: 0, d30: 0 }, arrived: { d7: 0, d30: 0 }, by: {} };
  const by = Object.entries(z.by || {}).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, 'Bjud in en vän'),
    h('section', { class: 'stat-grid' },
      statTile('Öppnat, 7 dagar', String(z.opened.d7)),
      statTile('Skickat, 7 dagar', String(z.sent.d7)),
      statTile('Kom via inbjudan, 7 dagar', String(z.arrived.d7)),
      statTile('Skickat, 30 dagar', String(z.sent.d30))),
    by.length ? h('p', { class: 'small muted' }, `Sätt, 30 dagar: ${by.map(([k, n]) => `${HOW[k] || k} ${n}`).join(' · ')}`) : null,
    h('p', { class: 'small muted' }, 'Bara antal per dag sparas, inget om vem. "Skickat" räknar tryck på SMS, WhatsApp, mejl, kopiera eller delningsmenyn.'));
}

// Version 3.42: guests who read without an account, counted without cookies
// or addresses (a code that changes every day; worker.js recordGuest).
function guestsSection(g) {
  if (!g) return null;
  const days = Array.isArray(g.days) ? g.days.slice().reverse() : [];
  const max = Math.max(1, ...days.map((d) => d.guests));
  const labels = g.labels || {};
  const secs = Object.entries(g.sections || {}).filter(([k]) => k !== 'start').sort((a, b) => b[1] - a[1]);
  return h('section', { class: 'section' },
    h('h2', { class: 'kicker' }, 'Gäster utan konto'),
    h('section', { class: 'stat-grid' },
      statTile('I dag', String(g.today ?? 0)),
      statTile('Senaste 7 dagarna', String(g.last7 ?? 0))),
    days.length ? h('div', { class: 'card card-pad' },
      h('div', { class: 'gbars', role: 'img', 'aria-label': `Gäster per dag: ${days.map((d) => `${dateShort(d.day)} ${d.guests}`).join(', ')}` },
        days.map((d) => h('div', { class: 'gbar' },
          h('span', { class: 'gbar-n' }, String(d.guests)),
          h('i', { style: `height:${Math.max(4, Math.round((56 * d.guests) / max))}px` }),
          h('span', { class: 'gbar-d' }, d.day.slice(8, 10))))),
      secs.some(([, n]) => n) ? h('p', { class: 'small', style: 'margin-top:10px' }, h('b', null, 'Läste senaste 7 dagarna: '),
        secs.filter(([, n]) => n).map(([k, n]) => `${labels[k] || k} ${n}`).join(' · ')) : null)
      : h('p', { class: 'small muted' }, 'Inga gäster räknade ännu.'),
    h('p', { class: 'small muted' }, 'En gäst är en webbläsare per dygn. Inga kakor och inga adresser sparas: koden byts varje dygn, så samma person räknas en gång per dag och kan inte följas mellan dagar. Sökmotorer och robotar räknas inte.'));
}

async function adminAudit() {
  const rows = rowsOf(await adminGet('/api/admin/audit'), 'rows').slice().sort((a, b) => (a.ts < b.ts ? 1 : -1));
  if (!rows.length) return h('p', { class: 'muted small' }, 'Inga ändringar ännu.');
  const detailText = (d) => {
    if (d == null || d === '') return '';
    if (typeof d === 'string') { try { return detailText(JSON.parse(d)); } catch { return d; } }
    if (typeof d === 'object') return Object.entries(d).map(([k, v]) => `${k}: ${k === 'role' || k === 'from' || k === 'to' ? ROLE_SV[v] || v : v}`).join(', ');
    return String(d);
  };
  return h('div', { class: 'card list' }, rows.map((r) => h('div', { class: 'row srow' },
    h('div', { class: 'row-main' },
      h('span', { class: 'row-title' }, `${ACTION_SV[r.action] || r.action || 'Ändring'} ${r.target || ''}`.trim()),
      h('span', { class: 'row-sub' }, [whenFmt(r.ts), r.actor ? `av ${r.actor}` : null].filter(Boolean).join(' · ')),
      detailText(r.detail) ? h('span', { class: 'row-sub' }, detailText(r.detail)) : null))));
}

// ---------------------------------------------------------------- functions menu (Version 3.19)
// A small chip beside "Hotläget": what is new the last NEW_DAYS days, and
// every function in order, searchable letter by letter (features.js).
const FEATURE_ACTIONS = { settings: () => openSettings(), install: () => openInstall(), features: () => openFeatures(), intro: () => openIntro(), invite: () => openInviteFriend() };

function visibleFeatures() {
  return FEATURES.filter((f) => (!f.admin || isAdmin()) && (!f.user || !isGuest()));
}

function newFeatures() {
  const since = new Date(Date.now() - NEW_DAYS * 86400000).toISOString().slice(0, 10);
  return visibleFeatures().filter((f) => f.added >= since).sort((a, b) => (a.added < b.added ? 1 : -1));
}


// Version 3.53: what is new, on Idag. Each function is remembered as seen
// by its id and a hash of its title and text, so a function added or
// changed later the same day shows again (3.49 kept a date, and missed
// those). Kept in this browser only. A glowing "N nya funktioner" button
// opens the menu; each row in the preview goes to the function.
const FEAT_SEEN_KEY = 'hm-features-seen-v2';
function featKey(f) {
  let x = 0;
  for (const ch of `${f.title}|${f.desc}`) x = (x * 31 + ch.charCodeAt(0)) | 0;
  return `${f.id}:${(x >>> 0).toString(36)}`;
}
function seenKeys() {
  try { return new Set(JSON.parse(localStorage.getItem(FEAT_SEEN_KEY) || '[]')); } catch { return new Set(); }
}
function unseenFeatures() {
  if (firstVisitNow) return [];
  const seen = seenKeys();
  return newFeatures().filter((f) => !seen.has(featKey(f)));
}
function markFeaturesSeen(list) {
  const seen = seenKeys();
  for (const f of list || newFeatures()) seen.add(featKey(f));
  try { localStorage.setItem(FEAT_SEEN_KEY, JSON.stringify([...seen].slice(-300))); } catch { /* private window */ }
  paintBadges();
}
function goFeature(f) {
  if (f.action) { setTimeout(() => FEATURE_ACTIONS[f.action] && FEATURE_ACTIONS[f.action](), 0); return; }
  if (location.hash === f.href || (f.href === '#/' && !location.hash)) route(); else location.hash = f.href;
}
function whatsNewCard() {
  // Version 3.60: folded at start. Opening it counts as reading: the
  // features shown are marked seen, so the card is gone next time.
  const fresh = unseenFeatures();
  if (!fresh.length) return null;
  const card = h('section', { class: 'card new-card folded', 'aria-label': 'Nya funktioner' });
  const done = (list) => { markFeaturesSeen(list); if (!unseenFeatures().length) card.remove(); };
  const list = h('div', { class: 'new-card-body', hidden: true },
    h('ul', { class: 'new-card-list' }, fresh.map((f) => h('li', null,
      h('button', { class: 'new-card-row', type: 'button', onclick: () => { done([f]); goFeature(f); } },
        h('span', { class: 'feat-main' }, h('span', { class: 'feat-title' }, f.title),
          h('span', { class: 'feat-desc' }, f.desc.length > 120 ? `${f.desc.slice(0, 118)} …` : f.desc)),
        chevRight())))),
    h('div', { class: 'new-card-foot' },
      h('button', { class: 'linkbtn', type: 'button', onclick: () => { done(); openFeatures(); } }, 'Alla funktioner')));
  const toggle = h('button', { class: 'feat-glow', type: 'button', 'aria-expanded': 'false',
    onclick: () => {
      const open = list.hidden;
      list.hidden = !open;
      card.classList.toggle('folded', !open);
      toggle.setAttribute('aria-expanded', String(open));
      if (open) markFeaturesSeen(fresh);
    } },
    h('span', { class: 'feat-dot', 'aria-hidden': 'true' }), plural(fresh.length, 'ny funktion', 'nya funktioner'),
    icon(['M4 6l4 4 4-4'], 'chev new-card-chev'));
  card.append(
    h('div', { class: 'new-card-head' }, toggle,
      h('button', { class: 'new-link-x', type: 'button', 'aria-label': 'Dölj nyheterna', onclick: () => { markFeaturesSeen(); card.remove(); } }, '×')),
    list);
  return card;
}

function openFeatures() {
  openSheet((close) => {
    const areaName = Object.fromEntries(AREAS);
    const go = (f) => {
      close();
      if (f.action) { setTimeout(() => FEATURE_ACTIONS[f.action] && FEATURE_ACTIONS[f.action](), 0); return; }
      if (location.hash === f.href || (f.href === '#/' && !location.hash)) route(); else location.hash = f.href;
    };
    const row = (f, terms, showArea) => h('li', null, h('button', { class: 'feat-row', type: 'button', onclick: () => go(f) },
      h('span', { class: 'feat-main' },
        h('span', { class: 'feat-title' }, highlight(f.title, terms)),
        h('span', { class: 'feat-desc' }, highlight(f.desc, terms))),
      h('span', { class: 'feat-meta' }, showArea ? areaName[f.area] : null,
        f.added >= newSince ? h('span', { class: 'feat-new' }, `Ny ${dateShort(f.added)}`) : null)));
    const newSince = new Date(Date.now() - NEW_DAYS * 86400000).toISOString().slice(0, 10);
    const list = h('div', { class: 'feat-list' });
    const input = h('input', { type: 'search', class: 'feat-search', placeholder: 'Sök funktion …', 'aria-label': 'Sök funktion',
      autocomplete: 'off', spellcheck: 'false' });
    const draw = () => {
      const terms = norm(input.value).split(/\s+/).filter(Boolean);
      const all = visibleFeatures();
      if (terms.length) {
        const hits = all.filter((f) => {
          const hay = norm(`${f.title} ${f.desc} ${f.keywords || ''} ${areaName[f.area] || ''}`);
          return terms.every((t) => hay.includes(t));
        });
        list.replaceChildren(hits.length
          ? h('ul', { class: 'feat-ul' }, hits.map((f) => row(f, terms, true)))
          : h('p', { class: 'small muted' }, `Ingen funktion matchar ”${input.value}”.`));
        return;
      }
      const fresh = newFeatures();
      list.replaceChildren(
        fresh.length ? h('section', null, h('h3', { class: 'feat-h' }, `Nytt senaste ${NEW_DAYS} dagarna`),
          h('ul', { class: 'feat-ul' }, fresh.map((f) => row(f, [], true)))) : null,
        h('h3', { class: 'feat-h' }, 'Alla funktioner'),
        ...AREAS.map(([key, label]) => {
          const items = all.filter((f) => f.area === key);
          return items.length ? h('details', { class: 'feat-area', open: true },
            h('summary', null, label, h('span', { class: 'feat-count' }, String(items.length))),
            h('ul', { class: 'feat-ul' }, items.map((f) => row(f, [], false)))) : null;
        }));
    };
    input.addEventListener('input', draw);
    draw();
    return frag(
      h('h2', { class: 'title-m' }, 'Funktioner'),
      input,
      list,
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Stäng')));
  }, { label: 'Funktioner' });
}

// ---------------------------------------------------------------- about (Version 3.17)
// What Hotmonitor is, that AI writes much of it, and what a guest leaves behind.
// The bands of the threat index in plain Swedish (config/methodology.json, index_anchors).
const INDEX_SCALE = [
  [1, 'Fred', 'Normala diplomatiska och ekonomiska förbindelser, inga påtryckningar.'],
  [2, 'Friktion', 'Fientlig retorik och vanligt spionage, men inga operationer mot Nato- eller EU-mål.'],
  [3, 'Politisk krigföring', 'Ihållande desinformation och valpåverkan, men inga fysiska följder.'],
  [4, 'Gråzon', 'Sabotage som kan förnekas, GPS-störningar, kränkningar av luftrum. Inga dödsoffer på Nato- eller EU-mark. Cyber: störning som går att återställa, t.ex. utpressningsvirus som stoppar en kommun eller ett företag i timmar.'],
  [5, 'Aktiv hybridkonflikt', 'Statsstyrt sabotage på Nato- eller EU-mark som regeringar pekar ut Ryssland för; pågående ombudskrig. Cyber: en statlig aktör som regeringar pekat ut finns inne i kritisk infrastruktur, utan störning.'],
  [6, 'Skärpt hybridkonflikt', 'Nato-länder svarar militärt (avvisningar, nedskjutningar), sabotage med risk för dödsoffer, ändrad styrkeplacering. Cyber: ett utpekat angrepp som kortvarigt eller lokalt stört kritisk infrastruktur.'],
  [7, 'Förkris', 'Konsultationer enligt artikel 4, eller militära incidenter på Nato-territorium utan dödsoffer; synliga förstärkningar. Cyber: ett utpekat angrepp med fysisk verkan – strömavbrott, stoppat vatten, sjukhus, järnväg eller hamnar ur drift – utan dödsoffer.'],
  [8, 'Kris', 'Dödsoffer på Nato- eller EU-territorium genom rysk handling, eller begränsad direkt eldväxling mellan ryska styrkor och Nato. Cyber: ett angrepp som orsakat dödsfall.'],
  [9, 'Randen till krig', 'Ihållande direkta strider mellan Ryssland och ett Nato-land; artikel 5 övervägs. Cyber: ihållande angrepp som slår ut nationell infrastruktur; artikel 5 övervägs.'],
  [10, 'Krig', 'Öppet krig mellan Ryssland och Nato/EU.'],
];

const DISCLAIMER = 'Hotmonitor är ett privat projekt och ingen myndighet. Innehållet är inte råd eller officiell information. Vid kris, följ myndigheternas besked på krisinformation.se.';
const ISSUES_URL = 'https://github.com/jeaneclaude621-ui/threat_monitor/issues';
function crisisLink() {
  return h('button', { class: 'linkbtn inline', type: 'button', onclick: () => openExternal('https://www.krisinformation.se/', { outlet: 'Krisinformation.se' }) }, 'krisinformation.se');
}
function disclaimerText() {
  return frag('Hotmonitor är ett privat projekt och ingen myndighet. Innehållet är inte råd eller officiell information. Vid kris, följ myndigheternas besked på ', crisisLink(), '.');
}
function contactLink(label = 'Kontakt och rättelser') {
  return h('button', { class: 'linkbtn inline', type: 'button', onclick: () => openExternal(ISSUES_URL, { outlet: 'GitHub' }) }, label);
}
// The footer of Idag: who is behind it, what it is not, and how to reach them.
function siteFooter() {
  return h('footer', { class: 'site-foot' },
    h('p', null, disclaimerText()),
    h('p', null, contactLink(), ' · ', h('a', { href: '#/om' }, 'Om Hotmonitor')));
}

function viewAbout() {
  const guest = isGuest();
  return frag(
    backLink('#/', 'Hotläget'),
    h('header', { class: 'page-head' }, h('div', null, h('h1', { class: 'title-xl' }, 'Om Hotmonitor'))),
    h('section', { class: 'card card-pad about' },
      h('h2', { class: 'title-m' }, 'Vad det är'),
      h('p', null, 'Hotmonitor sammanställer varje dag öppna uppgifter om ryska hybridhot mot Nato, EU och Ukraina: nyheter, myndigheters lägesbilder, styrkor och anfall. Det är ett privat projekt, inte en myndighets bedömning.'),
      h('h2', { class: 'title-m' }, 'AI-genererat innehåll'),
      h('p', null, 'Sammanfattningar, översättningar, hotindex och trovärdighetsvärden tas fram automatiskt med hjälp av en AI-modell (Google Gemini) utifrån öppna källor. Texterna kan innehålla fel och ska läsas tillsammans med källorna som länkas. Bedömningar som en människa har gjort visas som bedömare utan namn.'),
      h('h2', { class: 'title-m', id: 'om-index' }, 'Vad betyder siffran?'),
      h('p', null, 'Hotindex är en AI-bedömning, varje dag, av hur spänt läget är mellan Ryssland och Nato/EU, på en skala från 1 till 10. Det mäter vad som händer Nato- och EU-länder, inte hur hårda striderna i Ukraina är. ”Om 30 dagar” är modellens prognos för läget en månad framåt. Indexet är inte Säpos, Försvarsmaktens eller någon annan myndighets bedömning.'),
      h('ol', { class: 'scale-list' }, INDEX_SCALE.map(([n, name, text]) => h('li', null, h('b', null, `${n} ${name}. `), text))),
      h('p', null, 'Inom ett band placeras värdet lågt, mitt i eller högt efter hur tydligt bandets villkor är uppfyllda.'),
      h('p', null, 'Ett bandvillkor gäller i 7 dagar. Indexet sjunker därför inte till ett lägre band så länge veckans händelser fortfarande uppfyller det högre bandet, bara för att dagen var lugn. Inom samma band rör sig värdet högst 0,4 per dag. Ett nytt band nås bara med nya händelser som uppfyller det.'),
      h('h3', { class: 'about-h3' }, 'Siffran vid varje händelse'),
      h('p', null, 'Den färgade rutan vid en händelse är trovärdighet, 1–10: hur väl uppgiften är bekräftad av oberoende och pålitliga källor. Den säger inget om hur allvarlig händelsen är.'),
      h('h2', { class: 'title-m', id: 'om-ansvar' }, 'Ansvar och kontakt'),
      h('p', null, disclaimerText()),
      h('p', null, 'Har du hittat ett fel, vill du att något rättas eller tas bort, eller har du en fråga? Skriv ett ärende på projektets sida på GitHub: ',
        contactLink('öppna ärenden (issues)'), '. Ärenden där är offentliga, så skriv inga personuppgifter som inte behövs.'),
      h('p', null, 'Fel som har rättats visas överst på händelsen och samlas under ', h('a', { href: '#/rattelser' }, 'Rättelser'), '.'),
      h('h2', { class: 'title-m', id: 'om-rss' }, 'RSS-flöde'),
      h('p', null, 'Dagens rapport och händelser finns också som RSS, för din nyhetsläsare: ',
        h('a', { href: '/feed.xml', target: '_blank', rel: 'noopener' }, 'feed.xml'), '.'),
      h('h2', { class: 'title-m' }, 'Källor'),
      h('p', null, 'Rysk statsmedia och Telegram används inte som nyhetskällor. Under Narrativ visas den ryska sidan bara som våra svenska sammanfattningar, utan länkar dit.'),
      h('p', null, 'Incidentkartan (Karta → Incidenter) bygger på samma öppna nyhetskällor och dessutom på: ',
        h('a', { href: 'https://www.csis.org/analysis/russias-shadow-war-against-west', target: '_blank', rel: 'noopener' }, 'CSIS, ”Russia’s Shadow War Against the West” (2025)'),
        ' – årssiffror och fall 2022–2025; ',
        h('a', { href: 'https://www.iiss.org/research-paper/2025/07/the-scale-of-russian-sabotage-operations-against-europes-critical-infrastructure/', target: '_blank', rel: 'noopener' }, 'IISS, ”The Scale of Russian Sabotage Operations Against Europe’s Critical Infrastructure” (2025)'),
        ' – rapportens huvudresultat; och ',
        h('a', { href: 'https://en.wikipedia.org/wiki/Russian_sabotage_operations_in_Europe', target: '_blank', rel: 'noopener' }, 'Wikipedias sammanställning av ryska sabotageoperationer i Europa'),
        ' – daterade historiska fall med artikelns egna källor. CSIS och IISS räknar med egna metoder; deras siffror visas för sig och blandas inte med loggen.'),
      h('p', null, 'Sedan version 3.49 hämtas också händelser från ',
        h('a', { href: 'https://acleddata.com/', target: '_blank', rel: 'noopener' }, 'ACLED (Armed Conflict Location & Event Data)'),
        '. Under Incidenter visas ”Bredare bakgrund enligt ACLED”: antal drönarangrepp, avvärjda vapen, sprängladdningar och skadegörelse per land och år sedan 2018, ur ACLED:s aggregerade data för Europa (utan Ukraina, Ryssland, Belarus och krigen i Kaukasus). Siffrorna saknar händelsetext och blandas inte med incidentloggen. Med en högre åtkomstnivå läggs ACLED:s enskilda händelser också in i loggen, märkta ”ACLED”.'),
      h('h2', { class: 'title-m' }, 'Integritet'),
      h('p', null, guest
        ? 'Du läser utan att logga in. Vad du har läst sparas bara i den här webbläsaren.'
        : 'Du är inloggad med din e-postadress. Adressen syns bara för administratörer.'),
      h('p', null, h('a', { href: '#/om?s=integritet' }, 'Läs integritetspolicyn'), ' nedan.'),
      guest ? h('p', null, h('a', { class: 'btn primary', href: '/login' }, 'Logga in'), ' ',
        h('span', { class: 'small muted' }, 'för notiser och för att bedöma källor (kräver konto).')) : null),
    privacySection());
}

// #/rattelser: every event in the loaded reports that carries a correction.
async function viewCorrections() {
  const reports = await searchableReports();
  const items = [];
  for (const r of reports) for (const e of r.events || []) if (hasCorrection(e)) items.push({ r, e });
  items.sort((a, b) => ((a.e.correction.date || a.r.date) < (b.e.correction.date || b.r.date) ? 1 : -1));
  return frag(
    backLink('#/om', 'Om'),
    h('header', { class: 'page-head' }, h('div', null, h('h1', { class: 'title-xl' }, 'Rättelser'))),
    h('p', { class: 'small muted' }, 'När en uppgift i en händelse visar sig vara fel rättas händelsen, och rättelsen visas överst på den. Här är alla rättelser.'),
    items.length
      ? h('div', { class: 'card list' }, items.map(({ r, e }) => h('a', { class: 'row', href: eventHref(r.date, e.id) },
        h('span', { class: 'small muted date-col' }, dateShort(e.correction.date || r.date)),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, e.title_sv || e.title),
          h('span', { class: 'row-sub' }, e.correction.note_sv)),
        chevRight())))
      : emptyState('Inga rättelser.'),
    olderReportsNote());
}

// Integritetspolicy (review G2): what is kept, why, for how long, who helps.
function privacySection() {
  const li = (...kids) => h('li', null, ...kids);
  return h('section', { class: 'card card-pad about', id: 'om-integritet', 'aria-labelledby': 'integritet-h' },
    h('h2', { class: 'title-m', id: 'integritet-h' }, 'Integritetspolicy'),
    h('p', null, 'Personuppgiftsansvarig är projektets ägare. Hotmonitor är ett privat projekt utan kommersiellt syfte.'),
    h('h3', { class: 'about-h3' }, 'Om du läser utan att logga in'),
    h('ul', { class: 'bullets' },
      li('Inga kakor, ingen analys och ingen spårning. Typsnitt och allt annat hämtas från Hotmonitor själv.'),
      li('Vad du har läst och dina inställningar sparas bara i din webbläsare (localStorage) och lämnar den inte.'),
      li('Servern ser din IP-adress när du hämtar en sida. Den hålls i minnet en kort stund för att stoppa överbelastning och sparas inte. Vid misstänkt missbruk loggas bara land, sökväg och tid.')),
    h('h3', { class: 'about-h3' }, 'Om du är inloggad'),
    h('ul', { class: 'bullets' },
      li('E-postadress och roll (läsare eller administratör), för att ge dig rätt behörighet.'),
      li('Senaste besök, för att kunna visa vad som är nytt sedan sist.'),
      li('Läsmarkeringar: vilka händelser och uppdateringar du har öppnat.'),
      li('Push-prenumerationer, om du har slagit på notiser: en adress hos din webbläsares notistjänst.'),
      li('Bedömningar av källor, om du är bedömare. Andra ser dem bara som ”Bedömare N”, utan namn eller adress.'),
      li('Enhet och plattform (t.ex. iPhone, hemskärm eller webbläsare), för att kunna ge rätt hjälp med notiser.'),
      li('Säkerhetslogg över nekade eller misstänkta inloggningsförsök (e-post, land, sökväg, tid). Den sparas i 90 dagar.')),
    h('h3', { class: 'about-h3' }, 'Ändamål och rättslig grund'),
    h('p', null, 'Uppgifterna används bara för att driva tjänsten: inloggning, behörighet, notiser, vad som är nytt och skydd mot missbruk. Den rättsliga grunden är berättigat intresse (artikel 6.1 f i dataskyddsförordningen). Inget säljs eller används för reklam.'),
    h('h3', { class: 'about-h3' }, 'Biträden'),
    h('ul', { class: 'bullets' },
      li(h('b', null, 'Cloudflare'), ': driftar appen och databasen och sköter inloggningen (Cloudflare Access loggar inloggningar, även IP-adress).'),
      li(h('b', null, 'GitHub'), ': kod och den dagliga körningen som gör rapporterna. Inga användaruppgifter skickas dit.'),
      li(h('b', null, 'Google Gemini'), ': AI-modellen får bara nyhetstext ur öppna källor, aldrig uppgifter om användare.')),
    h('h3', { class: 'about-h3' }, 'Dina rättigheter'),
    h('p', null, 'Du har rätt att få veta vilka uppgifter som finns om dig (utdrag), få dem rättade och få dem raderade, och att klaga hos Integritetsskyddsmyndigheten (IMY). Be om utdrag eller radering genom ',
      contactLink('ett ärende på GitHub'), '. Skriv inte din e-postadress i ärendet, eftersom det är offentligt. Skriv att du vill bli kontaktad, så ordnar vi en säker väg.'));
}

// ---------------------------------------------------------------- chrome
function updateChrome() {
  const alarmEl = document.getElementById('alarm');
  const alarm = store.me && store.me.alarm;
  const missing = alarm && alarm.missing_report;
  // The server clears the alarm when the report arrives; don't wait for it.
  const arrived = missing && store.index && store.index.length && store.index[0].date >= missing;
  if (alarmEl) {
    if (missing && !arrived) {
      alarmEl.replaceChildren(
        h('b', null, 'Dagens rapport har inte kommit än'),
        alarm.checked_at ? ` (senast kontrollerad ${tsFmt(alarm.checked_at)})` : '',
        isAdmin() ? frag(' · ', h('a', { href: '#/admin?s=status' }, 'Systemstatus')) : null);
      alarmEl.hidden = false;
    } else {
      alarmEl.hidden = true;
    }
  }
  const pending = document.getElementById('pending');
  const n = store.outbox.length;
  pending.hidden = !n;
  pending.textContent = n ? `${plural(n, 'bedömning', 'bedömningar')} väntar på uppladdning` : '';
  const banner = document.getElementById('banner');
  if (store.authLost || store.stale) {
    const offline = !navigator.onLine && !store.authLost;
    banner.replaceChildren(
      store.authLost ? 'Inloggningen har gått ut. '
        : offline ? 'Du är offline – visar sparad data.' : 'Ingen kontakt med servern – visar sparad data. ',
      offline ? null : h('a', { href: '/login' }, 'Logga in igen'));
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
  paintBadges();
}

// Views that show read marks or verdicts follow the data; the search view
// does not, so its field keeps focus while typing.
const LIVE_ROUTES = new Set(['', 'rapport', 'mina', 'handelse', 'kalla']);
let rerenderQueued = false;
onChange(() => {
  updateChrome();
  if (!LIVE_ROUTES.has(currentRoute) || isDragging() || rerenderQueued) return;
  rerenderQueued = true;
  Promise.resolve().then(() => { rerenderQueued = false; rerender(); });
});

// Short status messages ("Länken är kopierad") go to #ptr, a role=status
// region, instead of making the whole page a live region (review A1).
let announceTimer = 0;
function announce(text, ms = 2500) {
  const ptr = document.getElementById('ptr');
  if (!ptr || refreshing) return;
  ptr.textContent = text; ptr.hidden = false;
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { ptr.hidden = true; }, ms);
}

// ---------------------------------------------------------------- refresh
let refreshing = null;
let lastRefresh = 0;
async function doRefresh({ quiet = false } = {}) {
  if (refreshing) return refreshing;
  const ptr = document.getElementById('ptr');
  if (!quiet) { ptr.textContent = 'Uppdaterar…'; ptr.hidden = false; ptr.classList.add('busy'); }
  refreshing = (async () => {
    try {
      await refreshAll();
      await computeBadges();
      lastRefresh = Date.now();
      if (!quiet) { ptr.textContent = `Uppdaterat ${new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}`; }
    } catch (e) {
      if (e instanceof DeniedError) { document.getElementById('view').replaceChildren(errorView(e)); return; }
      if (e instanceof AuthError) store.authLost = true;
      else store.stale = true;
      if (!quiet) ptr.textContent = 'Kunde inte uppdatera';
    } finally {
      updateChrome();
      if (currentRoute !== 'amnen') rerender();
      setTimeout(() => { ptr.hidden = true; ptr.classList.remove('busy'); ptr.style.transform = ''; }, quiet ? 0 : 900);
      refreshing = null;
    }
  })();
  return refreshing;
}

// Pull down at the top of Idag to refresh. Touch only; the Uppdatera
// buttons do the same for mouse and keyboard.
function installPullToRefresh() {
  const ptr = document.getElementById('ptr');
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let startY = null;
  let dy = 0;
  window.addEventListener('touchstart', (ev) => {
    if (currentRoute !== '' || window.scrollY > 0 || refreshing || document.querySelector('dialog[open]') || ev.touches.length !== 1) { startY = null; return; }
    startY = ev.touches[0].clientY; dy = 0;
  }, { passive: true });
  window.addEventListener('touchmove', (ev) => {
    if (startY == null) return;
    dy = ev.touches[0].clientY - startY;
    if (dy <= 8 || window.scrollY > 0) { if (!refreshing) ptr.hidden = true; return; }
    ptr.hidden = false;
    ptr.textContent = dy > 70 ? 'Släpp för att uppdatera' : 'Dra för att uppdatera';
    ptr.style.transform = reduce() ? '' : `translate(-50%, ${Math.min(dy / 2, 48)}px)`;
  }, { passive: true });
  window.addEventListener('touchend', () => {
    if (startY == null) return;
    const pulled = dy > 70;
    startY = null;
    if (pulled) doRefresh(); else if (!refreshing) { ptr.hidden = true; ptr.style.transform = ''; }
  }, { passive: true });
}

// A new deploy installs a new service worker, which takes control at once
// (skipWaiting + clients.claim); reload then, once, so the page runs the
// new code instead of the old code it started with.
const RELOAD_FLAG = 'hm.swReloaded';
let lastSwCheck = 0;
function setupAutoUpdate() {
  if (!('serviceWorker' in navigator)) return;
  if (navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      try {
        if (sessionStorage.getItem(RELOAD_FLAG)) return;
        sessionStorage.setItem(RELOAD_FLAG, '1');
      } catch { return; }
      location.reload();
    }, { once: true });
  }
  // A clean start of this page may reload again on a later deploy.
  setTimeout(() => { try { sessionStorage.removeItem(RELOAD_FLAG); } catch { /* ignore */ } }, 30000);
  checkForUpdate();
}
function checkForUpdate() {
  if (!('serviceWorker' in navigator) || Date.now() - lastSwCheck < 10 * 60000) return;
  lastSwCheck = Date.now();
  navigator.serviceWorker.getRegistration().then((reg) => reg && reg.update()).catch(() => {});
}

// An admin's "Uppdatera alla" (/api/admin/refresh) is in /api/me as
// `refresh` and arrives as a push. A page started before it reloads once
// - new code if deployed, fresh data either way - and then says so.
const REFRESH_SEEN_KEY = 'hm.refreshSeen';
const REFRESH_NOTE_KEY = 'hm.refreshNote';
const REFRESH_NOTE_DAYS = 3;
const pageStartedAt = Date.now();
let reloading = false;
let handledRefresh = null;   // in memory too, in case storage is unavailable
function checkRefresh() {
  const r = store.me && store.me.refresh;
  if (!r || !r.id || !r.at || reloading || handledRefresh === r.id) return;
  let seen;
  try { seen = localStorage.getItem(REFRESH_SEEN_KEY); } catch { seen = undefined; }
  if (seen === r.id) { handledRefresh = r.id; return; }
  // Not mid-swipe or with a sheet open; the next change tries again.
  if (isDragging() || document.querySelector('dialog[open]')) return;
  handledRefresh = r.id;
  const at = Date.parse(r.at);
  // Without storage a reload could repeat forever: just fetch new data.
  let stored = false;
  try { localStorage.setItem(REFRESH_SEEN_KEY, r.id); stored = localStorage.getItem(REFRESH_SEEN_KEY) === r.id; } catch { /* private mode */ }
  // First start on this device: it is already up to date, nothing to announce.
  if (seen === null && at < pageStartedAt) return;
  // Two minutes of slack for a phone clock that runs ahead of the server.
  if (stored && at > pageStartedAt - 120000) {
    try { sessionStorage.setItem(REFRESH_NOTE_KEY, JSON.stringify(r)); } catch { /* the note is optional */ }
    hardReload();
    return;
  }
  if (!stored && at > pageStartedAt - 120000) doRefresh({ quiet: true });
  if (Date.now() - at < REFRESH_NOTE_DAYS * 86400000) showRefreshNote(r);
}
async function hardReload() {
  reloading = true;
  // Our own reload below; the controllerchange handler must not add a second.
  try { sessionStorage.setItem(RELOAD_FLAG, '1'); } catch { /* ignore */ }
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) {
      await reg.update().catch(() => {});
      const w = reg.installing || reg.waiting;
      // A new deploy: wait for its worker so the reload runs the new code.
      if (w) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 8000);
          w.addEventListener('statechange', () => {
            if (w.state === 'activated' || w.state === 'redundant') { clearTimeout(t); resolve(); }
          });
        });
      }
    }
  } catch { /* reload anyway */ }
  location.reload();
}
function markRefreshSent(r) {
  handledRefresh = r.id;
  try { localStorage.setItem(REFRESH_SEEN_KEY, r.id); } catch { /* in-memory guard is enough here */ }
  if (store.me) store.me.refresh = r;
  showRefreshNote(r);
}
function showRefreshNote(r) {
  const el = document.getElementById('updated');
  if (!el) return;
  const when = new Date(r.at);
  const time = Number.isNaN(when.getTime()) ? '' : ` ${tsFmt(r.at)}`;
  el.replaceChildren(
    h('span', null, h('b', null, 'Appen har uppdaterats'), time, r.message ? ` · ${r.message}` : ''),
    h('button', { type: 'button', onclick: () => { el.hidden = true; } }, 'Stäng'));
  el.hidden = false;
}
function setupRefresh() {
  let note = null;
  try {
    note = JSON.parse(sessionStorage.getItem(REFRESH_NOTE_KEY) || 'null');
    sessionStorage.removeItem(REFRESH_NOTE_KEY);
  } catch { note = null; }
  if (note && note.at) showRefreshNote(note);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'hm-refresh') loadMe().catch(() => {});
    });
  }
  onChange(checkRefresh);
}

async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  setupAutoUpdate();
  setupRefresh();
  try {
    await loadMe();
  } catch (e) {
    document.getElementById('view').replaceChildren(errorView(e));
    return;
  }
  // Version 3.43: arrived by a friend's invitation link: counted once, then the parameter goes.
  if (new URLSearchParams(location.search).get('v') === INVITE_PARAM) {
    hit('invite_arrived');
    history.replaceState(null, '', `/${location.hash}`);
  }
  document.querySelector('[data-tab="bedom"]').hidden = !isAdmin();
  document.querySelector('.tab-more').addEventListener('click', openMore);
  if (!isGuest()) reportDevice({ standalone: isStandalone(), platform: platformOf() });
  assessmentsReady = loadAssessments().catch((e) => { console.warn('assessments', e); });
  const side = Promise.all([
    loadUpdates().catch((e) => { console.warn('updates', e); }),
    loadNotices().catch((e) => { console.warn('notices', e); }),
    loadReads().catch((e) => { console.warn('reads', e); }),
  ]);
  refreshPushState().catch(() => {});
  window.addEventListener('hashchange', () => { noteNav(); route(); });
  window.addEventListener('offline', updateChrome);
  window.addEventListener('online', () => { loadMe().catch(() => {}).finally(updateChrome); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkForUpdate();
    if (Date.now() - lastRefresh > 60000) doRefresh({ quiet: true });
    // Cheap, and catches an admin's "Uppdatera alla" whose push came while away.
    else loadMe().catch(() => {});
  });
  installPullToRefresh();
  updateChrome();
  route();
  if (!introSeen() && currentRoute !== 'admin' && currentRoute !== 'valkommen') setTimeout(() => { if (!document.querySelector('dialog[open]')) openIntro(); }, 600);
  await Promise.all([side, assessmentsReady]);
  store.refreshedAt = new Date().toISOString();
  lastRefresh = Date.now();
  await computeBadges();
  if (currentRoute !== 'amnen') rerender();
}

translateSharePath();
init();

// Exposed for tests and debugging only.
window.__hm = { store, myRows, doRefresh, computeBadges };
