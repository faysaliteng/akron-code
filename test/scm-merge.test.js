'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Source Control parity: conflict hunk parsing (merge + diff3 styles), accept
// current / incoming / both, the 3-way merge backend on real temp repos, diff
// pairs, and the secret filtering + size cap of diffs sent to the model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const scm = require('../electron/ide/scm');

let core;
test.before(async () => {
  core = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'ide', 'scm', 'merge-core.mjs')).href);
});

const tmpDirs = [];
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
test.after(() => {
  for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
});

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', HOME: os.tmpdir() };
function makeRepo() {
  const dir = fs.realpathSync(tmp('akron-scm-'));
  const g = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  return { dir, g, write: (rel, s) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), s); } };
}

// main and feature both change line 2 of a.txt -> conflict on merge.
function conflictedRepo({ style = 'merge' } = {}) {
  const r = makeRepo();
  r.write('a.txt', 'one\ntwo\nthree\n');
  r.g('add', '.');
  r.g('commit', '-q', '-m', 'base');
  r.g('checkout', '-q', '-b', 'feature');
  r.write('a.txt', 'one\nTWO-feature\nthree\n');
  r.g('commit', '-q', '-am', 'feature');
  r.g('checkout', '-q', 'main');
  r.write('a.txt', 'one\nTWO-main\nthree\n');
  r.g('commit', '-q', '-am', 'main');
  try { r.g('-c', `merge.conflictStyle=${style}`, 'merge', '-q', 'feature'); } catch (_) { /* conflict exit code is expected */ }
  return r;
}

// ---- parsing ------------------------------------------------------------------

test('parses standard conflict hunks with labels and line numbers', () => {
  const text = 'a\n<<<<<<< HEAD\nours1\nours2\n=======\ntheirs\n>>>>>>> feature\nz\n';
  const { conflicts, segments } = core.parseConflicts(text);
  assert.strictEqual(conflicts.length, 1);
  const c = conflicts[0];
  assert.strictEqual(c.current, 'ours1\nours2\n');
  assert.strictEqual(c.incoming, 'theirs\n');
  assert.strictEqual(c.base, null);
  assert.strictEqual(c.currentLabel, 'HEAD');
  assert.strictEqual(c.incomingLabel, 'feature');
  assert.strictEqual(c.startLine, 2);
  assert.strictEqual(c.endLine, 7);
  assert.deepStrictEqual(segments.map((s) => s.type), ['text', 'conflict', 'text']);
  assert.deepStrictEqual(core.conflictLineRanges(c), { start: 2, current: [3, 4], baseMarker: null, base: null, separator: 5, incoming: [6, 6], end: 7 });
});

test('parses diff3 (|||||||) hunks including the base section', () => {
  const text = 'x\n<<<<<<< ours\nO\n||||||| merged common ancestors\nB1\nB2\n=======\nT\n>>>>>>> theirs\n';
  const [c] = core.parseConflicts(text).conflicts;
  assert.strictEqual(c.current, 'O\n');
  assert.strictEqual(c.base, 'B1\nB2\n');
  assert.strictEqual(c.baseLabel, 'merged common ancestors');
  assert.strictEqual(c.incoming, 'T\n');
  const r = core.conflictLineRanges(c);
  assert.deepStrictEqual([r.current, r.baseMarker, r.base, r.separator, r.incoming, r.end], [[3, 3], 4, [5, 6], 7, [8, 8], 9]);
  assert.strictEqual(core.resolveConflict(text, 0, 'base'), 'x\nB1\nB2\n');
});

test('multiple hunks, empty sides, malformed blocks and plain text', () => {
  const text = '<<<<<<< HEAD\n=======\nadded\n>>>>>>> b\nmid\n<<<<<<< HEAD\nkeep\n=======\n>>>>>>> b\n';
  const { conflicts } = core.parseConflicts(text);
  assert.strictEqual(conflicts.length, 2);
  assert.strictEqual(conflicts[0].current, '');
  assert.strictEqual(conflicts[1].incoming, '');
  assert.strictEqual(core.resolveAllConflicts(text, 'incoming'), 'added\nmid\n');
  assert.strictEqual(core.resolveAllConflicts(text, 'current'), 'mid\nkeep\n');
  // unterminated block stays text; a "=======" line alone is not a conflict
  assert.strictEqual(core.parseConflicts('<<<<<<< HEAD\nno end\n').conflicts.length, 0);
  assert.strictEqual(core.hasConflictMarkers('title\n=======\nbody\n'), false);
  assert.strictEqual(core.hasConflictMarkers('a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> x\n'), true);
});

