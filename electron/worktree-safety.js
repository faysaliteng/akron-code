'use strict';
// Item 57k: safe delete and sleep for worktrees. Before a worktree folder goes, look at what
// would be lost with it: changed files, untracked files, and ignored files that cannot be made
// again (a .env, a local database), as opposed to ones that can (node_modules, dist, caches).
// Commits are never lost: the branch stays. "Sleep" removes the checkout but keeps the branch
// and remembers the folder, so "Wake" puts it back where it was. Idea from Orca (MIT); our own code.
//
// All git calls are asynchronous with a time limit, and the main checkout is never removed.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const dataDir = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const sleepFile = () => path.join(dataDir(), 'worktrees-asleep.json');

// Ignored files that a build or an install makes again.
const REGENERABLE = [
  /(^|\/)node_modules(\/|$)/, /(^|\/)(dist|build|out|target|coverage|\.next|\.nuxt|\.svelte-kit|\.turbo|\.parcel-cache|\.cache|\.vite|\.gradle|\.dart_tool|\.expo|DerivedData|Pods)(\/|$)/,
  /(^|\/)(__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.venv|venv|\.eggs)(\/|$)/, /\.egg-info(\/|$)/,
  /\.(log|pyc|pyo|o|obj|class|tsbuildinfo)$/, /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/, /(^|\/)npm-debug\.log/, /(^|\/)yarn-error\.log/,
];

function git(args, cwd, timeout = 30000) { return require('./git-turns').inTurn(args, cwd, (a) => gitOnce(a, cwd, timeout), (r) => (r.ok ? '' : r.err || 'failed')); }
function gitOnce(args, cwd, timeout) {
  return new Promise((resolve) => {
    execFile('git', require('./git-safe').gitArgsFor(args, cwd), { cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String((stderr || (err && err.message)) || '') });
    });
  });
}

// The native realpath first: on Windows only it expands 8.3 short names (a TEMP folder with a LONGNA~1 part, where
// Akron makes its worktrees) and the true letter case, while `git rev-parse --show-toplevel` prints the long form, so the
// JS one left the two different and every Delete / Sleep of such a worktree was refused as "only a folder inside it".
const real = (p) => {
  try { return (fs.realpathSync.native || fs.realpathSync)(p); } catch (_) { /* the JS walk, then the plain path */ }
  try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); }
};

/** `git status --porcelain=v1 -z --ignored=matching` output -> { changed, untracked, ignored } (paths). */
function parseStatus(raw) {
  const out = { changed: [], untracked: [], ignored: [] };
  const parts = String(raw || '').split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const e = parts[i];
    if (!e || e.length < 4) continue;
    const xy = e.slice(0, 2);
    const p = e.slice(3);
    if (xy === '??') out.untracked.push(p);
    else if (xy === '!!') out.ignored.push(p);
    else {
      out.changed.push(p);
      if (xy[0] === 'R' || xy[0] === 'C') i += 1; // the rename's old path follows
    }
  }
  return out;
}

const isRegenerable = (p) => REGENERABLE.some((re) => re.test(String(p).replace(/\\/g, '/')));

/** What a check found -> whether removing is safe, and the reasons in plain words. */
function verdict(c) {
  const reasons = [];
  if (c.primary) reasons.push('This is the main checkout; it is never removed.');
  if (c.changed.length) reasons.push(`${c.changed.length} changed file${c.changed.length === 1 ? '' : 's'} not committed`);
  if (c.untracked.length) reasons.push(`${c.untracked.length} new file${c.untracked.length === 1 ? '' : 's'} not in git`);
  // Detached HEAD: commits made there are on no branch, so removing the folder leaves them only in the reflog.
  if (!c.primary && !c.branch && c.orphanCommits > 0) reasons.push(`${c.orphanCommits} commit${c.orphanCommits === 1 ? '' : 's'} on no branch (detached HEAD); put them on a branch first`);
  if (c.ignoredKeep.length) reasons.push(`${c.ignoredKeep.length} ignored file${c.ignoredKeep.length === 1 ? '' : 's'} that cannot be made again (${c.ignoredKeep.slice(0, 3).join(', ')}${c.ignoredKeep.length > 3 ? ', …' : ''})`);
  return { safe: !reasons.length, reasons };
}

