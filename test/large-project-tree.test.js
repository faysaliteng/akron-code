'use strict';
// A project with more entries than the explorer draws: every folder at the top is there, one that was not read is read
// when it is opened, a folder that is cut says so, and quick open knows all files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fw = require('../electron/ide/fs-watcher');

const src = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-large-tree-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const put = (rel) => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };

test('a large project shows every top folder; the ones not read say so and are read on opening', () => {
  for (let d = 0; d < 6; d++) for (let f = 0; f < 20; f++) put(`ws/pkg${d}/sub/file${f}.js`);
  const ws = path.join(base, 'ws');
  const t = fw.readTree(ws, { maxEntries: 40 });
  assert.deepEqual(t.nodes.map((n) => n.name), ['pkg0', 'pkg1', 'pkg2', 'pkg3', 'pkg4', 'pkg5']);
  assert.equal(t.truncated, true);
  const subs = t.nodes.map((n) => n.children[0]);
  assert.ok(subs.every((n) => n && n.name === 'sub'), 'the second level is whole too');
  for (const s of subs) assert.ok(s.unread ? s.children.length === 0 : s.children.length === 20, 'a folder is read whole or not at all');
  const late = subs.find((s) => s.unread);
  assert.ok(late, 'one of them was not read');
  const more = fw.readTree(ws, { under: late.relPath });
  assert.equal(more.under, late.relPath);
  assert.equal(more.nodes.length, 20);
  assert.equal(more.nodes[0].relPath, late.relPath + '/file0.js', 'paths stay those of the project');
  assert.equal(fw.readTree(ws, { maxEntries: 50000 }).count, 6 * 22);
});

test('a folder below the deepest level drawn is unread, not empty', () => {
  put('deep/a/b/c/d/e/f/g/h/end.js');
  const t = fw.readTree(path.join(base, 'deep'));
  let n = t.nodes[0];
  while (n.children.length) n = n.children[0];
  assert.equal(n.name, 'h');
  assert.equal(n.unread, true);
  assert.equal(t.deeper, true);
  assert.deepEqual(fw.readTree(path.join(base, 'deep'), { under: n.relPath }).nodes.map((x) => x.name), ['end.js']);
});

test('one folder with too many files is cut in the order of names, and says how many are left out', () => {
  for (let f = 0; f < 50; f++) put(`flat/f${String(f).padStart(2, '0')}.txt`);
  const t = fw.readTree(path.join(base, 'flat'), { maxEntries: 30 });
  assert.equal(t.nodes.length, 30);
  assert.equal(t.nodes[29].name, 'f29.txt');
  assert.equal(t.cut, 20);
});

test('`under` never leaves the workspace, not through .. and not through a link', { skip: process.platform === 'win32' }, () => {
  put('secret/key.txt');
  put('home/readme.txt');
  const home = path.join(base, 'home');
  fs.symlinkSync(path.join(base, 'secret'), path.join(home, 'link'));
  for (const under of ['../secret', 'link', path.join(base, 'secret'), 'none']) {
    const r = fw.readTree(home, { under });
    assert.equal(r.ok, false, under);
    assert.deepEqual(r.nodes, []);
  }
});

test('the page reads an unread folder on opening, says what is cut, and quick open reads every file', () => {
  const tree = src('src', 'ide', 'FileTree.jsx');
  assert.match(tree, /if \(isUnread && isOpen && onReadFolder\) onReadFolder\(node\.relPath\)/);
  assert.match(tree, /<CutNote cut=\{cut\} depth=\{0\} \/>/);
  const wb = src('src', 'ide', 'IdeWorkbench.jsx');
  assert.match(wb, /onReadFolder=\{readFolder\}/);
  assert.match(wb, /loadFiles=\{treeLeft\.partial \? readAllFiles : null\}/);
  assert.match(wb, /more\.under && res\.under !== more\.under\) return null/, 'an answer for the whole tree is not put into a folder');
  assert.match(src('src', 'ide', 'QuickOpenModal.jsx'), /flattenTree\(everyNode \|\| treeNodes\)/);
});
