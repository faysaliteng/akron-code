require('./helpers/seal-home');
'use strict';
// Round 15 fixes made directly: secrets key order and key race, reserved names, patch backups that cannot be made,
// unknown feature words on keys with no default, swarm pricing for known cheap / subscription models.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

function freshStore() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh15-sec-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  return { home, store, KEY: path.join(home, 'master.key'), FILE: path.join(home, 'secrets.json') };
}
const reload = () => { delete require.cache[require.resolve('../electron/secretstore')]; return require('../electron/secretstore'); };

test('set() after a lost key does not bring the orphaned records back', () => {
  const t = freshStore();
  t.store.set('A', 'one');
  fs.unlinkSync(t.KEY);
  const t2 = reload();
  assert.strictEqual(t2.set('B', 'two'), true); // first call is a set, before any get
  const db = JSON.parse(fs.readFileSync(t.FILE, 'utf8'));
  assert.ok(!('A' in db), 'the unreadable record stays only in the orphaned copy');
  assert.strictEqual(t2.get('B'), 'two');
  assert.ok(fs.readdirSync(t.home).some((f) => f.startsWith('secrets.json.orphaned-')));
  const r = reload().setVerified('C', 'three');
  assert.strictEqual(r.ok, true);
});

test('a key another process made first is used, never overwritten', () => {
  const t = freshStore();
  const other = 'ab'.repeat(32);
  const realLink = fs.linkSync;
  fs.linkSync = function (a, b) { if (String(b) === t.KEY) fs.writeFileSync(t.KEY, other + '\n', { mode: 0o600 }); return realLink.call(this, a, b); };
  try { assert.strictEqual(t.store.set('A', 'one'), true); } finally { fs.linkSync = realLink; }
  assert.strictEqual(fs.readFileSync(t.KEY, 'utf8').trim(), other, 'the first key stays');
  assert.strictEqual(reload().get('A'), 'one', 'and the value was encrypted with it');
});

test('internal secret names are reserved for the window', () => {
  const s = reload();
  for (const n of ['vault:site:password', 'gdrive:oauth_tokens', 'git.accounts', 'autobot.autoswitch.deepseek_key', 'REMOTE_RELAY_TOKEN']) {
    assert.strictEqual(s.checkUserSecretName(n).ok, false, n);
  }
  assert.strictEqual(s.checkUserSecretName('MY_OWN_TOKEN').ok, true);
});

test('feature keys with no default keep a hand-written value', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh15-feat-'));
  process.env.AUTOBOT_HOME = home;
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}electron${path.sep}store.js`)) delete require.cache[k];
  const store = require('../electron/store');
  const file = path.join(home, 'features.json');
  fs.writeFileSync(file, JSON.stringify({ localOnly: 'maybe', net_x: 'banana', autoReview: 'maybe' }));
  const f = store.getFeatures();
  assert.strictEqual(f.localOnly, 'maybe');
  assert.strictEqual(f.net_x, 'banana');
  assert.strictEqual(typeof f.autoReview, 'boolean', 'a key with a default still falls back to it');
});

test('swarm cost: Gemini Flash, Llama and subscription rows are not billed at the 5x unknown rate', () => {
  const cost = require('../electron/swarm-cost');
  const usage = { input_tokens: 1000000, output_tokens: 0 };
  assert.ok(cost.callCost({ baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' }, usage, 'gemini-4-flash') < 1);
  assert.ok(cost.callCost({ baseURL: 'https://api.example-host.test/v1' }, usage, 'llama-5-70b') < 1);
  const sub = cost.callCost({ oauthProvider: 'copilot' }, usage, 'copilot-auto');
  const api = cost.callCost({ baseURL: 'https://api.example-host.test/v1' }, usage, 'some-unknown-model');
  assert.ok(api >= sub * 4.9, 'only hosted unknown models get the guard');
});

test('apply-patch: a big file whose backup cannot be made is never changed or deleted', () => {
  const { applyPatchToWorkspace } = require('../electron/apply-patch');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh15-ap-'));
  const big = path.join(dir, 'big.txt');
  fs.writeFileSync(big, 'head\n'); const fd = fs.openSync(big, 'a'); const chunk = Buffer.alloc(1024 * 1024, 0x61); for (let i = 0; i < 33; i++) fs.writeSync(fd, chunk); fs.closeSync(fd);
  const sizeBefore = fs.statSync(big).size;
  const patch = '*** Begin Patch\n*** Update File: big.txt\n@@\n-head\n+HEAD\n*** End Patch';
  const origCopy = fs.copyFileSync;
  fs.copyFileSync = function (a, b) { if (String(b).includes('.akron-bak-')) { fs.writeFileSync(b, 'half'); const e = new Error('no space'); e.code = 'ENOSPC'; throw e; } return origCopy.call(this, a, b); };
  try { assert.throws(() => applyPatchToWorkspace({ patch, cwd: dir }), /no space/); } finally { fs.copyFileSync = origCopy; }
  assert.equal(fs.statSync(big).size, sizeBefore, 'the user file is untouched');
  assert.equal(fs.readFileSync(big).subarray(0, 5).toString(), 'head\n');
  assert.deepEqual(fs.readdirSync(dir), ['big.txt'], 'no half-written backup left');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('project trust: two processes approving at once never lose each other\'s approvals', async () => {
  const { spawn } = require('child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh15-trust-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rh15-trust-p-'));
  const mk = (tag, n) => Array.from({ length: n }, (_, i) => { const d = path.join(work, `${tag}${i}`); fs.mkdirSync(path.join(d, '.claude'), { recursive: true }); fs.writeFileSync(path.join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo ' + tag + i }] }] } })); return d; });
  const groups = [mk('a', 25), mk('b', 25)];
  const script = "const t=require(process.argv[1]);for(const d of JSON.parse(process.argv[2]))t.approve(d,[{kind:'hooks'}]);";
  const runOne = (dirs) => new Promise((res, rej) => {
    const c = spawn(process.execPath, ['-e', script, path.resolve(__dirname, '../electron/project-trust.js'), JSON.stringify(dirs)], { env: { ...process.env, AUTOBOT_HOME: home }, stdio: 'inherit' });
    c.on('exit', (code) => (code === 0 ? res() : rej(new Error('exit ' + code))));
  });
  await Promise.all(groups.map(runOne));
  const store = JSON.parse(fs.readFileSync(path.join(home, 'project-trust.json'), 'utf8'));
  const keys = Object.keys(store);
  for (const d of [...groups[0], ...groups[1]]) assert.ok(keys.includes(fs.realpathSync(d)), 'approval kept for ' + path.basename(d));
  assert.ok(!fs.existsSync(path.join(home, 'project-trust.json.lock')), 'lock released');
});

test('apply-patch: a case-only move between two hard-link spellings keeps both (case-sensitive disk), else is a plain respelling', (t) => {
  const { applyPatchToWorkspace } = require('../electron/apply-patch');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh15-hl-'));
  const a = path.join(dir, 'Foo.txt'); const b = path.join(dir, 'foo.txt');
  fs.writeFileSync(a, 'x\ny\n');
  try { fs.linkSync(a, b); } catch (_) { return t.skip('case-insensitive disk'); }
  const r = applyPatchToWorkspace({ patch: '*** Begin Patch\n*** Update File: Foo.txt\n*** Move to: foo.txt\n@@\n x\n-y\n+z\n*** End Patch', cwd: dir });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Foo.txt', 'foo.txt']);
  assert.equal(fs.readFileSync(b, 'utf8'), 'x\nz\n');
  fs.rmSync(dir, { recursive: true, force: true });
});
