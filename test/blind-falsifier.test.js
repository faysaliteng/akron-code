'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core('blind-tester'); if (why) { require('node:test').test('blind-falsifier (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
// Item 13b: the blind falsifier's public surface, diff-scoped mutation score and the
// [falsify] message back to the writer (electron/blind-tester.js). Temp repos only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const bt = require('../electron/blind-tester');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
function repo(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-'));
  git(d, 'init', '-q');
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); }
  git(d, 'add', '-A'); git(d, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
  return d;
}

test('the public surface shows signatures and schemas, never bodies or private names', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'surface-'));
  fs.writeFileSync(path.join(d, 'cart.js'), 'export function total(items, tax = 0) {\n  const secretFormula = items.length * 42;\n  return secretFormula;\n}\nfunction helper() {}\n');
  fs.writeFileSync(path.join(d, 'cart.test.js'), 'test("x", () => {})\n');
  fs.writeFileSync(path.join(d, '002.sql'), 'ALTER TABLE orders ADD COLUMN status text;\nUPDATE orders SET status = \'new\';\n');
  const s = bt.publicSurface(d, ['cart.js', 'cart.test.js', '002.sql']);
  assert.match(s, /export function total\(items, tax = 0\)/);
  assert.match(s, /ALTER TABLE orders ADD COLUMN status text/);
  assert.doesNotMatch(s, /secretFormula|helper|UPDATE|test\("x"/);
  assert.match(bt.blindPrompt('totals add tax', 4100, s), /THE PUBLIC SURFACE OF WHAT CHANGED/);
});

test('mutation score: only changed lines are mutated; weak tests leave survivors', { timeout: 120000 }, async (t) => {
  const d = repo({
    'package.json': '{ "name": "m", "private": true, "scripts": { "test": "node --test" } }\n',
    'range.js': 'function inRange(x, lo, hi) {\n  return x >= lo && x <= hi;\n}\nmodule.exports = { inRange };\n',
    'range.test.js': "const test = require('node:test'); const a = require('node:assert'); const { inRange } = require('./range');\ntest('in', () => { a.equal(inRange(5, 1, 9), true); a.equal(inRange(0, 1, 9), false); a.equal(inRange(1, 1, 9), true); a.equal(inRange(9, 1, 9), true); a.equal(inRange(10, 1, 9), false); });\n",
  });
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  // The change under review: a new function with one shallow test.
  fs.writeFileSync(path.join(d, 'range.js'), 'function inRange(x, lo, hi) {\n  return x >= lo && x <= hi;\n}\nfunction clamp(x, lo, hi) {\n  if (x < lo) return lo;\n  if (x > hi) return hi;\n  return x;\n}\nmodule.exports = { inRange, clamp };\n');
  fs.appendFileSync(path.join(d, 'range.test.js'), "test('clamp', () => { a.equal(require('./range').clamp(5, 1, 9), 5); });\n");
  const box = await bt.makeSandbox(d);
  t.after(() => box.cleanup());
  const lines = await bt.changedLines(box.gitRoot, box.changed);
  assert.deepEqual(Object.keys(lines), ['range.js'], 'test files are not mutated');
  assert.ok(lines['range.js'].includes(5) && !lines['range.js'].includes(2), 'only the new lines, not inRange');
  const m = await bt.mutationScore({ box, maxMutants: 6 });
  assert.ok(m.total >= 2, JSON.stringify(m));
  assert.ok(m.survivors.length >= 1, 'the shallow clamp test misses boundary mutants');
  assert.ok(m.survivors.every((s) => s.file === 'range.js' && s.line >= 4));
  assert.equal(fs.readFileSync(path.join(box.root, 'range.js'), 'utf8'), fs.readFileSync(path.join(d, 'range.js'), 'utf8'), 'every mutant was undone');
  const f = bt.falsifyPrompt([], m);
  assert.match(f, /^\[falsify\] An independent tester/);
  assert.match(f, /Your tests did not notice \d+ of \d+ small changes/);
});

test('a blind run returns its findings, the mutation result and the [falsify] message', async () => {
  const fakeBox = { dir: os.tmpdir(), root: os.tmpdir(), changed: [], kind: 'copy', cleanup: async () => {} };
  const r = await bt.runBlindTest({
    cwd: os.tmpdir(), goal: 'user B cannot read user A\'s orders', provider: {},
    makeSandboxFn: async () => fakeBox,
    runAgent: async ({ emit }) => { emit({ type: 'delta', text: 'ran it\n{"summary":"B read A\'s order","checked":["curl"],"findings":[{"severity":"critical","title":"B reads A\'s order","detail":"GET /orders/1 as B returned 200","repro":"curl -H \\"Authorization: Bearer B\\" localhost:4100/orders/1"}]}' }); return []; },
    mutationFn: async () => ({ total: 4, killed: 1, score: 25, survivors: [{ file: 'orders.js', line: 12, from: '===', to: '!==' }], command: 'npm test --silent' }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.findings.length, 2);
  assert.equal(r.findings[1].pass, 'mutation');
  assert.equal(r.findings[1].severity, 'high');
  assert.match(r.falsify, /CRITICAL: B reads A's order — GET \/orders\/1 as B returned 200\n  shown by: curl/);
  assert.match(r.falsify, /orders\.js:12 `===` → `!==` still passes `npm test --silent`/);
  assert.match(r.falsify, /do not weaken or delete tests/);
});
