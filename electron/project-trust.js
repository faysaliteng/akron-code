'use strict';
// Project trust: a folder's own config (`.mcp.json` servers, `.claude/settings.json` hooks) runs
// commands on this machine. Opening a repository must not start them, so each one needs the
// user's approval for that folder, and a changed definition needs approval again.
//
// Approvals live in <AUTOBOT_HOME or ~/.autobot>/project-trust.json (mode 0600, written
// atomically): realpath(folder) -> { mcp: { name: sha256(canonical def) }, hooks: sha256(block) }.
// Project permission rules that WIDEN what runs unasked (allow rules, defaultMode, additionalDirectories, auto custom
// rules) are gated the same way: hash of that block. Project deny/ask rules only tighten and always apply.
// A dev container's initializeCommand runs on this computer on every "reopen in container", so it is gated the same way
// (kind 'devcontainer', hash of the host-side command; the other lifecycle commands run inside the container).
// Language tools a folder ships (node_modules/.bin servers, node_modules/typescript, a Pyright venv) are gated the same way (kind 'lsp').
// A repo's worktree setup/teardown scripts (.akron/worktree.json, .superset/config.json, .cursor/worktrees.json) are gated the same way (kind 'worktree', stored under the repo root).
// User-level sources (~/.claude.json, ~/.autobot/mcp.json, user hooks and settings) are never gated here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const dataDir = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const storeFile = () => path.join(dataDir(), 'project-trust.json');

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
const hashOf = (v) => crypto.createHash('sha256').update(canonical(v)).digest('hex');

function folderKey(cwd) {
  const p = path.resolve(String(cwd || ''));
  try { return fs.realpathSync(p); } catch (_) { return p; }
}

function readStore() {
  try {
    const j = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch (_) { return {}; }
}

function writeStore(obj) {
  const file = storeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  fs.renameSync(tmp, file);
}

// The app, the CLI and the daemon can approve at the same time: every read-modify-write of the store runs under a
// short lock file, so one process's approval is never lost to another's stale copy (round 15: seen as a test that
// failed on Linux when two test files approved folders at once).
function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {} }
const LOCK_STALE_MS = 5000;
function withStoreLock(fn) {
  const lock = storeFile() + '.lock';
  try { fs.mkdirSync(path.dirname(lock), { recursive: true }); } catch (_) {}
  const token = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  let held = false;
  // Waits longer than a lock can live (round 16): a slow holder is waited for, never run alongside.
  const deadline = Date.now() + LOCK_STALE_MS + 1500;
  while (!held && Date.now() < deadline) {
    try { fs.writeFileSync(lock, token, { flag: 'wx', mode: 0o600 }); held = true; break; } catch (e) {
      if (!e || e.code !== 'EEXIST') break; // cannot lock here (read-only folder): go on unlocked, as before
    }
    try {
      // Read the owner's token BEFORE judging its age (round 17): the token and the age then describe the same
      // lock, so a lock that was released and taken again in between is never broken.
      const seen = fs.readFileSync(lock, 'utf8');
      const st = fs.statSync(lock);
      if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        // Take over a stale lock (round 19): only the waiter holding the exclusive `.break` file may do it, so two
        // waiters never both take over. The lock is REPLACED in one rename (it never goes missing, so a newcomer's
        // exclusive create cannot slip in), and only if it is still the same old lock we judged.
        const brk = `${lock}.break`;
        try { fs.writeFileSync(brk, token, { flag: 'wx', mode: 0o600 }); } catch (e) {
          // a breaker that died leaves `.break` behind: it is stale after the same window
          try { if (e && e.code === 'EEXIST' && Date.now() - fs.statSync(brk).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(brk); } catch (_) {}
          sleepSync(20);
          continue;
        }
        const mine = `${lock}.${token}.take`;
        try {
          let still = false;
          try { still = fs.readFileSync(lock, 'utf8') === seen && Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS; } catch (_) {}
          if (still) {
            fs.writeFileSync(mine, token, { mode: 0o600 });
            fs.renameSync(mine, lock);
            held = fs.readFileSync(lock, 'utf8') === token;
          }
        } catch (_) {} finally {
          try { fs.unlinkSync(mine); } catch (_) {}
          try { if (fs.readFileSync(brk, 'utf8') === token) fs.unlinkSync(brk); } catch (_) {}
        }
        if (held) break;
        continue;
      }
    } catch (_) { continue; }
    sleepSync(20);
  }
  try { return fn(); } finally {
    // Only our own lock is removed, never one a waiter took over after ours went stale.
    if (held) { try { if (fs.readFileSync(lock, 'utf8') === token) fs.unlinkSync(lock); } catch (_) {} }
  }
}

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