// ---- accept current / incoming / both ---------------------------------------------

test('accept current, incoming and both produce the expected file', () => {
  const text = 'head\n<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> topic\ntail\n';
  assert.strictEqual(core.resolveConflict(text, 0, 'current'), 'head\nmine\ntail\n');
  assert.strictEqual(core.resolveConflict(text, 0, 'incoming'), 'head\nyours\ntail\n');
  assert.strictEqual(core.resolveConflict(text, 0, 'both'), 'head\nmine\nyours\ntail\n');
  assert.strictEqual(core.resolveConflict(text, 0, 'both-incoming-first'), 'head\nyours\nmine\ntail\n');
  assert.strictEqual(core.resolveConflict(text, 0, { text: 'custom\n' }), 'head\ncustom\ntail\n');
  assert.throws(() => core.resolveConflict(text, 3, 'current'), /No conflict/);
});

test('resolving one hunk leaves the others intact', () => {
  const text = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> t\n-\n<<<<<<< HEAD\nc\n=======\nd\n>>>>>>> t\n';
  const once = core.resolveConflict(text, 1, 'incoming');
  assert.strictEqual(once, '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> t\n-\nd\n');
  assert.strictEqual(core.parseConflicts(once).conflicts.length, 1);
});

test('CRLF files and a missing final newline survive resolution byte for byte', () => {
  const crlf = 'a\r\n<<<<<<< HEAD\r\nx\r\n=======\r\ny\r\n>>>>>>> t\r\nb\r\n';
  assert.strictEqual(core.resolveConflict(crlf, 0, 'both'), 'a\r\nx\r\ny\r\nb\r\n');
  assert.strictEqual(core.parseConflicts(crlf).eol, '\r\n');
  const noEol = 'a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> t';
  assert.strictEqual(core.resolveConflict(noEol, 0, 'current'), 'a\nx');
  assert.strictEqual(core.resolveConflict(noEol, 0, 'both'), 'a\nx\ny');
  // "both" when the current side has no content
  assert.strictEqual(core.resolveConflict('<<<<<<< HEAD\n=======\ny\n>>>>>>> t\n', 0, 'both'), 'y\n');
});

test('agent prompt carries the hunks with context and both labels', () => {
  const text = 'l1\nl2\nl3\n<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> topic\nl9\n';
  const p = core.buildAgentConflictPrompt({ relPath: 'src/a.js', text, contextLines: 2 });
  assert.match(p, /src\/a\.js/);
  assert.match(p, /Current \(ours: HEAD\):\n```\nmine\n```/);
  assert.match(p, /Incoming \(theirs: topic\):\n```\nyours\n```/);
  assert.match(p, /Context before:\n```\nl2\nl3\n```/);
  assert.match(p, /Context after:\n```\nl9\n```/);
  const one = core.buildAgentConflictPrompt({ relPath: 'a', text: text + '<<<<<<< HEAD\nq\n=======\nw\n>>>>>>> t\n', index: 1 });
  assert.match(one, /Conflict 2 of 2/);
  assert.doesNotMatch(one, /Conflict 1 of 2/);
});

// ---- real repositories ------------------------------------------------------------

test('git merge conflict: listed as UU, stages :1:/:2:/:3: read, hunks parse, mark resolved runs git add', async () => {
  const r = conflictedRepo();
  const list = await scm.listConflicts(r.dir);
  assert.strictEqual(list.operation, 'merge');
  assert.deepStrictEqual(list.conflicts.map((c) => [c.relPath, c.status]), [['a.txt', 'UU']]);

  const sides = await scm.mergeSides(r.dir, path.join(r.dir, 'a.txt'));
  assert.ok(sides.ok);
  assert.strictEqual(sides.base, 'one\ntwo\nthree\n');
  assert.strictEqual(sides.ours, 'one\nTWO-main\nthree\n');
  assert.strictEqual(sides.theirs, 'one\nTWO-feature\nthree\n');
  const [c] = core.parseConflicts(sides.result).conflicts;
  assert.strictEqual(c.current, 'TWO-main\n');
  assert.strictEqual(c.incoming, 'TWO-feature\n');

  const resolved = core.resolveConflict(sides.result, 0, 'both');
  assert.strictEqual(resolved, 'one\nTWO-main\nTWO-feature\nthree\n');
  const done = await scm.markResolved(r.dir, 'a.txt', { content: resolved });
  assert.ok(done.ok, done.error);
  assert.strictEqual(done.remaining, 0);
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'a.txt'), 'utf8'), resolved);
  assert.match(r.g('status', '--porcelain'), /^M {2}a\.txt/m);
});

