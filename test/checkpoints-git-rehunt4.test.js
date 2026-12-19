'use strict';
require('./helpers/seal-home');
// Hunt 12 Dec 2026 (round 4): Bash-step rewind lost edits and deleted files the capped walk had not seen;
// `git checkout <typed name>` reverted a tracked file; dirty files in a subfolder workspace, in names with
// spaces/unicode and in renames were not backed up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ck = require('../electron/checkpoints');
const git = require('../electron/git');

const made = [];
function sh(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
function repo(tag = 'r') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `akron-ck4-${tag}-`));
  made.push(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.invalid');
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}
function commitAll(dir) { sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'c'); }
let n = 0;
const tid = () => `c4-${process.pid}-${++n}`;
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

test('mv of an edited file: rewind restores the edit and removes only the proven-new copy', async () => {
  const dir = repo('mv');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\n');
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\nuncommitted edit\n');
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  fs.renameSync(path.join(dir, 'a.txt'), path.join(dir, 'moved.txt'));
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'orig\nuncommitted edit\n');
  assert.equal(fs.existsSync(path.join(dir, 'moved.txt')), false, 'the moved copy was new, so it goes');
  assert.ok(r.restored.includes(path.join(dir, 'a.txt')));
  assert.deepEqual(r.errors, []);
});

test('mv of a clean tracked file and rm of a dirty one are both restored (sync capture too)', () => {
  const dir = repo('rm');
  fs.writeFileSync(path.join(dir, 'clean.txt'), 'clean\n');
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'v1\n');
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'v2 edited\n');
  const conv = tid();
  const before = ck.captureWorkspaceState(dir);
  fs.renameSync(path.join(dir, 'clean.txt'), path.join(dir, 'clean2.txt'));
  fs.unlinkSync(path.join(dir, 'dirty.txt'));
  ck.snapshotWorkspaceChanges(conv, 't1', dir, before);
  ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.equal(fs.readFileSync(path.join(dir, 'clean.txt'), 'utf8'), 'clean\n');
  assert.equal(fs.readFileSync(path.join(dir, 'dirty.txt'), 'utf8'), 'v2 edited\n');
  assert.equal(fs.existsSync(path.join(dir, 'clean2.txt')), false);
});

test('a tracked 3 MB file shrunk to 5 bytes is rebuilt from its git blob, never deleted', async () => {
  const dir = repo('big');
  const big = Buffer.alloc(3 * 1024 * 1024, 'x');
  fs.writeFileSync(path.join(dir, 'big.log'), big);
  commitAll(dir);
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  fs.writeFileSync(path.join(dir, 'big.log'), 'small');
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.ok(!r.removed.includes(path.join(dir, 'big.log')));
  assert.ok(fs.readFileSync(path.join(dir, 'big.log')).equals(big));
});

test('an untracked over-cap file that is rewritten is skipped (unknown), not unlinked', async () => {
  const dir = repo('bigu');
  fs.writeFileSync(path.join(dir, 'seed.txt'), 's\n');
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'huge.bin'), Buffer.alloc(3 * 1024 * 1024, 'y'));
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  fs.writeFileSync(path.join(dir, 'huge.bin'), 'tiny');
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.equal(fs.readFileSync(path.join(dir, 'huge.bin'), 'utf8'), 'tiny');
  assert.deepEqual(r.removed, []);
  assert.ok(r.skipped.includes(path.join(dir, 'huge.bin')));
});

test('files that landed where the walk could not see (too deep) are never unlinked on rewind', async () => {
  const dir = repo('deep');
  fs.writeFileSync(path.join(dir, 'seed.txt'), 's\n');
  commitAll(dir);
  const deep = path.join(dir, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(deep, 'note.txt'), 'deep note\n');
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  assert.equal(before.stats.listing.has(deep), false, 'a too-deep directory has no listing');
  // The step moves the deep folder up to where the walk looks.
  fs.renameSync(path.join(dir, 'a'), path.join(dir, 'z'));
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.deepEqual(r.removed, [], 'nothing unproven is deleted');
  assert.ok(fs.existsSync(path.join(dir, 'z')), 'the moved folder is left alone');
});

test('a walk cut off by the file limit leaves unlisted folders unknown', async () => {
  const dir = repo('lim');
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), 'x');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'g.txt'), 'x');
  const cut = await ck.listWorkspaceFilesQuickAsync(dir, 3);
  assert.equal(cut.size, 3);
  assert.equal(cut.listing.has(dir), false);
  const full = await ck.listWorkspaceFilesQuickAsync(dir);
  assert.ok(full.listing.has(dir) && full.listing.has(path.join(dir, 'sub')));
});

