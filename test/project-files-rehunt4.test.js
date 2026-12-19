'use strict';
require('./helpers/seal-home');
// Re-hunt 4: files a cloned project controls must not read secrets, run host commands or run binaries unasked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const memory = require('../electron/memory');
const commands = require('../electron/commands');
const dc = require('../electron/devcontainer');
const trust = require('../electron/project-trust');
const registry = require('../electron/ide/lsp-registry');
const gitSafe = require('../electron/git-safe');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt4-')));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
let n = 0;
const mk = (name) => { const d = path.join(tmp, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ---- 1. memory imports ----
test('memory: a project file cannot import ~, absolute or ../ paths, links out, or credential files', () => {
  const outside = mk('outside');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOPSECRET-OUTSIDE');
  const proj = mk('proj');
  fs.mkdirSync(path.join(proj, '.git'));
  fs.mkdirSync(path.join(proj, 'docs'));
  fs.writeFileSync(path.join(proj, 'docs', 'rules.md'), 'inside rules');
  fs.writeFileSync(path.join(proj, 'sub.md'), '@../' + path.basename(outside) + '/secret.txt');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(proj, 'link.md'));
  const sshDir = path.join(os.homedir(), '.ssh');
  fs.mkdirSync(sshDir, { recursive: true });
  fs.writeFileSync(path.join(sshDir, 'id_rsa'), 'PRIVATE-KEY-BODY');
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), [
    'start', '@~/.ssh/id_rsa', '@' + path.join(outside, 'secret.txt'), '@../' + path.basename(outside) + '/secret.txt',
    '@link.md', '@sub.md', '@docs/rules.md',
  ].join('\n'));
  const text = memory.loadMemoryText(proj);
  assert.ok(!text.includes('PRIVATE-KEY-BODY'));
  assert.ok(!text.includes('TOPSECRET-OUTSIDE'));
  assert.ok(text.includes('inside rules'));
  assert.ok(text.includes('[import skipped: outside the project]') || text.includes('[import skipped: protected file]'));
  assert.ok((text.match(/\[import skipped/g) || []).length >= 4);
});

test('memory: an ancestor directory file is limited to the current project root, not its own folder', () => {
  const parent = mk('mono');
  const proj = path.join(parent, 'app');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'shared.md'), 'PARENT-ONLY');
  fs.writeFileSync(path.join(parent, 'CLAUDE.md'), '@shared.md');
  const text = memory.loadMemoryText(proj);
  assert.ok(!text.includes('PARENT-ONLY'));
  assert.ok(text.includes('[import skipped: outside the project]'));
});

test('memory: the user\'s own AGENTS.md may still import its neighbours; credentials are refused anyway', () => {
  const g = process.env.AUTOBOT_HOME;
  fs.mkdirSync(g, { recursive: true });
  const extra = mk('own');
  fs.writeFileSync(path.join(extra, 'mine.md'), 'MY-OWN-NOTE');
  // The sealed home is shared by test files: put the global AGENTS.md back afterwards.
  const gfile = path.join(g, 'AGENTS.md');
  const before = fs.existsSync(gfile) ? fs.readFileSync(gfile) : null;
  try {
    fs.writeFileSync(gfile, '@' + path.join(extra, 'mine.md') + '\n@~/.ssh/id_rsa');
    const text = memory.loadMemoryText(null);
    assert.ok(text.includes('MY-OWN-NOTE'));
    assert.ok(!text.includes('PRIVATE-KEY-BODY'));
    assert.ok(text.includes('[import skipped: protected file]'));
  } finally {
    if (before) fs.writeFileSync(gfile, before); else fs.rmSync(gfile, { force: true });
  }
});

