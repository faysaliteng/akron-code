'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
process.env.AKRON_NATIVE_OFF = 'files'; // these tests replace fs.watch; the same promises of the Rust watcher are in native-files.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
// Force the plain fs.watch backend (a parcel stub without subscribe) so the stubs below are exercised.
try { const pk = require.resolve('@parcel/watcher'); require.cache[pk] = { id: pk, filename: pk, loaded: true, exports: {} }; } catch (_) {}
const fw = require('../electron/ide/fs-watcher');

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fs19-'))); }
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
const src = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const canSymlink = (() => { const d = tmp(); try { fs.symlinkSync(path.join(d, 'x'), path.join(d, 'l')); return true; } catch (_) { return false; } finally { rm(d); } })();

function stubWatch(fn) {
  const orig = fs.watch; const made = [];
  fs.watch = () => { const w = new EventEmitter(); w.closed = false; w.close = () => { w.closed = true; }; made.push(w); return w; };
  try { return fn(made); } finally { fs.watch = orig; fw.unwatchAll(); }
}

test('fs.watch error closes the watcher and drops the record without throwing', () => {
  const d = tmp();
  try {
    stubWatch((made) => {
      const r = fw.watchWorkspace(d, () => {}, 1);
      assert.equal(r.ok, true);
      assert.doesNotThrow(() => made[0].emit('error', Object.assign(new Error('x'), { code: 'ENOSPC' })));
      assert.equal(made[0].closed, true);
      // record gone: a fresh watch starts a new watcher
      const r2 = fw.watchWorkspace(d, () => {}, 1);
      assert.equal(r2.alreadyWatching, undefined);
    });
  } finally { rm(d); }
});

test('two owners keep their own callbacks; unwatch of one leaves the other', () => {
  const d = tmp();
  try {
    stubWatch((made) => {
      const a = []; const b = [];
      fw.watchWorkspace(d, (ev) => { a.push(ev); }, 'A');
      const r = fw.watchWorkspace(d, (ev) => { b.push(ev); }, 'B');
      assert.equal(r.alreadyWatching, true);
      fw.unwatchWorkspace(d, 'A');
      assert.equal(made[0].closed, false, 'B still watching');
      fw.unwatchWorkspace(d, 'B');
      assert.equal(made[0].closed, true, 'closed when none remain');
    });
  } finally { rm(d); }
});

test('both callbacks receive events; a callback returning false is dropped', async () => {
  const d = tmp();
  const orig = fs.watch; const made = [];
  let cb; fs.watch = (_d, _o, fn) => { cb = fn; const w = new EventEmitter(); w.close = () => {}; made.push(w); return w; };
  try {
    let a = 0; let b = 0;
    fw.watchWorkspace(d, () => { a++; return false; }, 'A');
    fw.watchWorkspace(d, () => { b++; }, 'B');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    cb('change', 'f.txt');
    await wait(300);
    cb('change', 'g.txt');
    await wait(300);
    assert.equal(a, 1, 'destroyed-window callback removed');
    assert.equal(b, 2);
  } finally { fs.watch = orig; fw.unwatchAll(); rm(d); }
});

test('createEntry refuses a dangling symlink and never writes through it', { skip: !canSymlink }, () => {
  const d = tmp(); const out = tmp();
  try {
    const target = path.join(out, 'escaped.txt');
    const link = path.join(d, 'l.txt');
    fs.symlinkSync(target, link);
    const r = fw.createEntry(link, 'file');
    assert.equal(r.ok, false);
    assert.equal(fs.existsSync(target), false);
    const dl = path.join(d, 'dl');
    fs.symlinkSync(path.join(out, 'newdir'), dl);
    assert.equal(fw.createEntry(dl, 'dir').ok, false);
    assert.equal(fs.existsSync(path.join(out, 'newdir')), false);
  } finally { rm(d); rm(out); }
});

test('createEntry still creates nested files and dirs', () => {
  const d = tmp();
  try {
    assert.equal(fw.createEntry(path.join(d, 'a', 'b.txt'), 'file').ok, true);
    assert.equal(fw.createEntry(path.join(d, 'c', 'e'), 'dir').ok, true);
    assert.equal(fw.createEntry(path.join(d, 'a', 'b.txt'), 'file').ok, false);
    assert.ok(fs.statSync(path.join(d, 'c', 'e')).isDirectory());
  } finally { rm(d); }
});

test('duplicateEntry never overwrites a file that appears after the existence check', () => {
  const d = tmp();
  try {
    const f = path.join(d, 'a.txt'); fs.writeFileSync(f, 'orig');
    const dst = path.join(d, 'a copy.txt');
    const origCp = fs.cpSync;
    fs.cpSync = (s, t, o) => { fs.writeFileSync(dst, 'racer'); return origCp(s, t, o); };
    let r;
    try { r = fw.duplicateEntry(f); } finally { fs.cpSync = origCp; }
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(dst, 'utf8'), 'racer');
  } finally { rm(d); }
});

test('ipc guards both rename paths and keys watchers per sender', () => {
  const s = src('electron', 'ide', 'ipc.js');
  // Hunt 41: both paths go through guardIdeWrite, which runs guardIdeFile on each and then asks for protected paths.
  assert.match(s, /guardIdeWrite\(e, \[payload && payload\.oldPath, payload && payload\.newPath\], 'Rename'\)/);
  assert.match(s, /const guardIdeWrite = async \(e, targetPaths, verb\) => \{\s*for \(const t of targetPaths\) \{\s*const blocked = guardIdeFile\(e, t\);/);
  assert.match(s, /watchWorkspace\(cwd,[\s\S]*?, owner\)/);
  assert.match(s, /unwatchWorkspace\(payload && payload\.cwd, /);
});
