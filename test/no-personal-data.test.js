'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46o (open-source preparation): no tracked file may carry the owner's personal data. Fails when a file
// listed by `git ls-files` contains
//   - a real home folder path (/Users/<name>/ whose <name> is not a known placeholder, or is the runner's own);
//   - a personal mailbox address (gmail, outlook, hotmail, live, yahoo, icloud, me.com, aol, proton, gmx ...), or
//     a provider account id written from one (`name-gmail-com`);
//   - a public IPv4 address (the generic rule, with its allow-list of private, documentation and Cloudflare
//     ranges, is test/open-source-clean.test.js; here only the real deploy values below are checked);
//   - the identity of whoever runs the suite: the login name, the computer name, the git user name/e-mail;
//   - the real deploy values, when the untracked website/deploy/.deploy.env exists on this machine: the origin
//     server's address and host names (AKRONCODE_ORIGIN_IP, the host part of AKRONCODE_HOST and
//     AKRONCODE_RELEASE_HOST) and the SSH key's file name (AKRONCODE_KEY).
// No forbidden value is written in this file: the rules are patterns, or values read at run time from this
// machine. Values are never printed, only file:line and kind. The file list and skip rules (binaries,
// package-lock.json, third-party theme credits in resources/ide-extensions) are in
// test/helpers/open-source-rules.js. docs/test-rounds are scanned (they were scrubbed and stay clean).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { trackedFiles, readText, lineOf } = require('./helpers/open-source-rules');

const ROOT = path.join(__dirname, '..');
const tracked = trackedFiles(ROOT);

// ---- home paths --------------------------------------------------------------------------------------------
const HOME_RE = /\/Users\/([A-Za-z0-9._-]+)/g;
const OK_USERS = new Set([
  'shared', 'x', 'me', 'test', 'alex', 'alexandra', 'alice', 'ana', 'bob', 'someone', 'you', 'user', 'username',
  'runner', 'ci', 'dev', 'demo', 'jdoe', 'name', '...', '..',
]);
const runner = (() => { try { return os.userInfo().username.toLowerCase(); } catch (_) { return ''; } })();
function badHomes(text) {
  const out = [];
  for (const m of text.matchAll(HOME_RE)) {
    const name = m[1].replace(/\.+$/, '') || m[1];
    const low = name.toLowerCase();
    // The suite runner's own home is never a placeholder, even when its name is on the list (CI's "runner").
    if (OK_USERS.has(low) && !(low === runner && runner !== 'runner')) continue;
    out.push(m[0]);
  }
  return out;
}

// ---- personal mailboxes ------------------------------------------------------------------------------------
// Consumer mailbox providers: an address there is a person's, never a product role address.
const MAILBOX = '(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|yandex|mail|zoho|fastmail)';
const MAIL_RE = new RegExp(`[A-Za-z0-9._%+-]+@${MAILBOX}\\.(?:com|net|me|de|ru|co\\.uk|fr|ch)\\b`, 'gi');
// The same address turned into a provider account id (`<name>-gmail-com`). Placeholder names are fine.
const ID_RE = new RegExp(`(?<![A-Za-z0-9._-])([A-Za-z0-9._]{2,})-${MAILBOX}-com\\b`, 'gi');
const OK_ID_NAMES = new Set(['name', 'user', 'you', 'example', 'jdoe', 'someone', 'test']);
function personalMail(text) {
  const out = [];
  for (const m of text.matchAll(MAIL_RE)) out.push(m[0]);
  for (const m of text.matchAll(ID_RE)) if (!OK_ID_NAMES.has(m[1].toLowerCase())) out.push(m[0]);
  return out;
}

// ---- values read at run time from this machine --------------------------------------------------------------
// Generic values (CI's login, localhost, a bare "root") would match ordinary words, so they are not checked.
const GENERIC = new Set([
  'runner', 'root', 'user', 'admin', 'ubuntu', 'debian', 'ec2-user', 'localhost', 'local', 'dev', 'ci', 'test',
  'build', 'mac', 'macbook', 'macbook-air', 'macbook-pro', 'imac', 'mac-mini', 'docker', 'vagrant', 'node', 'akron',
  'releasebot', 'deploy', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'your_server_key', 'akroncode.dev', 'akronlogic.com',
]);
const DOC_IP = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$|^(127|10)\.|^192\.168\.|^0\.0\.0\.0$/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
};

/** [kind, value] pairs: this machine's identity. */
function identityValues() {
  const out = [];
  if (runner) out.push(['login name', runner]);
  const host = os.hostname().replace(/\.(local|lan|home|localdomain)$/i, '');
  out.push(['computer name', host]);
  const gname = git('config', 'user.name');
  if (gname) out.push(['git user name', gname]);
  const gmail = git('config', 'user.email');
  // A no-reply address or one ending in .local carries no mailbox; the latter's login part is the login name.
  if (gmail && !placeholderMail(gmail)) out.push(['git e-mail', gmail]);
  return out;
}

// A git e-mail that is no one's mailbox: no-reply, .local, or a placeholder domain (example.*, .test, .invalid,
// .localhost) that CI or a contributor's sandbox may set. Matching it would fail the suite on any tracked fixture
// using the same placeholder (found 5 Dec, 1.7.55 rounds: `ci@example.com` failed the public copy's own guards).
function placeholderMail(addr) {
  return /noreply|\.local$|@local$/i.test(addr)
    || /@(?:[A-Za-z0-9-]+\.)*(?:example(?:\.(?:com|org|net))?|[A-Za-z0-9-]+\.(?:test|example|invalid|localhost))$/i.test(addr);
}