test('a plainly new file is still removed on rewind', async () => {
  const dir = repo('new');
  fs.writeFileSync(path.join(dir, 'seed.txt'), 's\n');
  commitAll(dir);
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(dir);
  fs.mkdirSync(path.join(dir, 'fresh'));
  fs.writeFileSync(path.join(dir, 'fresh', 'x.txt'), 'x');
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, before);
  const r = ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.ok(r.removed.includes(path.join(dir, 'fresh', 'x.txt')));
});

test('checkoutBranch: a typed file name does not revert the file; "-x" is refused; real and remote branches still switch', async () => {
  const dir = repo('co');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'orig\n');
  commitAll(dir);
  sh(dir, 'branch', 'feat');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'edited\n');
  const bad = await git.checkoutBranch(dir, 'a.txt');
  assert.equal(bad.ok, false);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'edited\n');
  assert.equal((await git.checkoutBranch(dir, '-f')).ok, false);
  const ok = await git.checkoutBranch(dir, 'feat');
  assert.equal(ok.ok, true);
  assert.equal(ok.current, 'feat');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'edited\n');
  // remote-only branch
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ck4-clone-'));
  made.push(clone);
  sh(os.tmpdir(), 'clone', '-q', dir, path.join(clone, 'c'));
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'branch', 'only-remote');
  sh(path.join(clone, 'c'), 'fetch', '-q', 'origin');
  const rem = await git.checkoutBranch(path.join(clone, 'c'), 'only-remote');
  assert.equal(rem.ok, true);
  assert.equal(rem.current, 'only-remote');
});

test('subfolder workspace: dirty files are found against the repo root and backed up', async () => {
  const dir = repo('sub');
  fs.mkdirSync(path.join(dir, 'pkg'));
  fs.writeFileSync(path.join(dir, 'pkg', 'w.txt'), 'one\n');
  fs.writeFileSync(path.join(dir, 'top.txt'), 'top\n');
  commitAll(dir);
  fs.writeFileSync(path.join(dir, 'pkg', 'w.txt'), 'one\nedit\n');
  const sub = path.join(dir, 'pkg');
  for (const mode of ['sync', 'async']) {
    const st = mode === 'sync' ? ck.captureWorkspaceState(sub) : await ck.captureWorkspaceStateAsync(sub);
    assert.deepEqual([...st.preBytes.keys()], [path.join(sub, 'w.txt')], mode);
  }
  const conv = tid();
  const before = await ck.captureWorkspaceStateAsync(sub);
  fs.unlinkSync(path.join(sub, 'w.txt'));
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', sub, before);
  ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.equal(fs.readFileSync(path.join(sub, 'w.txt'), 'utf8'), 'one\nedit\n');
});

test('names with spaces and unicode, and both ends of a rename, are backed up', async () => {
  const dir = repo('uni');
  fs.writeFileSync(path.join(dir, 'old name.txt'), 'content\n');
  fs.writeFileSync(path.join(dir, 'café.txt'), 'c\n');
  commitAll(dir);
  sh(dir, 'mv', 'old name.txt', 'new naïve é.txt');
  fs.writeFileSync(path.join(dir, 'new naïve é.txt'), 'content\nmore\n');
  fs.writeFileSync(path.join(dir, 'café.txt'), 'c\nedit\n');
  const st = await ck.captureWorkspaceStateAsync(dir);
  assert.ok(st.dirty.has(path.join(dir, 'old name.txt')), 'old end of the rename');
  assert.ok(st.dirty.has(path.join(dir, 'new naïve é.txt')), 'new end of the rename');
  assert.ok(st.preBytes.has(path.join(dir, 'new naïve é.txt')));
  assert.ok(st.preBytes.has(path.join(dir, 'café.txt')));
  const parsed = git.parsePorcelainZ(sh(dir, 'status', '--porcelain=v1', '-z'));
  const rn = parsed.find((p) => p.dest === 'new naïve é.txt');
  assert.equal(rn.orig, 'old name.txt');
  const conv = tid();
  fs.unlinkSync(path.join(dir, 'café.txt'));
  fs.unlinkSync(path.join(dir, 'new naïve é.txt'));
  await ck.snapshotWorkspaceChangesAsync(conv, 't1', dir, st);
  ck.restore(conv, ck.listCheckpoints(conv)[0].id);
  assert.equal(fs.readFileSync(path.join(dir, 'café.txt'), 'utf8'), 'c\nedit\n');
  assert.equal(fs.readFileSync(path.join(dir, 'new naïve é.txt'), 'utf8'), 'content\nmore\n');
});