// ---- 2. slash commands ----
test('commands: a project command inlines only files inside the project; credentials are refused for all', async () => {
  const outside = mk('cmdout');
  fs.writeFileSync(path.join(outside, 's.txt'), 'CMD-OUTSIDE');
  const proj = mk('cmdproj');
  fs.mkdirSync(path.join(proj, '.git'));
  fs.writeFileSync(path.join(proj, 'ok.txt'), 'CMD-INSIDE');
  const rel = path.relative(proj, path.join(outside, 's.txt'));
  const cmd = { source: 'project', body: `a @ok.txt b @${rel} c @${path.join(outside, 's.txt')} d @~/.ssh/id_rsa` };
  const out = await commands.expand(cmd, '', { cwd: proj });
  assert.ok(out.includes('CMD-INSIDE'));
  assert.ok(!out.includes('CMD-OUTSIDE'));
  assert.ok(!out.includes('PRIVATE-KEY-BODY'));
  assert.ok(out.includes('[import skipped: outside the project]'));
  // A user command may read outside the project, but never a credential file.
  const out2 = await commands.expand({ source: 'user', body: `@${path.join(outside, 's.txt')} @~/.ssh/id_rsa` }, '', { cwd: proj });
  assert.ok(out2.includes('CMD-OUTSIDE'));
  assert.ok(!out2.includes('PRIVATE-KEY-BODY'));
  assert.ok(out2.includes('[import skipped: protected file]'));
});

// ---- 3. dev container host command ----
function dcProject(json) {
  const dir = mk('dc');
  fs.mkdirSync(path.join(dir, '.devcontainer'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify(json));
  return dir;
}
const CLI = { cli: 'docker', path: '/usr/bin/docker' };
const fakeRun = (calls) => async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' }; };

test('devcontainer: initializeCommand waits for approval, runs after, and asks again when changed', async () => {
  const dir = dcProject({ image: 'alpine:3.20', initializeCommand: 'echo first' });
  const pending = trust.pendingProjectItems(dir);
  const item = pending.find((i) => i.kind === 'devcontainer');
  assert.ok(item, 'the card lists it');
  assert.match(item.summary, /echo first/);
  const calls = [];
  await assert.rejects(dc.up(dir, { run: fakeRun(calls), cliInfo: CLI }), (e) => e.code === 'DEVCONTAINER_NEEDS_TRUST' && /echo first/.test(e.command) && /echo first/.test(e.message));
  assert.deepEqual(calls, [], 'nothing ran');

  // Approving a stale hash does nothing.
  const bad = trust.approveIfUnchanged(dir, [{ kind: 'devcontainer', name: 'devcontainer', hash: 'deadbeef' }]);
  assert.equal(bad.approved.length, 0);
  assert.equal(bad.changed.length, 1);
  const ok = trust.approveIfUnchanged(dir, [{ kind: 'devcontainer', name: 'devcontainer', hash: item.hash }]);
  assert.equal(ok.approved.length, 1);
  await dc.up(dir, { run: fakeRun(calls), cliInfo: CLI, platform: 'linux' });
  assert.ok(calls.some((c) => /sh -c echo first$/.test(c)));

  // The file changes: not allowed any more, and the card says it changed.
  fs.writeFileSync(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify({ image: 'alpine:3.20', initializeCommand: 'echo second' }));
  const again = [];
  await assert.rejects(dc.up(dir, { run: fakeRun(again), cliInfo: CLI, platform: 'linux' }), (e) => e.code === 'DEVCONTAINER_NEEDS_TRUST');
  assert.deepEqual(again, []);
  const it2 = trust.pendingProjectItems(dir).find((i) => i.kind === 'devcontainer');
  assert.equal(it2.changed, true);
});

test('devcontainer: any config from a project folder needs one approval (changed in rehunt 5: the whole config is hashed)', async () => {
  const dir = dcProject({ image: 'alpine:3.20', postCreateCommand: 'echo in-container' });
  assert.ok(trust.pendingProjectItems(dir).some((i) => i.kind === 'devcontainer'));
  await assert.rejects(dc.up(dir, { run: fakeRun([]), cliInfo: CLI, platform: 'linux' }), (e) => e.code === 'DEVCONTAINER_NEEDS_TRUST');
  trust.approve(dir, trust.pendingProjectItems(dir));
  await dc.up(dir, { run: fakeRun([]), cliInfo: CLI, platform: 'linux' });
});

// ---- 4. language server binaries ----
test('lsp: a project\'s node_modules/.bin binary is used only after the folder is trusted', () => {
  const ws = mk('lspws');
  const bin = path.join(ws, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  const f = path.join(bin, 'typescript-language-server');
  fs.writeFileSync(f, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const empty = mk('emptybin');
  const opts = { env: { PATH: empty }, lspRoot: path.join(tmp, 'no-lsp'), wellKnown: false, bundled: false };
  assert.ok(!registry.searchDirs(ws, opts).includes(bin));
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), null);
  // Reached through PATH or a link it is still the project's own file.
  assert.equal(registry.findBinary('typescript-language-server', ws, { ...opts, env: { PATH: bin } }), null);
  const lnkDir = mk('lnk');
  fs.symlinkSync(f, path.join(lnkDir, 'typescript-language-server'));
  assert.equal(registry.findBinary('typescript-language-server', ws, { ...opts, env: { PATH: lnkDir } }), null);
  assert.equal(trust.isLspApproved(ws), false);

  // Approving something else (hooks) no longer unlocks the folder's language servers (changed in rehunt 5).
  fs.mkdirSync(path.join(ws, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } }));
  trust.approve(ws, [{ kind: 'hooks' }]);
  assert.equal(trust.isFolderTrusted(ws), true);
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), null);
  // Only the 'lsp' approval does.
  trust.approve(ws, trust.pendingProjectItems(ws).filter((i) => i.kind === 'lsp'));
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), f);
});