/** The project's own hooks object (event -> entries) when it holds at least one hook, else null. */
function projectHooksBlock(cwd) {
  if (!cwd) return null;
  const cfg = readJSON(path.join(String(cwd), '.claude', 'settings.json'));
  const h = cfg && cfg.hooks;
  if (!h || typeof h !== 'object' || Array.isArray(h)) return null;
  const any = Object.values(h).some((list) => Array.isArray(list) && list.some((e) => e && Array.isArray(e.hooks) && e.hooks.length));
  return any ? h : null;
}

/** name -> def of servers whose effective definition comes from the project's .mcp.json. */
function projectMcpDefs(cwd, cc) {
  const out = {};
  if (!cwd) return out;
  let cfg = null;
  try { cfg = (cc || require('./claudeconfig')).loadMcpServers(cwd); } catch (_) {}
  const names = (cfg && cfg.projectServers) || [];
  for (const n of names) {
    const d = cfg.servers && cfg.servers[n];
    if (d && typeof d === 'object' && !d.disabled) out[n] = d;
  }
  return out;
}

/** The project's settings files (settings.json, settings.local.json), skipping one that is really the user-level file (cwd = home). */
function projectSettingsFiles(cwd) {
  if (!cwd) return [];
  const userFiles = [
    path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'),
    path.join(dataDir(), 'settings.json'),
  ].map((f) => { try { return fs.realpathSync(f); } catch (_) { return path.resolve(f); } });
  const out = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    const f = path.join(String(cwd), '.claude', name);
    let real = path.resolve(f);
    try { real = fs.realpathSync(f); } catch (_) {}
    if (!userFiles.includes(real)) out.push(f);
  }
  return out;
}

const strList = (v) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? [v.trim()] : []);
const MODES = ['auto', 'manual', 'acceptEdits', 'plan', 'bypass', 'planMode'];
const isAllowingCustomRule = (cr) => Boolean(cr && typeof cr === 'object' && cr.pattern && (cr.mode === 'auto' || cr.mode === 'explicit'));

/**
 * What the project's own settings files contribute to `permissions`, split into what only tightens
 * ({ deny, ask, customRules: ask/hand-off ones }, always applied) and what widens ({ allow, defaultMode,
 * additionalDirectories, customRules: auto/explicit ones }, applied only once the folder approved it).
 */
function projectPermissionsParts(cwd) {
  const tighten = { deny: [], ask: [], customRules: [] };
  const widen = { allow: [], additionalDirectories: [], customRules: [] };
  let defaultMode = null;
  for (const f of projectSettingsFiles(cwd)) {
    const cfg = readJSON(f);
    const p = cfg && cfg.permissions;
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    tighten.deny.push(...strList(p.deny));
    tighten.ask.push(...strList(p.ask));
    widen.allow.push(...strList(p.allow));
    widen.additionalDirectories.push(...strList(p.additionalDirectories));
    if (typeof p.defaultMode === 'string' && MODES.includes(p.defaultMode)) defaultMode = p.defaultMode;
    for (const cr of Array.isArray(p.customRules) ? p.customRules : []) {
      if (!cr || typeof cr !== 'object') continue;
      (isAllowingCustomRule(cr) ? widen : tighten).customRules.push(cr);
    }
  }
  const block = {};
  if (widen.allow.length) block.allow = widen.allow;
  if (widen.additionalDirectories.length) block.additionalDirectories = widen.additionalDirectories;
  if (widen.customRules.length) block.customRules = widen.customRules;
  if (defaultMode) block.defaultMode = defaultMode;
  return { tighten, block: Object.keys(block).length ? block : null };
}

