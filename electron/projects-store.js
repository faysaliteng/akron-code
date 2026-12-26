'use strict';
// Item 58 (owner, 2 Dec 19:45: "we need a project system the same as Orca"):
// the projects a user works on, in our own design (docs/plans/project-system.md).
// A project is a folder (usually a git repository) on a machine, with settings.
// Stored in <AUTOBOT_HOME>/projects.json. Removing a project never deletes files.
//
// Three ways in: open a folder, clone a repository, start a new project
// (folder + git init + README + first commit). Every refusal has a plain message.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

function home() { return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'); }
function file() { return path.join(home(), 'projects.json'); }

function read() {
  try {
    const s = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { projects: Array.isArray(s.projects) ? s.projects : [], groups: Array.isArray(s.groups) ? s.groups : [] };
  } catch (_) { return { projects: [], groups: [] }; }
}
function write(s) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, file());
}

function git(args, cwd, timeout = 120000) {
  return new Promise((resolve) => {
    execFile('git', require('./git-safe').gitArgsFor(args, cwd), { cwd, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() || (err ? err.message : '') });
    });
  });
}

/** "~/code" means the home folder, as in a shell (hand test 20:40: typed paths). */
function expandHome(p) {
  const s = String(p || '').trim();
  if (s === '~') return os.homedir();
  return s.startsWith('~/') ? path.join(os.homedir(), s.slice(2)) : s;
}

const DEFAULT_SETTINGS = Object.freeze({ model: '', swarm: null, setupScript: '', env: {}, branchPrefix: '', baseBranch: '', permissions: '' });
// The permission modes a project may start its new chats in ('' = keep the app's current mode).
const PERMISSION_MODES = Object.freeze(['', 'ask', 'auto', 'acceptEdits', 'plan']);

/** Name rules: not empty, no slashes, not "." or "..". */
function nameProblem(name) {
  const n = String(name || '').trim();
  if (!n) return 'Name cannot be empty.';
  if (/[\\/]/.test(n)) return 'Name cannot contain slashes.';
  if (n === '.' || n === '..') return 'Name cannot be "." or "..".';
  if (n.length > 120) return 'Name is too long.';
  return '';
}

function parentProblem(parent) {
  const p = expandHome(parent);
  if (!p) return 'Choose the folder to put it in.';
  if (!path.isAbsolute(p)) return 'The parent folder must be a full path (starting with /).';
  try { if (!fs.statSync(p).isDirectory()) return 'The parent is not a folder.'; } catch (_) { return 'The parent folder does not exist.'; }
  try { fs.accessSync(p, fs.constants.W_OK); } catch (_) { return 'Akron cannot write in the parent folder.'; }
  return '';
}

async function isGitRepo(dir) {
  const r = await git(['rev-parse', '--show-toplevel'], dir, 8000);
  return r.ok ? r.stdout : '';
}

function list({ includeHidden = true } = {}) {
  const s = read();
  return s.projects
    .filter((p) => includeHidden || !p.hidden)
    .map((p) => ({ ...p, missing: !fs.existsSync(p.path) }))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.addedAt - b.addedAt);
}

function upsert(project) {
  const s = read();
  const i = s.projects.findIndex((p) => p.id === project.id || path.resolve(p.path) === path.resolve(project.path));
  if (i >= 0) s.projects[i] = { ...s.projects[i], ...project, id: s.projects[i].id };
  else s.projects.push({ ...project, order: s.projects.length });
  write(s);
  return s.projects[i >= 0 ? i : s.projects.length - 1];
}

/** Open an existing folder as a project. */
async function addFolder(dir, { name = '', machine = 'local' } = {}) {
  const d = expandHome(dir);
  if (!d || !path.isAbsolute(d)) return { ok: false, error: 'Choose a folder (a full path).' };
  let st;
  try { st = fs.statSync(d); } catch (_) { return { ok: false, error: 'That folder does not exist.' }; }
  if (!st.isDirectory()) return { ok: false, error: 'That is a file, not a folder.' };
  try { fs.accessSync(d, fs.constants.R_OK); } catch (_) { return { ok: false, error: 'Akron cannot read that folder.' }; }
  const top = await isGitRepo(d);
  // Hunt 61: opening a folder that is already a project shows it again; its name, group, settings and start date stay.
  const known = read().projects.find((x) => path.resolve(x.path) === path.resolve(top || d));
  if (known) return { ok: true, project: upsert({ id: known.id, path: known.path, machine, git: Boolean(top), hidden: false }) };
  const p = upsert({
    id: crypto.randomUUID(),
    name: String(name || '').trim() || path.basename(top || d),
    path: top || path.resolve(d),
    machine,
    git: Boolean(top),
    hidden: false,
    group: '',
    settings: { ...DEFAULT_SETTINGS },
    addedAt: Date.now(),
  });
  return { ok: true, project: p };
}

