'use strict';
require('./helpers/seal-home');
require('./helpers/private-home'); // its own home: it writes shared settings/trust files (see helper)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const trust = require('../electron/project-trust');
const git = require('../electron/git');
const hooks = require('../electron/hooks');

process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-wt-trust-'));
let n = 0;
function repo(cfg) {
  const dir = path.join(tmp, 'r' + (++n));
  fs.mkdirSync(path.join(dir, '.akron'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, '.akron', 'worktree.json'), JSON.stringify(cfg));
  return dir;
}
const wtDir = () => { const d = path.join(tmp, 'wt' + (++n)); fs.mkdirSync(d); return d; };
const nodeCmd = (code) => `node -e ${JSON.stringify(code)}`;

test('unapproved worktree scripts are skipped with a note; approved ones run; a changed command asks again', async () => {
  const marker = path.join(tmp, 'marker1');
  const root = repo({ setup: [nodeCmd(`require('fs').writeFileSync(${JSON.stringify(marker)},'x')`)] });
  const items = trust.pendingProjectItems(root);
  const it = items.find((i) => i.kind === 'worktree');
  assert.ok(it, 'worktree item listed');
  assert.match(it.summary, /Setup: /);
  const r1 = await git.runWorktreeHooks('setup', wtDir(), root);
  assert.equal(r1.skipped, true);
  assert.match(r1.note, /worktree setup scripts skipped: not allowed for this folder/);
  assert.equal(fs.existsSync(marker), false);

  // a stale hash is not approved
  const r = trust.approveIfUnchanged(root, [{ kind: 'worktree', name: 'worktree', hash: 'bogus' }]);
  assert.equal(r.approved.length, 0);
  assert.equal(trust.approveIfUnchanged(root, [it]).approved.length, 1);
  const r2 = await git.runWorktreeHooks('setup', wtDir(), root);
  assert.ok(!r2.skipped);
  assert.equal(r2.ran.length, 1);
  assert.equal(fs.existsSync(marker), true);

  fs.writeFileSync(path.join(root, '.akron', 'worktree.json'), JSON.stringify({ setup: [nodeCmd('1')] }));
  const again = trust.pendingProjectItems(root).find((i) => i.kind === 'worktree');
  assert.ok(again && again.changed);
  const r3 = await git.runWorktreeHooks('setup', wtDir(), root);
  assert.equal(r3.skipped, true);
  // a subfolder of the repo sees and approves the same item
  const sub = path.join(root, 'sub'); fs.mkdirSync(sub);
  assert.ok(trust.pendingProjectItems(sub).some((i) => i.kind === 'worktree'));
  assert.equal(trust.approve(sub, null).approved.some((a) => a.kind === 'worktree'), true);
  assert.ok(!(await git.runWorktreeHooks('setup', wtDir(), root)).skipped);
  assert.equal(trust.approvedFor(root).worktree, true);
});

test('approved worktree scripts do not see Akron API keys', async () => {
  process.env.AKRON_FAKE_API_KEY = 'sk-test-secret-value';
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-secret';
  try {
    const out = path.join(tmp, 'envout');
    const root = repo({ setup: [nodeCmd(`require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.env.AKRON_FAKE_API_KEY||'', process.env.ANTHROPIC_API_KEY||'', process.env.AKRON_ROOT_PATH||'']))`)] });
    trust.approve(root, null);
    const r = await git.runWorktreeHooks('setup', wtDir(), root);
    assert.equal(r.ran[0].ok, true, JSON.stringify(r));
    const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(seen[0], '');
    assert.equal(seen[1], '');
    assert.equal(seen[2], root);
  } finally { delete process.env.AKRON_FAKE_API_KEY; delete process.env.ANTHROPIC_API_KEY; }
});

test('cursor script contents are part of the hash', () => {
  const root = path.join(tmp, 'cur'); fs.mkdirSync(path.join(root, '.cursor'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: root });
  fs.writeFileSync(path.join(root, '.cursor', 'worktrees.json'), JSON.stringify({ 'setup-worktree': ['setup.sh'] }));
  fs.writeFileSync(path.join(root, '.cursor', 'setup.sh'), 'echo one');
  const h1 = trust.hashOf(trust.projectWorktreeBlock(root));
  fs.writeFileSync(path.join(root, '.cursor', 'setup.sh'), 'echo two');
  assert.notEqual(trust.hashOf(trust.projectWorktreeBlock(root)), h1);
});

test('prompt and agent hooks add a notice; failClosed PreToolUse blocks', async () => {
  const cfg = (extra) => ({ PreToolUse: [{ matcher: '', hooks: [{ type: 'prompt', prompt: 'Is this safe?', ...extra }] }] });
  const open = await hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: {} }, { config: cfg({}) });
  assert.equal(open.blocked, false);
  assert.ok(open.systemMessages.some((m) => /prompt hooks are not supported yet; this hook did not run/.test(m)));
  const closed = await hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: {} }, { config: cfg({ failClosed: true }) });
  assert.equal(closed.blocked, true);
  assert.match(closed.reason, /not supported yet/);
  const agent = await hooks.runEvent('PostToolUse', { tool_name: 'Bash' }, { config: { PostToolUse: [{ matcher: '', hooks: [{ type: 'agent', prompt: 'x', failClosed: true }] }] } });
  assert.equal(agent.blocked, false, 'only PreToolUse blocks');
  assert.ok(agent.systemMessages.length === 1);
});

test('hook config cache resets on setCwd and reloads when the trust store changes', () => {
  const a = path.join(tmp, 'ca'); const b = path.join(tmp, 'cb');
  const block = { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'true' }] }] };
  for (const d of [a, b]) { fs.mkdirSync(path.join(d, '.claude'), { recursive: true }); fs.writeFileSync(path.join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: block })); }
  let cwd = a; let loads = 0;
  const cache = hooks.createHookConfigCache(() => cwd, (c) => { loads++; return hooks.loadHookConfig(c); });
  assert.equal(cache.get().PreToolUse.length, 0, 'unapproved project hooks do not load');
  cache.get(); assert.equal(loads, 1);
  trust.approve(a, [{ kind: 'hooks' }]);
  assert.equal(cache.get().PreToolUse.length, 1, 'approval mid-run is picked up');
  cwd = b; cache.reset();
  assert.equal(cache.get().PreToolUse.length, 0, 'new folder, its hooks are not approved');
  trust.revoke(a); cwd = a;
  cache.reset(); assert.equal(cache.get().PreToolUse.length, 0);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /setCwd: \(d\) => \{ currentCwd = d; hookCache\.reset\(\); \}/);
});
