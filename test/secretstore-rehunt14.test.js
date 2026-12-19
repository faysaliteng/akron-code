require('./helpers/seal-home');
require('./helpers/private-home');
// Round 14: the secrets master key is never replaced while records depend on it, a key that cannot be saved
// fails the write, status reports the real protection, the data folder is 0700, and the window cannot touch
// internal secret names.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

function fresh() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ss14-'));
  process.env.AUTOBOT_HOME = home;
  delete process.env.AKRON_USE_SAFE_STORAGE;
  const id = require.resolve('../electron/secretstore');
  delete require.cache[id];
  const store = require('../electron/secretstore');
  store._setDpapiForTest(null);
  return { home, store, KEY: path.join(home, 'master.key'), FILE: path.join(home, 'secrets.json') };
}
function patch(obj, name, fn) { const orig = obj[name]; obj[name] = fn(orig); return () => { obj[name] = orig; }; }

test('a read error on master.key never regenerates the key', () => {
  const t = fresh();
  assert.strictEqual(t.store.set('A', 'one'), true);
  const keyBefore = fs.readFileSync(t.KEY, 'utf8');
  const fileBefore = fs.readFileSync(t.FILE, 'utf8');
  const t2 = (() => { delete require.cache[require.resolve('../electron/secretstore')]; return require('../electron/secretstore'); })();
  let calls = 0;
  const undo = patch(fs, 'readFileSync', (orig) => function (p, ...a) {
    if (String(p) === t.KEY) { calls++; const e = new Error('denied'); e.code = 'EACCES'; throw e; }
    return orig.call(this, p, ...a);
  });
  try {
    assert.throws(() => t2.set('B', 'two'), /cannot be read/);
    assert.ok(calls >= 2, 'retried');
    assert.deepStrictEqual(t2.setVerified('C', 'x').ok, false);
  } finally { undo(); }
  assert.strictEqual(fs.readFileSync(t.KEY, 'utf8'), keyBefore);
  assert.strictEqual(fs.readFileSync(t.FILE, 'utf8'), fileBefore);
  assert.strictEqual(t2.get('A'), 'one');
});

test('a transient read error that clears is retried', () => {
  const t = fresh();
  t.store.set('A', 'one');
  const t2 = (() => { delete require.cache[require.resolve('../electron/secretstore')]; return require('../electron/secretstore'); })();
  let n = 0;
  const undo = patch(fs, 'readFileSync', (orig) => function (p, ...a) {
    if (String(p) === t.KEY && n++ < 2) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
    return orig.call(this, p, ...a);
  });
  try { assert.strictEqual(t2.get('A'), 'one'); } finally { undo(); }
});

for (const [label, content] of [['empty', ''], ['truncated', 'abcd12'], ['bad hex', 'z'.repeat(64) + '\n']]) {
  test(`a ${label} master.key with saved secrets: both files are copied aside, then new saves work`, () => {
    const t = fresh();
    t.store.set('A', 'one');
    const good = fs.readFileSync(t.KEY, 'utf8');
    fs.writeFileSync(t.KEY, content);
    const t2 = (() => { delete require.cache[require.resolve('../electron/secretstore')]; return require('../electron/secretstore'); })();
    assert.strictEqual(t2.set('B', 'two'), true, 'never locked out');
    assert.strictEqual(t2.get('B'), 'two');
    const files = fs.readdirSync(t.home);
    assert.ok(files.some((f) => f.startsWith('master.key.bad-')), 'damaged key kept');
    const orphan = files.find((f) => f.startsWith('secrets.json.orphaned-'));
    assert.ok(orphan, 'old secrets kept');
    // restoring the old key and the orphaned file brings A back
    fs.writeFileSync(t.KEY, good);
    fs.copyFileSync(path.join(t.home, orphan), path.join(t.home, 'secrets.json'));
    const t3 = (() => { delete require.cache[require.resolve('../electron/secretstore')]; return require('../electron/secretstore'); })();
    assert.strictEqual(t3.get('A'), 'one');
  });
}

test('a missing master.key with saved secrets keeps them aside and starts a new key; with none it just makes one', () => {
  const t = fresh();
  t.store.set('A', 'one');
  fs.unlinkSync(t.KEY);
  const t2 = (() => { delete require.cache[require.resolve('../electron/secretstore')]; return require('../electron/secretstore'); })();
  assert.strictEqual(t2.set('B', 'two'), true);
  assert.ok(fs.readdirSync(t.home).some((f) => f.startsWith('secrets.json.orphaned-')));
  assert.strictEqual(t2.get('A'), null);
  const e = fresh();
  assert.strictEqual(e.store.set('A', 'one'), true);
  assert.ok(/^[0-9a-f]{64}$/.test(fs.readFileSync(e.KEY, 'utf8').trim()));
});

