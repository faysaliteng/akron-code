require('./helpers/seal-home');
// 11 Dec (1.8.0 coding/swarm/IDE test round): a related test that hung until the time budget killed it
// was reported as "1 related test file pass (time budget reached, some skipped)" with 0 tests passed,
// and counted as a verify pass for the model. A cut-off run proves nothing and must say so.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vt = require('../electron/verify-tests');

test('a test file the time budget kills is reported as not verified, not as a pass', async () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cut-')));
  try {
    fs.mkdirSync(path.join(d, 'src')); fs.mkdirSync(path.join(d, 'test'));
    fs.writeFileSync(path.join(d, 'src', 'other.js'), 'exports.x = 1;\n');
    fs.writeFileSync(path.join(d, 'test', 'slow.test.js'), "const test = require('node:test'); require('../src/other'); test('slow', async () => { await new Promise((r) => setTimeout(r, 60000)); });\n");
    const t0 = Date.now();
    const r = await vt.runRelatedTests([path.join(d, 'src', 'other.js')], d, { budgetMs: 4000 });
    assert.ok(Date.now() - t0 < 15000, 'the budget stops the run');
    assert.strictEqual(r.timedOut, true);
    assert.strictEqual(r.passed, 0);
    assert.deepStrictEqual(r.cutOff, [path.join(d, 'test', 'slow.test.js')]);
    const n = vt.testsNotice(r);
    assert.doesNotMatch(n, /\bpass\b/);
    assert.match(n, /not verified/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('notice wording: cut-off with some passes, plain pass, failures', () => {
  assert.match(vt.testsNotice({ ran: 2, passed: 3, failed: 0, cutOff: ['/a'], timedOut: true }), /3 passing, 1 file stopped at the time budget \(not verified\)/);
  assert.strictEqual(vt.testsNotice({ ran: 1, passed: 2, failed: 0, cutOff: [], timedOut: false }), '1 related test file pass');
  assert.strictEqual(vt.testsNotice({ ran: 1, passed: 0, failed: 1, cutOff: [], timedOut: false }), '1 related test file: 1 failing');
  assert.match(vt.testsNotice({ ran: 1, passed: 1, failed: 0, timedOut: true }), /pass \(time budget reached/);
});