/** [kind, value] pairs from the untracked deploy file, or [] when it is not on this machine. Never printed. */
function deployValues(file = path.join(ROOT, 'website', 'deploy', '.deploy.env')) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
  const env = {};
  for (let line of text.split(/\r?\n/)) {
    line = line.trim().replace(/^export\s+/, '');
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const out = [];
  const hostPart = (v) => (v || '').replace(/^[^@]*@/, '').replace(/:\d+$/, '');
  for (const k of ['AKRONCODE_ORIGIN_IP', 'AKRONCODE_HOST', 'AKRONCODE_RELEASE_HOST']) {
    const h = hostPart(env[k]);
    if (h) out.push(['server address (' + k + ')', h]);
  }
  if (env.AKRONCODE_KEY) out.push(['server key name (AKRONCODE_KEY)', path.basename(env.AKRONCODE_KEY)]);
  return out;
}

/** Keeps the values worth checking and turns each into a whole-word, case-insensitive matcher. */
function matchers(pairs) {
  const seen = new Set();
  const out = [];
  for (const [kind, raw] of pairs) {
    const v = String(raw || '').trim();
    const low = v.toLowerCase();
    if (v.length < 4 || GENERIC.has(low) || DOC_IP.test(v) || seen.has(low)) continue;
    seen.add(low);
    out.push({ kind, re: new RegExp(`(?<![A-Za-z0-9_])${escapeRe(v)}(?![A-Za-z0-9_])`, 'i') });
  }
  return out;
}

/** [kind, matched text] for every matcher found in text. */
function knownValues(text, ms) {
  const out = [];
  for (const { kind, re } of ms) {
    const m = re.exec(text);
    if (m) out.push([kind, m[0]]);
  }
  return out;
}

// ---- tests -------------------------------------------------------------------------------------------------
test('46o: a placeholder git e-mail is not treated as the runner\'s identity (1.7.55 rounds)', () => {
  const at = '@';
  for (const a of [`ci${at}example.com`, `dev${at}example.org`, `bot${at}acme.test`, `x${at}y.invalid`, `me${at}host.localhost`,
    `1+bot${at}users.noreply.github.com`, `zq${at}mac.local`]) assert.strictEqual(placeholderMail(a), true, a);
  for (const a of [`a.person${at}gmail.com`, `dev${at}akronlogic.com`, `x${at}example-corp.com`, `x${at}testing.io`]) assert.strictEqual(placeholderMail(a), false, a);
});

test('46o: the home-path rule catches what it should (fixtures built at run time)', () => {
  const home = '/Users/' + 'realperson';
  assert.deepStrictEqual(badHomes(home + '/code'), [home]);
  assert.deepStrictEqual(badHomes('/Users/Shared/x /Users/alex/app /Users/me'), []);
});

test('46o: the mailbox, identity and deploy-value rules catch what they should (fixtures built at run time)', () => {
  const at = '@';
  for (const provider of ['gmail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com', 'proton.me']) {
    assert.strictEqual(personalMail(`write to a.person${at}${provider} today`).length, 1, provider);
  }
  assert.strictEqual(personalMail('account a.person-' + 'gmail-com is on').length, 1, 'account id shape');
  assert.deepStrictEqual(personalMail(`hello${at}akroncode.dev dev${at}example.com name-${'gmail'}-com /[a-z0-9._]-${'gmail'}-com\\b/`), []);

  const ms = matchers([['login name', 'zqperson'], ['computer name', 'zqperson-Laptop'], ['login name', 'runner'],
    ['server address', '203.0.113.10'], ['server address', 'origin.zq-host.test']]);
  assert.strictEqual(ms.length, 3, 'generic and documentation values are dropped');
  assert.deepStrictEqual(knownValues('built on ZQPERSON-laptop by zqperson', ms).map((x) => x[0]), ['login name', 'computer name']);
  assert.deepStrictEqual(knownValues('xzqpersonx origin.zq-host.testwork', ms), []);
  assert.strictEqual(knownValues('ssh root@origin.zq-host.test', ms).length, 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-46o-'));
  try {
    const f = path.join(dir, '.deploy.env');
    fs.writeFileSync(f, '# c\nAKRONCODE_HOST=root@198.51.100.20\nexport AKRONCODE_KEY="~/.ssh/zq_key"\nAKRONCODE_RELEASE_HOST=releasebot@origin.zq-host.test\n');
    const kinds = deployValues(f).map((x) => x[0] + '=' + x[1]);
    assert.deepStrictEqual(kinds, ['server address (AKRONCODE_HOST)=198.51.100.20',
      'server address (AKRONCODE_RELEASE_HOST)=origin.zq-host.test', 'server key name (AKRONCODE_KEY)=zq_key']);
    assert.deepStrictEqual(deployValues(path.join(dir, 'missing.env')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('46o: tracked files carry no real home path, personal mailbox, runner identity or deploy value', { skip: tracked ? false : 'not a git checkout' }, () => {
  const ms = matchers([...identityValues(), ...deployValues()]);
  const hits = [];
  for (const rel of tracked) {
    const text = readText(ROOT, rel);
    if (text == null) continue;
    const found = [];
    for (const v of badHomes(text)) found.push(['home path', v]);
    for (const v of personalMail(text)) found.push(['personal e-mail', v]);
    for (const [kind, v] of knownValues(text, ms)) found.push([kind, v]);
    for (const [kind, v] of found) hits.push(`${rel}:${lineOf(text, v)} ${kind}`); // the value is not printed
  }
  assert.deepStrictEqual(hits, [], 'Personal data in tracked files (values not shown):\n' + hits.join('\n'));
});