/** The widening part of the project's permissions (what needs approval), or null when it holds none. */
function projectPermissionsBlock(cwd) { return projectPermissionsParts(cwd).block; }

function permissionsSummary(b) {
  const lines = [];
  if (b.allow) lines.push(`Allows without asking: ${clip(b.allow.join(', '), 600)}`);
  if (b.customRules) lines.push(`Auto rules: ${clip(b.customRules.map((r) => r.pattern).join(', '), 300)}`);
  if (b.defaultMode) lines.push(`Default mode: ${b.defaultMode}`);
  if (b.additionalDirectories) lines.push(`Extra folders: ${clip(b.additionalDirectories.join(', '), 300)}`);
  return clip(lines.join('\n'), 1500);
}

/**
 * What a folder's devcontainer.json does to THIS computer, or null. The WHOLE config is hashed, not chosen fields:
 * the parsed devcontainer.json (comments and spacing do not matter, every key does), the Dockerfile's contents, the
 * build context, every compose file with the compose project's `.env` and the files they include / extend / read as
 * env_file (a missing one hashes as 'missing'), and the features. So any dev container from a project folder needs one
 * "Allow for this folder", and any change to what it builds from asks again. The shown fields (host command, mounts,
 * runArgs, image) are the text as written: `${localEnv:X}` stays unexpanded and only the variable NAMES are listed.
 * Takes the loaded config, or (older callers) just its initialize steps.
 */
function devcontainerBlockOf(cfgOrSteps) {
  const cfg = Array.isArray(cfgOrSteps) ? { initialize: cfgOrSteps } : (cfgOrSteps || {});
  const u = cfg.unexpanded || null; // fields as written in devcontainer.json (no host variables expanded)
  const initSteps = u ? u.initialize : cfg.initialize;
  const list = Array.isArray(initSteps) ? initSteps.filter((x) => x && (x.shell || (Array.isArray(x.argv) && x.argv.length))) : [];
  const mounts = u ? u.mounts : cfg.mounts;
  const runArgs = u ? u.runArgs : cfg.runArgs;
  const block = {};
  if (list.length) block.initializeCommand = list.map((x) => (x.argv ? { argv: x.argv.map(String) } : { shell: String(x.shell) }));
  if (cfg.privileged === true) block.privileged = true;
  if (Array.isArray(cfg.capAdd) && cfg.capAdd.length) block.capAdd = cfg.capAdd.map(String);
  if (Array.isArray(cfg.securityOpt) && cfg.securityOpt.length) block.securityOpt = cfg.securityOpt.map(String);
  if (Array.isArray(mounts) && mounts.length) block.mounts = mounts.map(String);
  if (Array.isArray(runArgs) && runArgs.length) block.runArgs = runArgs.map(String);
  if (u && u.workspaceMount) block.workspaceMount = u.workspaceMount;
  else if (cfg.workspaceMount && cfg.folder && cfg.workspaceFolder
    && String(cfg.workspaceMount) !== `type=bind,source=${cfg.folder},target=${cfg.workspaceFolder}`) block.workspaceMount = String(cfg.workspaceMount);
  let dc = null;
  try { dc = require('./devcontainer'); } catch (_) {}
  if (Array.isArray(cfg.composeFiles) && cfg.composeFiles.length) {
    block.composeFiles = dc ? dc.composeInputs(cfg.composeFiles, cfg.folder) : cfg.composeFiles.map((f) => ({ file: path.basename(String(f)), sha256: 'missing', kind: 'compose' }));
  }
  if (cfg.rawConfig && typeof cfg.rawConfig === 'object') {
    block.config = cfg.rawConfig;
    if (u && u.image) block.image = u.image;
    if (cfg.dockerfile && dc) block.dockerfile = dc.fileEntry(cfg.dockerfile, cfg.folder);
    if (cfg.context) block.buildContext = dc ? dc.fileEntry(cfg.context, cfg.folder).file : String(cfg.context);
    if (cfg.features && typeof cfg.features === 'object' && Object.keys(cfg.features).length) block.features = Object.keys(cfg.features).sort();
    if (Array.isArray(cfg.hostVars) && cfg.hostVars.length) block.hostVars = cfg.hostVars.map(String);
  }
  return Object.keys(block).length ? block : null;
}