/** Look at a worktree before it goes. */
async function checkWorktree(dir) {
  const abs = path.resolve(String(dir || ''));
  if (!dir || !fs.existsSync(abs)) return { ok: false, error: 'That worktree folder does not exist.' };
  const top = await git(['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], abs);
  if (!top.ok) return { ok: false, error: 'Not a git worktree.' };
  const [topDir, gitDir, commonDir] = top.out.split('\n').map((s) => s.trim());
  const resolveIn = (p) => real(path.isAbsolute(p) ? p : path.join(abs, p));
  const primary = resolveIn(gitDir) === resolveIn(commonDir);
  const common = resolveIn(commonDir);
  const mainRoot = path.basename(common) === '.git' ? path.dirname(common) : common;
  const [st, br, unpushed, orphan] = await Promise.all([
    git(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all'], abs),
    git(['rev-parse', '--abbrev-ref', 'HEAD'], abs),
    git(['rev-list', '--count', 'HEAD', '--not', '--remotes'], abs),
    git(['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes', '--tags'], abs),
  ]);
  // A status or history check that failed (timeout, too much output, a held index lock) never reads as
  // "nothing to lose" (round 22): the caller refuses instead of force-removing.
  if (!st.ok) return { ok: false, error: 'Could not check the worktree for unsaved work' + (st.err ? ': ' + String(st.err).trim().slice(0, 200) : '') + '. Nothing was removed.' };
  if (!unpushed.ok || !orphan.ok) {
    if (!/unknown revision|ambiguous argument 'HEAD'|bad revision 'HEAD'/i.test(String((unpushed.err || '') + (orphan.err || '')))) {
      return { ok: false, error: 'Could not check the worktree for unpushed commits. Nothing was removed.' };
    }
  }
  const s = parseStatus(st.out);
  const ignoredKeep = s.ignored.filter((p) => !isRegenerable(p));
  const ignoredRegen = s.ignored.filter((p) => isRegenerable(p));
  const res = {
    ok: true,
    path: real(topDir || abs),
    // The folder asked about must be the worktree's own top level, not a sub-folder of it.
    isTop: real(abs) === real(topDir || abs),
    mainRoot,
    branch: br.ok ? br.out.trim().replace(/^HEAD$/, '') : '',
    primary,
    changed: s.changed,
    untracked: s.untracked,
    ignoredKeep,
    ignoredRegen,
    // Commits on no remote: kept on the branch, but worth a word before the folder goes.
    unpushed: unpushed.ok ? Number(unpushed.out.trim()) || 0 : 0,
    orphanCommits: orphan.ok ? Number(orphan.out.trim()) || 0 : 0,
  };
  return { ...res, ...verdict(res) };
}

/**
 * Remove a worktree. Refuses when the check finds something that would be lost, unless
 * `force` (the user saw the list and said yes). The branch is kept.
 */
async function safeRemove(dir, { force = false } = {}) {
  const c = await checkWorktree(dir);
  if (!c.ok) return c;
  if (c.primary) return { ok: false, error: 'This is the main checkout; it is never removed.', check: c };
  if (!c.isTop) return { ok: false, error: `${c.path} is the worktree's top folder; ${path.resolve(String(dir))} is only a folder inside it, so nothing was removed.`, check: c };
  if (!c.safe && !force) return { ok: false, needsConfirm: true, check: c };
  const args = ['worktree', 'remove', ...(force || c.ignoredKeep.length || c.ignoredRegen.length ? ['--force'] : []), c.path];
  const r = await git(args, c.mainRoot, 120000);
  if (!r.ok) return { ok: false, error: r.err.trim() || 'git worktree remove failed', check: c };
  return { ok: true, removed: c.path, branch: c.branch, check: c };
}

function readSleeping() {
  try {
    const v = JSON.parse(fs.readFileSync(sleepFile(), 'utf8'));
    return Array.isArray(v) ? v.filter((x) => x && x.path && x.branch && x.mainRoot) : [];
  } catch (_) { return []; }
}

function writeSleeping(list) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    const tmp = sleepFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, sleepFile());
  } catch (_) {}
}

