'use strict';
// Plan item 29 (study 02 §9.8): caps for Akron's own worktrees, like Cursor's
// worktreeMaxCount / worktreesGlobalMaxSizeGb (25 worktrees / 50 GB), and the
// one-line worktree notice workers get.
//
// Only Akron's own worktrees are counted or removed: folders named akron-* in the
// folder the caller names (the temp folder), whose `.git` file points into a
// repository's worktrees/ folder. The user's own worktrees are never touched.
// Reclaim goes by last use, oldest first, and never takes a worktree that is in
// use (held by this process, a prepared spare, or touched in the last day) or one
// with uncommitted changes (kept and reported). The branch is left alone, so
// committed work survives; removal is `git worktree remove --force` + prune.
// A leftover whose repository entry is gone (git can no longer use it) is removed
// once it is a week old, or at once when it is a pool spare (never holds work).

const fs = require('fs');
const path = require('path');
const { gitRun } = require('./lanes');

const MAX_COUNT = 25;
const MAX_BYTES = 50 * 1024 * 1024 * 1024;
const RECENT_MS = 24 * 60 * 60 * 1000;
const ORPHAN_MS = 7 * 24 * 60 * 60 * 1000;

const held = new Set();
function hold(dir) { if (dir) held.add(path.resolve(String(dir))); }
function release(dir) { if (dir) held.delete(path.resolve(String(dir))); }

/** The worktree's admin folder (…/.git/worktrees/<name>) from its `.git` file, or ''. */
function gitdirOf(dir) {
  try {
    const f = path.join(dir, '.git');
    if (!fs.lstatSync(f).isFile()) return '';
    const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(f, 'utf8'));
    if (!m) return '';
    const g = path.resolve(dir, m[1].trim());
    return /[\\/]worktrees[\\/][^\\/]+$/.test(g) ? g : '';
  } catch (_) { return ''; }
}

function newestShallow(dir) {
  let t = 0;
  try { t = fs.statSync(dir).mtimeMs; } catch (_) { return 0; }
  try { for (const n of fs.readdirSync(dir)) { try { t = Math.max(t, fs.lstatSync(path.join(dir, n)).mtimeMs); } catch (_) {} } } catch (_) {}
  return t;
}

// Item 70: a worktree is a whole checkout (tens of thousands of files). The
// size walk ran with lstatSync/readdirSync over every one of up to 25 of them,
// 55 s after start-up and daily, freezing the window for seconds on Windows.
// It now runs without blocking, a directory at a time.
async function sizeOf(p, fsp = fs.promises) {
  let st;
  try { st = await fsp.lstat(p); } catch (_) { return 0; } // links (lanes link node_modules) are not followed
  if (!st.isDirectory()) return st.size;
  let names = [];
  try { names = await fsp.readdir(p); } catch (_) { return 0; }
  let total = 0;
  for (let i = 0; i < names.length; i += 64) {
    const sizes = await Promise.all(names.slice(i, i + 64).map((n) => sizeOf(path.join(p, n), fsp))); // eslint-disable-line no-await-in-loop
    for (const v of sizes) total += v;
  }
  return total;
}

/** Akron worktrees in `baseDir`: [{ dir, name, gitdir, orphan, lastUsed }]. */
function list(baseDir) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || !/^akron-/.test(e.name)) continue;
    const dir = path.join(baseDir, e.name);
    const gitdir = gitdirOf(dir);
    if (!gitdir) continue;
    out.push({ dir, name: e.name, gitdir, orphan: !fs.existsSync(gitdir), lastUsed: newestShallow(dir) });
  }
  return out;
}

// Item 70 (round on the installed 1.7.51, 5 Dec): list() reads the whole temp folder at once (38,305 entries on
// the test Mac) and took 1.0–1.5 s on the main thread a minute after every start (housekeeping) and before every
// worker worktree. listAsync() walks it with an async directory handle, a few entries at a time, so the window
// never waits; the result is the same as list().
async function gitdirOfAsync(dir, fsp = fs.promises) {
  try {
    const f = path.join(dir, '.git');
    if (!(await fsp.lstat(f)).isFile()) return '';
    const m = /^gitdir:\s*(.+)\s*$/m.exec(await fsp.readFile(f, 'utf8'));
    if (!m) return '';
    const g = path.resolve(dir, m[1].trim());
    return /[\\/]worktrees[\\/][^\\/]+$/.test(g) ? g : '';
  } catch (_) { return ''; }
}

async function newestShallowAsync(dir, fsp = fs.promises) {
  let t = 0;
  try { t = (await fsp.stat(dir)).mtimeMs; } catch (_) { return 0; }
  try { for (const n of await fsp.readdir(dir)) { try { t = Math.max(t, (await fsp.lstat(path.join(dir, n))).mtimeMs); } catch (_) {} } } catch (_) {} // eslint-disable-line no-await-in-loop
  return t;
}

