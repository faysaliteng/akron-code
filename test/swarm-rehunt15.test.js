'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 15, swarm merge/worktree: retargeted symlinks stay links, restore is exact and never silent, wake keeps
// a concurrent sleep entry.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const merge3 = require('../electron/swarm-merge3');
const safety = require('../electron/worktree-safety');

const MADE = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); MADE.push(d); return d; };
test.after(() => { for (const d of MADE) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });
const posix = { skip: process.platform === 'win32' };
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; } };

function repo(setup) {
  const root = tmp('akron-r15-');
  const git = (args, cwd = root) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  setup(root);
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  const worker = (branch, edit) => {
    const wt = path.join(tmp('akron-r15wt-'), 'w');
    git(['worktree', 'add', '-q', '-b', branch, wt]);
    edit(wt);
    git(['add', '-A'], wt); git(['commit', '-qm', branch], wt);
    return { branch, path: wt, gitRoot: root };
  };
  return { root, git, worker };
}

test('a worker that retargets a symlink gets a symlink, not a regular file (2-way)', posix, async () => {
  const { root, worker } = repo((r) => { fs.writeFileSync(path.join(r, 'a.txt'), 'a\n'); fs.writeFileSync(path.join(r, 'b.txt'), 'b\n'); fs.symlinkSync('a.txt', path.join(r, 'lnk')); });
  const w = worker('w1', (wt) => { fs.rmSync(path.join(wt, 'lnk')); fs.symlinkSync('b.txt', path.join(wt, 'lnk')); });
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['lnk'] });
  assert.equal(r.ok, true, r.error);
  assert.ok(isLink(path.join(root, 'lnk')));
  assert.equal(fs.readlinkSync(path.join(root, 'lnk')), 'b.txt');
});

test('a retargeted symlink to outside the repo is still refused; the old link stays', posix, async () => {
  const { root, worker } = repo((r) => { fs.writeFileSync(path.join(r, 'a.txt'), 'a\n'); fs.symlinkSync('a.txt', path.join(r, 'lnk')); });
  const w = worker('w1', (wt) => { fs.rmSync(path.join(wt, 'lnk')); fs.symlinkSync('../../elsewhere', path.join(wt, 'lnk')); });
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['lnk'] });
  assert.equal(r.ok, false);
  assert.match(r.error, /outside the repository/);
  assert.equal(fs.readlinkSync(path.join(root, 'lnk')), 'a.txt');
});

test('a symlink changed on both sides fails cleanly instead of writing marker text as a link', posix, async () => {
  const { root, worker } = repo((r) => { for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(r, n + '.txt'), n); fs.symlinkSync('a.txt', path.join(r, 'lnk')); });
  const w = worker('w1', (wt) => { fs.rmSync(path.join(wt, 'lnk')); fs.symlinkSync('b.txt', path.join(wt, 'lnk')); });
  fs.rmSync(path.join(root, 'lnk')); fs.symlinkSync('c.txt', path.join(root, 'lnk'));
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['lnk'] });
  assert.equal(r.ok, false);
  assert.equal(fs.readlinkSync(path.join(root, 'lnk')), 'c.txt');
});

test('failed merge restores a read-only (0444) file and reports no restore error', posix, async () => {
  const { root, worker } = repo((r) => { fs.writeFileSync(path.join(r, 'ro.txt'), 'l1\nl2\nl3\n'); fs.writeFileSync(path.join(r, 'z.txt'), 'z\n'); });
  const w = worker('w1', (wt) => { fs.writeFileSync(path.join(wt, 'ro.txt'), 'l1\nl2\nl3\nworker\n'); fs.writeFileSync(path.join(wt, 'z.txt'), 'w\n'); });
  fs.chmodSync(path.join(root, 'ro.txt'), 0o444);
  fs.writeFileSync(path.join(root, 'z.txt'), 'user\n'); // conflict on z (no resolver) forces rollback after ro merged
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['ro.txt', 'z.txt'] });
  assert.equal(r.ok, false);
  assert.equal(r.restoreErrors, undefined, JSON.stringify(r.restoreErrors));
  assert.equal(fs.readFileSync(path.join(root, 'ro.txt'), 'utf8'), 'l1\nl2\nl3\n');
  assert.equal(fs.statSync(path.join(root, 'ro.txt')).mode & 0o777, 0o444);
});

