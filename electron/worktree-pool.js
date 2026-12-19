'use strict';
// Prepared worktrees (item 35; Orca and Cloudroom keep spare worktrees ready
// so a parallel agent starts at once, docs/teardown/orca/01 §4).
//
// `git worktree add` checks out every tracked file: seconds on a small repo, a
// minute or more on a big one, and every Swarm worker or isolated sub-agent
// waited for it. The pool keeps one spare worktree per project, made in the
// background with a detached HEAD. Taking it only switches it to the new
// branch at the wanted commit (`checkout -B`, which rewrites only the files
// that differ), then a new spare is made in the background.
//
// Spares live in the temp folder as akron-spare-*, are never handed out dirty,
// and are removed when Akron quits. All git calls are asynchronous with a time
// limit (a git that never returns must not freeze the main process).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { gitRun } = require('./lanes');

const MAX_PROJECTS = 3;
const spares = new Map(); // gitRoot -> { dir, ready: Promise<string|null> }
let takeWaitMs = 2000;
const stats = { taken: 0, reused: 0, made: 0 };

function spareDirFor(gitRoot) {
  const slug = path.basename(gitRoot).replace(/[^\w.-]+/g, '-').slice(0, 24) || 'repo';
  return path.join(os.tmpdir(), `akron-spare-${slug}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
}

async function addWorktree(gitRoot, dir, branch, base) {
  const args = branch ? ['worktree', 'add', '-b', branch, dir, base || 'HEAD'] : ['worktree', 'add', '--detach', dir, base || 'HEAD'];
  await gitRun(args, { cwd: gitRoot, encoding: 'utf8', timeout: 300000 });
  return dir;
}

/** Start making a spare for this project (no-op if one exists or is on its way). */
// On by default; off with AKRON_WORKTREE_POOL=0. Under the test runner (AKRON_TEST=1)
// it is off unless a test sets AKRON_WORKTREE_POOL=1, so test repos leave no spares behind.
function poolEnabled(env = process.env) {
  if (env.AKRON_WORKTREE_POOL === '0') return false;
  if (env.AKRON_TEST === '1') return env.AKRON_WORKTREE_POOL === '1';
  return true;
}

function refill(gitRoot, { enabled = poolEnabled() } = {}) {
  if (!enabled || !gitRoot || spares.has(gitRoot)) return spares.get(gitRoot) || null;
  if (spares.size >= MAX_PROJECTS) {
    const oldest = spares.keys().next().value;
    discard(oldest);
  }
  const dir = spareDirFor(gitRoot);
  const entry = { dir, ready: null };
  entry.ready = addWorktree(gitRoot, dir).then(() => { stats.made++; return dir; }).catch(() => { if (spares.get(gitRoot) === entry) spares.delete(gitRoot); return null; });
  spares.set(gitRoot, entry);
  return entry;
}

async function isClean(dir) {
  try {
    const out = await gitRun(['status', '--porcelain', '--untracked-files=normal'], { cwd: dir, encoding: 'utf8', timeout: 60000 });
    return String(out).trim() === '';
  } catch (_) { return false; }
}

/**
 * A worktree for `branch` at `base` (default HEAD): the prepared spare when one
 * is ready and clean, otherwise a fresh `git worktree add`. A new spare is
 * started either way. Returns { dir, reused }.
 */
async function take({ gitRoot, branch, base = 'HEAD', dir = null, refillAfter = true }) {
  if (!gitRoot || !branch) throw new Error('gitRoot and branch required');
  stats.taken++;
  const commit = String(await gitRun(['rev-parse', base], { cwd: gitRoot, encoding: 'utf8', timeout: 30000 })).trim();
  const entry = spares.get(gitRoot);
  let out = null;
  if (entry) {
    spares.delete(gitRoot);
    const ready = await Promise.race([entry.ready, new Promise((r) => setTimeout(() => r(null), takeWaitMs))]);
    // A spare that finishes after the wait is no longer tracked: remove it when it lands.
    if (!ready) Promise.resolve(entry.ready).then((d) => d && removeDir(gitRoot, d)).catch(() => {});
    if (ready && fs.existsSync(ready) && await isClean(ready)) {
      try {
        await gitRun(['checkout', '-q', '-B', branch, commit], { cwd: ready, encoding: 'utf8', timeout: 120000 });
        stats.reused++;
        out = { dir: ready, reused: true };
      } catch (_) { removeDir(gitRoot, ready); }
    } else if (ready) removeDir(gitRoot, ready);
  }
  if (!out) {
    let target = dir || path.join(os.tmpdir(), `akron-${branch.replace(/[\\/]+/g, '-')}-${Math.random().toString(36).slice(2, 6)}`);
    if (fs.existsSync(target)) target = `${target}-${Date.now().toString(36)}`;
    out = { dir: await addWorktree(gitRoot, target, branch, commit), reused: false };
  }
  if (refillAfter) refill(gitRoot);
  return out;
}

function removeDir(gitRoot, dir) {
  gitRun(['worktree', 'remove', '--force', dir], { cwd: gitRoot, encoding: 'utf8', timeout: 60000 }).catch(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
}

function discard(gitRoot) {
  const entry = spares.get(gitRoot);
  if (!entry) return;
  spares.delete(gitRoot);
  Promise.resolve(entry.ready).then((dir) => { if (dir) removeDir(gitRoot, dir); });
}

/** Remove every spare (on quit). Waits for spares still being made. */
async function drain() {
  const all = [...spares.entries()];
  spares.clear();
  await Promise.all(all.map(async ([gitRoot, entry]) => {
    const dir = await Promise.resolve(entry.ready).catch(() => null);
    if (!dir) return;
    try { await gitRun(['worktree', 'remove', '--force', dir], { cwd: gitRoot, encoding: 'utf8', timeout: 60000 }); } catch (_) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (__) {}
    }
  }));
}

module.exports = { _setTakeWaitMs(ms) { takeWaitMs = ms; }, take, refill, drain, discard, poolEnabled, stats, _spares: spares, MAX_PROJECTS };
