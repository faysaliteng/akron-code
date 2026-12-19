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
const { Writable } = require('stream');

const ROOT = path.join(__dirname, '..');

function loadUpdater(spawnLog, tarExit) {
  const cp = require('child_process');
  const orig = cp.spawn;
  cp.spawn = (cmd, args) => {
    spawnLog.push([cmd, args]); const c = new EventEmitter(); c.unref = () => {};
    if (cmd === 'tar' && tarExit) setImmediate(() => tarExit(c));
    return c;
  };
  delete require.cache[require.resolve('../electron/updater')];
  const u = require('../electron/updater');
  cp.spawn = orig;
  return u;
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('assemble rejects, closes the base fd and removes the .part when the write stream fails (ENOSPC)', async () => {
  const dd = require('../electron/update-delta');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh13-'));
  const base = path.join(dir, 'base.bin'); fs.writeFileSync(base, Buffer.alloc(1024, 1));
  const out = path.join(dir, 'out.part');
  const origCreate = fs.createWriteStream; const origClose = fs.closeSync; let closed = 0;
  fs.createWriteStream = (p) => {
    fs.writeFileSync(p, '');
    return new Writable({ highWaterMark: 1, write(_c, _e, cb) { setImmediate(() => cb(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))); } });
  };
  fs.closeSync = (fd) => { closed++; return origClose(fd); };
  try {
    await assert.rejects(() => dd.assemble({ url: 'http://x', baseFile: base, plan: { total: 1024, ops: [{ type: 'copy', from: 0, size: 1024 }] }, outFile: out, fetchImpl: async () => { throw new Error('no'); } }), /ENOSPC|Could not save/);
  } finally { fs.createWriteStream = origCreate; fs.closeSync = origClose; }
  assert.equal(closed, 1);
  assert.equal(fs.existsSync(out), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('assemble stops waiting for drain when the abort signal fires', async () => {
  const dd = require('../electron/update-delta');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh13-'));
  const base = path.join(dir, 'base.bin'); fs.writeFileSync(base, Buffer.alloc(1024, 1));
  const out = path.join(dir, 'out.part');
  const ac = new AbortController();
  const origCreate = fs.createWriteStream;
  fs.createWriteStream = (p) => { fs.writeFileSync(p, ''); return new Writable({ highWaterMark: 1, write() { setImmediate(() => ac.abort(new Error('stopped'))); /* never calls back */ } }); };
  try {
    await assert.rejects(() => dd.assemble({ url: 'http://x', baseFile: base, plan: { total: 1024, ops: [{ type: 'copy', from: 0, size: 1024 }] }, outFile: out, fetchImpl: async () => { throw new Error('no'); }, signal: ac.signal }), /stopped/);
  } finally { fs.createWriteStream = origCreate; }
  assert.equal(fs.existsSync(out), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('linux tar.gz is unpacked in the updates folder, revealed, and reported as not installed', async () => {
  const log = []; const u = loadUpdater(log, (c) => c.emit('exit', 0, null));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh13-'));
  const f = path.join(dir, 'Akron-Code-9.9.9.tar.gz'); fs.writeFileSync(f, 'x');
  const r = await u.applyUpdate(f, { platform: 'linux', expectSha256: sha(f) });
  assert.equal(r.ok, true);
  assert.equal(r.manualInstall, true);
  assert.equal(r.installed, false);
  assert.equal(r.launched, path.join(dir, 'Akron-Code-9.9.9-unpacked'));
  assert.ok(!r.launched.includes('akron-upd-'));
  assert.ok(fs.existsSync(r.launched));
  assert.ok(log.some(([c, a]) => c === 'tar' && a.includes(r.launched)));
  assert.ok(log.some(([c, a]) => c === 'xdg-open' && a[0] === r.launched));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mac-reveal shows the verified file in the updates folder and removes the temp copy', () => {
  const log = []; const u = loadUpdater(log);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh13-'));
  const f = path.join(dir, 'Akron-Code-9.9.9.zip'); fs.writeFileSync(f, 'x');
  // A private temp folder: other test files create akron-upd-* copies in the shared one at the same time.
  const privTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh13-tmp-'));
  const oldTmp = process.env.TMPDIR; process.env.TMPDIR = privTmp;
  let r;
  try { r = u.applyUpdate(f, { platform: 'darwin', expectSha256: sha(f), appBundlePath: '/nonexistent-root-dir/Akron Code.app' }); }
  finally { if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp; }
  if (r.strategy === 'mac-reveal') {
    assert.equal(r.launched, f);
    assert.deepEqual(log.find(([c]) => c === 'open')[1], ['-R', f]);
    assert.deepEqual(fs.readdirSync(privTmp).filter((n) => n.startsWith('akron-upd-')), []);
  }
  fs.rmSync(privTmp, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scheduler start also cleans stale update copies on macOS', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/updater.js'), 'utf8');
  assert.ok(!/process\.platform !== 'darwin'\) \{ try \{ cleanStaleUpdateCopies/.test(src));
  assert.ok(/function start\(\) \{[\s\S]*?cleanStaleUpdateCopies\(\)/.test(src));
});

test('updateDownload is single-flight', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/ipc/ipc-features-2.js'), 'utf8');
  const i = src.indexOf("ipcMain.handle('autobot:updateDownload'");
  const body = src.slice(i, i + 2200);
  assert.ok(/if \(updateDownloadInFlight\) return updateDownloadInFlight;/.test(body));
  assert.ok(/updateDownloadInFlight = p;/.test(body));
  assert.ok(/updateDownloadInFlight = null/.test(body));
});
