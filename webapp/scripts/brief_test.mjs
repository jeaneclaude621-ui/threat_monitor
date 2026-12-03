#!/usr/bin/env node
// The weekly brief's checks (Version 3.59): the period, what is kept of the
// app's choices, and that the PDF ingest refuses what is not a PDF.
//   node scripts/brief_test.mjs
import { checkPeriod, cleanSpec, ingestBrief, BriefError } from '../src/brief.js';

let pass = 0, fail = 0;
const expect = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
};
const status = (fn) => { try { fn(); return 'ok'; } catch (e) { return e instanceof BriefError ? e.status : String(e); } };

expect('7 days', checkPeriod('2026-11-26', '2026-12-02'), 7);
expect('one day', checkPeriod('2026-12-02', '2026-12-02'), 1);
expect('31 days is allowed', checkPeriod('2026-11-01', '2026-12-01'), 31);
expect('32 days is not', status(() => checkPeriod('2026-10-31', '2026-12-01')), 400);
expect('to before from', status(() => checkPeriod('2026-12-02', '2026-12-01')), 400);
expect('not a date', status(() => checkPeriod('2026-12', '2026-12-02')), 400);

const item = (i, extra = {}) => ({ id: `e${i}`, date: '2026-12-01', title: `Händelse ${i}`, text: 'Text', refs: [
  { outlet: 'Reuters', title: 'T', url: 'https://www.reuters.com/x', date: '2026-12-01' },
  { outlet: 'Bad', title: 'T', url: 'javascript:alert(1)' }], ...extra });
const base = { from: '2026-11-26', to: '2026-12-02', audience: 'ledning', focus: ['Östersjön'], mail: true };
expect('nothing chosen', status(() => cleanSpec({ ...base, sections: {} })), 400);
expect('only utelämna', status(() => cleanSpec({ ...base, sections: { events: { mode: 'ut', items: [item(1)] } } })), 400);
const spec = cleanSpec({ ...base, sections: {
  events: { mode: 'fokus', image: true, items: Array.from({ length: 50 }, (_, i) => item(i, { lat: 'x', score: 7 })) },
  bogus: { mode: 'med', items: [item(1)] },
  incidents: { mode: 'med', items: [{ title: '' }] },
} });
expect('sections kept', Object.keys(spec.sections), ['events']);
expect('at most 40 items', spec.sections.events.items.length, 40);
expect('link must be http(s)', spec.sections.events.items[0].refs.map((r) => r.url), ['https://www.reuters.com/x', null]);
expect('numbers checked', [spec.sections.events.items[0].lat, spec.sections.events.items[0].score], [null, 7]);
expect('mail and audience', [spec.mail, spec.audience], [true, 'ledning']);
expect('articles default on', spec.sections.events.articles, true);

const env = { DB: {
  batch: async () => [],
  prepare: () => { const st = { bind: () => st, first: async () => ({ id: 'x' }), run: async () => ({}) }; return st; },
} };
const put = (body, type) => new Request('https://x/api/ingest/brief/x', { method: 'PUT', body, headers: { 'Content-Type': type } });
let got;
try { await ingestBrief(env, put('<html>', 'application/pdf'), 'x'); got = 'accepted'; } catch (e) { got = e.status; }
expect('not a PDF is refused', got, 400);
got = await ingestBrief(env, put('%PDF-1.7\n...', 'application/pdf'), 'x');
expect('a PDF is kept', got.ok, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
