'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fw = require('../electron/ide/fs-watcher');

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-files5-'))); }
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });

test('stale mtime is a conflict, matching mtime saves, force overwrites', () => {
  const d = tmp();
  try {
    const f = path.join(d, 'a.txt');
    fs.writeFileSync(f, 'one');
    const r = fw.readFile(f);
    assert.ok(r.ok && r.hash && r.mtimeMs && r.size === 3);
    fs.writeFileSync(f, 'agent edit!');
    const future = new Date(Date.now() + 5000); fs.utimesSync(f, future, future);
    const w = fw.writeFile(f, 'mine', { expectedMtimeMs: r.mtimeMs, expectedSize: r.size, expectedHash: r.hash });
    assert.equal(w.ok, false); assert.equal(w.conflict, true);
    assert.equal(fs.readFileSync(f, 'utf8'), 'agent edit!');
    const forced = fw.writeFile(f, 'mine', { expectedMtimeMs: r.mtimeMs, force: true });
    assert.ok(forced.ok); assert.equal(fs.readFileSync(f, 'utf8'), 'mine');
    const again = fw.writeFile(f, 'next', { expectedMtimeMs: forced.mtimeMs, expectedSize: forced.size, expectedHash: forced.hash });
    assert.ok(again.ok);
    // touched only (same bytes, new mtime): not a conflict thanks to the hash
    const r2 = fw.readFile(f);
    const later = new Date(Date.now() + 9000); fs.utimesSync(f, later, later);
    assert.ok(fw.writeFile(f, 'x', { expectedMtimeMs: r2.mtimeMs, expectedSize: r2.size, expectedHash: r2.hash }).ok);
    // no expectations: unconditional (old callers)
    assert.ok(fw.writeFile(f, 'y').ok);
  } finally { rm(d); }
});

test('watch ignore: node_modules/.git anywhere, build dirs only at the root', () => {
  assert.equal(fw.isIgnoredWatchPath('node_modules/x.js'), true);
  assert.equal(fw.isIgnoredWatchPath('pkg/node_modules/x.js'), true);
  assert.equal(fw.isIgnoredWatchPath('a/.git/HEAD'), true);
  assert.equal(fw.isIgnoredWatchPath('build/out.js'), true);
  assert.equal(fw.isIgnoredWatchPath('dist'), true);
  assert.equal(fw.isIgnoredWatchPath('src/build/foo.js'), false);
  assert.equal(fw.isIgnoredWatchPath('src/dist/foo.js'), false);
  assert.equal(fw.isIgnoredWatchPath('src/a.js.akron-tmp-1-ab'), true);
  assert.equal(fw.isIgnoredWatchPath('src/a.js'), false);
});

test('Latin-1 file round trips byte for byte; unrepresentable characters are refused', () => {
  const d = tmp();
  try {
    const f = path.join(d, 'l.txt');
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xE9, 0x20, 0x80, 0x0A]); // café €\n in windows-1252
    fs.writeFileSync(f, bytes);
    const r = fw.readFile(f);
    assert.equal(r.encoding, 'latin1');
    assert.ok(!r.content.includes('�'));
    assert.equal(r.content, 'café €\n');
    assert.ok(fw.writeFile(f, r.content + 'x', { encoding: r.encoding }).ok);
    assert.deepEqual(fs.readFileSync(f), Buffer.concat([bytes, Buffer.from('x')]));
    const bad = fw.writeFile(f, 'snow ☃', { encoding: 'latin1' });
    assert.equal(bad.ok, false); assert.match(bad.error, /Latin-1/);
    assert.deepEqual(fs.readFileSync(f), Buffer.concat([bytes, Buffer.from('x')]));
  } finally { rm(d); }
});