test('a key that cannot be saved makes set and setVerified fail', () => {
  const t = fresh();
  // round 15: a new key is placed with link() (exclusive), rename() only as the fallback: fail both
  const failing = (orig) => function (a, b) {
    if (String(b) === t.KEY) { const e = new Error('read-only'); e.code = 'EROFS'; throw e; }
    return orig.call(this, a, b);
  };
  const undoR = patch(fs, 'renameSync', failing); const undoL = patch(fs, 'linkSync', failing);
  // round 17: without hard links the key is made with an exclusive create: fail that too
  const undoO = patch(fs, 'openSync', (orig) => function (p, ...r) { if (String(p) === t.KEY) { const e = new Error('read-only'); e.code = 'EROFS'; throw e; } return orig.call(this, p, ...r); });
  const undo = () => { undoO(); undoL(); undoR(); };
  try {
    assert.throws(() => t.store.set('A', 'one'), /could not be saved/);
    const r = t.store.setVerified('A', 'one');
    assert.strictEqual(r.ok, false);
  } finally { undo(); }
  assert.ok(!fs.existsSync(t.FILE), 'no secret file written without a durable key');
  assert.ok(!fs.readdirSync(t.home).some((f) => f.endsWith('.tmp')), 'tmp cleaned');
});

test('a key whose read-back differs is refused', () => {
  const t = fresh();
  const tamper = (orig) => function (a, b) {
    const r = orig.call(this, a, b);
    if (String(b) === t.KEY) fs.writeFileSync(t.KEY, '00'.repeat(32));
    return r;
  };
  const undoR = patch(fs, 'renameSync', tamper); const undoL = patch(fs, 'linkSync', tamper);
  const undo = () => { undoL(); undoR(); };
  try { assert.throws(() => t.store.set('A', 'one'), /could not be saved/); } finally { undo(); }
});

test('an unreadable secrets.json stops a write instead of wiping the other secrets', () => {
  const t = fresh();
  t.store.set('A', 'one');
  const before = fs.readFileSync(t.FILE, 'utf8');
  const undo = patch(fs, 'readFileSync', (orig) => function (p, ...a) {
    if (String(p) === t.FILE) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
    return orig.call(this, p, ...a);
  });
  try { assert.throws(() => t.store.set('B', 'two'), /cannot be read/); } finally { undo(); }
  assert.strictEqual(fs.readFileSync(t.FILE, 'utf8'), before);
});

test('status reports the real protection and flags a key file next to the data as weak', () => {
  const t = fresh();
  const s = t.store.status();
  assert.strictEqual(s.keyProtection, 'file-0600');
  assert.strictEqual(s.weak, true);
  t.store._setDpapiForTest(null);
  fs.writeFileSync(path.join(t.home, 'master.key.dpapi'), 'x');
  const s2 = t.store.status();
  assert.strictEqual(s2.keyProtection, 'windows-dpapi');
  assert.strictEqual(s2.weak, false);
});

test('the data folder is created 0700 on POSIX', { skip: process.platform === 'win32' }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ss14p-'));
  const home = path.join(parent, 'data');
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  store.set('A', 'one');
  assert.strictEqual(fs.statSync(home).mode & 0o777, 0o700);
});

test('internal secret names are not the window\'s to write or delete', () => {
  const { store } = fresh();
  for (const n of ['akron:account-token', 'AKRON:account-token', ' akron:device-keys-v1', 'file-secrets:settings.json', 'mcp-oauth:https://h', 'env:hostServer:token', 'settings-sync:passphrase', 'provider-api:zai:x', '', '__proto__']) {
    assert.strictEqual(store.checkUserSecretName(n).ok, false, n);
  }
  assert.strictEqual(store.checkUserSecretName('MY_OWN_TOKEN').ok, true);
  const src = fs.readFileSync(path.join(__dirname, '../electron/ipc/ipc-features.js'), 'utf8');
  assert.match(src, /autobot:secretSet[\s\S]{0,200}checkUserSecretName/);
  assert.match(src, /autobot:secretDelete[\s\S]{0,200}checkUserSecretName/);
});
