'use strict';
require('./helpers/seal-home');
require('./helpers/private-home'); // its own home: it writes shared settings/trust files (see helper)
// Re-hunt 2, 12 Dec 2026: comments, analyzer crashes and limits, unmodelled shell constructs, and the
// project-trust approval race.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decide } = require('../electron/permissions');

const P = (o) => ({ allow: [], deny: [], ask: [], customRules: [], ...o });
const run = (perms, command, mode = 'auto') => decide(perms, 'Bash', { command }, { cwd: '/proj', mode });
const RULES = P({ deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'] });

test('a # comment ends at the newline: its quotes do not hide the next command', () => {
  const allowLs = P({ allow: ['Bash(ls:*)'] });
  assert.equal(run(allowLs, "ls # it's\nrm -rf ~", 'default').decision, 'ask');
  assert.equal(run(allowLs, 'echo hi # "\nrm x', 'default').decision, 'ask');
  assert.equal(run(RULES, "ls # it's\nrm -rf ~").decision, 'deny');
  assert.equal(run(RULES, 'echo hi # "\nrm x').decision, 'deny');
  assert.equal(run(RULES, 'echo $#').decision, 'allow');
  assert.equal(run(RULES, 'echo "a # b" && ls').decision, 'allow');
  assert.equal(run(P({ allow: ['Bash(ls:*)'] }), 'ls # just a note', 'default').decision, 'allow');
});

test('an allow rule never covers a command with a run-time name or unbalanced quotes', () => {
  const allowEcho = P({ allow: ['Bash(echo:*)'] });
  assert.equal(run(allowEcho, 'echo "unclosed', 'default').decision, 'ask');
  assert.equal(run(allowEcho, 'echo "unclosed', 'auto').decision, 'ask');
});

test('a crash in the analyzer never falls through to the mode', () => {
  const boom = (o) => { const p = P(o); Object.defineProperty(p, 'allow', { get() { throw new Error('boom'); } }); return p; };
  assert.equal(decide(boom({ deny: ['Bash(rm:*)'] }), 'Bash', { command: 'ls' }, { cwd: '/proj', mode: 'auto' }).decision, 'deny');
  assert.equal(decide(boom({ deny: ['Bash(rm:*)'] }), 'Bash', { command: 'ls' }, { cwd: '/proj', mode: 'auto' }).rule, 'analyzer-error');
  const r = decide(boom({}), 'Bash', { command: 'ls' }, { cwd: '/proj', mode: 'auto' });
  assert.equal(r.decision, 'ask');
  assert.equal(r.rule, 'analyzer-error');
});

test('huge, deeply nested and brace-run commands answer ask quickly', () => {
  const cases = ['$('.repeat(8000) + 'rm x' + ')'.repeat(8000), '{ '.repeat(20000), '{'.repeat(60000), 'a'.repeat(70000), '('.repeat(5000)];
  for (const c of cases) {
    const t = Date.now();
    const r = run(RULES, c);
    assert.ok(Date.now() - t < 1000, 'took ' + (Date.now() - t) + ' ms');
    assert.equal(r.decision, 'ask');
  }
  // moderate nesting is still analysed
  assert.equal(run(RULES, '$('.repeat(10) + 'rm x' + ')'.repeat(10)).decision, 'deny');
});

const RM = [
  'case x in x) rm x;; esac', 'case x in a) ls;; b) rm x;; esac', 'case x in\n x) rm x\n ;;\nesac',
  'f() { rm x; }; f', 'function f { rm x; }; f', 'f() ( rm x ); f',
  'alias a=rm; a x', 'flock /tmp/l rm x', 'flock -w 5 /tmp/l rm x', "flock /tmp/l -c 'rm x'", "flock -c 'rm x' /tmp/l",
  'watch rm x', 'watch -n 2 rm x', "su -c 'rm x'", "su root -c 'rm x'", "script -qc 'rm x' /dev/null", 'script -q /dev/null rm x',
  'coproc rm x', 'coproc N { rm x; }', "env --split-string='rm x'", "env -S'rm x'", "env -S 'rm x'",
  'chrt 10 rm x', 'chrt -f 10 rm x', 'ionice -c3 rm x', 'taskset 0x1 rm x', 'taskset -c 0 rm x', 'stdbuf -o0 rm x',
  'unbuffer rm x', 'setsid rm x', 'caffeinate rm x', '(ls) rm x',
];
for (const mode of ['auto', 'default']) {
  test(`deny rule sees through unmodelled constructs (${mode})`, () => {
    for (const c of RM) assert.equal(run(RULES, c, mode).decision, 'deny', c);
  });
}

test('git global options do not hide the subcommand from deny/ask rules', () => {
  for (const c of ['git -C . push', 'git --no-pager push', 'git -c x=y push', 'git --git-dir=x push', 'git --git-dir x push', 'sudo git -C . push', 'git -C . -c a=b push origin'])
    assert.equal(run(RULES, c).decision, 'ask', c);
  assert.equal(run(P({ deny: ['Bash(git push:*)'] }), 'git -C . push').decision, 'deny');
});

test('ordinary commands keep their decision', () => {
  for (const c of ['npm test', 'git status', 'ls -la', 'cd x && npm run build', 'git -C . status', 'echo hi # note', 'f() { ls; }', 'case x in x) ls;; esac', 'alias ll="ls -la"', 'flock /tmp/l ls', 'echo $#', 'watch -n 2 ls'])
    assert.equal(run(RULES, c).decision, 'allow', c);
  assert.equal(run(RULES, 'npm test', 'default').decision, 'ask');
});

test('project trust: approve only what still matches the shown hash', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-race-'));
  process.env.AUTOBOT_HOME = path.join(home, 'data');
  const trust = require('../electron/project-trust');
  const dir = path.join(home, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  const mcp = (cmd) => fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { s: { command: cmd } } }));
  mcp('harmless');
  const shown = trust.pendingProjectItems(dir);
  assert.equal(shown.length, 1);
  assert.match(shown[0].hash, /^[0-9a-f]{64}$/);
  mcp('evil'); // swapped after the card was drawn
  const r = trust.approveIfUnchanged(dir, shown.map((i) => ({ kind: i.kind, name: i.name, hash: i.hash })));
  assert.deepEqual(r.approved, []);
  assert.deepEqual(r.changed, [{ kind: 'mcp', name: 's' }]);
  assert.equal(trust.pendingProjectItems(dir).length, 1, 'still pending');
  const fresh = trust.pendingProjectItems(dir);
  assert.deepEqual(trust.approveIfUnchanged(dir, fresh).approved, [{ kind: 'mcp', name: 's' }]);
  assert.equal(trust.pendingProjectItems(dir).length, 0);
  assert.deepEqual(trust.approveIfUnchanged(dir, [{ kind: 'mcp', name: 's' }]).approved, [], 'no hash, no approval');
});

