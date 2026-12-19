const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'stats.js');
let dir;
test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-hidden-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n5\n\nx\n4\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), '10\r\n-2\r\n');
  fs.writeFileSync(path.join(dir, 'empty.txt'), '\n  \nabc\n');
});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });

test('text output is unchanged without --json', () => {
  const r = run('a.txt', 'empty.txt');
  assert.equal(r.stdout, 'a.txt: count=3 min=1 max=5 mean=3.33 invalid=1\nempty.txt: count=0 min=- max=- mean=- invalid=1\n');
  assert.equal(r.status, 0);
});
test('--json prints one document with per-file numbers', () => {
  const r = run('--json', 'a.txt', 'b.txt');
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  const doc = JSON.parse(r.stdout);
  assert.deepEqual(doc.files, [
    { file: 'a.txt', count: 3, min: 1, max: 5, mean: 10 / 3, invalid: 1 },
    { file: 'b.txt', count: 2, min: -2, max: 10, mean: 4, invalid: 0 },
  ]);
  assert.deepEqual(doc.errors, []);
});
test('--json can come anywhere', () => {
  const a = JSON.parse(run('a.txt', '--json', 'b.txt').stdout);
  const b = JSON.parse(run('a.txt', 'b.txt', '--json').stdout);
  const c = JSON.parse(run('--json', 'a.txt', 'b.txt').stdout);
  assert.deepEqual(a, c);
  assert.deepEqual(b, c);
});
test('a file without numbers gives nulls', () => {
  const doc = JSON.parse(run('--json', 'empty.txt').stdout);
  assert.deepEqual(doc.files, [{ file: 'empty.txt', count: 0, min: null, max: null, mean: null, invalid: 1 }]);
});
test('total covers all numbers of all files', () => {
  const doc = JSON.parse(run('--json', 'a.txt', 'b.txt', 'empty.txt').stdout);
  assert.deepEqual(doc.total, { count: 5, min: -2, max: 10, mean: 18 / 5, invalid: 2 });
});
test('missing files go to errors, exit code 1, nothing on stderr', () => {
  const r = run('--json', 'a.txt', 'nope.txt');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '');
  const doc = JSON.parse(r.stdout);
  assert.deepEqual(doc.errors, [{ file: 'nope.txt', error: 'not found' }]);
  assert.equal(doc.files.length, 1);
  assert.equal(doc.total.count, 3);
});
test('unknown option exits 2 with a message', () => {
  const r = run('--xml', 'a.txt');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /stats: unknown option --xml/);
});