test('UTF-8 stays utf8 (BOM kept), UTF-16 BOM files round trip, NUL past 4 KB is binary', () => {
  const d = tmp();
  try {
    const u8 = path.join(d, 'u8.txt');
    fs.writeFileSync(u8, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('héllo €')]));
    const r8 = fw.readFile(u8);
    assert.equal(r8.encoding, 'utf8');
    fw.writeFile(u8, r8.content, { encoding: 'utf8' });
    assert.deepEqual(fs.readFileSync(u8), Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('héllo €')]));

    for (const [enc, bom] of [['utf16le', [0xFF, 0xFE]], ['utf16be', [0xFE, 0xFF]]]) {
      const f = path.join(d, enc + '.txt');
      const le = Buffer.from('hi €\n', 'utf16le');
      const body = enc === 'utf16be' ? Buffer.from(le).swap16() : le;
      const orig = Buffer.concat([Buffer.from(bom), body]);
      fs.writeFileSync(f, orig);
      const r = fw.readFile(f);
      assert.equal(r.binary, false); assert.equal(r.encoding, enc); assert.equal(r.content, 'hi €\n');
      assert.ok(fw.writeFile(f, r.content, { encoding: r.encoding }).ok);
      assert.deepEqual(fs.readFileSync(f), orig);
    }
    const bin = path.join(d, 'late.bin');
    fs.writeFileSync(bin, Buffer.concat([Buffer.alloc(10000, 0x41), Buffer.from([0]), Buffer.alloc(10, 0x41)]));
    assert.equal(fw.readFile(bin).binary, true);
  } finally { rm(d); }
});

test('a write error mid-way leaves the original intact and no temp file', () => {
  const d = tmp();
  const f = path.join(d, 'keep.txt');
  fs.writeFileSync(f, 'ORIGINAL');
  const real = fs.writeSync;
  fs.writeSync = () => { throw new Error('ENOSPC: no space left on device'); };
  let r;
  try { r = fw.writeFile(f, 'new content that fails'); } finally { fs.writeSync = real; }
  try {
    assert.equal(r.ok, false); assert.match(r.error, /ENOSPC/);
    assert.equal(fs.readFileSync(f, 'utf8'), 'ORIGINAL');
    assert.deepEqual(fs.readdirSync(d), ['keep.txt']);
  } finally { rm(d); }
});

test('save writes through a symlink and keeps the file mode', { skip: process.platform === 'win32' }, () => {
  const d = tmp();
  try {
    const real = path.join(d, 'real.sh'); const link = path.join(d, 'link.sh');
    fs.writeFileSync(real, '#!/bin/sh\n'); fs.chmodSync(real, 0o755);
    fs.symlinkSync(real, link);
    const w = fw.writeFile(link, '#!/bin/sh\necho hi\n');
    assert.ok(w.ok);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.equal(fs.readFileSync(real, 'utf8'), '#!/bin/sh\necho hi\n');
    assert.equal(fs.statSync(real).mode & 0o777, 0o755);
    assert.deepEqual(fs.readdirSync(d).sort(), ['link.sh', 'real.sh']);
    // a new file is created normally
    assert.ok(fw.writeFile(path.join(d, 'sub', 'n.txt'), 'n').ok);
  } finally { rm(d); }
});

test('case-only rename works on a case-insensitive disk and still refuses a real clash', (t) => {
  const d = tmp();
  try {
    fs.writeFileSync(path.join(d, 'foo.js'), 'x');
    const insensitive = fs.existsSync(path.join(d, 'FOO.JS'));
    if (insensitive) {
      const r = fw.renameEntry(path.join(d, 'foo.js'), path.join(d, 'Foo.js'));
      assert.ok(r.ok, r.error);
      assert.ok(fs.readdirSync(d).includes('Foo.js'));
      assert.deepEqual(fs.readdirSync(d), ['Foo.js']);
    } else {
      t.diagnostic('case-sensitive disk: case-only clash check only');
    }
    fs.writeFileSync(path.join(d, 'other.js'), 'y');
    const clash = fw.renameEntry(path.join(d, 'other.js'), path.join(d, insensitive ? 'Foo.js' : 'foo.js'));
    assert.equal(clash.ok, false);
  } finally { rm(d); }
});
