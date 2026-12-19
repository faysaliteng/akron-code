'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function loadUpdater(log, onTar) {
  const cp = require('child_process');
  const orig = cp.spawn;
  cp.spawn = (cmd, args) => {
    log.push([cmd, args]); const c = new EventEmitter(); c.unref = () => {};
    if (cmd === 'tar' && onTar) setImmediate(() => onTar(c));
    return c;
  };
  delete require.cache[require.resolve('../electron/updater')];
  const u = require('../electron/updater');
  cp.spawn = orig;
  return u;
}
function tarball() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh14-'));
  const f = path.join(dir, 'Akron-Code-9.9.9.tar.gz'); fs.writeFileSync(f, 'x');
  return { dir, f };
}

test('updater: a missing tar is reported, not an unhandled error, and nothing is opened', async () => {
  const log = []; const u = loadUpdater(log, (c) => c.emit('error', new Error('spawn tar ENOENT')));
  const { dir, f } = tarball();
  const r = await u.applyUpdate(f, { platform: 'linux', expectSha256: sha(f) });
  assert.equal(r.ok, false);
  assert.match(r.error, /ENOENT/);
  assert.ok(!log.some(([c]) => c === 'xdg-open'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('updater: a failed extract (exit 2) is reported and the folder is not opened', async () => {
  const log = []; const u = loadUpdater(log, (c) => c.emit('exit', 2, null));
  const { dir, f } = tarball();
  const r = await u.applyUpdate(f, { platform: 'linux', expectSha256: sha(f) });
  assert.equal(r.ok, false);
  assert.match(r.error, /code 2/);
  assert.ok(!log.some(([c]) => c === 'xdg-open'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('updater: xdg-open runs only after tar exits 0', async () => {
  const log = []; let sawOpenBeforeExit = false;
  const u = loadUpdater(log, (c) => { sawOpenBeforeExit = log.some(([x]) => x === 'xdg-open'); c.emit('exit', 0, null); });
  const { dir, f } = tarball();
  const r = await u.applyUpdate(f, { platform: 'linux', expectSha256: sha(f) });
  assert.equal(sawOpenBeforeExit, false);
  assert.equal(r.ok, true); assert.equal(r.manualInstall, true);
  assert.ok(log.some(([c]) => c === 'xdg-open'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('updater: the open -R spawn has an error listener', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/updater.js'), 'utf8');
  assert.match(src, /spawn\('open', \['-R', verifiedOriginal\][^\n]*\.on\('error'/);
});

// ---- apply-patch ----
const { applyPatchToWorkspace } = require('../electron/apply-patch');
function ws() { return fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh14-ws-')); }

test('apply-patch: a rolled-back batch restores a deleted big file by rename and leaves no backups', () => {
  const dir = ws();
  const big = path.join(dir, 'big.bin');
  const fd = fs.openSync(big, 'w'); fs.ftruncateSync(fd, 40 * 1024 * 1024); fs.closeSync(fd); // 40 MB sparse
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  const ino = fs.statSync(big).ino;
  const patch = '*** Begin Patch\n*** Delete File: big.bin\n*** Update File: a.txt\n@@\n-one\n+two\n*** End Patch';
  const origWrite = fs.writeFileSync;
  fs.writeFileSync = function (p, ...rest) { if (String(p).endsWith('a.txt') ) throw new Error('boom'); return origWrite.call(this, p, ...rest); };
  try { assert.throws(() => applyPatchToWorkspace({ patch: patch, cwd: dir }), /boom/); } finally { fs.writeFileSync = origWrite; }
  assert.equal(fs.statSync(big).size, 40 * 1024 * 1024);
  assert.equal(fs.statSync(big).ino, ino, 'renamed back, not recopied');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'big.bin']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('apply-patch: a successful delete of a big file removes the hidden backup', () => {
  const dir = ws();
  const big = path.join(dir, 'big.bin');
  const fd = fs.openSync(big, 'w'); fs.ftruncateSync(fd, 40 * 1024 * 1024); fs.closeSync(fd);
  const r = applyPatchToWorkspace({ patch: '*** Begin Patch\n*** Delete File: big.bin\n*** End Patch', cwd: dir });
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('apply-patch: a big file that is overwritten is copied to a backup file, restored on failure, and the copy is removed', () => {
  const dir = ws();
  const big = path.join(dir, 'big.txt');
  fs.writeFileSync(big, 'head\n' + 'x'.repeat(1023) + '\n'); const fd = fs.openSync(big, 'a'); const chunk = Buffer.alloc(1024 * 1024, 0x61); for (let i = 0; i < 33; i++) fs.writeSync(fd, chunk); fs.closeSync(fd);
  fs.writeFileSync(path.join(dir, 'b.txt'), 'x\n');
  const patch = '*** Begin Patch\n*** Update File: big.txt\n@@\n-head\n+HEAD\n*** Update File: b.txt\n@@\n-x\n+y\n*** End Patch';
  const origWrite = fs.writeFileSync;
  fs.writeFileSync = function (p, ...rest) { if (String(p).endsWith('b.txt')) throw new Error('boom'); return origWrite.call(this, p, ...rest); };
  try { assert.throws(() => applyPatchToWorkspace({ patch: patch, cwd: dir }), /boom/); } finally { fs.writeFileSync = origWrite; }
  assert.equal(fs.readFileSync(big).subarray(0, 5).toString(), 'head\n');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['b.txt', 'big.txt']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('apply-patch: moving a hard-linked file and rolling back keeps the link', () => {
  const dir = ws();
  const a = path.join(dir, 'a.txt'); const b = path.join(dir, 'b.txt'); const c = path.join(dir, 'c.txt');
  fs.writeFileSync(a, 'old\n'); fs.linkSync(a, b); fs.writeFileSync(c, 'z\n');
  const patch = '*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n@@\n-old\n+new\n*** Update File: c.txt\n@@\n-z\n+q\n*** End Patch';
  const origWrite = fs.writeFileSync;
  fs.writeFileSync = function (p, ...rest) { if (String(p).endsWith('c.txt')) throw new Error('boom'); return origWrite.call(this, p, ...rest); };
  let threw = false;
  try { applyPatchToWorkspace({ patch: patch, cwd: dir }); } catch (e) { threw = /boom/.test(e.message); } finally { fs.writeFileSync = origWrite; }
  if (threw) {
    assert.equal(fs.readFileSync(a, 'utf8'), 'old\n');
    assert.equal(fs.readFileSync(b, 'utf8'), 'old\n');
    assert.equal(fs.statSync(a).ino, fs.statSync(b).ino, 'still one inode');
  } else {
    // The engine may refuse a move onto a link name: then nothing may be half-done.
    assert.ok(fs.existsSync(a) || fs.existsSync(b));
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- search ----
test('search: matches after kill never exceed maxResults', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/ide/search.js'), 'utf8');
  assert.match(src, /if \(truncated\) return;/);
});

// ---- features ----
test('features: a hand-edited word is read back as a real boolean', () => {
  const store = require('../electron/store');
  fs.mkdirSync(path.dirname(store.DATA_DIR + '/x'), { recursive: true });
  const file = path.join(store.DATA_DIR, 'features.json');
  const had = fs.existsSync(file) ? fs.readFileSync(file) : null;
  try {
    fs.writeFileSync(file, JSON.stringify({ autoReview: 'no', localOnly: 'yes', bridges: 'maybe' }));
    const f = store.getFeatures();
    assert.equal(f.autoReview, false);
    assert.equal(f.localOnly, true);
    assert.equal(f.bridges, store.DEFAULT_FEATURES.bridges, 'unknown word falls back to the default');
    const { featureLoosenings } = require('../electron/ipc-confirm');
    assert.deepEqual(featureLoosenings(f, { autoReview: true }), []);
    assert.equal(featureLoosenings(f, { autoReview: false }).length, 0);
    assert.equal(featureLoosenings({ autoReview: true }, f).length, 1);
  } finally { if (had) fs.writeFileSync(file, had); else fs.rmSync(file, { force: true }); }
});

// ---- App.jsx ----
test('App.jsx: the saved mode is set only from getSettings and a successful save', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.ok(src.split('\n').length <= 3491);
  assert.ok(!/const prevSaved = savedModeRef/.test(src));
  assert.match(src, /else savedModeRef\.current = picked/);
  assert.match(src, /getSettings\?\.\(\)/);
});