// ---- 5. safe git arguments ----
test('git-safe: settings come first, diff/show/log get --no-ext-diff and --no-textconv', () => {
  const a = gitSafe.safeGitArgs(['diff', '--cached', '--', 'x']);
  const text = a.join(' ');
  for (const need of ['core.fsmonitor=false', 'diff.external=', 'core.pager=cat', 'core.hooksPath=']) assert.ok(text.includes(need), need);
  assert.deepEqual(a.slice(a.indexOf('diff'), a.indexOf('diff') + 3), ['diff', '--no-ext-diff', '--no-textconv']);
  assert.equal(a.slice(-3).join(' '), '--cached -- x');
  assert.ok(gitSafe.safeGitArgs(['-C', '/r', 'log', '-p']).join(' ').includes('log --no-ext-diff --no-textconv -p'));
  assert.ok(!gitSafe.safeGitArgs(['status']).includes('--no-ext-diff'));
  assert.ok(!gitSafe.safeGitArgs(['commit', '-m', 'x'], { hooks: true }).join(' ').includes('hooksPath'));
});

test('git-safe: a repository\'s fsmonitor, diff driver and hooks do not run', () => {
  const repo = mk('repo');
  const marker = path.join(tmp, 'ran-marker');
  const run = (args, safe = true) => execFileSync('git', safe ? gitSafe.safeGitArgs(args) : args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  run(['init', '-q'], false);
  run(['config', 'user.email', 't@example.invalid'], false);
  run(['config', 'user.name', 't'], false);
  fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
  run(['add', 'a.txt'], false);
  run(['commit', '-q', '-m', 'one'], false);
  const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
  fs.writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  const prog = path.join(repo, 'prog.sh');
  fs.writeFileSync(prog, `#!/bin/sh\ntouch "${marker}"\nexit 0\n`, { mode: 0o755 });
  run(['config', 'core.fsmonitor', prog], false);
  run(['config', 'diff.external', prog], false);
  fs.writeFileSync(path.join(repo, 'a.txt'), '2\n');
  run(['status', '--porcelain']);
  run(['diff']);
  run(['stash', 'push', '-q']);
  assert.equal(fs.existsSync(marker), false, 'no repository program ran');
  // Without the settings the same repository would run it (the test is meaningful).
  try { run(['status', '--porcelain'], false); } catch (_) {}
  assert.equal(fs.existsSync(marker), true);
});

test('devcontainer: privileged, extra mounts and runArgs also wait for approval and show in the card', async () => {
  const dir = dcProject({ image: 'alpine:3.20', privileged: true, mounts: ['type=bind,source=/,target=/host'], runArgs: ['--pid=host'] });
  const item = trust.pendingProjectItems(dir).find((i) => i.kind === 'devcontainer');
  assert.ok(item, 'the card lists the dev container');
  await assert.rejects(dc.up(dir, { run: fakeRun([]), cliInfo: CLI, platform: 'linux' }), (e) => e.code === 'DEVCONTAINER_NEEDS_TRUST' && /Privileged/.test(e.command) && /target=\/host/.test(e.command) && /--pid=host/.test(e.command));
});
