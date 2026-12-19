'use strict';
// hunt 41: the private installer copy (akron-upd-*, a whole installer) must not be left in the temp folder when
// the copy fails part-way, the hash step throws, or applyUpdate fails afterwards.
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt41-copy-')));
const tmpRoot = path.join(work, 'tmp'); fs.mkdirSync(tmpRoot);
process.env.TMPDIR = tmpRoot; // os.tmpdir() reads it on every call
process.on('exit', () => { try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {} });
const updater = require('../electron/updater');

const left = () => fs.readdirSync(tmpRoot).filter((n) => n.startsWith('akron-upd-'));
function staged(name) {
  const dir = fs.mkdtempSync(path.join(work, 'staged-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, 'installer-bytes-' + name);
  return { p, sha: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') };
}

test('stageVerifiedCopy removes its folder when the copy fails part-way', () => {
  const { p, sha } = staged('Akron.exe');
  const orig = fs.copyFileSync;
  fs.copyFileSync = (src, dst) => { fs.writeFileSync(dst, 'partial'); const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; };
  let r;
  try { r = updater.stageVerifiedCopy(p, sha); } finally { fs.copyFileSync = orig; }
  assert.equal(r.ok, false);
  assert.match(r.error, /ENOSPC/);
  assert.deepEqual(left(), [], 'no half copy left behind');
});

test('stageVerifiedCopy still removes the folder on a hash mismatch, and keeps it on success', () => {
  const { p, sha } = staged('Akron.exe');
  assert.equal(updater.stageVerifiedCopy(p, 'a'.repeat(64)).ok, false);
  assert.deepEqual(left(), []);
  const ok = updater.stageVerifiedCopy(p, sha);
  assert.equal(ok.ok, true);
  assert.equal(left().length, 1);
  fs.rmSync(ok.dir, { recursive: true, force: true });
});

test('applyUpdate removes the copy when it throws later (Linux tar.gz unpack folder cannot be made)', () => {
  const { p, sha } = staged('Akron-1.0.0.tar.gz');
  fs.writeFileSync(path.join(path.dirname(p), 'Akron-1.0.0-unpacked'), 'a file where the folder should go'); // mkdirSync throws
  const r = updater.applyUpdate(p, { platform: 'linux', expectSha256: sha });
  assert.equal(r.ok, false);
  assert.deepEqual(left(), [], 'copy removed after the throw');
});

test('applyUpdate removes the copy when the Windows installer does not start', async () => {
  const { p, sha } = staged('Akron-Setup.exe');
  const spawn = () => { const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit('error', new Error('EACCES'))); return c; };
  const r = await updater.applyUpdate(p, { platform: 'win32', expectSha256: sha, spawn, startCheckMs: 50 });
  assert.equal(r.ok, false);
  assert.deepEqual(left(), []);
});

test('applyUpdate keeps the copy while the Windows installer runs from it', async () => {
  const { p, sha } = staged('Akron-Setup.exe');
  const spawn = () => { const c = new EventEmitter(); c.unref = () => {}; return c; };
  const r = await updater.applyUpdate(p, { platform: 'win32', expectSha256: sha, spawn, startCheckMs: 10 });
  assert.equal(r.ok, true);
  assert.equal(left().length, 1, 'the running installer owns the copy');
  for (const n of left()) fs.rmSync(path.join(tmpRoot, n), { recursive: true, force: true });
});
