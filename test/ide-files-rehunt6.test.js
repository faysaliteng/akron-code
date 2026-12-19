'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fw = require('../electron/ide/fs-watcher');

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-files6-'))); }
const rm = (d) => { try { fs.chmodSync(d, 0o755); } catch (_) {} fs.rmSync(d, { recursive: true, force: true }); };
const posix = process.platform !== 'win32';
const isRoot = posix && typeof process.getuid === 'function' && process.getuid() === 0;

test('remote /v1/env/fs refuses credential paths on every op', () => {
  const { envFsBlockedPath } = require('../electron/remote-server');
  const home = process.env.HOME || os.homedir();
  assert.ok(envFsBlockedPath({ op: 'readFile', path: path.join(home, '.ssh', 'id_rsa') }));
  assert.ok(envFsBlockedPath({ op: 'renameEntry', oldPath: path.join(home, '.ssh', 'id_rsa'), newPath: '/tmp/x' }));
  assert.ok(envFsBlockedPath({ op: 'renameEntry', oldPath: '/tmp/x', newPath: path.join(home, '.ssh', 'id_ed25519') }));
  assert.equal(envFsBlockedPath({ op: 'readFile', path: path.join(os.tmpdir(), 'plain.txt') }), null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'remote-server.js'), 'utf8');
  const i = src.indexOf("p === '/v1/env/fs'");
  assert.ok(src.slice(i, i + 600).includes('envFsBlockedPath(b)'), 'handler calls the guard before any op');
});

test('workbench never blanks a tab on tooLarge and sshFsOp checks conflicts and encoding', () => {
  const ide = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8');
  const i = ide.indexOf('Auto-reload clean tabs');
  const seg = ide.slice(i, i + 2500);
  assert.ok(seg.includes('r.tooLarge') && seg.includes('readOnly: true, tooLarge: true'));
  assert.ok(seg.indexOf('r.tooLarge') < seg.indexOf('content: r.content'));
  const j = ide.indexOf('const reloadOpenFile');
  assert.ok(ide.slice(j, j + 400).includes('r.tooLarge'));
  const env = fs.readFileSync(path.join(__dirname, '..', 'electron', 'environments.js'), 'utf8');
  assert.ok(env.includes("it can't be saved safely over SSH yet"));
  assert.ok(env.includes('conflict: true'));
});

test('read-only file is refused unless allowReadOnly (force only skips the conflict check)', { skip: !posix }, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'ro.txt');
    fs.writeFileSync(f, 'old'); fs.chmodSync(f, 0o444);
    const r = fw.writeFile(f, 'new');
    assert.equal(r.ok, false); assert.match(r.error, /read-only/);
    assert.equal(fs.readFileSync(f, 'utf8'), 'old');
    assert.equal(fw.writeFile(f, 'new', { force: true }).readOnlyFile, true);
    assert.ok(fw.writeFile(f, 'new', { allowReadOnly: true }).ok);
    assert.equal(fs.readFileSync(f, 'utf8'), 'new');
  } finally { rm(d); }
});

test('hard link is written in place, both names see the new content', { skip: !posix }, () => {
  const d = tmp();
  try {
    const a = path.join(d, 'a.txt'); const b = path.join(d, 'b.txt');
    fs.writeFileSync(a, 'old content that is longer'); fs.linkSync(a, b);
    const r = fw.writeFile(a, 'new');
    assert.ok(r.ok, r.error);
    assert.equal(fs.readFileSync(a, 'utf8'), 'new');
    assert.equal(fs.readFileSync(b, 'utf8'), 'new');
    assert.equal(fs.statSync(a).ino, fs.statSync(b).ino);
    assert.deepEqual(fs.readdirSync(d).sort(), ['a.txt', 'b.txt']);
  } finally { rm(d); }
});

test('folder that cannot take a new file falls back to an in-place save', { skip: !posix || isRoot }, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'f.txt');
    fs.writeFileSync(f, 'old content that is longer');
    fs.chmodSync(d, 0o555);
    const r = fw.writeFile(f, 'new');
    assert.ok(r.ok, r.error);
    assert.equal(fs.readFileSync(f, 'utf8'), 'new');
    assert.equal(r.size, 3);
  } finally { rm(d); }
});

test('file mode is kept after an atomic save', { skip: !posix }, () => {
  const d = tmp();
  try {
    const f = path.join(d, 'run.sh');
    fs.writeFileSync(f, '#!/bin/sh\n'); fs.chmodSync(f, 0o750);
    const ino = fs.statSync(f).ino;
    assert.ok(fw.writeFile(f, '#!/bin/sh\necho hi\n').ok);
    assert.equal(fs.statSync(f).mode & 0o7777, 0o750);
    assert.notEqual(fs.statSync(f).ino, ino, 'single-link files still use the atomic rename');
  } finally { rm(d); }
});