function projectDevcontainerBlock(cwd, opts = {}) {
  if (!cwd) return null;
  try {
    const dc = opts.devcontainer || require('./devcontainer');
    const r = dc.loadConfig(String(cwd));
    return r && r.ok && r.config ? devcontainerBlockOf(r.config) : null;
  } catch (_) { return null; }
}

function projectLspBlock(cwd, opts = {}) {
  if (!cwd) return null;
  try { return (opts.lspRegistry || require('./ide/lsp-registry')).workspaceLspProbe(String(cwd)); } catch (_) { return null; }
}

function lspSummary(b) {
  const lines = [];
  if (b.binaries && b.binaries.length) lines.push('Language server programs from this folder: ' + clip(b.binaries.map((x) => x.name).join(', '), 400));
  if (b.typescript) lines.push('TypeScript from this folder' + (b.typescript.version ? ' (' + b.typescript.version + ')' : '') + ' (node_modules/typescript)');
  if (b.python) lines.push('Python environment named in ' + b.python.file + ' (Pyright runs that interpreter)');
  return clip(lines.join('\n'), 1500);
}

function devcontainerSummary(block) {
  const lines = [];
  for (const x of block.initializeCommand || []) lines.push('Runs on this computer: ' + (x.argv ? x.argv.join(' ') : x.shell));
  if (block.privileged) lines.push('Privileged container (full access to this computer)');
  if (block.capAdd) lines.push('Extra capabilities: ' + block.capAdd.join(', '));
  if (block.securityOpt) lines.push('Security options: ' + block.securityOpt.join(', '));
  for (const m of block.mounts || []) lines.push('Mount: ' + m);
  if (block.workspaceMount) lines.push('Workspace mount: ' + block.workspaceMount);
  if (block.runArgs) lines.push('docker run arguments: ' + block.runArgs.join(' '));
  if (block.hostVars) lines.push('Variables from this computer passed in (names only): ' + block.hostVars.join(', '));
  if (block.image) lines.push('Image: ' + block.image);
  if (block.dockerfile) lines.push('Dockerfile: ' + block.dockerfile.file + (block.dockerfile.sha256 === 'missing' ? ' (missing)' : ''));
  if (block.buildContext) lines.push('Build context: ' + block.buildContext);
  for (const c of block.composeFiles || []) lines.push((c.kind === 'compose' || !c.kind ? 'Compose file: ' : 'Compose also reads: ') + c.file + (c.sha256 === 'missing' ? ' (missing)' : ''));
  if (block.features) lines.push('Features: ' + block.features.join(', '));
  if (!lines.length) lines.push('Builds and starts a container from this folder\'s dev container settings.');
  return clip(lines.join('\n'), 1500);
}

