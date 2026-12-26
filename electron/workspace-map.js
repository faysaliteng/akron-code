'use strict';
// Item 50 (Orca-style sidebar): for each chat folder, which repository,
// worktree and branch it is in, so the sidebar can show
//   project (the repository) -> branch card (one per worktree) -> agents.
// Orca (stablyai/orca, MIT) builds its sidebar the same way; this is our own
// code. Read from the .git files themselves, a few folders at a time, cached for 30 s.
// Hunt 65: it used to start two git processes per folder, for all folders in one tick, at start and at both ends of
// every message; starting a process blocks the main thread on Windows, so the window froze right after Send.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const fsp = fs.promises;

const TTL_MS = 30000;
const MAX_FOLDERS = 200;
const AT_ONCE = 3; // also leaves a file thread free when some folders are on a drive that does not answer
const cache = new Map(); // folder -> { at, info }

function real(p) {
  try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); }
}

/**
 * Turn `git rev-parse --show-toplevel --git-common-dir` output plus the branch
 * into { top, common, repo, name, branch, detached, primary }.
 * `primary` is the main checkout (its .git folder is the shared one); every
 * other worktree of the same repository has the same `repo`.
 */
function parse(revParseOut, branchOut, cwd) {
  const [topRaw, commonRaw] = String(revParseOut || '').split('\n').map((s) => s.trim());
  if (!topRaw) return null;
  const top = real(topRaw);
  const common = real(commonRaw ? (path.isAbsolute(commonRaw) ? commonRaw : path.resolve(cwd || topRaw, commonRaw)) : path.join(topRaw, '.git'));
  return describe(top, common, real(path.join(top, '.git')), String(branchOut || '').trim());
}

/** The answer for real paths: the checkout, the shared .git folder and what <top>/.git resolves to. */
function describe(top, common, dotgit, b) {
  const repo = path.basename(common) === '.git' ? path.dirname(common) : common.replace(/\.git$/, '');
  return {
    top,
    common,
    repo,
    name: path.basename(repo) || path.basename(top),
    branch: b,
    detached: !b,
    primary: dotgit === common,
  };
}

const textOf = (file) => fsp.readFile(file, 'utf8').catch(() => '');
const statOf = (file) => fsp.stat(file).catch(() => null);
const realOf = (p) => fsp.realpath(p).catch(() => path.resolve(p));

/**
 * What git would say about a folder, from its files: the info, null when it is in no working tree (no repository, or a
 * bare one), or undefined when only git can tell (a reftable repository, an unusual HEAD or core.worktree).
 */
async function readInfo(cwd) {
  let dir = await realOf(cwd);
  for (let i = 0; i < 64; i++) {
    const dotgit = path.join(dir, '.git');
    const st = await statOf(dotgit);
    let gitDir = '';
    if (st && st.isDirectory()) gitDir = dotgit;
    else if (st && st.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(await textOf(dotgit));
      if (!m) return null;
      gitDir = path.resolve(dir, m[1]);
    }
    const head = gitDir ? (await textOf(path.join(gitDir, 'HEAD'))).trim() : '';
    if (gitDir && !head && st.isFile()) return null; // points at a repository that is gone
    if (head) return infoFrom(dir, gitDir, head);
    // Inside a bare repository or a .git folder there is no working tree.
    if (await statOf(path.join(dir, 'HEAD')) && await statOf(path.join(dir, 'objects')) && await statOf(path.join(dir, 'refs'))) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

async function infoFrom(top, gitDir, head) {
  const b = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  if (b ? b[1] === '.invalid' : !/^[0-9a-f]{40,64}$/i.test(head)) return undefined;
  const link = (await textOf(path.join(gitDir, 'commondir'))).trim(); // only a linked worktree's folder has one
  if (!link) {
    for (const e of require('./git-safe').parseConfigText(await textOf(path.join(gitDir, 'config'))).entries) {
      if (e.section !== 'core' || e.sub != null) continue;
      if (e.key === 'bare' && /^(true|yes|on|1)$/i.test(e.value)) return null;
      // A submodule's own folder names its checkout here; any other place is git's to resolve.
      if (e.key === 'worktree' && await realOf(path.resolve(gitDir, e.value)) !== top) return undefined;
    }
  }
  const common = await realOf(link ? path.resolve(gitDir, link) : gitDir);
  return describe(top, common, await realOf(path.join(top, '.git')), b ? b[1] : '');
}

function run(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', require('./git-safe').gitArgsFor(args, cwd), { cwd, timeout: 4000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout) => resolve({ err, stdout: String(stdout || '') }));
  });
}

async function infoFor(cwd, now = Date.now()) {
  const key = String(cwd || '');
  if (!key || !path.isAbsolute(key)) return null;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.info;
  let info = null;
  try {
    const st = await statOf(key);
    info = st && st.isDirectory() ? await readInfo(key) : null;
    if (info === undefined) {
      info = null;
      const a = await run(['rev-parse', '--show-toplevel', '--git-common-dir'], key);
      if (!a.err) {
        // symbolic-ref also works on a new repository with no commit yet.
        const b = await run(['symbolic-ref', '--short', '-q', 'HEAD'], key);
        info = parse(a.stdout, b.err ? '' : b.stdout, key);
      }
    }
  } catch (_) { info = null; }
  cache.set(key, { at: now, info });
  return info;
}

/** { folder: info | null } for up to 200 folders. */
async function map(cwds) {
  const list = [...new Set((Array.isArray(cwds) ? cwds : []).filter((c) => typeof c === 'string' && c))].slice(0, MAX_FOLDERS);
  const out = {};
  let next = 0;
  const worker = async () => { while (next < list.length) { const c = list[next++]; out[c] = await infoFor(c); } };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return out;
}

function _clear() { cache.clear(); }

module.exports = { map, infoFor, parse, TTL_MS, MAX_FOLDERS, _clear };