test('failed merge puts back the user\'s symlink that pointed outside the repo', posix, async () => {
  const { root, worker } = repo((r) => { fs.mkdirSync(path.join(r, 'sub')); fs.writeFileSync(path.join(r, 'sub', 'x'), '1\n'); fs.writeFileSync(path.join(r, 'z.txt'), 'z\n'); });
  const w = worker('w1', (wt) => { fs.writeFileSync(path.join(wt, 'sub', 'x'), '2\n'); fs.writeFileSync(path.join(wt, 'z.txt'), 'w\n'); });
  // the user replaced sub/x with a link to something outside the repo (uncommitted); worker changed the file
  const outside = tmp('akron-r15-out-');
  fs.rmSync(path.join(root, 'sub', 'x')); fs.symlinkSync(outside, path.join(root, 'sub', 'x'));
  fs.writeFileSync(path.join(root, 'z.txt'), 'user\n');
  const r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['sub/x', 'z.txt'] });
  assert.equal(r.ok, false);
  assert.ok(isLink(path.join(root, 'sub', 'x')), 'link must be back: ' + r.error);
  assert.equal(fs.readlinkSync(path.join(root, 'sub', 'x')), outside);
});

test('a restore that truly cannot happen is reported in restoreErrors', posix, async () => {
  const { root, worker } = repo((r) => { fs.mkdirSync(path.join(r, 'd')); fs.writeFileSync(path.join(r, 'd', 'f.txt'), 'a\n'); fs.writeFileSync(path.join(r, 'z.txt'), 'z\n'); });
  const w = worker('w1', (wt) => { fs.writeFileSync(path.join(wt, 'd', 'f.txt'), 'b\n'); fs.writeFileSync(path.join(wt, 'z.txt'), 'w\n'); });
  fs.writeFileSync(path.join(root, 'z.txt'), 'user\n');
  const ow = fs.writeFileSync, orn = fs.renameSync;
  let renames = 0;
  const bad = () => { const e = new Error('EIO: simulated'); e.code = 'EIO'; return e; };
  // the merge's own atomic write (first rename onto f.txt) works; the in-place restore and the fallback rename fail
  fs.writeFileSync = function (p, ...a) { if (String(p).endsWith(path.join('d', 'f.txt'))) throw bad(); return ow.call(this, p, ...a); };
  fs.renameSync = function (from, to) { if (String(to).endsWith(path.join('d', 'f.txt')) && ++renames > 1) throw bad(); return orn.call(this, from, to); };
  let r;
  try { r = await merge3.mergeBranchFiles(root, { branch: w.branch, files: ['d/f.txt', 'z.txt'] }); } finally { fs.writeFileSync = ow; fs.renameSync = orn; }
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.restoreErrors) && r.restoreErrors.some((x) => x.file === 'd/f.txt'), JSON.stringify(r));
  assert.match(r.error, /COULD NOT RESTORE/);
});

test('wakeWorktree keeps a sleep entry written while git worktree add was running', async () => {
  const { root, git } = repo((r) => fs.writeFileSync(path.join(r, 'a.txt'), 'a\n'));
  git(['branch', 'bw']);
  const dir = path.join(tmp('akron-r15-wake-'), 'wt');
  const sf = safety.sleepFile();
  fs.mkdirSync(path.dirname(sf), { recursive: true });
  fs.writeFileSync(sf, JSON.stringify([{ path: dir, branch: 'bw', mainRoot: root, at: 1 }]));
  const p = safety.wakeWorktree(dir); // runs synchronously up to its first await (git prune)
  const other = { path: path.join(root, 'other-asleep'), branch: 'ob', mainRoot: root, at: 2 };
  fs.writeFileSync(sf, JSON.stringify([other, { path: dir, branch: 'bw', mainRoot: root, at: 1 }]));
  const r = await p;
  assert.equal(r.ok, true, r.error);
  const left = JSON.parse(fs.readFileSync(sf, 'utf8'));
  assert.deepEqual(left.map((x) => x.path), [other.path]);
});