/** The main checkout of the repository a folder is in (any of its worktrees works). */
async function mainRootOf(dir) {
  const r = await git(['rev-parse', '--git-common-dir'], path.resolve(String(dir)));
  if (!r.ok) return real(dir);
  const raw = r.out.trim();
  const common = real(path.isAbsolute(raw) ? raw : path.join(path.resolve(String(dir)), raw));
  return path.basename(common) === '.git' ? path.dirname(common) : common;
}

/** Sleeping worktrees, optionally only those of the repository `dir` is in. */
async function listSleeping(dir) {
  const all = readSleeping();
  if (!dir) return all;
  const want = await mainRootOf(dir);
  return all.filter((x) => real(x.mainRoot) === want);
}

/**
 * Sleep: remove the checkout, keep the branch, remember where it was. Needs a branch (a
 * detached HEAD would be lost) and the same check as delete.
 */
async function sleepWorktree(dir, { force = false, now = Date.now() } = {}) {
  const c = await checkWorktree(dir);
  if (!c.ok) return c;
  if (c.primary) return { ok: false, error: 'The main checkout cannot sleep.', check: c };
  if (!c.isTop) return { ok: false, error: `${c.path} is the worktree's top folder; ${path.resolve(String(dir))} is only a folder inside it, so it was not put to sleep.`, check: c };
  if (!c.branch) return { ok: false, error: 'This worktree is on a detached HEAD; put it on a branch first so nothing is lost.', check: c };
  const r = await safeRemove(dir, { force });
  if (!r.ok) return r;
  const list = readSleeping().filter((x) => real(x.path) !== real(c.path) && x.path !== c.path);
  list.unshift({ path: c.path, branch: c.branch, mainRoot: c.mainRoot, at: now });
  writeSleeping(list.slice(0, 200));
  return { ok: true, sleeping: { path: c.path, branch: c.branch, mainRoot: c.mainRoot, at: now } };
}

/** Wake: check the branch out again in the same folder. */
async function wakeWorktree(dir) {
  const list = readSleeping();
  const want = path.resolve(String(dir || ''));
  const entry = list.find((x) => x.path === want || real(x.path) === real(want));
  if (!entry) return { ok: false, error: 'That worktree is not asleep.' };
  if (fs.existsSync(entry.path)) {
    let names;
    try { names = fs.readdirSync(entry.path); } catch (e) { return { ok: false, error: `${entry.path} already exists and is not a folder (${String((e && e.code) || 'unreadable')}); move it away first.` }; }
    if (names.length) return { ok: false, error: `${entry.path} already exists and is not empty.` };
  }
  await git(['worktree', 'prune'], entry.mainRoot);
  const r = await git(['worktree', 'add', entry.path, entry.branch], entry.mainRoot, 300000);
  if (!r.ok) return { ok: false, error: r.err.trim() || 'git worktree add failed' };
  // Re-read: a sleepWorktree may have finished during the slow `git worktree add` above.
  writeSleeping(readSleeping().filter((x) => !(x.path === entry.path || real(x.path) === real(entry.path))));
  return { ok: true, path: entry.path, branch: entry.branch };
}

module.exports = { parseStatus, isRegenerable, verdict, checkWorktree, safeRemove, sleepWorktree, wakeWorktree, listSleeping, mainRootOf, sleepFile };
