#!/usr/bin/env node
// The weekly brief's checks (Version 3.59): the period, what is kept of the
// app's choices, and that the PDF ingest refuses what is not a PDF.
//   node scripts/brief_test.mjs
import { checkPeriod, cleanSpec, ingestBrief, createBrief, getBrief, exportBrief, BriefError, GUEST_BRIEFS_PER_DAY } from '../src/brief.js';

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
// Version 3.62: a presentation is a zip file.
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
try { await ingestBrief(env, put('%PDF-1.7', PPTX), 'x'); got = 'accepted'; } catch (e) { got = e.status; }
expect('a PDF sent as a presentation is refused', got, 400);
got = await ingestBrief(env, put(new Uint8Array([0x50, 0x4b, 3, 4, 20, 0]), PPTX), 'x');
expect('a presentation is kept', got.ok, true);
expect('format is kept, anything else is a PDF', [cleanSpec({ ...base, format: 'pptx', sections: { events: { mode: 'med', items: [item(1)] } } }).format,
  cleanSpec({ ...base, format: 'docx', sections: { events: { mode: 'med', items: [item(1)] } } }).format], ['pptx', 'pdf']);

// Version 3.61: guests, the address to mail to and its limits.
{
  const rows = [];
  const DB = {
    batch: async () => [],
    prepare(sql) {
      let args = [];
      const st = {
        bind(...a) { args = a; return st; },
        async run() {
          if (sql.startsWith('INSERT INTO briefs')) {
            const [id, email, created_at, , , , spec, mail, mail_to, mail_hash] = args;
            rows.push({ id, email, created_at, spec, mail, mail_to, mail_hash, status: 'queued' });
          }
          return {};
        },
        async first() {
          if (sql.includes('count(*) AS n')) return { n: rows.filter((r) => r.email === args[0]).length };
          if (sql.includes('count(*) AS m')) return { m: rows.filter((r) => r.mail_hash === args[0]).length };
          const r = rows.find((x) => x.id === args[0]);
          return r ? { ...r, created_at: new Date().toISOString() } : null;
        },
      };
      return st;
    },
  };
  const env = { DB };
  const guest = { kind: 'guest' };
  const body = (extra) => ({ from: '2026-11-26', to: '2026-12-02', sections: { events: { mode: 'med', items: [item(1)] } }, ...extra });
  const st = async (p) => { try { await p; return 'ok'; } catch (e) { return e instanceof BriefError ? e.status : String(e); } };
  const noop = async () => {};
  expect('guest: mail needs an address', await st(createBrief(env, guest, body({ mail: true }), noop)), 400);
  expect('guest: a bad address', await st(createBrief(env, guest, body({ mail: true, mail_to: 'nej' }), noop)), 400);
  const g = await createBrief(env, guest, body({ mail: true, mail_to: 'Test@Example.se' }), noop);
  expect('guest: owner is "guest", address kept lowercase', [rows[0].email, rows[0].mail_to, rows[0].mail_hash.length], ['guest', 'test@example.se', 64]);
  expect('the address is not in the spec', rows[0].spec.includes('example'), false);
  expect('anyone with the id reads a guest brief', (await getBrief(env, guest, g.id)).id, g.id);
  expect('export gives the address to the job', (await exportBrief(env, g.id)).mail_to, 'test@example.se');
  await createBrief(env, guest, body({ mail: true, mail_to: 'test@example.se' }), noop);
  await createBrief(env, guest, body({ mail: true, mail_to: 'test@example.se' }), noop);
  expect('three mails a day per address', await st(createBrief(env, guest, body({ mail: true, mail_to: 'test@example.se' }), noop)), 429);
  expect('download only is fine', await st(createBrief(env, guest, body({ mail: false }), noop)), 'ok');
  const user = { kind: 'user', email: 'a@example.se', role: 'reader' };
  const u = await createBrief(env, user, body({ mail: true }), noop);
  expect('an account mails to its own address by default', rows.find((r) => r.id === u.id).mail_to, 'a@example.se');
  expect('a guest cannot read an account\'s brief', await st(getBrief(env, guest, u.id)), 404);
  while (rows.filter((r) => r.email === 'guest').length < GUEST_BRIEFS_PER_DAY) rows.push({ id: String(rows.length), email: 'guest' });
  expect('guests share a daily limit', await st(createBrief(env, guest, body({}), noop)), 429);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