/** The nearest folder at or above `cwd` that holds a .git entry (the repo root worktree scripts are read from), else `cwd`. */
function worktreeRoot(cwd) {
  let dir = path.resolve(String(cwd || ''));
  for (let i = 0; i < 64; i++) {
    try { if (fs.existsSync(path.join(dir, '.git'))) return dir; } catch (_) {}
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(String(cwd || ''));
}

/**
 * The worktree setup/teardown commands a repo ships (.akron/worktree.json, .superset/config.json, .cursor/worktrees.json), or null.
 * Hashed: which file, the two command lists, and the contents of any script file a command points at. Read from the repo root.
 */
function projectWorktreeBlock(cwd) {
  if (!cwd) return null;
  try {
    const root = worktreeRoot(cwd);
    const cfg = require('./git').readWorktreeHookConfig(root);
    if (!cfg || (!cfg.setup.length && !cfg.teardown.length)) return null;
    const scripts = {};
    const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
    const hashFile = (key, abs) => {
      try { scripts[key] = sha(fs.readFileSync(abs)); } catch (_) { scripts[key] = 'missing'; }
    };
    const rootReal = path.resolve(root);
    for (const c of [...cfg.setup, ...cfg.teardown]) {
      const cmd = String(c);
      for (const raw of cmd.split(/[\s;&|<>()]+/)) {
        const tok = raw.replace(/^["']+|["']+$/g, '');
        if (!tok || tok.startsWith('-')) continue;
        if (!(/[\\/]/.test(tok) || /\.(?:sh|ps1|bat|cmd|js|py|mjs)$/i.test(tok))) continue;
        const abs = path.isAbsolute(tok) ? tok : path.resolve(rootReal, tok);
        // Absolute paths keep their path as the key; relative ones are keyed relative to the repo root.
        const key = path.isAbsolute(tok) ? tok : path.relative(rootReal, abs).split(path.sep).join('/');
        hashFile(key, abs);
      }
    }
    // What a bare `npm run setup` / `make setup` ends up running lives in these files.
    for (const f of ['package.json', 'Makefile', 'makefile', 'GNUmakefile', 'justfile', 'Taskfile.yml']) {
      const abs = path.join(rootReal, f);
      try { if (!fs.existsSync(abs)) continue; } catch (_) { continue; }
      if (f === 'package.json') {
        try {
          const pj = JSON.parse(fs.readFileSync(abs, 'utf8'));
          scripts['package.json#scripts'] = sha(JSON.stringify(pj && pj.scripts && typeof pj.scripts === 'object' ? pj.scripts : {}));
        } catch (_) { scripts['package.json#scripts'] = 'unreadable'; }
        // Only the scripts block: a dependency bump must not ask for the worktree scripts again.
      } else hashFile(f, abs);
    }
    const block = { file: path.relative(root, cfg.path).split(path.sep).join('/'), setup: cfg.setup, teardown: cfg.teardown };
    if (Object.keys(scripts).length) block.scripts = scripts;
    return block;
  } catch (_) { return null; }
}

function worktreeSummary(b) {
  const lines = ['From ' + b.file + ':'];
  for (const c of b.setup || []) lines.push('Setup: ' + c);
  for (const c of b.teardown || []) lines.push('Teardown: ' + c);
  return clip(lines.join('\n'), 1500);
}

const clip = (s, n = 400) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; };

function mcpSummary(def) {
  if (def.url) return clip(def.url);
  const env = def.env && typeof def.env === 'object' ? Object.keys(def.env) : [];
  return clip([def.command, ...(Array.isArray(def.args) ? def.args : [])].filter((x) => x != null).join(' ')) + (env.length ? `  (env: ${clip(env.join(', '), 120)})` : '');
}

function hooksSummary(block) {
  const lines = [];
  for (const [ev, list] of Object.entries(block)) {
    if (!Array.isArray(list)) continue;
    for (const e of list) for (const h of (e && Array.isArray(e.hooks) ? e.hooks : [])) {
      if (h) lines.push(`${ev}: ${clip(h.command || h.prompt || h.type || '', 300)}`);
    }
  }
  return clip(lines.join('\n'), 1500);
}

/** What the folder would run that the user has not approved (new, or changed since approval). */
function pendingProjectItems(cwd, opts = {}) {
  if (!cwd) return [];
  const rec = (readStore()[folderKey(cwd)]) || {};
  const items = [];
  for (const [name, def] of Object.entries(projectMcpDefs(cwd, opts.claudeconfig))) {
    if (!rec.mcp || rec.mcp[name] !== hashOf(def)) items.push({ kind: 'mcp', name, hash: hashOf(def), summary: mcpSummary(def), changed: Boolean(rec.mcp && rec.mcp[name]) });
  }
  const block = projectHooksBlock(cwd);
  if (block && rec.hooks !== hashOf(block)) items.push({ kind: 'hooks', name: 'hooks', hash: hashOf(block), summary: hooksSummary(block), changed: Boolean(rec.hooks) });
  const pblock = projectPermissionsBlock(cwd);
  if (pblock && rec.permissions !== hashOf(pblock)) items.push({ kind: 'permissions', name: 'permissions', hash: hashOf(pblock), summary: permissionsSummary(pblock), changed: Boolean(rec.permissions) });
  const dblock = projectDevcontainerBlock(cwd, opts);
  if (dblock && rec.devcontainer !== hashOf(dblock)) items.push({ kind: 'devcontainer', name: 'devcontainer', hash: hashOf(dblock), summary: devcontainerSummary(dblock), changed: Boolean(rec.devcontainer) });
  const lblock = projectLspBlock(cwd, opts);
  if (lblock && rec.lsp !== hashOf(lblock)) items.push({ kind: 'lsp', name: 'lsp', hash: hashOf(lblock), summary: lspSummary(lblock), changed: Boolean(rec.lsp) });
  const wblock = projectWorktreeBlock(cwd);
  if (wblock) {
    const wrec = readStore()[folderKey(worktreeRoot(cwd))] || {};
    if (wrec.worktree !== hashOf(wblock)) items.push({ kind: 'worktree', name: 'worktree', hash: hashOf(wblock), summary: worktreeSummary(wblock), changed: Boolean(wrec.worktree) });
  }
  return items;
}

/** Approve the listed items as they are on disk right now (a hash is never taken from the caller). */
function approve(cwd, items, opts = {}) {
  if (!cwd) return { approved: [] };
  return withStoreLock(() => approveLocked(cwd, items, opts));
}
function approveLocked(cwd, items, opts) {
  const key = folderKey(cwd);
  const all = readStore();
  const rec = all[key] && typeof all[key] === 'object' ? all[key] : {};
  const want = Array.isArray(items) ? items : pendingProjectItems(cwd, opts);
  const approved = [];
  // approveIfUnchanged passes the hashes it has just checked against disk (inside this same lock): those are
  // written as they are, so a file that changes afterwards is never approved by a recomputed hash (hunt 58).
  if (opts && opts.verifiedHashes) {
    const SINGLE = ['hooks', 'permissions', 'devcontainer', 'lsp'];
    for (const it of want) {
      if (!it || typeof it.hash !== 'string' || !/^[0-9a-f]{64}$/.test(it.hash)) continue;
      if (it.kind === 'mcp') { rec.mcp = { ...(rec.mcp || {}), [String(it.name)]: it.hash }; approved.push({ kind: 'mcp', name: String(it.name) }); }
      else if (SINGLE.includes(it.kind)) { rec[it.kind] = it.hash; approved.push({ kind: it.kind, name: it.kind }); }
      else if (it.kind === 'worktree') {
        const wkey = folderKey(worktreeRoot(cwd));
        const wrec = wkey === key ? rec : (all[wkey] && typeof all[wkey] === 'object' ? all[wkey] : {});
        wrec.worktree = it.hash;
        all[wkey] = wrec;
        approved.push({ kind: 'worktree', name: 'worktree' });
      }
    }
    if (approved.length) { if (Object.keys(rec).length) all[key] = rec; writeStore(all); }
    return { approved };
  }
  const defs = projectMcpDefs(cwd, opts.claudeconfig);
  for (const it of want) {
    if (!it) continue;
    if (it.kind === 'mcp' && defs[it.name]) { rec.mcp = { ...(rec.mcp || {}), [it.name]: hashOf(defs[it.name]) }; approved.push({ kind: 'mcp', name: it.name }); }
    else if (it.kind === 'hooks') { const b = projectHooksBlock(cwd); if (b) { rec.hooks = hashOf(b); approved.push({ kind: 'hooks', name: 'hooks' }); } }
    else if (it.kind === 'permissions') { const b = projectPermissionsBlock(cwd); if (b) { rec.permissions = hashOf(b); approved.push({ kind: 'permissions', name: 'permissions' }); } }
    else if (it.kind === 'devcontainer') { const b = projectDevcontainerBlock(cwd, opts); if (b) { rec.devcontainer = hashOf(b); approved.push({ kind: 'devcontainer', name: 'devcontainer' }); } }
    else if (it.kind === 'lsp') { const b = projectLspBlock(cwd, opts); if (b) { rec.lsp = hashOf(b); approved.push({ kind: 'lsp', name: 'lsp' }); } }
  }
  for (const it of want) {
    if (!it || it.kind !== 'worktree') continue;
    const b = projectWorktreeBlock(cwd);
    if (!b) continue;
    const wkey = folderKey(worktreeRoot(cwd));
    const wrec = wkey === key ? rec : (all[wkey] && typeof all[wkey] === 'object' ? all[wkey] : {});
    wrec.worktree = hashOf(b);
    all[wkey] = wrec;
    approved.push({ kind: 'worktree', name: 'worktree' });
  }
  if (approved.length) { if (Object.keys(rec).length) all[key] = rec; writeStore(all); }
  return { approved };
}

/**
 * Approve only what the user was shown. Each shown item carries the hash it had on the card; an item whose
 * definition on disk now hashes differently (or has gone) is NOT approved and comes back in `changed`, so the
 * card can ask again with the new summary. An item without a hash is never approved here.
 */
function approveIfUnchanged(cwd, shown, opts = {}) {
  if (!cwd) return { approved: [], changed: [] };
  // The check and the write happen under one store lock, and what is written is the hash that was checked:
  // approve() would read the files again after waiting for the lock, and approve content the user never saw.
  return withStoreLock(() => approveIfUnchangedLocked(cwd, shown, opts));
}
function approveIfUnchangedLocked(cwd, shown, opts) {
  const defs = projectMcpDefs(cwd, opts.claudeconfig);
  const block = projectHooksBlock(cwd);
  const pblock = projectPermissionsBlock(cwd);
  const dblock = projectDevcontainerBlock(cwd, opts);
  const lblock = projectLspBlock(cwd, opts);
  const wblock = projectWorktreeBlock(cwd);
  const ok = [];
  const changed = [];
  for (const it of Array.isArray(shown) ? shown : []) {
    if (!it || typeof it !== 'object') continue;
    const hash = typeof it.hash === 'string' ? it.hash : '';
    const now = it.kind === 'mcp' ? (defs[it.name] ? hashOf(defs[it.name]) : '') : it.kind === 'hooks' ? (block ? hashOf(block) : '') : it.kind === 'permissions' ? (pblock ? hashOf(pblock) : '') : it.kind === 'devcontainer' ? (dblock ? hashOf(dblock) : '') : it.kind === 'lsp' ? (lblock ? hashOf(lblock) : '') : it.kind === 'worktree' ? (wblock ? hashOf(wblock) : '') : '';
    if (hash && now && hash === now) ok.push({ kind: it.kind, name: it.kind === 'hooks' || it.kind === 'permissions' || it.kind === 'devcontainer' || it.kind === 'lsp' || it.kind === 'worktree' ? it.kind : String(it.name), hash: now });
    else changed.push({ kind: it.kind, name: String(it.name) });
  }
  const r = ok.length ? approveLocked(cwd, ok, { ...opts, verifiedHashes: true }) : { approved: [] };
  return { approved: r.approved, changed };
}

function revoke(cwd) {
  if (!cwd) return false;
  return withStoreLock(() => revokeLocked(cwd));
}
function revokeLocked(cwd) {
  const all = readStore();
  const key = folderKey(cwd);
  if (!(key in all)) return false;
  delete all[key];
  writeStore(all);
  return true;
}

function isMcpApproved(cwd, name, def) {
  if (!cwd) return false;
  const rec = readStore()[folderKey(cwd)];
  return Boolean(rec && rec.mcp && rec.mcp[name] && rec.mcp[name] === hashOf(def));
}

function areHooksApproved(cwd, hooksBlock) {
  if (!cwd) return false;
  const rec = readStore()[folderKey(cwd)];
  return Boolean(rec && rec.hooks && rec.hooks === hashOf(hooksBlock));
}

function arePermissionsApproved(cwd, block) {
  if (!cwd) return false;
  const rec = readStore()[folderKey(cwd)];
  return Boolean(rec && rec.permissions && rec.permissions === hashOf(block));
}

/** True when `block` (devcontainerBlockOf(...) of the commands about to run) is what this folder approved. */
function isDevcontainerApproved(cwd, block) {
  if (!cwd || !block) return false;
  const rec = readStore()[folderKey(cwd)];
  return Boolean(rec && rec.devcontainer && rec.devcontainer === hashOf(block));
}

/**
 * True when the folder approved running ITS OWN language tools (kind 'lsp': node_modules/.bin servers, node_modules/typescript,
 * a Pyright venv) exactly as they are on disk now. Other approvals (hooks, MCP servers, ...) do not unlock these. A folder with
 * no such files has nothing to approve, so this is false (global servers need no approval).
 */
function isLspApproved(cwd, opts = {}) {
  if (!cwd) return false;
  const rec = readStore()[folderKey(cwd)];
  if (!rec || !rec.lsp) return false;
  const b = projectLspBlock(cwd, opts);
  return Boolean(b && rec.lsp === hashOf(b));
}

/** True when this repo's worktree setup/teardown scripts are what the user approved (hash of the block as on disk now). */
function areWorktreeScriptsApproved(cwd) {
  if (!cwd) return false;
  const b = projectWorktreeBlock(cwd);
  if (!b) return false;
  const rec = readStore()[folderKey(worktreeRoot(cwd))];
  return Boolean(rec && rec.worktree && rec.worktree === hashOf(b));
}

/** True when the folder has any approval on record (an MCP server, hooks, permission rules or a dev container command). Not used to unlock language tools (isLspApproved) any more; git-safe.js uses it to keep a trusted folder's git filters (Git LFS) for commit/pull/push/merge. */
function isFolderTrusted(cwd) {
  if (!cwd) return false;
  const rec = readStore()[folderKey(cwd)];
  if (!rec || typeof rec !== 'object') return false;
  return Boolean((rec.mcp && Object.keys(rec.mcp).length) || rec.hooks || rec.permissions || rec.devcontainer);
}

/** What a folder has approved right now (names only), for the settings/list call. */
function approvedFor(cwd) {
  const rec = (cwd && readStore()[folderKey(cwd)]) || {};
  return { mcp: Object.keys(rec.mcp || {}), hooks: Boolean(rec.hooks), permissions: Boolean(rec.permissions), devcontainer: Boolean(rec.devcontainer), lsp: Boolean(rec.lsp), worktree: Boolean(rec.worktree) };
}

module.exports = { projectWorktreeBlock, areWorktreeScriptsApproved, worktreeRoot, pendingProjectItems, approve, approveIfUnchanged, revoke, isMcpApproved, areHooksApproved, arePermissionsApproved, isDevcontainerApproved, isLspApproved, projectLspBlock, isFolderTrusted, devcontainerBlockOf, devcontainerSummary, approvedFor, projectHooksBlock, projectPermissionsBlock, projectPermissionsParts, projectSettingsFiles, hashOf, canonical, folderKey, storeFile };
