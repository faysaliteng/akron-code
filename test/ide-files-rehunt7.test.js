'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fw = require('../electron/ide/fs-watcher');

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-files7-'))); }
const rm = (d) => { try { fs.chmodSync(d, 0o755); } catch (_) {} fs.rmSync(d, { recursive: true, force: true }); };
const posix = process.platform !== 'win32';
const isRoot = posix && typeof process.getuid === 'function' && process.getuid() === 0;
const src = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('force skips only the conflict check; a 0444 file needs allowReadOnly', { skip: !posix || isRoot }, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'ro.txt');
    fs.writeFileSync(f, 'old');
    fs.chmodSync(f, 0o444);
    const st = fs.statSync(f);
    const r1 = fw.writeFile(f, 'new', { force: true });
    assert.equal(r1.ok, false);
    assert.equal(r1.readOnlyFile, true);
    const r2 = fw.writeFile(f, 'new', { expectedMtimeMs: st.mtimeMs - 5000, expectedSize: 99, force: true });
    assert.equal(r2.readOnlyFile, true, 'a confirmed conflict does not overwrite a read-only file');
    assert.equal(fs.readFileSync(f, 'utf8'), 'old');
    const r3 = fw.writeFile(f, 'new', { force: true, allowReadOnly: true });
    assert.equal(r3.ok, true, r3.error);
    assert.equal(fs.readFileSync(f, 'utf8'), 'new');
    assert.equal(fs.statSync(f).mode & 0o777, 0o444, 'mode kept');
  } finally { rm(d); }
});

function withStub(patch, fn) {
  const saved = {};
  for (const k of Object.keys(patch)) { saved[k] = fs[k]; fs[k] = patch[k](saved[k]); }
  try { return fn(); } finally { for (const k of Object.keys(saved)) fs[k] = saved[k]; }
}

test('ENOSPC while creating or filling the temp file keeps the original and never falls back in place', () => {
  const d = tmp();
  try {
    const f = path.join(d, 'a.txt');
    fs.writeFileSync(f, 'original');
    let inPlaceOpens = 0;
    const err = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    // temp create fails
    let r = withStub({ openSync: (orig) => (p, flags, ...rest) => {
      if (String(p).includes('.akron-tmp-')) throw err;
      if (p === f && flags === 'r+') inPlaceOpens++;
      return orig(p, flags, ...rest);
    } }, () => fw.writeFile(f, 'a much longer new text', {}));
    assert.equal(r.ok, false);
    assert.match(r.error, /no space/);
    assert.equal(inPlaceOpens, 0);
    assert.equal(fs.readFileSync(f, 'utf8'), 'original');
    // temp write fails midway
    r = withStub({ writeSync: (orig) => (fd, ...a) => { if (fs.fstatSync(fd).size === 0 || true) throw err; } }, () => fw.writeFile(f, 'new', {}));
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(f, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(d), ['a.txt'], 'temp removed');
  } finally { rm(d); }
});

test('in-place fallback restores the old bytes when the write fails', () => {
  const d = tmp();
  try {
    const f = path.join(d, 'h.txt');
    fs.writeFileSync(f, 'old content here');
    fs.linkSync(f, path.join(d, 'h2.txt')); // nlink > 1 -> in place
    const err = Object.assign(new Error('I/O error'), { code: 'EIO' });
    let calls = 0;
    const r = withStub({ writeSync: (orig) => (fd, buf, off, len, pos) => {
      calls++;
      if (calls === 1) { orig(fd, buf, off, Math.min(3, len), pos); throw err; } // partial write, then fail
      return orig(fd, buf, off, len, pos);
    } }, () => fw.writeFile(f, 'brand new text that is longer than the old one', {}));
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(f, 'utf8'), 'old content here');
    assert.equal(fs.readFileSync(path.join(d, 'h2.txt'), 'utf8'), 'old content here');
    // and a normal in-place save (grow, then shrink) works
    let w = fw.writeFile(f, 'brand new text that is longer than the old one', {});
    assert.equal(w.ok, true, w.error);
    assert.equal(fs.readFileSync(path.join(d, 'h2.txt'), 'utf8'), 'brand new text that is longer than the old one');
    w = fw.writeFile(f, 'short', {});
    assert.equal(w.ok, true);
    assert.equal(fs.readFileSync(f, 'utf8'), 'short');
    assert.equal(w.size, 5);
  } finally { rm(d); }
});

test('source: fs-watcher splits force/allowReadOnly, never falls back on ENOSPC, Windows read-only is friendly', () => {
  const s = src('electron', 'ide', 'fs-watcher.js');
  assert.ok(/!opts\.allowReadOnly && process\.platform !== 'win32'/.test(s));
  assert.ok(!/st && !opts\.force && process\.platform/.test(s));
  assert.ok(!/'ENOSPC', 'EDQUOT'\]\.includes/.test(s));
  assert.ok(s.includes("process.platform === 'win32' && !(opts && opts.allowReadOnly)") && s.includes('readOnlyFile: true, error: READONLY_MSG'));
  assert.ok(s.includes('ftruncateSync(fd, buf.length)') && s.includes('oldBuf'));
});

test('editor asks "is read-only. Save anyway?" and only then sends allowReadOnly', () => {
  const ide = src('src', 'ide', 'IdeWorkbench.jsx');
  const i = ide.indexOf('r && r.readOnlyFile');
  assert.ok(i > 0);
  const seg = ide.slice(i, i + 700);
  assert.ok(seg.includes('is read-only. Save anyway?') && seg.includes('allowReadOnly: true'));
  assert.ok(seg.includes('saveOpts.auto'), 'autosave never overwrites a read-only file');
  assert.ok(!/force: true[^\n]*allowReadOnly/.test(ide.slice(0, i)), 'conflict confirm does not carry allowReadOnly');
});

test('SSH save writes a temp file and renames (posix-rename when offered), keeps mode, compares a hash', () => {
  const s = src('electron', 'environments.js');
  const a = s.indexOf('async function sftpWriteFile');
  const seg = s.slice(a, a + 3500);
  assert.ok(seg.includes('.akron-tmp-') && seg.includes("'chmod', tmp"));
  assert.ok(seg.includes('posix-rename@openssh.com') && seg.includes("'ext_openssh_rename'"));
  assert.ok(seg.includes("'unlink', target") && seg.includes("'unlink', tmp"), 'fallback removes target; failure removes temp');
  assert.ok(seg.includes('allowReadOnly') && seg.includes('readOnlyFile: true'));
  const b = s.indexOf('async function sshFsOp');
  const op = s.slice(b, b + 3000);
  assert.ok(op.includes('expectedHash') && op.includes("createHash('sha1')"));
  assert.ok(s.includes("hash: crypto.createHash('sha1').update(data).digest('hex') };"), 'read returns the hash the tab keeps');
});
