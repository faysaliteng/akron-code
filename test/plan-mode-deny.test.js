require('./helpers/seal-home');
// Roadmap Phase 9: plan mode is always read-only. permissions.decide answers "deny" (not "ask") for a tool
// that changes something, before any allow rule or custom rule could let it through. Reading, research and
// writing the plan file still pass.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../electron/permissions');

const plan = { cwd: '/tmp/proj', mode: 'plan' };
const none = { allow: [], deny: [], ask: [] };

test('a mutating tool in plan mode gets deny', () => {
  for (const [tool, args] of [
    ['Bash', { command: 'ls' }],
    ['Bash', { command: 'rm -rf build' }],
    ['Write', { file_path: '/tmp/proj/src/a.js', content: 'x' }],
    ['Edit', { file_path: 'src/a.js', old_string: 'a', new_string: 'b' }],
    ['ApplyPatch', { patch: '...' }],
    ['mcp__computer__left_click', { x: 1, y: 1 }],
    ['mcp__github__create_issue', { title: 't' }],
    ['GenerateImage', { prompt: 'p' }],
  ]) {
    const v = P.decide(none, tool, args, plan);
    assert.strictEqual(v.decision, 'deny', `${tool} must be denied in plan mode`);
    assert.strictEqual(v.planMode, true);
  }
  assert.strictEqual(P.decide(none, 'Bash', { command: 'ls' }, { ...plan, mode: 'planMode' }).decision, 'deny');
});

test('an allow rule or an auto custom rule cannot open a write in plan mode', () => {
  const perms = { allow: ['Write', 'Edit', 'Bash(git:*)'], deny: [], ask: [], customRules: [{ pattern: 'Bash', mode: 'auto' }] };
  assert.strictEqual(P.decide(perms, 'Write', { file_path: 'src/a.js' }, plan).decision, 'deny');
  assert.strictEqual(P.decide(perms, 'Bash', { command: 'git commit -m x' }, plan).decision, 'deny');
  // Outside plan mode the same rules still allow.
  assert.strictEqual(P.decide(perms, 'Write', { file_path: 'src/a.js' }, { ...plan, mode: 'ask' }).decision, 'allow');
});

test('reading, research and the plan file still pass in plan mode', () => {
  for (const [tool, args] of [
    ['Read', { file_path: 'src/a.js' }], ['Grep', { pattern: 'x' }], ['Glob', { pattern: '**/*.js' }],
    ['WebFetch', { url: 'https://example.com' }], ['Task', { description: 'look' }], ['ExitPlanMode', { plan: 'p' }],
    ['AskUserQuestion', { questions: [] }], ['mcp__github__get_file', { path: 'a' }],
    ['Write', { file_path: '/tmp/proj/PLAN.md', content: '# plan' }], ['Edit', { file_path: 'PLAN.md' }],
  ]) {
    assert.notStrictEqual(P.decide(none, tool, args, plan).decision, 'deny', `${tool} must not be denied in plan mode`);
  }
  // A rule-less answer: main.js still applies its own plan check (a key-store read stays blocked there).
  assert.deepStrictEqual(P.decide(none, 'Read', { file_path: 'a' }, plan).rule, null);
});

test('a deny rule still wins first, with its own reason', () => {
  const v = P.decide({ allow: [], deny: ['Read(./.env)'], ask: [] }, 'Read', { file_path: './.env' }, plan);
  assert.strictEqual(v.decision, 'deny');
  assert.match(v.reason, /Denied by rule/);
});

test('a CLI tool blocked by plan mode says so in the notice', async () => {
  const { approveCliTool } = require('../electron/bridge-approval');
  const notices = [];
  const ok = await approveCliTool('Write', { file_path: 'src/a.js' }, {
    getMode: () => 'plan', cwd: '/tmp/proj', convId: 'c', permGate: null, promptPermission: async () => true,
    send: (e) => notices.push(e.text), loadPermissions: () => ({ allow: ['Write'], deny: [], ask: [] }),
  });
  assert.strictEqual(ok, false);
  assert.match(notices.pop(), /Blocked in plan mode: Write/);
});
