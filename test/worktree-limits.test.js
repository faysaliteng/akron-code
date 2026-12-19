'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29 (study 02 §9.8): Cursor's .cursor/worktrees.json + ROOT_WORKTREE_PATH, caps of
// 25 worktrees / 50 GB with a cleanup by last use, and the worktree notice for workers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const wl = require('../electron/worktree-limits');
const git = require('../electron/git');

const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-test-'));
  const r = path.join(root, 'repo');
  fs.mkdirSync(r);
  g(r, 'init', '-q', '-b', 'main');
  g(r, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const base = path.join(root, 'tmp');
  fs.mkdirSync(base);
  return { root, r, base };
}
function age(dir, ms) {
  const t = (Date.now() - ms) / 1000;
  for (const n of fs.readdirSync(dir)) { try { fs.lutimesSync(path.join(dir, n), t, t); } catch (_) {} }
  fs.utimesSync(dir, t, t);
}
const DAY = 24 * 60 * 60 * 1000;

test('reclaim: over the count cap, the oldest unused clean worktree goes; dirty, held, recent and the user\'s own stay', async () => {
  const { root, r, base } = repo();
  try {
    const mk = (name, branch) => { const d = path.join(base, name); g(r, 'worktree', 'add', '-q', '-b', branch, d); return d; };
    const oldest = mk('akron-swm-a', 'a');
    const dirty = mk('akron-swm-b', 'b');
    const heldDir = mk('akron-swm-c', 'c');
    const recent = mk('akron-swm-d', 'd');
    const users = mk('my-own-tree', 'mine');
    fs.writeFileSync(path.join(dirty, 'wip.txt'), 'work in progress');
    age(oldest, 5 * DAY); age(dirty, 6 * DAY); age(heldDir, 7 * DAY); age(users, 9 * DAY);
    wl.hold(heldDir);
    assert.equal(wl.list(base).length, 4, 'only akron-* worktrees count');
    const rep = await wl.reclaim({ baseDir: base, maxCount: 2 });
    assert.deepEqual(rep.removed.map((x) => path.basename(x.dir)), ['akron-swm-a']);
    assert.deepEqual(rep.keptDirty.map((d) => path.basename(d)), ['akron-swm-b']);
    assert.ok(!fs.existsSync(oldest) && fs.existsSync(dirty) && fs.existsSync(heldDir) && fs.existsSync(recent) && fs.existsSync(users));
    assert.match(g(r, 'branch', '--list', 'a'), /a/, 'the branch stays, so committed work survives');
    assert.doesNotMatch(g(r, 'worktree', 'list'), /akron-swm-a/, 'git no longer lists it');
    wl.release(heldDir);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reclaim: the size cap, and a week-old leftover whose repository entry is gone', async () => {
  const { root, r, base } = repo();
  try {
    const d1 = path.join(base, 'akron-swm-x');
    g(r, 'worktree', 'add', '-q', '-b', 'x', d1);
    fs.writeFileSync(path.join(d1, '.gitignore'), 'big.bin\n');
    g(d1, 'add', '.gitignore'); g(d1, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'ignore');
    fs.writeFileSync(path.join(d1, 'big.bin'), Buffer.alloc(64 * 1024));
    age(d1, 3 * DAY);
    const orphan = path.join(base, 'akron-swm-gone');
    fs.mkdirSync(orphan);
    fs.writeFileSync(path.join(orphan, '.git'), `gitdir: ${path.join(r, '.git', 'worktrees', 'gone')}\n`);
    age(orphan, 8 * DAY);
    const spare = path.join(base, 'akron-spare-repo-gone');
    fs.mkdirSync(spare);
    fs.writeFileSync(path.join(spare, '.git'), `gitdir: ${path.join(root, 'deleted-repo', '.git', 'worktrees', 'sp')}\n`);
    const freshOrphan = path.join(base, 'akron-swm-fresh-gone');
    fs.mkdirSync(freshOrphan);
    fs.writeFileSync(path.join(freshOrphan, '.git'), `gitdir: ${path.join(root, 'deleted-repo', '.git', 'worktrees', 'fr')}\n`);
    const rep = await wl.reclaim({ baseDir: base, maxCount: 25, maxBytes: 1024 });
    const why = Object.fromEntries(rep.removed.map((x) => [path.basename(x.dir), x.why]));
    assert.deepEqual(why, { 'akron-swm-gone': 'leftover', 'akron-spare-repo-gone': 'leftover', 'akron-swm-x': 'size' }, 'a fresh orphaned spare goes at once; a fresh orphaned worker tree waits a week');
    assert.ok(fs.existsSync(freshOrphan));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('beforeCreate never scans the real temp folder under the test runner', () => {
  assert.equal(wl.beforeCreate(os.tmpdir(), { env: { AKRON_TEST: '1' } }), null);
});

test('Cursor .cursor/worktrees.json: platform key wins, script files resolve, ROOT_WORKTREE_PATH is set', async () => {
  const { root, r, base } = repo();
  try {
    fs.mkdirSync(path.join(r, '.cursor'));
    fs.writeFileSync(path.join(r, '.cursor', 'setup.sh'), 'echo "root=$ROOT_WORKTREE_PATH" > from-hook.txt\n');
    fs.writeFileSync(path.join(r, '.cursor', 'worktrees.json'), JSON.stringify({ 'setup-worktree': ['echo generic'], 'setup-worktree-unix': 'setup.sh', 'setup-worktree-windows': ['echo win'] }));
    const unix = git.readWorktreeHookConfig(r, { platform: 'darwin' });
    assert.equal(unix.cursor, true);
    assert.deepEqual(unix.setup, [`sh "${path.join(r, '.cursor', 'setup.sh')}"`]);
    assert.deepEqual(git.readWorktreeHookConfig(r, { platform: 'win32' }).setup, ['echo win']);
    if (process.platform !== 'win32') {
      const wt = path.join(base, 'akron-swm-hook');
      g(r, 'worktree', 'add', '-q', '-b', 'hook', wt);
      require('../electron/project-trust').approve(r, null); // worktree scripts need "Allow for this folder"
      const res = await git.runWorktreeHooks('setup', wt, r);
      assert.equal(res.ran[0].ok, true, JSON.stringify(res));
      assert.equal(fs.readFileSync(path.join(wt, 'from-hook.txt'), 'utf8').trim(), `root=${r}`);
    }
    fs.mkdirSync(path.join(r, '.akron'));
    fs.writeFileSync(path.join(r, '.akron', 'worktree.json'), JSON.stringify({ setup: ['echo akron'] }));
    assert.deepEqual(git.readWorktreeHookConfig(r).setup, ['echo akron'], "Akron's own file comes first");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('workers in a worktree get the notice; housekeeping runs the pass only when given a folder', () => {
  assert.match(wl.notice({ dir: '/tmp/akron-swm-x', branch: 'swm-x' }), /^WORKTREE: .*\/tmp\/akron-swm-x on branch swm-x\. Do not edit files outside it/);
  assert.equal(wl.notice({}), '');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(sw, /require\('\.\/worktree-limits'\)\.notice\(\{ dir: subCwd, branch: worktreeInfo\.wtBranch \}\)/);
  assert.match(sw, /require\('\.\/worktree-limits'\)\.hold\(taken\.dir\)/);
  const hk = fs.readFileSync(path.join(__dirname, '..', 'electron', 'housekeeping.js'), 'utf8');
  assert.match(hk, /if \(opts\.worktreeDir\) \{/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-self-heal.js'), 'utf8'), /worktreeDir: require\('os'\)\.tmpdir\(\)/);
});
