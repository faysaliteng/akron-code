'use strict';
// Item 58 (a): "New workspace…" in a project (docs/plans/project-system.md, screen 4).
// A workspace is a git worktree of the project with its own branch, its own dev-server
// port and a private copy of the project's .env files. It can start from:
//   - a new branch (name + base; the project's branch prefix and base branch apply),
//   - an existing branch (local, or a remote one checked out as a tracking branch),
//   - a GitHub issue (a new branch named after it),
//   - a GitHub pull request (its head, fetched as a local branch).
// Issues and pull requests use the `gh` CLI only when it is installed and signed in;
// Akron never asks for a token. The workspace is saved on the project (projects.json),
// so its port stays its own and its chats get the project's settings (project-lookup.js).
// Sleeping and deleting workspaces is item 57k, not here.

const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFile, exec } = require('child_process');

const PORT_RANGE = Object.freeze([3100, 3999]);
const ENV_RE = /^\.env(\.[\w.-]+)?$/;
const ENV_SKIP_RE = /\.(example|sample|template)$/;

function run(cmd, args, { cwd, timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, missing: Boolean(err && err.code === 'ENOENT'), stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() || (err ? err.message : '') });
    });
  });
}
const git = (args, cwd, timeout) => require('./git-turns').inTurn(args, cwd, (a) => run('git', a, { cwd, timeout }), (r) => (r.ok ? '' : r.stderr || 'failed'));
const firstError = (r) => (r.stderr.split('\n').find((l) => /fatal|error/i.test(l)) || r.stderr.split('\n').pop() || '').replace(/^(fatal|error):\s*/i, '');

/** `gh` installed and signed in? Cached for a minute. `runner` stands in for the CLI in tests. */
let ghCache = { at: 0, value: null };
async function ghStatus({ runner = run, fresh = false } = {}) {
  if (!fresh && ghCache.value && Date.now() - ghCache.at < 60000 && runner === run) return ghCache.value;
  const v = await runner('gh', ['--version'], { timeout: 10000 });
  let value;
  if (!v.ok) value = { installed: false, signedIn: false, note: 'GitHub CLI (gh) is not installed: issues and pull requests are off. A branch still works.' };
  else {
    const a = await runner('gh', ['auth', 'status'], { timeout: 15000 });
    value = a.ok ? { installed: true, signedIn: true, note: '' } : { installed: true, signedIn: false, note: 'GitHub CLI is not signed in (run `gh auth login` in a terminal): issues and pull requests are off. A branch still works.' };
  }
  if (runner === run) ghCache = { at: Date.now(), value };
  return value;
}

const slug = (s, max = 40) => String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, max).replace(/[-.]+$/, '');
const cleanBranch = (s) => String(s || '').trim().replace(/[^\w./-]+/g, '-').replace(/\/{2,}/g, '/').replace(/^[-/.]+|[/.]+$/g, '');
function withPrefix(name, prefix) {
  const p = String(prefix || '').trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
  return !p || name.startsWith(p + '/') ? name : `${p}/${name}`;
}

/** The branch a workspace gets, before git checks it. */
function branchNameFor({ kind, name = '', number = 0, title = '' }, prefix = '') {
  if (kind === 'new') { const b = cleanBranch(name); return b ? withPrefix(b, prefix) : ''; }
  if (kind === 'issue') return withPrefix(`issue-${Number(number)}${slug(title) ? '-' + slug(title, 48) : ''}`, prefix);
  if (kind === 'pr') return withPrefix(`pr-${Number(number)}`, prefix);
  return cleanBranch(name);
}

/** Port free on this computer right now? */
function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

/** The first port in the range that no other workspace was given and nothing is listening on. */
async function pickPort({ start = PORT_RANGE[0], end = PORT_RANGE[1], taken = [], isFree = portFree } = {}) {
  const used = new Set((taken || []).map(Number));
  for (let p = start; p <= end; p++) {
    if (used.has(p)) continue;
    if (await isFree(p)) return p;
  }
  return 0;
}

// Hunt 58 (d13): a port is held here from the moment createWorkspace picks it until the workspace is saved (or the
// create fails). Two creates at once (or a create racing the "New workspace…" preview) both read projects.json before
// either was saved and both got 3100.
const reservedPorts = new Set();

