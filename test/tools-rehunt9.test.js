'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applyEdit } = require('../electron/tools');
const editGuard = require('../electron/ide/edit-guard');
const { applyPatchToWorkspace } = require('../electron/apply-patch');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tools-rehunt9-')));

test('fuzzy edit never matches inside an identifier', () => {
  const raw = 'const max = 1;\n  y = 2;\n';
  const r = applyEdit(raw, 'x = 1;\ny = 2;', 'x = 3;\ny = 4;', false);
  assert.equal(r.error, 'notfound');
});

test('fuzzy edit still matches on token boundaries', () => {
  const raw = 'a\n    x = 1;\n    y = 2;\nb\n';
  const r = applyEdit(raw, 'x = 1;\ny = 2;', 'x = 3;\ny = 4;', false);
  assert.ok(!r.error, JSON.stringify(r));
  assert.match(r.raw, /x = 3;/);
});

test('fuzzy edit: trailing boundary is checked, non-word edges are exempt', () => {
  assert.equal(applyEdit('foo(1);\n  bar(2);x\n', 'foo(1);\nbar(2)', 'Z', false).error, undefined);
  assert.equal(applyEdit('foo(1);\n  bar(22)\n', 'foo(1);\nbar(2', 'Z', false).error, 'notfound');
});

test('readKey: no lowercasing; symlink shares key; missing file uses parent realpath', () => {
  const dir = tmp();
  const f = path.join(dir, 'Foo.js');
  fs.writeFileSync(f, 'x');
  const l = path.join(dir, 'ln.js');
  fs.symlinkSync(f, l);
  assert.equal(editGuard.readKey(l), editGuard.readKey(f));
  const link = path.join(dir, 'dirlink');
  fs.symlinkSync(dir, link);
  assert.equal(editGuard.readKey(path.join(link, 'Gone.js')), path.join(dir, 'Gone.js'));
  assert.notEqual(editGuard.readKey(path.join(dir, 'Gone.js')), editGuard.readKey(path.join(dir, 'gone.js')));
});

test('readKey: Read Foo.js then foo.js shares a key only when the volume is case-insensitive', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'Foo.js'), 'x');
  const insensitive = fs.existsSync(path.join(dir, 'foo.js'));
  const same = editGuard.readKey(path.join(dir, 'Foo.js')) === editGuard.readKey(path.join(dir, 'foo.js'));
  if (insensitive) assert.equal(same, true);
  else assert.equal(same, false);
});

test('apply_patch delete drops the read record stored under the realpath key', () => {
  const dir = tmp();
  const f = path.join(dir, 'gone.txt');
  fs.writeFileSync(f, 'one\n');
  const m = new Map();
  editGuard.recordFileRead(m, f);
  assert.ok(m.has(editGuard.readKey(f)));
  const patch = `*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch`;
  const out = applyPatchToWorkspace({ patch, cwd: dir, readMtimes: m, editGuard });
  assert.ok(!fs.existsSync(f), JSON.stringify(out));
  assert.equal(m.size, 0);
});

test('round 10: a whitespace-tolerant edit next to brackets, commas and semicolons still applies', () => {
  const { applyEdit } = require('../electron/tools');
  for (const [raw, oldS, newS, want] of [
    ['foo(bar,  baz)\n', 'bar, baz', 'x, y', 'foo(x, y)\n'],
    ['  return  x;\n', 'return x', 'return y', '  return y;\n'],
    ['f(a  +  b);\n', 'a + b', 'c', 'f(c);\n'],
  ]) {
    const r = applyEdit(raw, oldS, newS, false);
    assert.equal(r.error, undefined, oldS);
    assert.equal(JSON.stringify(r).includes(JSON.stringify(want).slice(1, -1)), true, oldS + ' -> ' + JSON.stringify(r));
  }
  assert.equal(applyEdit('const max = 1;\n  y = 2;\n', 'x = 1;\ny = 2;', 'z', false).error, 'notfound');
});
