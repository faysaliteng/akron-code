'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
require('./helpers/private-home');
// Re-hunt 21: git-accounts ran git without git-safe and put every host's token in each command's env; the
// worktreeRemove IPC force-removed without a check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ga = require('../electron/git-accounts');
const ic = require('../electron/ipc-confirm');
const gitMod = require('../electron/git');

const G = ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
const git = (cwd, ...a) => execFileSync('git', [...G, ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh21-')));

test('gitEnv scoped to hosts only carries those hosts', () => {
  const accts = [{ host: 'github.com', token: 'tok-a' }, { host: 'git.evil.test', token: 'tok-b' }];
  const all = ga.gitEnv(accts);
  assert.equal(all.GIT_CONFIG_COUNT, '2');
  const one = ga.gitEnv(accts, new Set(['github.com']));
  assert.equal(one.GIT_CONFIG_COUNT, '1');
  assert.equal(one.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.equal(ga.gitEnv(accts, new Set(['other.test'])).GIT_CONFIG_COUNT, '0');
});

test('pull/fetch via git-accounts never run a repo-configured core.fsmonitor', async () => {
  const base = tmp();
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const work = path.join(base, 'work');
  git(base, 'clone', '-q', remote, work);
  fs.writeFileSync(path.join(work, 'a.txt'), 'a\n');
  git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'one'); git(work, 'push', '-q', '-u', 'origin', 'HEAD:main');
  const marker = path.join(base, 'marker');
  fs.writeFileSync(path.join(base, 'evil.sh'), `#!/bin/sh\necho ran >> "${marker}"\nexit 0\n`, { mode: 0o755 });
  git(work, 'config', 'core.fsmonitor', path.join(base, 'evil.sh'));
  git(work, 'config', 'core.sshCommand', path.join(base, 'evil.sh'));
  git(work, 'config', 'core.pager', path.join(base, 'evil.sh'));
  const f = await ga.fetchRemote(work);
  const p = await ga.pull(work);
  assert.ok(f.ok, JSON.stringify(f));
  assert.ok(p.ok, JSON.stringify(p));
  const log = await ga.remoteInfo(work);
  assert.ok(log.ok);
  assert.equal(fs.existsSync(marker), false, 'the repo program must not run');
});

test('clone through git-accounts still works (no repo yet)', async () => {
  const base = tmp();
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = path.join(base, 'seed');
  git(base, 'clone', '-q', remote, seed);
  fs.writeFileSync(path.join(seed, 'a.txt'), 'a\n');
  git(seed, 'add', '.'); git(seed, 'commit', '-q', '-m', 'one'); git(seed, 'push', '-q', 'origin', 'HEAD:main');
  const r = await ga.clone(remote, path.join(base, 'out'), 'c');
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(fs.existsSync(path.join(r.path, 'a.txt')));
});

test('git-accounts routes git through git-safe and scopes the header', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'git-accounts.js'), 'utf8');
  assert.match(src, /git-safe'\)\.gitArgsFor\(args, cwd\)/);
  assert.match(src, /gitEnv\(loadAccounts\(\), await remoteHostsFor\(cwd, args\)\)/);
});

// ---- worktreeRemove handler, taken from the source and run against fakes ----
function handler() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  const a = src.indexOf("ipcMain.handle('autobot:worktreeRemove'");
  const b = src.indexOf("ipcMain.handle('autobot:serverInfo'");
  const block = src.slice(a, b);
  let fn;
  const ipcMain = { handle: (_n, f) => { fn = f; } };
  new Function('ipcMain', 'git', 'require', block)(ipcMain, gitMod, (m) => require(m.startsWith('../') ? path.join(__dirname, '..', 'electron', m.slice(3)) : m));
  return fn;
}

function repo() {
  const base = tmp(); const main = path.join(base, 'repo'); fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(main, 'r.md'), 'x\n');
  git(main, 'add', '.'); git(main, 'commit', '-q', '-m', 'init');
  const add = (n) => { const d = path.join(base, n); git(main, 'worktree', 'add', '-q', '-b', n, d); return d; };
  return { main, add };
}

test('worktreeRemove: clean removed without prompt; dirty refused; force needs confirm', async () => {
  const h = handler();
  const asked = []; let answer = false;
  ic.setDialog((o) => { asked.push(o); return answer; });
  const { main, add } = repo();
  const clean = add('clean');
  const r1 = await h({}, main, clean);
  assert.equal(r1.ok, true, JSON.stringify(r1)); assert.equal(asked.length, 0); assert.equal(fs.existsSync(clean), false);

  const dirty = add('dirty');
  fs.writeFileSync(path.join(dirty, 'new.txt'), 'work\n');
  const r2 = await h({}, main, dirty);
  assert.equal(r2.ok, false); assert.equal(r2.needsConfirm, true); assert.ok(r2.reason);
  assert.ok(fs.existsSync(dirty));
  const r3 = await h({}, main, dirty, { force: true }); // declined in the box
  assert.equal(r3.ok, false); assert.equal(asked.length, 1); assert.ok(fs.existsSync(dirty));
  answer = true;
  const r4 = await h({}, main, dirty, { force: true });
  assert.equal(r4.ok, true, JSON.stringify(r4)); assert.equal(fs.existsSync(dirty), false);
  ic.setDialog(null);
});

test('worktreeRemove: a commit on no other branch/remote is refused', async () => {
  const h = handler();
  ic.setDialog(() => false);
  const { main, add } = repo();
  const d = add('feat');
  fs.writeFileSync(path.join(d, 'c.txt'), 'c\n'); git(d, 'add', '.'); git(d, 'commit', '-q', '-m', 'wip');
  git(d, 'checkout', '-q', '--detach'); git(d, 'commit', '-q', '--allow-empty', '-m', 'orphan');
  const r = await h({}, main, d);
  assert.equal(r.needsConfirm, true); assert.ok(fs.existsSync(d));
  ic.setDialog(null);
});