/** Clone a repository into <parent>/<name> and add it. */
async function cloneRepo(url, parentIn, name = '') {
  const u = String(url || '').trim();
  const parent = expandHome(parentIn);
  if (!/^(https:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/)/i.test(u)) return { ok: false, error: 'Enter a git URL (https://…, git@…, ssh://…).' };
  const pp = parentProblem(parent); if (pp) return { ok: false, error: pp };
  const nm = String(name || '').trim() || u.replace(/\.git$/i, '').split(/[/:]/).filter(Boolean).pop() || '';
  const np = nameProblem(nm); if (np) return { ok: false, error: np };
  const dest = path.join(parent, nm);
  if (fs.existsSync(dest)) {
    const empty = fs.statSync(dest).isDirectory() && fs.readdirSync(dest).length === 0;
    if (!empty) return { ok: false, error: `"${nm}" already exists in that folder and is not empty.` };
  }
  const r = await git(['clone', u, dest], parent, 600000);
  if (!r.ok) return { ok: false, error: `Clone failed: ${r.stderr.split('\n').filter((l) => /fatal|error/i.test(l))[0] || r.stderr.split('\n').pop()}` };
  return addFolder(dest, { name: nm });
}

/** Start a new project: folder, git init, README, first commit. */
async function createNew(name, parentIn) {
  const parent = expandHome(parentIn);
  const np = nameProblem(name); if (np) return { ok: false, error: np };
  const pp = parentProblem(parent); if (pp) return { ok: false, error: pp };
  const nm = String(name).trim();
  const dest = path.join(parent, nm);
  if (fs.existsSync(dest)) return { ok: false, error: `"${nm}" already exists in that folder.` };
  try { fs.mkdirSync(dest); } catch (e) { return { ok: false, error: `Could not create the folder: ${e.message}` }; }
  const init = await git(['init', '-q', '-b', 'main'], dest);
  if (!init.ok) return { ok: false, error: `git init failed: ${init.stderr}` };
  fs.writeFileSync(path.join(dest, 'README.md'), `# ${nm}\n`);
  await git(['add', 'README.md'], dest);
  const c = await git(['-c', 'user.name=Akron Code', '-c', 'user.email=akron@localhost', 'commit', '-q', '-m', 'Start the project'], dest);
  if (!c.ok) return { ok: false, error: `The first commit failed: ${c.stderr}` };
  return addFolder(dest, { name: nm });
}

function patch(id, fn) {
  const s = read();
  const i = s.projects.findIndex((p) => p.id === id);
  if (i < 0) return { ok: false, error: 'No such project.' };
  s.projects[i] = fn(s.projects[i]);
  write(s);
  return { ok: true, project: s.projects[i] };
}

function setHidden(id, hidden) { return patch(id, (p) => ({ ...p, hidden: Boolean(hidden) })); }
function rename(id, name) { const np = nameProblem(name); return np ? { ok: false, error: np } : patch(id, (p) => ({ ...p, name: String(name).trim() })); }
function setGroup(id, group) {
  const g = String(group || '').trim();
  const s = read();
  if (g && !s.groups.includes(g)) { s.groups.push(g); write(s); }
  return patch(id, (p) => ({ ...p, group: g }));
}
function setSettings(id, settings) {
  const allowed = {};
  const src = settings && typeof settings === 'object' ? settings : {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in src) allowed[k] = src[k];
  if (allowed.env && typeof allowed.env === 'object') {
    allowed.env = Object.fromEntries(Object.entries(allowed.env).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(([k, v]) => [k, String(v)]));
  }
  if ('permissions' in allowed && !PERMISSION_MODES.includes(String(allowed.permissions || ''))) return { ok: false, error: 'Unknown permission mode.' };
  if ('permissions' in allowed) allowed.permissions = String(allowed.permissions || '');
  return patch(id, (p) => ({ ...p, settings: { ...DEFAULT_SETTINGS, ...(p.settings || {}), ...allowed } }));
}
/**
 * Save the order the user dragged the projects into. The listed ids come first in
 * that order; any project not listed keeps its place after them (no two share a slot).
 */
function reorder(ids) {
  const s = read();
  const wanted = (ids || []).map(String).filter((id, i, a) => a.indexOf(id) === i && s.projects.some((p) => p.id === id));
  const rest = [...s.projects]
    .filter((p) => !wanted.includes(p.id))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.addedAt || 0) - (b.addedAt || 0))
    .map((p) => p.id);
  const pos = new Map([...wanted, ...rest].map((id, i) => [id, i]));
  s.projects.forEach((p) => { p.order = pos.get(p.id); });
  write(s);
  return { ok: true, order: [...wanted, ...rest] };
}
/** Remember a workspace (a worktree made by "New workspace…") on its project. */
function addWorkspace(id, ws) {
  return patch(id, (p) => ({ ...p, workspaces: [...(Array.isArray(p.workspaces) ? p.workspaces : []).filter((w) => w && w.path !== ws.path), ws] }));
}
/** Remove from Akron; the folder and its files stay. */
function remove(id) {
  const s = read();
  const n = s.projects.length;
  s.projects = s.projects.filter((p) => p.id !== id);
  if (s.projects.length === n) return { ok: false, error: 'No such project.' };
  write(s);
  return { ok: true };
}
function groups() { return read().groups; }
/** The folders in `paths` that still exist (folders chats used can be long gone). */
function existing(paths) {
  const out = [];
  for (const p of (Array.isArray(paths) ? paths : []).slice(0, 400)) {
    const s = String(p || '');
    if (!s || !path.isAbsolute(s)) continue;
    try { if (fs.statSync(s).isDirectory()) out.push(s); } catch (_) {}
  }
  return out;
}

module.exports = { list, addFolder, cloneRepo, createNew, setHidden, rename, setGroup, setSettings, reorder, addWorkspace, remove, groups, existing, expandHome, nameProblem, parentProblem, file, DEFAULT_SETTINGS, PERMISSION_MODES };