test('diff3 conflict style from git parses with the base section', async () => {
  const r = conflictedRepo({ style: 'diff3' });
  const sides = await scm.mergeSides(r.dir, 'a.txt');
  const [c] = core.parseConflicts(sides.result).conflicts;
  assert.strictEqual(c.base, 'two\n');
  assert.strictEqual(core.resolveConflict(sides.result, 0, 'incoming'), sides.theirs);
  assert.strictEqual(core.resolveConflict(sides.result, 0, 'current'), sides.ours);
});

test('both-added (AA) conflict has no base; take theirs resolves it', async () => {
  const r = makeRepo();
  r.write('x.txt', 'x\n');
  r.g('add', '.'); r.g('commit', '-q', '-m', 'base');
  r.g('checkout', '-q', '-b', 'other');
  r.write('new.txt', 'from other\n'); r.g('add', '.'); r.g('commit', '-q', '-m', 'o');
  r.g('checkout', '-q', 'main');
  r.write('new.txt', 'from main\n'); r.g('add', '.'); r.g('commit', '-q', '-m', 'm');
  try { r.g('merge', '-q', 'other'); } catch (_) {}
  const list = await scm.listConflicts(r.dir);
  assert.deepStrictEqual(list.conflicts.map((c) => c.status), ['AA']);
  const sides = await scm.mergeSides(r.dir, 'new.txt');
  assert.strictEqual(sides.exists.base, false);
  assert.strictEqual(sides.exists.ours && sides.exists.theirs, true);
  const res = await scm.markResolved(r.dir, 'new.txt', { action: 'theirs' });
  assert.ok(res.ok, res.error);
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'new.txt'), 'utf8'), 'from other\n');
  assert.strictEqual((await scm.listConflicts(r.dir)).conflicts.length, 0);
});

test('diff pairs: staged = HEAD vs index, working = index vs working tree', async () => {
  const r = makeRepo();
  r.write('f.txt', 'v1\n');
  r.g('add', '.'); r.g('commit', '-q', '-m', 'c1');
  r.write('f.txt', 'v2\n'); r.g('add', 'f.txt');
  r.write('f.txt', 'v3\n');
  const staged = await scm.diffPair(r.dir, path.join(r.dir, 'f.txt'), 'staged');
  assert.deepStrictEqual([staged.original, staged.modified, staged.relPath], ['v1\n', 'v2\n', 'f.txt']);
  const working = await scm.diffPair(r.dir, 'f.txt', 'working');
  assert.deepStrictEqual([working.original, working.modified], ['v2\n', 'v3\n']);
  r.write('untracked.txt', 'new\n');
  const un = await scm.diffPair(r.dir, 'untracked.txt', 'working');
  assert.deepStrictEqual([un.original, un.originalExists, un.modified], ['', false, 'new\n']);
  assert.strictEqual((await scm.diffPair(r.dir, '/definitely/outside/repo.txt', 'working')).ok, false);
});

// ---- secrets & size cap -----------------------------------------------------------

test('credential-like paths are recognized; normal source files are not', () => {
  for (const p of ['.env', 'app/.env.local', '.env.production', 'deploy/prod.env', 'certs/server.pem', 'id_rsa', 'keys/id_ed25519.pub',
    '.npmrc', '.netrc', 'config/credentials.json', 'aws/credentials', 'service-account-prod.json', 'secrets.yaml', 'db-password.txt',
    'infra/terraform.tfvars', 'home/.ssh/config', '.aws/config', 'api_keys.json', 'google-services.json']) {
    assert.strictEqual(scm.isSecretPath(p), true, p);
  }
  for (const p of ['src/App.jsx', 'electron/secretstore.js', 'README.md', 'tokens.css', 'design/tokens.json', 'src/env.js', 'docs/environment.md', 'keychain-policy.js', 'credentials.js']) {
    assert.strictEqual(scm.isSecretPath(p), false, p);
  }
});

