'use strict';
// Two `git worktree add` in one repository at the same moment: git writes the new worktree's notes
// (.git/worktrees/<name>/commondir, gitdir, HEAD) one after the other, and a git that looks through all worktrees in
// between dies with "failed to read .git/worktrees/<other>/commondir". It hit about 1 of 260 (git 2.54): one Swarm
// worker of two did not start (found by a test on GitHub, 31 Dec 2026). So here:
//   - worktrees of one repository are made one after the other;
//   - a git command that met somebody else's half-made worktree (another Akron window, a terminal) is asked again.
const path = require('path');

const HALF_MADE = /failed to read [^\n]*worktrees[\\/][^\n]*[\\/](?:commondir|gitdir|HEAD)\b/i;
const LOCKED = /could not lock config file|unable to create '[^'\n]*[\\/](?:config|packed-refs|refs[\\/][^'\n]*)\.lock'/i; // only for `git worktree`, which may be asked twice
const TRIES = 8;
const last = new Map(); // common .git folder -> the last worktree being made there

const isAdd = (args) => Array.isArray(args) && args[0] === 'worktree' && args[1] === 'add';
const stderrOf = (e) => String((e && (e.stderr || e.message)) || '');

function repoKey(cwd) {
  try { const d = require('./git-safe').findGitDirs(cwd); if (d && d.commonDir) return path.resolve(d.commonDir); } catch (_) {}
  return path.resolve(String(cwd || '.'));
}

/** `worktree add -b <branch> <dir> [<start>]` when the first, half-way try has already made the branch: check that branch out. */
function withBranchThere(args) {
  const i = args.indexOf('-b');
  if (i < 2 || !args[i + 1]) return null;
  const rest = args.slice(2, i).concat(args.slice(i + 2)).filter((a) => a !== '--track' && a !== '--no-track');
  const dir = rest.find((a) => !String(a).startsWith('-'));
  return dir ? ['worktree', 'add', dir, args[i + 1]] : null;
}

async function again(args, once, errorOf) {
  let now = args;
  let met = false; // a half-made worktree was met: a branch that is there now is our own
  for (let n = 1; ; n++) {
    let r, e = null, text;
    try { r = await once(now); text = errorOf ? String(errorOf(r) || '') : ''; } catch (x) { e = x; text = stderrOf(x); }
    if (!e && !text) return r;
    if (n < TRIES && (HALF_MADE.test(text) || (args[0] === 'worktree' && LOCKED.test(text)))) { met = true; await new Promise((ok) => setTimeout(ok, 10 * n + Math.random() * 20)); continue; }
    const own = n < TRIES && met && now === args && isAdd(args) && /already exists/i.test(text) ? withBranchThere(args) : null;
    if (own) { now = own; continue; }
    if (e) throw e;
    return r;
  }
}

/**
 * Run a git command through `once(args)`, a function that starts it and gives a promise. `errorOf(result)` is for
 * runners that never reject: it gives the error text of a result, '' when it went well.
 */
function inTurn(args, cwd, once, errorOf = null) {
  if (!isAdd(args)) return again(args, once, errorOf);
  const key = repoKey(cwd);
  const mine = (last.get(key) || Promise.resolve()).then(() => again(args, once, errorOf));
  const end = mine.then(() => {}, () => {});
  last.set(key, end);
  end.then(() => { if (last.get(key) === end) last.delete(key); });
  return mine;
}

/** The line of git's words that says what went wrong ("Preparing worktree …" comes before it). */
function reasonOf(e) {
  const lines = String((e && (e.stderr || e.message)) || e || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^(?:fatal|error):/i.test(l)) || lines.find((l) => !/^(?:Preparing worktree|Command failed)/i.test(l)) || lines[0] || 'unknown error';
}

module.exports = { inTurn, reasonOf, withBranchThere, HALF_MADE, _last: last };
