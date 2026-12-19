require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const P = require('../electron/permissions');
const { formatResolvedPlanAnswer } = require('../electron/question-gate');
const fs = require('fs');
const path = require('path');

const none = { allow: [], deny: [], ask: [] };
const plan = { cwd: '/tmp/proj', mode: 'plan' };

test('plan mode: only read-only browser tools pass', () => {
  for (const t of ['browser_read', 'browser_snapshot', 'browser_screenshot', 'browser_wait_for']) {
    assert.notStrictEqual(P.decide(none, t, {}, plan).decision, 'deny', t);
  }
  assert.notStrictEqual(P.decide(none, 'browser_tabs', { action: 'list' }, plan).decision, 'deny');
  for (const t of ['browser_click', 'browser_type', 'browser_navigate', 'browser_press', 'browser_select', 'browser_js', 'browser_open', 'browser_vault_autofill', 'browser_replay_skill']) {
    const v = P.decide(none, t, {}, plan);
    assert.strictEqual(v.decision, 'deny', t);
    assert.strictEqual(v.planMode, true);
  }
  assert.strictEqual(P.decide(none, 'browser_tabs', { action: 'close', index: 1 }, plan).decision, 'deny');
  assert.strictEqual(P.planModeAllows('browser_click', {}), false);
});

test('plan mode: only the exact plan file is writable', () => {
  assert.strictEqual(P.planModeAllows('Write', { file_path: '/tmp/proj/PLAN.md' }, 'PLAN.md', '/tmp/proj'), true);
  assert.strictEqual(P.planModeAllows('Write', { file_path: 'PLAN.md' }, 'PLAN.md', '/tmp/proj'), true);
  assert.strictEqual(P.planModeAllows('Write', { file_path: 'src/PLAN.md' }, 'PLAN.md', '/tmp/proj'), false);
  assert.strictEqual(P.planModeAllows('Edit', { file_path: '../other/PLAN.md' }, 'PLAN.md', '/tmp/proj'), false);
  assert.strictEqual(P.decide(none, 'Write', { file_path: '/tmp/proj/src/PLAN.md' }, plan).decision, 'deny');
});

test('approval is only true for text starting "Plan approved"', () => {
  assert.match(formatResolvedPlanAnswer({ approved: true }), /^\s*Plan approved/);
  assert.doesNotMatch(formatResolvedPlanAnswer({ approved: false }), /^\s*Plan approved/);
  const src = fs.readFileSync(path.join(__dirname, '../electron/agent-loop.js'), 'utf8');
  assert.ok(!src.includes('assume approved'));
  assert.ok(src.includes("'Plan not approved (approval unavailable).'"));
  assert.ok(!/\/approved\/i\.test\((verdict|text)\)/.test(src));
  assert.strictEqual((src.match(/\/\^\\s\*Plan approved\/\.test\(/g) || []).length, 2);
  assert.ok(src.includes('isPlanSafeBrowserCall(name, args)'));
});