test('filterDiffForModel omits secret files, redacts secret values and caps size', () => {
  const big = Array.from({ length: 3000 }, (_, i) => `+line ${i} of a long change`).join('\n');
  const diff = [
    'diff --git a/.env b/.env', '--- a/.env', '+++ b/.env', '@@ -0,0 +1 @@', '+OPENAI_API_KEY=sk-live-should-never-leak-1234567890', '',
    'diff --git a/src/a.js b/src/a.js', '--- a/src/a.js', '+++ b/src/a.js', '@@ -1 +1 @@', '-old', "+const apiKey = 'abcdefghijklmnop';", '+const t = "ghp_abcdefghijklmnopqrstuvwxyz0123";', '',
    'diff --git a/src/big.js b/src/big.js', '--- a/src/big.js', '+++ b/src/big.js', '@@ -0,0 +1,3000 @@', big, '',
    'diff --git a/src/later.js b/src/later.js', '--- a/src/later.js', '+++ b/src/later.js', '@@ -1 +1 @@', '+x', '',
  ].join('\n');
  const f = scm.filterDiffForModel(diff);
  assert.deepStrictEqual(f.omitted, ['.env']);
  assert.ok(!f.diff.includes('sk-live-should-never-leak'), 'env value must not be sent');
  assert.match(f.diff, /diff --git a\/\.env b\/\.env\n\[content omitted: credential-like file\]/);
  assert.ok(!f.diff.includes('abcdefghijklmnop'), 'assigned secret redacted');
  assert.ok(!f.diff.includes('ghp_abcdefghijklmnopqrstuvwxyz0123'), 'token redacted');
  assert.match(f.diff, /\[REDACTED\]/);
  assert.strictEqual(f.truncated, true);
  assert.ok(f.bytes <= scm.MAX_MODEL_DIFF_BYTES + 2000, `capped near 20 KB, got ${f.bytes}`);
  assert.match(f.diff, /diff --git a\/src\/later\.js b\/src\/later\.js/, 'later file names stay visible past the cap');
  assert.deepStrictEqual(f.files, ['.env', 'src/a.js', 'src/big.js', 'src/later.js']);
});

test('staged diff for the model never reads .env or key files; commit message + PR summary use it', async () => {
  const r = makeRepo();
  r.write('src/app.js', 'console.log(1);\n');
  r.g('add', '.'); r.g('commit', '-q', '-m', 'init');
  r.g('checkout', '-q', '-b', 'feat/x');
  r.write('src/app.js', 'console.log(2);\n');
  r.write('.env', 'SECRET_TOKEN=super-secret-value-123\n');
  r.write('certs/dev.key', '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----\n');
  r.g('add', '.');

  const d = await scm.stagedDiffForModel(r.dir);
  assert.ok(d.ok);
  assert.ok(!d.diff.includes('super-secret-value-123'));
  assert.ok(!d.diff.includes('MIIEvQIBADANBg'));
  assert.deepStrictEqual(d.omitted.sort(), ['.env', 'certs/dev.key']);
  assert.match(d.diff, /console\.log\(2\)/);

  const seen = [];
  const chat = async ({ system, user }) => { seen.push({ system, user }); return '```\nfeat(app): log the new value\n\nSwitch the logged value to 2.\n```'; };
  const cm = await scm.generateCommitMessage({ cwd: r.dir, chat });
  assert.ok(cm.ok, cm.error);
  assert.strictEqual(cm.message, 'feat(app): log the new value\n\nSwitch the logged value to 2.');
  assert.match(seen[0].system, /Conventional Commits/);
  assert.ok(!seen[0].user.includes('super-secret-value-123'));
  assert.match(seen[0].user, /content not shown: .*\.env/);

  r.g('commit', '-q', '-m', 'feat: change log');
  const pr = await scm.generatePrSummary({ cwd: r.dir, chat: async ({ user }) => { seen.push({ user }); return 'Sure!\n{"title": "feat: change the log line", "body": "## Summary\\n- logs 2"}'; } });
  assert.ok(pr.ok, pr.error);
  assert.strictEqual(pr.title, 'feat: change the log line');
  assert.strictEqual(pr.body, '## Summary\n- logs 2');
  assert.strictEqual(pr.base, 'main');
  const prUser = seen[seen.length - 1].user;
  assert.match(prUser, /feat: change log/);
  assert.ok(!prUser.includes('super-secret-value-123') && !prUser.includes('MIIEvQIBADANBg'));
});

test('commit message needs staged changes; response cleanup handles chatter and plain text PR replies', async () => {
  const r = makeRepo();
  r.write('a', '1\n'); r.g('add', '.'); r.g('commit', '-q', '-m', 'c');
  const none = await scm.generateCommitMessage({ cwd: r.dir, chat: async () => 'x' });
  assert.strictEqual(none.ok, false);
  assert.match(none.error, /Stage/);
  assert.strictEqual(scm.cleanCommitMessage('Here is the message:\nfix: handle empty input'), 'fix: handle empty input');
  assert.strictEqual(scm.cleanCommitMessage('"chore: bump deps"'), 'chore: bump deps');
  assert.deepStrictEqual(scm.parsePrResponse('# fix: crash on start\n\nBody text'), { title: 'fix: crash on start', body: 'Body text' });
});