/** Ports already given to workspaces that still exist (any project), and ports a create in progress holds. */
function takenPorts(projects) {
  const out = [...reservedPorts];
  for (const p of projects || []) for (const w of (p && p.workspaces) || []) if (w && Number(w.port) > 0 && w.path && fs.existsSync(w.path)) out.push(Number(w.port));
  return out;
}

/** The folders that can hold .env files: the root and up to two levels of package folders. */
function envFolders(root) {
  try { return require('./lanes').projectDirs(root); } catch (_) { return ['']; }
}

/** Copy the project's .env files (not *.example / *.sample / *.template) that the worktree lacks. */
function copyEnvFiles(fromRoot, toDir) {
  const copied = [];
  for (const rel of envFolders(fromRoot)) {
    let entries = [];
    try { entries = fs.readdirSync(path.join(fromRoot, rel), { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (!e.isFile() || !ENV_RE.test(e.name) || ENV_SKIP_RE.test(e.name)) continue;
      const r = rel ? path.join(rel, e.name) : e.name;
      const dst = path.join(toDir, r);
      if (fs.existsSync(dst)) continue;
      try { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(fromRoot, r), dst); copied.push(r); } catch (_) {}
    }
  }
  return copied;
}

/** PORT=<port> in the workspace's own .env copy (only a copy Akron just made, never a tracked file). */
function writePort(envFile, port) {
  let text = '';
  try { text = fs.readFileSync(envFile, 'utf8'); } catch (_) {}
  const line = `PORT=${port}`;
  text = /^PORT=.*$/m.test(text) ? text.replace(/^PORT=.*$/m, line) : (text && !text.endsWith('\n') ? text + '\n' : text) + line + '\n';
  fs.writeFileSync(envFile, text);
}

/** Where the worktree goes: <parent>/<repo>-worktrees/<branch>, a new name if taken. */
function workspaceDir(root, branch) {
  const base = path.join(path.dirname(root), `${path.basename(root)}-worktrees`);
  const leaf = slug(branch.replace(/\//g, '-'), 60) || 'workspace';
  let dir = path.join(base, leaf);
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(base, `${leaf}-${i}`);
  return dir;
}

async function localBranches(root) {
  const r = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], root, 20000);
  return r.ok ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
}
async function remoteBranches(root) {
  const r = await git(['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], root, 20000);
  return r.ok ? r.stdout.split('\n').map((s) => s.trim()).filter((b) => b && !/\/HEAD$/.test(b) && b.includes('/')) : [];
}
/** Branches already checked out in a worktree (git refuses a second checkout). */
async function checkedOut(root) {
  const r = await git(['worktree', 'list', '--porcelain'], root, 20000);
  const out = new Map();
  let cur = '';
  for (const ln of (r.ok ? r.stdout : '').split('\n')) {
    if (ln.startsWith('worktree ')) cur = ln.slice(9).trim();
    else if (ln.startsWith('branch ')) out.set(ln.slice(7).trim().replace(/^refs\/heads\//, ''), cur);
  }
  return out;
}

function findProject(projectId) {
  const store = require('./projects-store');
  const p = store.list().find((x) => x.id === projectId);
  if (!p) return { error: 'No such project.' };
  if (p.missing) return { error: 'The project folder was moved or deleted.' };
  if (!p.git) return { error: 'This project is not a git repository: a workspace needs git (each workspace is a worktree).' };
  return { project: p };
}

/** What "New workspace…" can start from: branches, and issues / pull requests when gh is ready. */
async function sources(projectId, { runner = run } = {}) {
  const found = findProject(projectId);
  if (found.error) return { ok: false, error: found.error };
  const root = found.project.path;
  const [locals, remotes, busy, gh] = await Promise.all([localBranches(root), remoteBranches(root), checkedOut(root), ghStatus({ runner })]);
  const localSet = new Set(locals);
  const branches = [
    ...locals.map((b) => ({ name: b, remote: false, checkedOutAt: busy.get(b) || '' })),
    ...remotes.filter((b) => !localSet.has(b.slice(b.indexOf('/') + 1))).map((b) => ({ name: b, remote: true, checkedOutAt: '' })),
  ];
  let issues = [];
  let prs = [];
  if (gh.signedIn) {
    const [i, p] = await Promise.all([
      runner('gh', ['issue', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title'], { cwd: root, timeout: 30000 }),
      runner('gh', ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,headRefName'], { cwd: root, timeout: 30000 }),
    ]);
    try { issues = i.ok ? JSON.parse(i.stdout || '[]') : []; } catch (_) { issues = []; }
    try { prs = p.ok ? JSON.parse(p.stdout || '[]') : []; } catch (_) { prs = []; }
  }
  const settings = found.project.settings || {};
  return {
    ok: true,
    branches,
    gh,
    issues: Array.isArray(issues) ? issues : [],
    prs: Array.isArray(prs) ? prs : [],
    base: settings.baseBranch || '',
    prefix: settings.branchPrefix || '',
    nextPort: await pickPort({ taken: takenPorts(require('./projects-store').list()) }),
  };
}

function runSetup(script, dir, env, timeout = 600000) {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' ? true : (() => { try { return require('./paths').defaultPosixShell(); } catch (_) { return '/bin/sh'; } })();
    exec(script, { cwd: dir, timeout, shell, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      resolve({ ok: !err, output: String(stdout || '').concat(stderr ? '\n' + stderr : '').trim().slice(-800) || (err ? err.message : '') });
    });
  });
}

/**
 * Make the workspace. opts: { kind: 'new'|'branch'|'issue'|'pr', name, base, branch, number }.
 * Returns { ok, workspace, copied, port, setup } or { ok: false, error }.
 */
async function createWorkspace(projectId, opts = {}, { runner = run, isFree = portFree } = {}) {
  const store = require('./projects-store');
  const found = findProject(projectId);
  if (found.error) return { ok: false, error: found.error };
  const p = found.project;
  const root = p.path;
  const settings = p.settings || {};
  const kind = String(opts.kind || 'new');
  if (!['new', 'branch', 'issue', 'pr'].includes(kind)) return { ok: false, error: 'Choose how to start the workspace.' };

  const base = String(opts.base || settings.baseBranch || '').trim() || 'HEAD';
  let branch = '';
  let addArgs = null;
  let source = { kind };
  let title = '';

  if (kind === 'issue' || kind === 'pr') {
    const n = Number(opts.number);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, error: kind === 'pr' ? 'Choose a pull request.' : 'Choose an issue.' };
    const gh = await ghStatus({ runner });
    if (!gh.signedIn) return { ok: false, error: gh.note || 'GitHub CLI is not ready.' };
    if (kind === 'issue') {
      const v = await runner('gh', ['issue', 'view', String(n), '--json', 'number,title'], { cwd: root, timeout: 30000 });
      if (!v.ok) return { ok: false, error: `Issue #${n} not found: ${firstError(v)}` };
      try { title = String(JSON.parse(v.stdout).title || ''); } catch (_) { title = ''; }
      branch = branchNameFor({ kind, number: n, title }, settings.branchPrefix);
      source = { kind, number: n, title };
    } else {
      const v = await runner('gh', ['pr', 'view', String(n), '--json', 'number,title,headRefName'], { cwd: root, timeout: 30000 });
      if (!v.ok) return { ok: false, error: `Pull request #${n} not found: ${firstError(v)}` };
      let head = '';
      try { const j = JSON.parse(v.stdout); title = String(j.title || ''); head = String(j.headRefName || ''); } catch (_) {}
      branch = branchNameFor({ kind, number: n }, settings.branchPrefix);
      source = { kind, number: n, title, head };
      // Hunt 58 (d14): an existing local pr-N branch used to skip the fetch, so a pull request with new commits opened
      // as the old head. The head is fetched every time; git only fast-forwards the branch, so commits made on it
      // locally are never thrown away (then the local branch is used and the result says it is not the newest head).
      const busyNow = await checkedOut(root);
      if (busyNow.has(branch)) return { ok: false, error: `"${branch}" is already checked out in ${busyNow.get(branch)}. Open a chat there instead.` };
      const hadLocal = (await localBranches(root)).includes(branch);
      const f = await git(['fetch', 'origin', `pull/${n}/head:${branch}`], root, 300000);
      if (!f.ok) {
        if (!hadLocal) return { ok: false, error: `Could not fetch pull request #${n}: ${firstError(f)}` };
        source.stale = `The local branch ${branch} was kept: the pull request's newest head could not be fetched onto it (${firstError(f)}).`;
      }
      addArgs = (dir) => ['worktree', 'add', dir, branch];
    }
  } else if (kind === 'new') {
    branch = branchNameFor({ kind, name: opts.name }, settings.branchPrefix);
    if (!branch) return { ok: false, error: 'Name the new branch.' };
  } else {
    const raw = String(opts.branch || '').trim();
    const locals = await localBranches(root);
    const remotes = locals.includes(raw) ? [] : await remoteBranches(root);
    // The name as git lists it ("fix#12", "feature/größe"); the cleaned form is for new names only.
    const want = locals.includes(raw) || remotes.includes(raw) ? raw : cleanBranch(raw);
    if (!want) return { ok: false, error: 'Choose a branch.' };
    if (locals.includes(want)) {
      branch = want;
      addArgs = (dir) => ['worktree', 'add', dir, branch];
    } else if (remotes.includes(want)) {
      branch = want.slice(want.indexOf('/') + 1);
      if (locals.includes(branch)) addArgs = (dir) => ['worktree', 'add', dir, branch];
      else addArgs = (dir) => ['worktree', 'add', '--track', '-b', branch, dir, want];
    } else return { ok: false, error: `No branch named "${want}".` };
    source = { kind, branch: want };
  }

  const chk = await git(['check-ref-format', '--branch', branch], root, 10000);
  if (!chk.ok) return { ok: false, error: `"${branch}" is not a valid branch name.` };
  const busy = await checkedOut(root);
  if (busy.has(branch)) return { ok: false, error: `"${branch}" is already checked out in ${busy.get(branch)}. Open a chat there instead.` };
  if (!addArgs) {
    if ((await localBranches(root)).includes(branch)) return { ok: false, error: `A branch named "${branch}" already exists: choose it under Existing branch.` };
    const b = await git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], root, 15000);
    if (!b.ok) return { ok: false, error: `Base "${base}" not found.` };
    addArgs = (dir) => ['worktree', 'add', '-b', branch, dir, base];
  }

  const dir = workspaceDir(root, branch);
  try { fs.mkdirSync(path.dirname(dir), { recursive: true }); } catch (e) { return { ok: false, error: `Could not make the workspace folder: ${e.message}` }; }
  const add = await git(addArgs(dir), root, 600000);
  if (!add.ok) return { ok: false, error: `git worktree add failed: ${firstError(add)}` };

  const copied = copyEnvFiles(root, dir);
  const port = await pickPortReserved({ takenNow: () => takenPorts(store.list()), isFree });
  try {
    if (port && copied.includes('.env')) { try { writePort(path.join(dir, '.env'), port); } catch (_) {} }

    let setup = null;
    if (String(settings.setupScript || '').trim()) {
      const env = { ...(settings.env || {}), ...(port ? { PORT: String(port) } : {}), AKRON_ROOT_PATH: root, AKRON_WORKSPACE_PATH: dir };
      setup = await runSetup(String(settings.setupScript), dir, env);
    }

    const workspace = { id: require('crypto').randomUUID(), path: dir, branch, port, source, createdAt: Date.now() };
    const saved = store.addWorkspace(p.id, workspace);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, workspace, project: { id: p.id, name: p.name }, copied, port, setup };
  } finally {
    if (port) reservedPorts.delete(port); // saved on the project now (or the create failed)
  }
}

/** pickPort, then hold the port (d13). The check and the hold run with no await between them, against the ports
 *  taken NOW (another create may have saved, or reserved, the same port while this one was probing). */
async function pickPortReserved({ takenNow = () => [], isFree = portFree } = {}) {
  const skip = new Set();
  for (;;) {
    const port = await pickPort({ taken: [...skip, ...takenNow()], isFree });
    if (!port) return 0;
    if (!takenNow().map(Number).includes(port)) { reservedPorts.add(port); return port; }
    skip.add(port);
  }
}

module.exports = { sources, createWorkspace, ghStatus, pickPort, copyEnvFiles, branchNameFor, takenPorts, workspaceDir, PORT_RANGE, _resetGh: () => { ghCache = { at: 0, value: null }; } };
