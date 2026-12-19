'use strict';
// Item 46k: merge a chat's worktree branch back into the branch the main checkout is on.
// Refuses, with plain words, when anything could be lost or mixed in: uncommitted work in the
// worktree or in the main checkout, a detached HEAD, or the main checkout itself. A merge that
// conflicts is aborted at once, so the main checkout is left exactly as it was, and the
// conflicting files are listed. Nothing is pushed and the worktree and its branch are kept.

const { execFile } = require('child_process');
const { checkWorktree } = require('./worktree-safety');

const GIT_ENV = { ...process.env, GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', GIT_TERMINAL_PROMPT: '0' };

function git(args, cwd, timeout = 60000) {
  return new Promise((resolve) => {
    execFile('git', require('./git-safe').gitArgsFor(args, cwd), { cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: GIT_ENV }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String((stderr || (err && err.message)) || '') });
    });
  });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What a merge of `dir`'s branch into the main checkout would do, without changing anything. */
async function mergePreview(dir) {
  const c = await checkWorktree(dir);
  if (!c.ok) return c;
  if (c.primary) return { ok: false, reason: 'primary', error: 'This chat works in the main checkout, so there is nothing to merge back.' };
  if (!c.branch) return { ok: false, reason: 'detached', error: 'This worktree is not on a branch (detached HEAD), so it cannot be merged.' };
  const m = await checkWorktree(c.mainRoot);
  if (!m.ok) return { ok: false, error: m.error || 'The main checkout could not be read.' };
  if (!m.branch) return { ok: false, reason: 'main-detached', error: 'The main checkout is not on a branch (detached HEAD).' };
  if (m.branch === c.branch) return { ok: false, reason: 'same-branch', error: `The main checkout is already on ${c.branch}.` };
  const ahead = await git(['rev-list', '--count', `${m.branch}..${c.branch}`], c.mainRoot);
  const behind = await git(['rev-list', '--count', `${c.branch}..${m.branch}`], c.mainRoot);
  const res = {
    ok: true,
    path: c.path,
    mainRoot: c.mainRoot,
    branch: c.branch,
    into: m.branch,
    ahead: ahead.ok ? Number(ahead.out.trim()) || 0 : 0,
    behind: behind.ok ? Number(behind.out.trim()) || 0 : 0,
    uncommitted: c.changed.length + c.untracked.length,
    mainUncommitted: m.changed.length,
  };
  const blockers = [];
  if (res.uncommitted) blockers.push(`${plural(res.uncommitted, 'file')} in this worktree ${res.uncommitted === 1 ? 'is' : 'are'} not committed. Commit ${res.uncommitted === 1 ? 'it' : 'them'} first (or ask the agent to), then merge.`);
  if (res.mainUncommitted) blockers.push(`The main checkout (${m.branch}) has ${plural(res.mainUncommitted, 'uncommitted change')}. Commit or stash ${res.mainUncommitted === 1 ? 'it' : 'them'} there first.`);
  return { ...res, canMerge: !blockers.length && res.ahead > 0, blockers, upToDate: res.ahead === 0 };
}

// One merge at a time. Two merges started together (a double click on Merge, two chats on worktrees
// of the same repository) both passed the preview and then ran `git merge` in the same main checkout
// at once; the second one tripped over the first's half-written index and left the main checkout with
// the merged files staged as deleted. Queued, the second one sees the first's result.
// The queue is joined before anything is awaited, so merges run in the order they were asked for
// (keying it by the main checkout needed an awaited preview first, and then two calls could swap
// places: the release runner's Linux test saw the second click do the merge). Merges are rare, so one
// queue for every repository costs nothing.
let mergeChain = Promise.resolve();

/** Merge `dir`'s branch into the branch checked out in the main checkout (a merge commit, never a push). */
async function mergeWorktree(dir) {
  const run = mergeChain.then(() => mergeNow(dir));
  mergeChain = run.catch(() => {});
  return run;
}

async function mergeNow(dir) {
  const p = await mergePreview(dir);
  if (!p.ok) return p;
  if (p.blockers.length) return { ok: false, reason: 'uncommitted', error: p.blockers.join(' '), preview: p };
  if (p.upToDate) return { ok: true, upToDate: true, branch: p.branch, into: p.into, commits: 0, preview: p };
  const msg = `Merge branch '${p.branch}' into ${p.into}`;
  const r = await git(['merge', '--no-ff', '--no-edit', '-m', msg, p.branch], p.mainRoot, 120000);
  if (!r.ok) {
    const u = await git(['diff', '--name-only', '--diff-filter=U'], p.mainRoot);
    const files = u.ok ? u.out.split('\n').map((s) => s.trim()).filter(Boolean) : [];
    await git(['merge', '--abort'], p.mainRoot);
    if (files.length) {
      return { ok: false, reason: 'conflict', conflict: true, files, error: `${p.branch} and ${p.into} both changed ${files.length === 1 ? files[0] : plural(files.length, 'file')}. The merge was stopped and ${p.into} is unchanged; bring ${p.into} into this worktree, fix the conflict here, commit, then merge again.`, preview: p };
    }
    return { ok: false, reason: 'git', error: (r.err.trim().split('\n').slice(-3).join(' ') || 'git merge failed') + ` (${p.into} is unchanged)`, preview: p };
  }
  const head = await git(['rev-parse', '--short', 'HEAD'], p.mainRoot);
  return { ok: true, branch: p.branch, into: p.into, commits: p.ahead, commit: head.ok ? head.out.trim() : '', mainRoot: p.mainRoot, preview: p };
}

module.exports = { mergePreview, mergeWorktree };
