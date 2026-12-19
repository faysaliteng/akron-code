'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 14, swarm merge/worktree parts: symlink escape, restore fidelity, mode 3-way merge, autoCommit
// pathspecs, worktree-limits release, conflict-block detection, pool failure handler, worktree-safety top level.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const swarm = require('../electron/swarm');
const merge3 = require('../electron/swarm-merge3');
const wl = require('../electron/worktree-limits');
const safety = require('../electron/worktree-safety');
process.env.AKRON_WORKTREE_POOL = '1';
const pool = require('../electron/worktree-pool');

const MADE = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); MADE.push(d); return d; };
test.after(() => { for (const d of MADE) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });
const posix = { skip: process.platform === 'win32' };

function repo(files, modes = {}) {
  const root = tmp('akron-r14-');
  const git = (args, cwd = root) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); if (modes[f]) fs.chmodSync(path.join(root, f), modes[f]); }
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  const worker = (branch, edit) => {
    const wt = path.join(tmp('akron-r14wt-'), 'w');
    git(['worktree', 'add', '-q', '-b', branch, wt]);
    edit(wt);
    git(['add', '-A'], wt); git(['commit', '-qm', branch], wt);
    return { branch, path: wt, gitRoot: root };
  };
  return { root, git, worker };
}

// ---- 1. symlink escape ----
test('a worker symlink pointing outside the repo (absolute or relative) is refused', posix, async () => {
  for (const target of [() => tmp('akron-r14-out-'), () => '../../outside-x']) {
    const outside = tmp('akron-r14-out-');
    const t = target() || outside;
    const { root, worker } = repo({ 'a.txt': 'x\n' });
    const w = worker('w1', (wt) => fs.symlinkSync(t === outside ? outside : t, path.join(wt, 'keys')));
    const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['keys'] });
    assert.equal(r.ok, false);
    assert.match(r.error, /outside the repository/);
    assert.equal(fs.existsSync(path.join(root, 'keys')) || (() => { try { fs.lstatSync(path.join(root, 'keys')); return true; } catch (_) { return false; } })(), false);
  }
});

test('an in-repo symlink is still created', posix, async () => {
  const { root, worker } = repo({ 'a.txt': 'x\n' });
  const w = worker('w1', (wt) => fs.symlinkSync('a.txt', path.join(wt, 'link')));
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['link'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readlinkSync(path.join(root, 'link')), 'a.txt');
});

test('no write goes through a symlinked directory in the repo', posix, async () => {
  const outside = tmp('akron-r14-out-');
  const { root, worker } = repo({ 'a.txt': 'x\n' });
  const w = worker('w1', (wt) => { fs.mkdirSync(path.join(wt, 'keys')); fs.writeFileSync(path.join(wt, 'keys', 'authorized_keys'), 'ssh-rsa AAA\n'); });
  fs.symlinkSync(outside, path.join(root, 'keys')); // the user's tree has a link there
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['keys/authorized_keys'] });
  assert.equal(r.ok, false);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.throws(() => merge3.assertSafeWrite(root, path.join(root, 'keys', 'x')), /symlink/);
});

// ---- 2. restore ----
test('a failed merge restores only touched files, exact mode bits, and removes new directories', posix, async () => {
  const { root, worker } = repo({ 'a.txt': 'one\n', 'c.txt': 'same\n' }, { 'a.txt': 0o600 });
  const outside = tmp('akron-r14-out-');
  const w = worker('w1', (wt) => {
    fs.writeFileSync(path.join(wt, 'a.txt'), 'two\n');
    fs.mkdirSync(path.join(wt, 'newdir', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'newdir', 'deep', 'n.txt'), 'n\n');
    fs.symlinkSync(outside, path.join(wt, 'zbad'));
  });
  const cIno = fs.statSync(path.join(root, 'c.txt')).ino;
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['a.txt', 'c.txt', 'newdir/deep/n.txt', 'zbad'] });
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(fs.statSync(path.join(root, 'a.txt')).mode & 0o7777, 0o600);
  assert.equal(fs.statSync(path.join(root, 'c.txt')).ino, cIno);
  assert.equal(fs.existsSync(path.join(root, 'newdir')), false);
});

// ---- 3. modes ----
test('a user chmod +x survives a content-only change by the worker', posix, async () => {
  const { root, worker } = repo({ 'run.sh': 'echo a\n' });
  const w = worker('w1', (wt) => fs.writeFileSync(path.join(wt, 'run.sh'), 'echo b\n'));
  fs.chmodSync(path.join(root, 'run.sh'), 0o755); // uncommitted
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['run.sh'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(root, 'run.sh'), 'utf8'), 'echo b\n');
  assert.ok(fs.statSync(path.join(root, 'run.sh')).mode & 0o100);
});

test('a worker mode-only change is applied, also where both sides changed the file', posix, async () => {
  const body = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', ''].join('\n');
  const { root, git, worker } = repo({ 'a.sh': body, 'b.sh': body });
  const w = worker('w1', (wt) => {
    fs.chmodSync(path.join(wt, 'a.sh'), 0o755);
    fs.chmodSync(path.join(wt, 'b.sh'), 0o755);
    fs.writeFileSync(path.join(wt, 'b.sh'), body.replace('l1', 'L1'));
  });
  fs.writeFileSync(path.join(root, 'b.sh'), body.replace('l8', 'L8')); git(['commit', '-qam', 'user']);
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['a.sh', 'b.sh'] });
  assert.equal(r.ok, true, r.error);
  assert.ok(fs.statSync(path.join(root, 'a.sh')).mode & 0o100, 'mode only');
  assert.ok(fs.statSync(path.join(root, 'b.sh')).mode & 0o100, 'merged file');
  assert.match(fs.readFileSync(path.join(root, 'b.sh'), 'utf8'), /L1[\s\S]*L8/);
});

