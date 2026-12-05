// Version 3.69: the repo is public - no keys, tokens or real e-mail
// addresses in it (CLAUDE.md). Run before every deploy (deploy.yml): reads
// every file git tracks and fails on anything that looks like a secret or
// an address outside the test domains. A finding is printed masked, never
// in full: the Actions log is public too.
//
//   node scripts/secrets_check.mjs            # the whole repo
//   node scripts/secrets_check.mjs --self-test
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PATTERNS = [
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/g],
  ['GitHub token', /\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{40,})\b/g],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY( BLOCK)?-----/g],
  ['Slack token', /\bxox[abposr]-[0-9A-Za-z-]{10,}/g],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['Mistral/OpenAI-style key', /\bsk-[0-9A-Za-z_-]{32,}\b/g],
  ['Cloudflare Access secret', /CF[-_]Access[-_]Client[-_]Secret["']?\s*[:=]\s*["'][0-9a-f]{40,}["']/gi],
  ['bearer token', /\bBearer\s+[0-9A-Za-z._-]{40,}/g],
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Addresses that are no one's: test domains, placeholders, services.
const EMAIL_OK = [
  /@(?:[a-z0-9-]+\.)*(?:example|exempel)\.(?:org|com|net|test|se)$/i,
  /@x\.org$/i,
  /^x@web\.push\.apple\.com$/i,
  /^your\.address@gmail\.com$/i,
  /^noreply@anthropic\.com$/i,
  /^git@github\.com$/i,
  /@users\.noreply\.github\.com$/i,
];
// Lines that name an address on purpose may say so.
const ALLOW_MARK = 'secrets-check: allow';

const mask = (s) => (s.length <= 8 ? '*'.repeat(s.length) : `${s.slice(0, 4)}…${'*'.repeat(4)} (${s.length} tecken)`);

export function scan(text, path) {
  const found = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.includes(ALLOW_MARK)) return;
    for (const [what, re] of PATTERNS) {
      for (const m of line.matchAll(re)) found.push({ path, line: i + 1, what, value: mask(m[0]) });
    }
    for (const m of line.matchAll(EMAIL)) {
      const a = m[0].replace(/\.+$/, '');
      // "x@2x.png" and similar file names are no addresses.
      if (/\.(png|jpe?g|svg|webp|gif|js|css|json|mjs)$/i.test(a)) continue;
      if (!EMAIL_OK.some((re) => re.test(a))) found.push({ path, line: i + 1, what: 'e-postadress', value: mask(a) });
    }
  });
  return found;
}

function repoFiles(root) {
  return execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
}

function selfTest() {
  let fail = 0;
  const check = (name, got, want) => {
    if (got === want) console.log(`  ok    ${name}`);
    else { fail++; console.log(`  FAIL  ${name}: expected ${want}, got ${got}`); }
  };
  const k = 'AI' + 'za' + 'B'.repeat(35);
  check('a Google key is found', scan(`key = "${k}"`, 'x').length, 1);
  check('a GitHub token is found', scan('t=' + 'gh' + 'p_' + 'a'.repeat(36), 'x').length, 1);
  check('a private key is found', scan('-----BEGIN ' + 'OPENSSH PRIVATE KEY-----', 'x').length, 1);
  check('a real address is found', scan('mail: someone@' + 'gmail.com', 'x').length, 1);
  check('a test address passes', scan('owner@example.org, a@x.org, b@sub.example.test', 'x').length, 0);
  check('the commit trailer passes', scan('Co-Authored-By: Claude <noreply@anthropic.com>', 'x').length, 0);
  check('an allowed line passes', scan(`x@real.se  // ${ALLOW_MARK}`, 'x').length, 0);
  check('a file name is no address', scan('icon@2x.png', 'x').length, 0);
  check('a finding is masked', scan(`"${k}"`, 'x')[0].value.includes(k), false);
  console.log(`\nsecrets_check self-test: ${fail ? `${fail} failed` : 'all passed'}`);
  return fail ? 1 : 0;
}

function main() {
  if (process.argv.includes('--self-test')) return selfTest();
  const root = resolve(new URL('../..', import.meta.url).pathname);
  const me = 'webapp/scripts/secrets_check.mjs';
  const found = [];
  let n = 0;
  for (const rel of repoFiles(root)) {
    if (rel === me) continue;
    const abs = join(root, rel);
    let st;
    try { st = statSync(abs); } catch { continue; }   // deleted in the work tree
    if (!st.isFile() || st.size > 5 * 1024 * 1024) continue;
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8000).includes(0)) continue;   // binary
    n++;
    found.push(...scan(buf.toString('utf8'), rel));
  }
  for (const f of found) console.log(`::error file=${f.path},line=${f.line}::${f.what}: ${f.value}`);
  console.log(`secrets_check: ${n} files read, ${found.length} findings`);
  return found.length ? 1 : 0;
}

process.exit(main());