/** list() without blocking: the same items, read through an async directory handle. */
async function listAsync(baseDir, fsp = fs.promises) {
  const out = [];
  let d;
  try { d = await fsp.opendir(baseDir); } catch (_) { return out; }
  try {
    for await (const e of d) {
      if (!e.isDirectory() || !/^akron-/.test(e.name)) continue;
      const dir = path.join(baseDir, e.name);
      const gitdir = await gitdirOfAsync(dir, fsp);
      if (!gitdir) continue;
      let orphan = true;
      try { await fsp.access(gitdir); orphan = false; } catch (_) {}
      out.push({ dir, name: e.name, gitdir, orphan, lastUsed: await newestShallowAsync(dir, fsp) });
    }
  } catch (_) { /* a folder that vanished while being read: what was read so far */ }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

function spareDirs() {
  try { return new Set([...require('./worktree-pool')._spares.values()].map((s) => s && s.dir && path.resolve(s.dir)).filter(Boolean)); } catch (_) { return new Set(); }
}

async function isDirty(dir) {
  try {
    const out = await gitRun(['status', '--porcelain', '--untracked-files=normal'], { cwd: dir, encoding: 'utf8', timeout: 30000 });
    return String(out).trim() !== '';
  } catch (_) { return true; } // cannot tell: keep it
}

async function removeWorktree(item) {
  const common = path.dirname(path.dirname(item.gitdir)); // …/.git
  try {
    await gitRun(['--git-dir', common, 'worktree', 'remove', '--force', item.dir], { cwd: path.dirname(item.dir), encoding: 'utf8', timeout: 60000 });
  } catch (_) {
    try { await fs.promises.rm(item.dir, { recursive: true, force: true }); } catch (__) {}
  }
  try { await gitRun(['--git-dir', common, 'worktree', 'prune'], { cwd: path.dirname(item.dir), encoding: 'utf8', timeout: 30000 }); } catch (_) {}
  return !fs.existsSync(item.dir);
}

/**
 * Bring Akron's worktrees in `baseDir` under the caps.
 * Returns { count, bytes, removed: [{dir, bytes, why}], keptDirty: [dir], inUse }.
 */
async function reclaim({ baseDir, maxCount = MAX_COUNT, maxBytes = MAX_BYTES, now = Date.now(), recentMs = RECENT_MS, orphanMs = ORPHAN_MS } = {}) {
  const report = { count: 0, bytes: 0, removed: [], keptDirty: [], inUse: 0 };
  if (!baseDir) return report;
  const items = await listAsync(baseDir);
  for (const it of items) it.bytes = await sizeOf(it.dir); // eslint-disable-line no-await-in-loop
  report.count = items.length;
  report.bytes = items.reduce((s, it) => s + it.bytes, 0);
  for (const h of [...held]) if (!fs.existsSync(h)) held.delete(h);
  const spares = spareDirs();
  const inUse = (it) => held.has(path.resolve(it.dir)) || spares.has(path.resolve(it.dir)) || now - it.lastUsed < recentMs;
  report.inUse = items.filter(inUse).length;
  const drop = async (it, why) => {
    if (await removeWorktree(it)) { report.removed.push({ dir: it.dir, bytes: it.bytes, why }); report.count -= 1; report.bytes -= it.bytes; return true; }
    return false;
  };
  // Leftovers git can no longer use, once they are a week old; a pool spare (akron-spare-*, a clean
  // checkout that never holds work) as soon as its repository is gone.
  const held2 = (x) => held.has(path.resolve(x.dir)) || spares.has(path.resolve(x.dir));
  const leftover = (x) => x.orphan && !held2(x) && (/^akron-spare-/.test(x.name) || (!inUse(x) && now - x.lastUsed >= orphanMs));
  for (const it of items.filter(leftover)) {
    try { await fs.promises.rm(it.dir, { recursive: true, force: true }); } catch (_) {} // eslint-disable-line no-await-in-loop
    if (!fs.existsSync(it.dir)) { report.removed.push({ dir: it.dir, bytes: it.bytes, why: 'leftover' }); report.count -= 1; report.bytes -= it.bytes; it.gone = true; }
  }
  const candidates = items.filter((x) => !x.gone && !x.orphan && !inUse(x)).sort((a, b) => a.lastUsed - b.lastUsed);
  for (const it of candidates) {
    if (report.count <= maxCount && report.bytes <= maxBytes) break;
    if (await isDirty(it.dir)) { report.keptDirty.push(it.dir); continue; }
    await drop(it, report.count > maxCount ? 'count' : 'size');
  }
  return report;
}

let pending = null;
/** Before a new worktree: if the count is at the cap, start a reclaim (not awaited). */
function beforeCreate(baseDir, { maxCount = MAX_COUNT, env = process.env } = {}) {
  // Under the test runner the real temp folder is never scanned (tests never touch real data).
  if (env.AKRON_TEST === '1' && env.AKRON_WORKTREE_LIMITS !== '1') return null;
  if (!baseDir || pending) return pending;
  // Counted without blocking (item 70): the caller never awaits this, it only starts the reclaim when needed.
  pending = listAsync(baseDir)
    .then((items) => (items.length < maxCount ? null : reclaim({ baseDir, maxCount: maxCount - 1 })))
    .catch(() => null)
    .finally(() => { pending = null; });
  return pending;
}

/** The line a worker in a worktree gets (Cursor tells its agents the same). */
function notice({ dir, branch } = {}) {
  if (!dir) return '';
  return `WORKTREE: you are working in an Akron worktree, a separate checkout at ${dir}${branch ? ` on branch ${branch}` : ''}. Do not edit files outside it unless the task asks you to, and do not search or edit other worktrees (the user's main checkout or other workers').`;
}

module.exports = { hold, release, list, listAsync, reclaim, beforeCreate, notice, gitdirOf, sizeOf, MAX_COUNT, MAX_BYTES, _held: held };