// ---- 4. autoCommit ----
test('autoCommit commits only the merged paths, not the user\'s staged work, and paths are literal', async () => {
  const body = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', ''].join('\n');
  const { root, git, worker } = repo({ 'a.txt': body, 'x.txt': 'x\n' });
  const w = worker('w1', (wt) => { fs.writeFileSync(path.join(wt, 'a.txt'), body.replace('l8', 'W8')); fs.writeFileSync(path.join(wt, '[xy].txt'), 'glob\n'); });
  fs.writeFileSync(path.join(root, 'a.txt'), body.replace('l1', 'U1')); // uncommitted: git merge refuses, the per-file path runs
  fs.writeFileSync(path.join(root, 'x.txt'), 'staged change\n'); git(['add', 'x.txt']);
  const results = [{ name: 'w', status: 'done', worktree: { branch: w.branch, path: w.path, gitRoot: root } }];
  const out = await swarm.reconcileWorkerWorktrees(results, root, () => {}, { autoCommit: true });
  assert.equal(out.merged.length, 1, JSON.stringify(out.conflicts));
  const files = git(['show', '--name-only', '--format=', 'HEAD']).trim().split('\n').sort();
  assert.deepEqual(files, ['[xy].txt', 'a.txt']);
  assert.match(git(['diff', '--cached', '--name-only']), /^x\.txt$/m);
});

// ---- 5. worktree-limits release ----
test('discarding or settling a worktree releases its hold', async () => {
  const { root, git } = repo({ 'a.txt': 'x\n' });
  const dir = path.join(tmp('akron-r14wt-'), 'akron-w');
  git(['worktree', 'add', '-q', '-b', 'wl', dir]);
  wl.hold(dir);
  assert.ok(wl._held.has(path.resolve(dir)));
  await swarm.discardWorktree(root, dir, 'wl');
  assert.equal(wl._held.has(path.resolve(dir)), false);
  const dir2 = path.join(tmp('akron-r14wt-'), 'akron-w2');
  git(['worktree', 'add', '-q', '-b', 'wl2', dir2]);
  wl.hold(dir2);
  fs.writeFileSync(path.join(dir2, 'new.txt'), 'x\n');
  const head = git(['rev-parse', 'HEAD']).trim();
  const r = await swarm.settleWorkerWorktree({ gitRoot: root, wtDir: dir2, wtBranch: 'wl2', baseHead: head }, 'w');
  assert.equal(r.discarded, false);
  assert.equal(wl._held.has(path.resolve(dir2)), false, 'a finished worktree is not in use');
});

// ---- 6. markers ----
test('only a real <<< / === / >>> block is a conflict', () => {
  assert.equal(merge3.hasMarkers('// <<<<<<< see docs\ntext\n'), false);
  assert.equal(merge3.hasMarkers('>>>>>>> quote\n'), false);
  assert.equal(merge3.hasMarkers('Title\n=======\n'), false);
  assert.equal(merge3.hasMarkers('=======\n<<<<<<< a\nx\n>>>>>>> b\n'), false, 'out of order');
  assert.equal(merge3.hasMarkers('<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n'), true);
  assert.equal(merge3.hasMarkers('<<<<<<< a\r\nx\r\n=======\r\ny\r\n>>>>>>> b\r\n'), true);
});

// ---- 7. pool ----
test('pool: a failed spare does not delete a newer entry for the same project', async () => {
  const bad = path.join(os.tmpdir(), 'akron-r14-missing-' + Date.now());
  const e1 = pool.refill(bad, { enabled: true });
  const e2 = { dir: 'x', ready: Promise.resolve(null) };
  pool._spares.set(bad, e2);
  await e1.ready;
  assert.equal(pool._spares.get(bad), e2);
  pool._spares.delete(bad);
});

// ---- 8. worktree-safety ----
test('safeRemove and sleepWorktree refuse a sub-folder of a worktree', async () => {
  const { root, git } = repo({ 'a.txt': 'x\n' });
  const dir = path.join(tmp('akron-r14wt-'), 'w');
  git(['worktree', 'add', '-q', '-b', 'sf', dir]);
  fs.mkdirSync(path.join(dir, 'sub'));
  const r = await safety.safeRemove(path.join(dir, 'sub'), { force: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /top folder/);
  const s = await safety.sleepWorktree(path.join(dir, 'sub'), { force: true });
  assert.equal(s.ok, false);
  assert.ok(fs.existsSync(path.join(dir, 'a.txt')));
  const ok = await safety.safeRemove(dir, { force: true });
  assert.equal(ok.ok, true, ok.error);
});

test('wakeWorktree: a path that is a file gives a clear error', async () => {
  const sf = safety.sleepFile();
  assert.ok(sf.startsWith(os.tmpdir()) || sf.startsWith(fs.realpathSync(os.tmpdir())), 'sealed home');
  const dir = tmp('akron-r14-wake-');
  const file = path.join(dir, 'afile');
  fs.writeFileSync(file, 'x');
  fs.mkdirSync(path.dirname(sf), { recursive: true });
  fs.writeFileSync(sf, JSON.stringify([{ path: file, branch: 'b', mainRoot: dir, at: 1 }]));
  const r = await safety.wakeWorktree(file);
  assert.equal(r.ok, false);
  assert.match(r.error, /not a folder|not empty/);
});
