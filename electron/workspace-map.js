'use strict';
// Item 50 (Orca-style sidebar): for each chat folder, which repository,
// worktree and branch it is in, so the sidebar can show
//   project (the repository) -> branch card (one per worktree) -> agents.
// Orca (stablyai/orca, MIT) builds its sidebar the same way; this is our own
// code. Read-only git, two short commands per folder, cached for 30 s.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const TTL_MS = 30000;
const MAX_FOLDERS = 200;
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
  const repo = path.basename(common) === '.git' ? path.dirname(common) : common.replace(/\.git$/, '');
  const b = String(branchOut || '').trim();
  return {
    top,
    common,
    repo,
    name: path.basename(repo) || path.basename(top),
    branch: b,
    detached: !b,
    primary: real(path.join(top, '.git')) === common,
  };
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
    if (fs.statSync(key).isDirectory()) {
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
  await Promise.all(list.map(async (c) => { out[c] = await infoFor(c); }));
  return out;
}

function _clear() { cache.clear(); }

module.exports = { map, infoFor, parse, TTL_MS, MAX_FOLDERS, _clear };