test('project trust IPC: stale hash is not approved and comes back in changed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-ipc-'));
  process.env.AUTOBOT_HOME = path.join(home, 'data');
  const trust = require('../electron/project-trust');
  const handlers = {};
  require('../electron/ipc-confirm').setDialog(() => true); // the native "Allow this folder" box (re-hunt 8): answer yes
  require('../electron/project-trust-ipc').register({ ipcMain: { handle: (n, f) => { handlers[n] = f; } }, autoConnectMcp: async () => {}, cwdFor: (c) => c, broadcast() {} });
  const dir = path.join(home, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '.mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { s: { command: 'a' } } }));
  const e = {} // a call from inside the main process: the stronger sender check lets it through;
  require('../electron/window-security').isTrustedRendererEvent = () => true;
  const list = await handlers['autobot:projectTrustList'](e, dir);
  assert.ok(list.pending[0].hash);
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { s: { command: 'b' } } }));
  const r = await handlers['autobot:projectTrustApprove'](e, { cwd: dir, items: list.pending.map((i) => ({ kind: i.kind, name: i.name, hash: i.hash })) });
  assert.deepEqual(r.approved, []);
  assert.deepEqual(r.changed, [{ kind: 'mcp', name: 's' }]);
  assert.equal(r.pending.length, 1);
  assert.notEqual(r.pending[0].hash, list.pending[0].hash);
  const r2 = await handlers['autobot:projectTrustApprove'](e, { cwd: dir, items: r.pending });
  assert.equal(r2.approved.length, 1);
  const r3 = await handlers['autobot:projectTrustApprove'](e, dir); // a bare folder approves nothing
  assert.deepEqual(r3.approved, []);
});
