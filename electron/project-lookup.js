'use strict';
// Item 58 (b): a project's settings follow its chats. Given any folder an agent works
// in, find the project it belongs to (the project folder, a folder inside it, or one
// of the workspaces "New workspace…" made for it), and what that project asks for:
// its environment variables (plus the workspace's dev-server PORT) and its branch prefix.
// Reads <AUTOBOT_HOME>/projects.json through projects-store; cached on the file's mtime.

const fs = require('fs');
const path = require('path');

let cache = { mtime: -1, file: '', projects: [] };
function projects() {
  const store = require('./projects-store');
  const f = store.file();
  let mtime = 0;
  try { mtime = fs.statSync(f).mtimeMs; } catch (_) { mtime = 0; }
  if (cache.file !== f || cache.mtime !== mtime) cache = { file: f, mtime, projects: mtime ? store.list() : [] };
  return cache.projects;
}

// Real paths (macOS /tmp is /private/tmp, a symlinked checkout), folded for case on the file systems that
// ignore case by default (Windows, macOS), so `C:\\Users\\X\\app` and `c:\\users\\x\\app\\src` are one project.
function canon(p, platform = process.platform) {
  let r = path.resolve(String(p));
  try { r = fs.realpathSync.native(r); } catch (_) {
    // Not there (yet): resolve the deepest folder that is, and keep the rest as written.
    let head = r; const tail = [];
    while (path.dirname(head) !== head) {
      tail.unshift(path.basename(head)); head = path.dirname(head);
      try { r = path.join(fs.realpathSync.native(head), ...tail); break; } catch (_) {}
    }
  }
  return platform === 'win32' || platform === 'darwin' ? r.toLowerCase() : r;
}
const inside = (dir, root, platform) => {
  if (!dir || !root) return false;
  const d = canon(dir, platform);
  const r = canon(root, platform);
  return d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
};

/** { project, workspace } for the deepest match, or null. */
function projectFor(dir, list = projects()) {
  if (!dir) return null;
  let best = null;
  let bestLen = -1;
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || !p.path) continue;
    for (const w of Array.isArray(p.workspaces) ? p.workspaces : []) {
      if (w && w.path && inside(dir, w.path) && w.path.length > bestLen) { best = { project: p, workspace: w }; bestLen = w.path.length; }
    }
    if (inside(dir, p.path) && p.path.length > bestLen) { best = { project: p, workspace: null }; bestLen = p.path.length; }
  }
  return best;
}

/** The variables a command run in `dir` gets from its project: settings.env, then the workspace's PORT. */
function envFor(dir, list) {
  const hit = projectFor(dir, list);
  if (!hit) return {};
  const env = {};
  const src = (hit.project.settings && hit.project.settings.env) || {};
  for (const [k, v] of Object.entries(src)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = String(v);
  if (hit.workspace && Number(hit.workspace.port) > 0) env.PORT = String(hit.workspace.port);
  return env;
}

// A prefix git accepts as the first part of a ref: no `..`, no leading or trailing dot, no `.lock` end
// (`..`, `.`, `a..b` or `x.lock` made every Swarm and sub-agent worktree fail to create).
function cleanPrefix(raw) {
  let s = String(raw || '').trim().replace(/[^\w.-]+/g, '-').replace(/\.{2,}/g, '.');
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(/^[-.]+|[-.]+$/g, '').replace(/\.lock$/i, ''); }
  return s;
}

/** The project's own branch prefix for work in `dir` ('' when it has none). */
function prefixFor(dir, list) {
  const hit = projectFor(dir, list);
  return hit ? cleanPrefix(hit.project.settings && hit.project.settings.branchPrefix) : '';
}

module.exports = { projectFor, envFor, prefixFor, cleanPrefix, inside, _reset: () => { cache = { mtime: -1, file: '', projects: [] }; } };
