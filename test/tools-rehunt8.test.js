'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 8: fuzzy re-indent as a delta, LF counting with blank lines, CRLF/BOM notes on Write,
// case/symlink-insensitive read records.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { executors, applyEdit } = require('../electron/tools');
const editGuard = require('../electron/ide/edit-guard');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tools-rehunt8-')));

test('fuzzy edit: first line unindented, later lines absolute -> no doubled indentation', () => {
  const raw = 'class A:\n    def f(self):\n        return 1\n';
  const r = applyEdit(raw, 'def f(self):\n        return 1 ', 'def f(self):\n        return 2', false);
  assert.equal(r.fuzzy, true);
  assert.equal(r.raw, 'class A:\n    def f(self):\n        return 2\n');
});

test('fuzzy edit: model dedented relative to the file gets the delta added', () => {
  const raw = 'class A:\n    def f(self):\n        if x:\n            return 1\n        return 0\n';
  const r = applyEdit(raw, 'def f(self):\n    if x:\n        return 1  \n    return 0', 'def f(self):\n    if y:\n        return 2\n    return 0', false);
  assert.equal(r.raw, 'class A:\n    def f(self):\n        if y:\n            return 2\n        return 0\n');
});

test('fuzzy edit: later lines indented deeper than the file lose the delta, a dedent line is kept', () => {
  const raw = 'if a:\n    b = 1\nc = 2\n';
  const r = applyEdit(raw, '        if a:\n            b = 1 \n        c = 2', '        if a:\n            b = 5\n        c = 2', false);
  assert.equal(r.raw, 'if a:\n    b = 5\nc = 2\n');
});

test('fuzzy edit: single-line edit is never re-indented beyond its first line', () => {
  const raw = 'class A:\n    x = 1\n    y = 2\n';
  const r = applyEdit(raw, 'x  =  1', 'x = 9', false);
  assert.equal(r.raw, 'class A:\n    x = 9\n    y = 2\n');
});

test('mostly-LF file with blank lines stays LF in edit and write', async () => {
  const raw = 'a\n\nb\n\nc\n\nd\r\n';
  const r = applyEdit(raw, 'b', 'B', false);
  assert.equal(r.raw, 'a\n\nB\n\nc\n\nd\r\n');
  const dir = tmp();
  const f = path.join(dir, 'x.txt');
  fs.writeFileSync(f, 'a\n\nb\n\nc\n\nd\r\n');
  const m = new Map();
  await executors.read_file({ path: f, cwd: dir, _readMtimes: m });
  const out = await executors.write_file({ path: f, content: 'x\n\ny\n', cwd: dir, _readMtimes: m });
  assert.equal(fs.readFileSync(f, 'utf8'), 'x\n\ny\n');
  assert.doesNotMatch(String(out), /kept the file/);
});

test('write_file tells the model when CRLF and BOM were re-applied', async () => {
  const dir = tmp();
  const f = path.join(dir, 'w.txt');
  fs.writeFileSync(f, '\uFEFFa\r\nb\r\n');
  const m = new Map();
  await executors.read_file({ path: f, cwd: dir, _readMtimes: m });
  const out = String(await executors.write_file({ path: f, content: 'x\ny\n', cwd: dir, _readMtimes: m }));
  assert.equal(fs.readFileSync(f, 'utf8'), '\uFEFFx\r\ny\r\n');
  assert.match(out, /kept the file's Windows line endings and byte-order mark/);
});

test('readKey: symlink and real path share a key; case is never folded', () => {
  const dir = tmp();
  const f = path.join(dir, 'Foo.js');
  fs.writeFileSync(f, 'x');
  const l = path.join(dir, 'link.js');
  fs.symlinkSync(f, l);
  assert.equal(editGuard.readKey(l), editGuard.readKey(f));
  assert.equal(editGuard.readKey(path.join(dir, 'Missing.js')), path.join(dir, 'Missing.js'));
  assert.notEqual(editGuard.readKey(path.join(dir, 'Missing.js')), editGuard.readKey(path.join(dir, 'missing.js')));
});

test('a symlinked path counts as read for write_file', async () => {
  const dir = tmp();
  const f = path.join(dir, 'real.txt');
  fs.writeFileSync(f, 'one\n');
  const l = path.join(dir, 'ln.txt');
  fs.symlinkSync(f, l);
  const m = new Map();
  await executors.read_file({ path: l, cwd: dir, _readMtimes: m });
  const out = String(await executors.write_file({ path: f, content: 'two\n', cwd: dir, _readMtimes: m }));
  assert.match(out, /^Wrote/);
});

test('case-different path is allowed after Read on a case-insensitive platform', { skip: process.platform !== 'darwin' && process.platform !== 'win32' }, async () => {
  const dir = tmp();
  const f = path.join(dir, 'Foo.js');
  fs.writeFileSync(f, 'one\n');
  const m = new Map();
  await executors.read_file({ path: f, cwd: dir, _readMtimes: m });
  const out = String(await executors.write_file({ path: path.join(dir, 'foo.js'), content: 'two\n', cwd: dir, _readMtimes: m }));
  assert.match(out, /^Wrote/);
});
