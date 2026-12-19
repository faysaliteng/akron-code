'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 57k: safe delete and sleep for worktrees, on a real temporary git repository.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const wt = require('../electron/worktree-safety');

const G = ['-c', 'user.name=Akron Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
const git = (cwd, ...args) => execFileSync('git', [...G, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function makeRepo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-57k-')));
  const main = path.join(base, 'repo');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'README.md'), '# test\n');
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\ndist/\n.env\n*.sqlite\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const add = (name) => { const dir = path.join(base, name); git(main, 'worktree', 'add', '-q', '-b', name, dir); return dir; };
  return { base, main, add };
}

test('status parsing: changed (renames take two entries), untracked, ignored; what can be made again', () => {
  const raw = ['R  new.js', 'old.js', ' M a.js', '?? b.txt', '!! node_modules/', '!! .env', ''].join('\0');
  assert.deepEqual(wt.parseStatus(raw), { changed: ['new.js', 'a.js'], untracked: ['b.txt'], ignored: ['node_modules/', '.env'] });
  for (const p of ['node_modules/', 'web/node_modules/', 'dist/', '.next/', '__pycache__/', 'app.log', '.DS_Store', 'pkg.egg-info/']) assert.equal(wt.isRegenerable(p), true, p);
  for (const p of ['.env', '.env.local', 'data.sqlite', 'secrets/key.pem']) assert.equal(wt.isRegenerable(p), false, p);
  const v = wt.verdict({ primary: false, changed: ['a'], untracked: [], ignoredKeep: ['.env'] });
  assert.equal(v.safe, false);
  assert.deepEqual(v.reasons, ['1 changed file not committed', '1 ignored file that cannot be made again (.env)']);
});

test('a clean worktree is safe (node_modules does not count); new, changed and .env files block', async () => {
  const r = makeRepo();
  try {
    const dir = r.add('feat-a');
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), '1');
    let c = await wt.checkWorktree(dir);
    assert.equal(c.ok, true);
    assert.equal(c.safe, true, c.reasons.join('; '));
    assert.equal(c.branch, 'feat-a');
    assert.equal(c.primary, false);
    assert.equal(c.mainRoot, r.main);
    assert.deepEqual(c.ignoredRegen, ['node_modules/']);

    fs.writeFileSync(path.join(dir, 'notes.txt'), 'draft');
    fs.writeFileSync(path.join(dir, 'README.md'), '# changed\n');
    fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=placeholder');
    c = await wt.checkWorktree(dir);
    assert.equal(c.safe, false);
    assert.deepEqual(c.changed, ['README.md']);
    assert.deepEqual(c.untracked, ['notes.txt']);
    assert.deepEqual(c.ignoredKeep, ['.env']);
    assert.equal(c.reasons.length, 3);

    const main = await wt.checkWorktree(r.main);
    assert.equal(main.primary, true);
    assert.equal(main.safe, false, 'the main checkout is never safe to remove');
    assert.equal((await wt.checkWorktree(path.join(r.base, 'nope'))).ok, false);
  } finally { fs.rmSync(r.base, { recursive: true, force: true }); }
});

test('safe delete refuses when something would be lost, removes on "anyway", and keeps the branch', async () => {
  const r = makeRepo();
  try {
    const dir = r.add('feat-b');
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved');
    git(dir, 'add', 'work.txt');
    let res = await wt.safeRemove(dir);
    assert.equal(res.ok, false);
    assert.equal(res.needsConfirm, true);
    assert.ok(fs.existsSync(dir), 'nothing removed without a yes');
    res = await wt.safeRemove(dir, { force: true });
    assert.equal(res.ok, true, res.error);
    assert.ok(!fs.existsSync(dir));
    assert.match(git(r.main, 'branch', '--list', 'feat-b'), /feat-b/, 'the branch stays');

    const clean = r.add('feat-c');
    git(clean, 'commit', '-q', '--allow-empty', '-m', 'local only');
    const c = await wt.checkWorktree(clean);
    assert.equal(c.unpushed, 2, 'commits on no remote are reported (init + local only)');
    res = await wt.safeRemove(clean);
    assert.equal(res.ok, true, 'clean: removed without asking');

    const refuse = await wt.safeRemove(r.main, { force: true });
    assert.equal(refuse.ok, false);
    assert.ok(fs.existsSync(path.join(r.main, 'README.md')), 'the main checkout is never removed, even with force');
  } finally { fs.rmSync(r.base, { recursive: true, force: true }); }
});

test('sleep removes the folder and remembers it; wake checks the branch out again in the same place', async () => {
  const r = makeRepo();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-57k-home-'));
  const was = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  try {
    const dir = r.add('feat-d');
    fs.writeFileSync(path.join(dir, 'kept.txt'), 'committed');
    git(dir, 'add', 'kept.txt');
    git(dir, 'commit', '-q', '-m', 'work');
    fs.writeFileSync(path.join(dir, 'scratch.txt'), 'not in git');
    let s = await wt.sleepWorktree(dir);
    assert.equal(s.ok, false);
    assert.equal(s.needsConfirm, true, 'a new file blocks sleep too');
    fs.rmSync(path.join(dir, 'scratch.txt'));
    s = await wt.sleepWorktree(dir, { now: 42 });
    assert.equal(s.ok, true, s.error);
    assert.ok(!fs.existsSync(dir));
    assert.equal(wt.sleepFile(), path.join(home, 'worktrees-asleep.json'));
    assert.deepEqual(await wt.listSleeping(r.main), [{ path: dir, branch: 'feat-d', mainRoot: r.main, at: 42 }]);
    assert.deepEqual(await wt.listSleeping(path.join(r.base, 'elsewhere')), [], 'another folder: not this repository');

    const w = await wt.wakeWorktree(dir);
    assert.equal(w.ok, true, w.error);
    assert.equal(fs.readFileSync(path.join(dir, 'kept.txt'), 'utf8'), 'committed', 'the commit is back');
    assert.deepEqual(await wt.listSleeping(), []);
    assert.equal((await wt.wakeWorktree(dir)).ok, false, 'not asleep any more');

    git(dir, 'checkout', '-q', '--detach');
    const d = await wt.sleepWorktree(dir);
    assert.equal(d.ok, false);
    assert.match(d.error, /detached HEAD/);
    assert.equal((await wt.sleepWorktree(r.main)).ok, false);
  } finally {
    if (was === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = was;
    fs.rmSync(r.base, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('wired: Settings uses the checked Sleep / Delete instead of a forced remove', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'SettingsModalBody.jsx'), 'utf8');
  assert.match(s, /<WorktreeActions path=\{w\.path\}/);
  assert.match(s, /<SleepingWorktrees root=\{wtInfo\.root\}/);
  assert.doesNotMatch(s, /worktreeRemove\(cwd \|\| undefined, w\.path\)/);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'worktrees', 'WorktreeActions.jsx'), 'utf8');
  assert.match(ui, /worktreeCheck\(path\)/);
  assert.match(ui, /anyway/);
});
