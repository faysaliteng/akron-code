'use strict';
// Akron Bot — Plugins & Connectors directory (desktop-app parity).
//
// Two layers:
//   1. connector-catalog.js — curated offline directory (connectors + plugins).
//   2. mcpregistry.js       — live feed from registry.modelcontextprotocol.io so
//                             the long tail of community MCP servers is browsable.
//
// The UI and the model tools only ever see one merged surface: categories,
// search, install/uninstall state persisted to ~/.autobot/plugins.json, and
// model-facing tools (plugins__list_plugins / search_plugins /
// search_connectors / suggest_plugin_install / mcp-registry__*).
//
// Installing a connector does NOT ship third-party code: it records intent and,
// when the entry carries an MCP endpoint (or a stdio command), main.js registers
// it with the MCP client so its tools become available. Entries without an
// endpoint (OAuth-only hosted connectors) are marked "requires sign-in".

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const curated = require('./connector-catalog');
const registry = require('./mcpregistry');
const repoPacks = require('./repo-packs');
const featuredPacks = require('./repo-packs-catalog');

const DATA_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
function pluginsFile() {
  return process.env.AUTOBOT_PLUGINS_FILE || path.join(DATA_DIR, 'plugins.json');
}
const LIST_DEFAULT_LIMIT = 5000;

function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }
function readJSON(file, fallback) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  return fallback;
}
function writeJSON(file, v) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw e;
  }
}

const CATALOG = curated.CATALOG;
const CURATED_BY_ID = curated.BY_ID;

function normName(n) { return String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }

// Merged view: curated wins on name collisions so the familiar rows stay.
// Item 70: the composer's plugin badge asks for this every 60 s; rebuilding the
// merged list (thousands of registry rows) each time was main-thread work for
// nothing. It is rebuilt only when the registry list itself changes.
let _pool = null;
let _poolKey = null;
function pool() {
  const reg = registry.all();
  if (_pool && _poolKey && _poolKey.ref === reg && _poolKey.len === reg.length) return _pool;
  _pool = buildPool(reg);
  _poolKey = { ref: reg, len: reg.length };
  return _pool;
}
function buildPool(reg) {
  const out = CATALOG.slice();
  const names = new Set(out.map((e) => normName(e.name)));
  for (const e of reg) {
    const k = normName(e.name);
    if (names.has(k)) continue;
    names.add(k);
    out.push(e);
  }
  return out;
}

function lookup(id) { return CURATED_BY_ID.get(id) || registry.get(id) || null; }
// Catalog entry with the user's custom endpoint/command and install state applied.
function getEntry(id) { const e = lookup(id); return e ? decorate(e, getState()) : null; }

// ---- Install state ---------------------------------------------------------
function getState() {
  const s = readJSON(pluginsFile(), { installed: {}, config: {}, gitSources: {} });
  if (!s.installed) s.installed = {};
  if (!s.config) s.config = {};
  if (!s.gitSources) s.gitSources = {};
  return s;
}
// True when the state file exists but cannot be parsed: saving over it would wipe every plugin.
function stateFileCorrupt() {
  const f = pluginsFile();
  try {
    if (!fs.existsSync(f)) return false;
    const raw = fs.readFileSync(f, 'utf8');
    if (!raw.trim()) return false;
    JSON.parse(raw);
    return false;
  } catch (_) { return true; }
}
function saveState(s) {
  if (stateFileCorrupt()) {
    const f = pluginsFile();
    try { fs.copyFileSync(f, f + '.bak'); } catch (_) {}
    return { ok: false, error: 'plugins.json is unreadable; it was kept as plugins.json.bak and not overwritten. Fix or remove it, then retry.' };
  }
  try { writeJSON(pluginsFile(), s); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  return { ok: true };
}

// One queue per plugin id: install/update never interleave for the same plugin.
const _idLocks = new Map();
const _idBusy = new Map(); // id -> operations queued or running (zero the moment the last one settles)
function withIdLock(id, fn) {
  const prev = _idLocks.get(id) || Promise.resolve();
  _idBusy.set(id, (_idBusy.get(id) || 0) + 1);
  const done = () => { const n = (_idBusy.get(id) || 1) - 1; if (n > 0) _idBusy.set(id, n); else _idBusy.delete(id); };
  const run = prev.then(fn, fn);
  run.then(done, done);
  const tail = run.catch(() => {});
  _idLocks.set(id, tail);
  tail.then(() => { if (_idLocks.get(id) === tail) _idLocks.delete(id); });
  return run;
}

function decorate(entry, state) {
  const inst = state.installed[entry.id];
  const cfg = (state.config && state.config[entry.id]) || {};
  const effectiveEndpoint = cfg.customEndpoint || entry.endpoint || null;
  const effectiveCommand = cfg.customCommand || entry.command || null;
  const builtInAdapter = entry.id === 'rea'
    ? 'rea'
    : (['gdrive', 'gdocs', 'gsheets', 'gslides'].includes(entry.id) ? 'gdrive' : null);
  // A user-supplied endpoint/command makes a catalog-only row runnable.
  const userMadeRunnable = !!(cfg.customEndpoint || cfg.customCommand);
  return {
    ...entry,
    available: entry.available === false && !userMadeRunnable ? false : true,
    ...(effectiveEndpoint ? { endpoint: effectiveEndpoint } : {}),
    ...(effectiveCommand ? { command: effectiveCommand } : {}),
    builtInAdapter,
    hasApiKey: !!cfg.hasApiKey,
    hasCustomEndpoint: !!cfg.customEndpoint,
    hasCustomCommand: !!cfg.customCommand,
    configMode: cfg.mode || null,
    toolCount: cfg.toolCount || 0,
    lastTestAt: cfg.lastTestAt || null,
    lastTestOk: cfg.lastTestOk != null ? !!cfg.lastTestOk : null,
    origin: entry.origin || 'curated',
    installed: !!inst,
    installedAt: inst ? inst.at : null,
    requiresSignIn: !!inst && entry.auth !== 'none' && !cfg.connected,
    connected: !!cfg.connected,
    enabled: !cfg.disabled, // the user's on/off switch (composer + menu); off = tools disconnected
  };
}

function listPlugins(opts) {
  const state = getState();
  let list = pool();
  if (opts && opts.type) list = list.filter((e) => e.type === opts.type);
  if (opts && opts.category) list = list.filter((e) => e.category === opts.category);
  if (opts && opts.installedOnly) list = list.filter((e) => state.installed[e.id]);
  const limit = (opts && opts.limit) || LIST_DEFAULT_LIMIT;
  return list.slice(0, limit).map((e) => decorate(e, state));
}

function categories() {
  const set = new Set(pool().map((e) => e.category));
  return [...set];
}

function score(entry, terms) {
  const hay = (entry.name + ' ' + entry.id + ' ' + entry.description + ' ' + entry.category + ' ' + (entry.tools || []).join(' ') + ' ' + (entry.provides || []).join(' ')).toLowerCase();
  let s = 0;
  for (const t of terms) {
    if (!t) continue;
    // Every term must appear somewhere: multi-word queries narrow the list
    // instead of widening it (searching "linear issues" must return Linear).
    if (!hay.includes(t)) return 0;
    if (entry.name.toLowerCase().includes(t)) s += 8;
    s += 3;
    if (hay.split(/\W+/).includes(t)) s += 2;
  }
  return s;
}

function search(query, opts) {
  const q = String(query || '').trim().toLowerCase();
  const state = getState();
  let base = pool();
  if (opts && opts.type) base = base.filter((e) => e.type === opts.type);
  if (opts && opts.category) base = base.filter((e) => e.category === opts.category);
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = base.map((e) => ({ e, s: terms.length ? score(e, terms) : 1 }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => decorate(x.e, state));
  const limit = (opts && opts.limit) || 12;
  return scored.slice(0, limit);
}

function suggest(goal, opts) {
  // Rank by keyword overlap between the goal and the entry description.
  const q = String(goal || '').toLowerCase();
  const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const state = getState();
  const base = pool().filter((e) => !state.installed[e.id] && e.available !== false);
  const scored = base.map((e) => {
    const hay = (e.name + ' ' + e.description + ' ' + e.category + ' ' + (e.tools || []).join(' ') + ' ' + (e.provides || []).join(' ')).toLowerCase();
    let s = 0;
    for (const w of words) if (hay.includes(w)) s += 1;
    return { e, s };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  return scored.slice(0, (opts && opts.limit) || 5).map((x) => decorate(x.e, state));
}

function install(id, config) {
  const entry = lookup(id);
  if (!entry) return { ok: false, error: `Unknown plugin/connector id: ${id}` };
  const state = getState();
  const custom = (config && (config.customEndpoint || config.customCommand)) || (state.config[id] && (state.config[id].customEndpoint || state.config[id].customCommand));
  if (entry.available === false && !custom) {
    return { ok: false, unavailable: true, error: `${entry.name}: ${entry.unavailableReason || 'not available yet'}` };
  }
  state.installed[id] = { at: Date.now() };
  if (config) state.config[id] = { ...(state.config[id] || {}), ...config };
  saveState(state);
  return { ok: true, entry: decorate(entry, state) };
}

function uninstall(id) {
  const state = getState();
  if (!state.installed[id]) return { ok: false, error: `Not installed: ${id}` };
  delete state.installed[id];
  delete state.config[id];
  saveState(state);
  return { ok: true, id };
}

function markConnected(id) {
  const state = getState();
  state.config[id] = { ...(state.config[id] || {}), connected: true, connectedAt: Date.now() };
  saveState(state);
  const entry = lookup(id);
  return entry ? decorate(entry, state) : null;
}

function setConfig(id, patch) {
  const state = getState();
  state.config[id] = { ...(state.config[id] || {}), ...(patch || {}) };
  saveState(state);
  const entry = lookup(id);
  return entry ? decorate(entry, state) : null;
}

// Format a catalog slice for the model.
function formatList(list, title) {
  if (!list || !list.length) return (title || 'RESULTS') + ':\n(none)';
  const lines = list.map((e) => {
    const st = e.available === false ? ' · not available yet (no official MCP server)' : e.installed ? (e.requiresSignIn ? ' · installed, needs sign-in' : ' · installed') : '';
    return `- ${e.name} [${e.type}/${e.category}] (${e.id})${st}\n    ${e.description}`;
  });
  return (title || 'RESULTS') + ':\n' + lines.join('\n');
}

function formatSuggest(list, goal) {
  if (!list || !list.length) return `No matching connectors found for: ${goal}`;
  const lines = list.map((e, i) => `${i + 1}. ${e.name} (${e.id}) — ${e.description}${e.installed ? ' [installed]' : ''}`);
  return `Suggested for "${goal}":\n` + lines.join('\n') + '\n\nInstall with: plugins install ' + list[0].id;
}

// ---- External Git Plugins & Skills tracking + fast-forward auto-update ----
function gitPluginsDir() {
  return process.env.AUTOBOT_GIT_PLUGINS_DIR || path.join(DATA_DIR, 'plugins-git');
}

function defaultSkillsDir() {
  return process.env.AUTOBOT_SKILLS_DIR || path.join(DATA_DIR, 'skills');
}

function execGit(args, cwd, timeout) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'protocol.ext.allow=never', ...args], {
      cwd: cwd || undefined,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      timeout: timeout || 60000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim() || (err ? err.message : ''),
      });
    });
  });
}

// Crash leftovers next to a plugin folder: `<dir>.old-<pid>-*` (the previous copy, moved aside during a swap)
// and `<dir>.staging-<pid>-*` (a half-made clone). Run under the id's lock (or before any swap of `dir`):
// the newest .old-* comes back when `dir` is missing or unusable; stale (> 1 h) leftovers are deleted.
// A leftover owned by another live process is never touched. Returns { restored, removed }.
const LEFTOVER_MAX_AGE = 60 * 60 * 1000;
function sweepLeftovers(dir, { isGood = (d) => fs.existsSync(path.join(d, '.git')), maxAge = LEFTOVER_MAX_AGE } = {}) {
  const out = { restored: false, removed: 0 };
  let names;
  const parent = path.dirname(dir);
  const base = path.basename(dir);
  try { names = fs.readdirSync(parent); } catch (_) { return out; }
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(old|staging)-(\\d+)-`);
  const items = [];
  for (const n of names) {
    const m = re.exec(n);
    if (!m) continue;
    const pid = Number(m[2]);
    if (pid !== process.pid) { let alive = false; try { process.kill(pid, 0); alive = true; } catch (e) { alive = !!(e && e.code === 'EPERM'); } if (alive) continue; }
    const full = path.join(parent, n);
    let mt = 0; try { mt = fs.statSync(full).mtimeMs; } catch (_) { continue; }
    items.push({ kind: m[1], full, mt });
  }
  if (!items.length) return out;
  const drop = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); out.removed++; } catch (_) {} };
  const good = (d) => { try { return isGood(d); } catch (_) { return false; } };
  let kept = null;
  if (!(fs.existsSync(dir) && good(dir))) {
    const olds = items.filter((i) => i.kind === 'old' && good(i.full)).sort((a, b) => b.mt - a.mt);
    if (olds.length) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
        fs.renameSync(olds[0].full, dir);
        out.restored = true; kept = olds[0].full;
      } catch (_) {}
    }
  }
  const now = Date.now();
  for (const i of items) if (i.full !== kept && now - i.mt > maxAge) drop(i.full);
  if (out.restored) for (const i of items) if (i.full !== kept && i.kind === 'old' && fs.existsSync(i.full)) drop(i.full);
  return out;
}
// Every plugin/marketplace clone folder under `root`, once per process and root.
const _swept = new Set();
function sweepAllLeftovers(rootDir) {
  const r = path.resolve(rootDir);
  if (_swept.has(r)) return;
  _swept.add(r);
  let names; try { names = fs.readdirSync(r); } catch (_) { return; }
  const bases = new Set();
  for (const n of names) { const m = /^(.+)\.(old|staging)-\d+-/.exec(n); if (m) bases.add(m[1]); }
  for (const b of bases) sweepLeftovers(path.join(r, b));
}

// Clone or refresh `dir` from `url` without ever destroying a working checkout on failure.
//  - existing clone: fetch one ref (sha, else ref, else the default), verify the pin, reset,
//    run validate(dir); any failure resets back to the previous commit and returns the error.
//  - new clone: made in a staging folder next to `dir`, pinned and validated there, then moved
//    into place; an existing non-git folder is only replaced once the new one is good.
async function syncRepo(url, dir, { ref = '', sha = '', validate = null, timeout = 180000 } = {}) {
  const g = (a, cwd) => execGit(a, cwd, timeout);
  const wantRef = ref ? String(ref).trim() : '';
  const pin = sha ? String(sha).trim().toLowerCase() : '';
  if (wantRef && !SAFE_REF.test(wantRef)) return { ok: false, error: 'Invalid branch or tag name' };
  if (pin && !SAFE_SHA.test(pin)) return { ok: false, error: 'Invalid commit sha' };
  const atPin = async (cwd) => { const h = await g(['rev-parse', 'HEAD'], cwd); return h.ok && h.stdout.toLowerCase().startsWith(pin); };
  sweepLeftovers(dir);
  const pinErr = `The repository is not at the pinned commit ${pin.slice(0, 12)}; refusing to use it`;
  let usable = fs.existsSync(path.join(dir, '.git'));
  let prev = null;
  if (usable) {
    prev = await g(['rev-parse', 'HEAD'], dir);
    const origin = prev.ok ? await g(['remote', 'get-url', 'origin'], dir) : { ok: false };
    // A corrupt clone, or one with no origin, can never fetch: rebuild it in a staging folder below.
    if (!prev.ok || !origin.ok) usable = false;
    // Hunt 42: a clone of ANOTHER repository (an id collision, or an origin changed on disk) is never refreshed
    // from its own origin as if it were the requested one: it is re-cloned from `url` and replaced once good.
    else if (normGitUrl(origin.stdout) !== normGitUrl(url)) usable = false;
  }
  if (usable) {
    const rollback = async () => { if (prev.ok) await g(['reset', '--hard', prev.stdout], dir); };
    let f = await g(['fetch', '--depth', '1', 'origin', ...(pin || wantRef ? [pin || wantRef] : [])], dir);
    // A server that will not fetch by (short) sha: fetch the ref (or the default branch) and verify the pin below.
    if (!f.ok && pin) f = await g(['fetch', '--depth', '1', 'origin', wantRef || 'HEAD'], dir);
    if (!f.ok) return { ok: false, error: f.stderr || 'git fetch failed' };
    if (pin) {
      // ^{commit}: an annotated tag's FETCH_HEAD is the tag object, not the commit.
      const fh = await g(['rev-parse', 'FETCH_HEAD^{commit}'], dir);
      if (!fh.ok || !fh.stdout.toLowerCase().startsWith(pin)) return { ok: false, error: pinErr };
    }
    const r = await g(['reset', '--hard', 'FETCH_HEAD'], dir);
    if (!r.ok) { await rollback(); return { ok: false, error: r.stderr || 'git reset failed' }; }
    if (pin && !(await atPin(dir))) { await rollback(); return { ok: false, error: pinErr }; }
    const bad = validate ? validate(dir) : '';
    if (bad) { await rollback(); return { ok: false, error: bad }; }
    return { ok: true };
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const stage = `${dir}.staging-${process.pid}-${Date.now().toString(36)}`;
  const drop = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} };
  drop(stage);
  const fail = (error) => { drop(stage); return { ok: false, error }; };
  let c = await g(['clone', '--depth', '1', ...(wantRef ? ['--branch', wantRef] : []), url, stage]);
  if (!c.ok && wantRef) {
    drop(stage);
    c = await g(['clone', '--depth', '1', url, stage]);
    if (c.ok) {
      const f = await g(['fetch', '--depth', '1', 'origin', wantRef], stage);
      const co = f.ok ? await g(['checkout', '-f', '--detach', 'FETCH_HEAD'], stage) : f;
      if (!co.ok) return fail(co.stderr || `could not check out ${wantRef}`);
    }
  }
  if (!c.ok) return fail(c.stderr || 'git clone failed');
  if (pin && !(await atPin(stage))) {
    let f = await g(['fetch', '--depth', '1', 'origin', pin], stage);
    let co = f.ok ? await g(['checkout', '-f', '--detach', 'FETCH_HEAD'], stage) : f;
    if (!co.ok || !(await atPin(stage))) {
      // Fetch-by-sha refused (or a short sha): take the full history and check the pin out by name.
      f = await g(['fetch', '--depth', '2147483647', 'origin'], stage);
      co = f.ok ? await g(['checkout', '-f', '--detach', `${pin}^{commit}`], stage) : f;
      if (!co.ok || !(await atPin(stage))) return fail(pinErr);
    }
  }
  const bad = validate ? validate(stage) : '';
  if (bad) return fail(bad);
  let old = '';
  try {
    if (fs.existsSync(dir)) { old = `${dir}.old-${process.pid}-${Date.now().toString(36)}`; fs.renameSync(dir, old); }
    fs.renameSync(stage, dir);
  } catch (e) {
    if (old && !fs.existsSync(dir)) { try { fs.renameSync(old, dir); } catch (_) {} }
    return fail(String((e && e.message) || e));
  }
  if (old) drop(old);
  return { ok: true };
}
const cloneStaged = syncRepo;

function sanitizeGitPluginId(raw) {
  const clean = String(raw || '').trim().replace(/\.git$/i, '').split(/[\\/]/).filter(Boolean).pop() || 'git-plugin';
  return clean.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'git-plugin';
}

const RENDERER_CONFIG_KEYS = ['disabled', 'mode', 'note'];
function isLocalGitSource(url) {
  const s = String(url || '').trim();
  return /^file:/i.test(s) || /^[\\/]/.test(s) || /^[A-Za-z]:[\\/]/.test(s) || /^\.{1,2}([\\/]|$)/.test(s) || /^~/.test(s);
}
// For payloads that come from the renderer (IPC): returns a safe copy, or {ok:false,error}.
// Drops gitDir/skillsDir, keeps only harmless config keys, refuses local or file:// sources.
function sanitizeRendererInstall(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const url = String(p.url || '').trim();
  if (!url || !isAllowedGitSource(url)) return { ok: false, error: 'Invalid Git repository URL' };
  if (isLocalGitSource(url)) return { ok: false, error: 'Local paths and file:// sources cannot be installed from the app window' };
  const out = { url };
  if (p.id != null) out.id = String(p.id);
  if (p.branch != null) out.branch = String(p.branch);
  if (p.config && typeof p.config === 'object' && !Array.isArray(p.config)) {
    const cfg = {};
    for (const k of RENDERER_CONFIG_KEYS) {
      const v = p.config[k];
      if (typeof v === 'string' || typeof v === 'boolean') cfg[k] = v;
    }
    out.config = cfg;
  }
  return out;
}

// Sources that come from a remote marketplace or catalog (JSON a stranger controls) must be a
// real remote: https, ssh or git@. Never file:// or a local path. Tests that build local bare
// repos as remotes set AUTOBOT_ALLOW_LOCAL_GIT_SOURCES=1; nothing in the app sets it.
function isRemoteGitSource(url) {
  const s = String(url || '').trim();
  return /^(https?:\/\/|ssh:\/\/|git@[\w.-]+:)/i.test(s) && !isLocalGitSource(s);
}
function isAllowedRemoteSource(url) {
  return isAllowedGitSource(url) && (isRemoteGitSource(url) || process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES === '1');
}
const SAFE_REF = /^[A-Za-z0-9_][\w./@+-]{0,199}$/;
const SAFE_SHA = /^[0-9a-f]{7,64}$/i;

function isAllowedGitSource(url) {
  const s = String(url || '').trim();
  return /^(https?:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/|\/|[A-Za-z]:[\\/])/i.test(s);
}

// Every surface the repo has (skills, agents, commands; MCP + rules listed
// opt-in) goes through repo-packs into Akron-owned folders with a manifest.
// Packs live next to plugins.json (~/.autobot by default).
function packOpts(extra = {}) {
  return { home: path.dirname(pluginsFile()), ...extra };
}

function syncGitPluginSkills(id, repoDir, targetSkillsDir, extra = {}) {
  const man = repoPacks.installFromDir(repoDir, id, packOpts({
    skillsDir: targetSkillsDir || defaultSkillsDir(),
    otherPluginIds: Object.keys(getState().gitSources || {}).filter((k) => k !== id),
    ...extra,
  }));
  // Refused (another source owns this pack id, or the folder is a link / outside its clone): nothing was written.
  if (man && man.ok === false) return { man: null, synced: [], error: man.error || 'The plugin could not be installed' };
  return { man, synced: ((man && man.installed && man.installed.skills) || []).map((s) => s.dir) };
}

// The real folder of `subdir` inside the clone `repoDir`: never a link itself and never outside the clone.
function containedPluginFolder(repoDir, subdir = '') {
  const base = path.resolve(String(repoDir || ''));
  const lexical = path.resolve(base, String(subdir || '.'));
  const lrel = path.relative(base, lexical);
  if (lrel.startsWith('..') || path.isAbsolute(lrel)) return { ok: false, error: 'The plugin folder is outside its repository' };
  let st; try { st = fs.lstatSync(lexical); } catch (_) { return { ok: false, error: `Plugin folder not found: ${subdir || '.'}` }; }
  if (st.isSymbolicLink()) return { ok: false, error: 'The plugin folder is a link' };
  let realBase; let real;
  try { realBase = fs.realpathSync(base); real = fs.realpathSync(lexical); } catch (_) { return { ok: false, error: `Plugin folder not found: ${subdir || '.'}` }; }
  const rel = path.relative(realBase, real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, error: 'The plugin folder is outside its repository' };
  if (!fs.statSync(real).isDirectory()) return { ok: false, error: `Plugin folder not found: ${subdir || '.'}` };
  return { ok: true, dir: real };
}

// MCP servers an update switched off because their definition changed upstream.
function reapprovalNames(man) {
  return ((man && man.mcp && man.mcp.needsReapproval) || []).map((r) => r.name);
}

function readGitPluginManifest(repoDir, fallbackId) {
  for (const rel of ['plugin.json', '.claude-plugin/plugin.json', 'package.json']) {
    const p = path.join(repoDir, rel);
    try {
      if (fs.existsSync(p)) {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        return {
          name: String(j.name || fallbackId),
          description: String(j.description || ''),
        };
      }
    } catch (_) {}
  }
  return { name: fallbackId, description: '' };
}

async function inspectGitHead(repoDir) {
  const sha = await execGit(['rev-parse', 'HEAD'], repoDir);
  const br = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoDir);
  return {
    commitSha: sha.ok ? sha.stdout : '',
    branch: br.ok && br.stdout !== 'HEAD' ? br.stdout : 'main',
    detached: !(br.ok && br.stdout !== 'HEAD'),
  };
}

// Source identity: scheme-, user- and .git-insensitive `host/owner/repo` (+ `#subdir`), so the same repository over
// ssh and https is one source. Local paths and file:// keep their path.
function normGitUrl(u) {
  let t = String(u || '').trim();
  let sub = '';
  const h = t.indexOf('#');
  if (h >= 0) { sub = t.slice(h + 1).replace(/^\/+|\/+$/g, ''); t = t.slice(0, h); }
  t = t.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const CI_HOSTS = /^(github\.com|gitlab\.com|bitbucket\.org)$/;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(?!\d+\/)([^\s]+)$/.exec(t);
  const remote = /^(https?|ssh|git):\/\/([^/]*)(\/.*)?$/i.exec(t);
  const build = (host, port, p) => {
    host = host.toLowerCase();
    const path2 = CI_HOSTS.test(host) ? p.toLowerCase() : p;
    return `${host}${port ? ':' + port : ''}${path2}`;
  };
  if (remote) {
    const scheme = remote[1].toLowerCase();
    const am = /^(?:[^@]*@)?(.*?)(?::(\d+))?$/.exec(remote[2]);
    let port = am[2] || '';
    if ((scheme === 'https' && port === '443') || (scheme === 'http' && port === '80') || (scheme === 'ssh' && port === '22') || (scheme === 'git' && port === '9418')) port = '';
    t = build(am[1], port, remote[3] || '');
  } else if (scp && !/^[A-Za-z]:[\\/]/.test(t) && /^[\w.-]+@/.test(t)) {
    t = build(scp[1], '', `/${scp[2].replace(/^\/+/, '')}`);
  }
  // Local and file:// paths stay exactly as given (the file system may be case-sensitive).
  return sub ? `${t}#${sub}` : t;
}

// A plugin id belongs to the source it was first installed from: another marketplace or
// another repository must not overwrite it (its skills, agents and MCP definitions).
function sourceOwnerError(pluginId, { url = '', marketplace = null } = {}) {
  const rec = (getState().gitSources || {})[pluginId];
  if (!rec) return null;
  const sameMarket = !rec.marketplace || !marketplace || rec.marketplace === marketplace;
  const sameUrl = !rec.url || !url || normGitUrl(rec.url) === normGitUrl(url);
  if (sameMarket && sameUrl) return null;
  const from = rec.marketplace && marketplace && rec.marketplace !== marketplace ? `marketplace ${rec.marketplace}` : (rec.url || `marketplace ${rec.marketplace}`);
  return `A ${sameMarket ? 'different plugin' : 'plugin'} named ${pluginId} is already installed from ${from}; remove it first`;
}

// gitDir is test-only; the IPC layer strips it (see sanitizeRendererInstall).
function installGitPlugin(opts = {}) {
  const pluginId = sanitizeGitPluginId((opts && (opts.id || opts.url)) || '');
  return withIdLock(pluginId, () => installGitPluginNow(opts));
}

async function installGitPluginNow({ url, id, branch, sha, skillsDir, gitDir, config, marketplace = null, remoteOnly = false } = {}) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !isAllowedGitSource(cleanUrl)) {
    return { ok: false, error: 'Invalid Git repository URL or path' };
  }
  // A source named by a marketplace or catalog is never a local path.
  if ((marketplace || remoteOnly) && !isAllowedRemoteSource(cleanUrl)) {
    return { ok: false, error: 'A marketplace plugin must come from an https or ssh Git URL, not a local path or file:// source' };
  }
  const ref = branch ? String(branch).trim() : '';
  if (ref && !SAFE_REF.test(ref)) return { ok: false, error: 'Invalid branch or tag name' };
  const pin = sha ? String(sha).trim().toLowerCase() : '';
  if (pin && !SAFE_SHA.test(pin)) return { ok: false, error: 'Invalid commit sha' };
  const pluginId = sanitizeGitPluginId(id || cleanUrl);
  const ownerErr = sourceOwnerError(pluginId, { url: cleanUrl, marketplace });
  if (ownerErr) return { ok: false, id: pluginId, error: ownerErr };
  const root = gitDir || gitPluginsDir();
  ensureDir(root);
  const destDir = path.join(root, pluginId);
  sweepLeftovers(destDir);

  if (fs.existsSync(path.join(destDir, '.git'))) {
    const origin = await execGit(['remote', 'get-url', 'origin'], destDir);
    if (origin.ok && normGitUrl(origin.stdout) !== normGitUrl(cleanUrl)) {
      return { ok: false, id: pluginId, error: `A different plugin named ${pluginId} is already installed (from ${origin.stdout}). Remove it first or choose another name.` };
    }
    const prevHead = await execGit(['rev-parse', 'HEAD'], destDir);
    const prevBranch = ref || ((getState().gitSources || {})[pluginId] || {}).branch || (await inspectGitHead(destDir)).branch;
    // Fetch exactly one ref so FETCH_HEAD can never be a stale or unrelated branch.
    const target = pin || prevBranch;
    let fetched = await execGit(['fetch', 'origin', target], destDir);
    if (!fetched.ok && pin) fetched = await execGit(['fetch', 'origin', prevBranch], destDir);
    if (!fetched.ok) return { ok: false, id: pluginId, error: fetched.stderr || 'git fetch failed' };
    let moved;
    if (pin) {
      moved = await execGit(['checkout', '-f', '--detach', `${pin}^{commit}`], destDir);
      // The sha could not be fetched (short sha, server refuses): the branch was fetched instead; try it as the pin.
      if (!moved.ok && fetched.ok) moved = await execGit(['checkout', '-f', '--detach', 'FETCH_HEAD^{commit}'], destDir);
    }
    else if (ref) moved = await execGit(['checkout', '-f', '--detach', 'FETCH_HEAD'], destDir);
    else moved = await execGit(['merge', '--ff-only', 'FETCH_HEAD'], destDir);
    if (!moved.ok) return { ok: false, id: pluginId, error: moved.stderr || 'git merge --ff-only failed' };
    if (pin) {
      const h = await execGit(['rev-parse', 'HEAD'], destDir);
      if (!h.ok || !h.stdout.toLowerCase().startsWith(pin)) {
        if (prevHead.ok) await execGit(['checkout', '-f', '--detach', prevHead.stdout], destDir);
        return { ok: false, id: pluginId, error: `The repository is not at the pinned commit ${pin.slice(0, 12)}; refusing to install` };
      }
    }
  } else {
    if (fs.existsSync(destDir)) {
      const inDefault = path.resolve(destDir).startsWith(path.resolve(gitPluginsDir()) + path.sep);
      if (!inDefault && !process.env.AUTOBOT_ALLOW_TEST_GITDIR) return { ok: false, id: pluginId, error: 'Refusing to remove a folder outside the plugins directory' };
      // Not removed here: the staging swap replaces it only once the new clone is good.
    }
    const cloned = await cloneStaged(cleanUrl, destDir, { ref, sha: pin });
    if (!cloned.ok) return { ok: false, id: pluginId, error: cloned.error };
  }

  const head = await inspectGitHead(destDir);
  const manifest = readGitPluginManifest(destDir, pluginId);
  const featured = featuredPacks.BY_ID.get(pluginId) || null;
  const prev = (getState().gitSources || {})[pluginId] || {};
  const { man: pack, synced: syncedSkills, error: syncErr } = syncGitPluginSkills(pluginId, destDir, skillsDir, {
    url: cleanUrl,
    commit: head.commitSha,
    excludeSkills: (featured && featured.excludeSkills) || prev.excludeSkills || [],
    legacyPrefixCleanup: !!prev.id,
    featured: featured ? featured.id : null,
  });
  if (syncErr) return { ok: false, id: pluginId, error: syncErr };
  const now = Date.now();
  const state = getState(); // re-read right before saving: patch only this id
  state.installed[pluginId] = state.installed[pluginId] || { at: now, source: 'git' };
  if (config && typeof config === 'object') {
    state.config[pluginId] = { ...(state.config[pluginId] || {}), ...config };
  }
  state.gitSources[pluginId] = {
    ...prev,
    id: pluginId,
    name: manifest.name,
    description: manifest.description,
    url: cleanUrl,
    branch: branch || (head.detached && prev.branch) || head.branch,
    pinSha: pin || '',
    commitSha: head.commitSha,
    dir: destDir,
    syncedSkillsCount: syncedSkills.length,
    packCounts: pack ? pack.counts : null,
    needsReapproval: reapprovalNames(pack),
    excludeSkills: (featured && featured.excludeSkills) || prev.excludeSkills || [],
    autoUpdate: prev.autoUpdate !== false,
    installedAt: prev.installedAt || now,
    updatedAt: now,
    lastCheckedAt: now,
    updateAvailable: false,
  };
  const saved = saveState(state);
  if (!saved.ok) return { ok: false, id: pluginId, error: saved.error };
  return { ok: true, id: pluginId, entry: state.gitSources[pluginId], syncedSkills, pack };
}

// Item 52: a plugin that lives in a folder of a cloned repository: a Claude Code
// marketplace entry ("./plugins/x" in the marketplace repo, or a git-subdir source).
// `ownsClone` marks a clone made only for this plugin (removed with it); a folder
// inside a marketplace clone is never deleted by removing one plugin.
function installPluginFromFolder(opts = {}) {
  const pluginId = sanitizeGitPluginId(opts && opts.id);
  return withIdLock(pluginId, () => installPluginFromFolderNow(opts));
}

// Same as installPluginFromFolder without taking the id lock: for callers that already hold it.
async function installPluginFromFolderNow({ id, repoDir, subdir = '', url = '', name = '', description = '', marketplace = null, skillsDir, ownsClone = false, ref = '', pinSha = '' } = {}) {
  const pluginId = sanitizeGitPluginId(id);
  if (!repoDir) return { ok: false, id: pluginId, error: 'The plugin folder is outside its repository' };
  const base = path.resolve(String(repoDir));
  const lexical = path.resolve(base, String(subdir || '.'));
  const lrel = path.relative(base, lexical);
  if (lrel.startsWith('..') || path.isAbsolute(lrel)) return { ok: false, id: pluginId, error: 'The plugin folder is outside its repository' };
  if (!fs.existsSync(lexical)) return { ok: false, id: pluginId, error: `Plugin folder not found: ${subdir || '.'}` };
  // A symlink inside the repository must not lead out of it: judge the real paths.
  let realBase; let folder;
  try { realBase = fs.realpathSync(base); folder = fs.realpathSync(lexical); } catch (_) { return { ok: false, id: pluginId, error: `Plugin folder not found: ${subdir || '.'}` }; }
  const rel = path.relative(realBase, folder);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, id: pluginId, error: 'The plugin folder is outside its repository' };
  if (!fs.statSync(folder).isDirectory()) return { ok: false, id: pluginId, error: `Plugin folder not found: ${subdir || '.'}` };
  const ownerErr = sourceOwnerError(pluginId, { url, marketplace });
  if (ownerErr) return { ok: false, id: pluginId, error: ownerErr };
  const head = await inspectGitHead(base);
  const manifest = readGitPluginManifest(folder, pluginId);
  const state = getState();
  const prev = (state.gitSources && state.gitSources[pluginId]) || {};
  const { man: pack, synced, error: syncErr } = syncGitPluginSkills(pluginId, folder, skillsDir, { url, commit: head.commitSha, excludeSkills: prev.excludeSkills || [], repoRoot: base });
  if (syncErr) return { ok: false, id: pluginId, error: syncErr };
  const now = Date.now();
  state.installed[pluginId] = state.installed[pluginId] || { at: now, source: 'git' };
  state.gitSources[pluginId] = {
    ...prev,
    id: pluginId,
    name: name || manifest.name,
    description: description || manifest.description,
    url,
    branch: ref || head.branch,
    pinSha: pinSha || '',
    commitSha: head.commitSha,
    dir: base,
    subdir: lrel,
    marketplace,
    ownsClone: Boolean(ownsClone),
    syncedSkillsCount: synced.length,
    packCounts: pack ? pack.counts : null,
    needsReapproval: reapprovalNames(pack),
    autoUpdate: prev.autoUpdate !== false,
    installedAt: prev.installedAt || now,
    updatedAt: now,
    lastCheckedAt: now,
    updateAvailable: false,
  };
  saveState(state);
  return { ok: true, id: pluginId, entry: state.gitSources[pluginId], syncedSkills: synced, pack };
}

function listGitPlugins() {
  try { sweepAllLeftovers(gitPluginsDir()); } catch (_) {}
  const state = getState();
  return Object.values(state.gitSources || {});
}

function updateGitPlugin(id, opts = {}) {
  return withIdLock(String(id), () => updateGitPluginNow(id, opts));
}

// Re-reads the state right before saving and patches only this plugin; a plugin uninstalled
// meanwhile is not brought back.
function patchGitSource(id, patch) {
  const st = getState();
  if (!st.gitSources[id]) return { ok: true, gone: true };
  st.gitSources[id] = { ...st.gitSources[id], ...patch };
  return saveState(st);
}

async function updateGitPluginNow(id, { checkOnly = false, skillsDir } = {}) {
  const state = getState();
  const src = state.gitSources && state.gitSources[id];
  if (src && src.dir) sweepLeftovers(src.dir);
  if (!src) return { ok: false, id, error: `Git plugin not found: ${id}` };
  if (src.autoUpdate === false) return { ok: true, id, skipped: true, updated: false, commitSha: src.commitSha };
  if (!src.dir || !fs.existsSync(path.join(src.dir, '.git'))) {
    return { ok: false, id, error: 'Missing local Git clone directory' };
  }

  const branch = src.branch || 'main';
  const pin = src.pinSha || '';
  let fetched = await execGit(['fetch', 'origin', pin || branch], src.dir);
  if (!fetched.ok && pin) fetched = await execGit(['fetch', 'origin', branch], src.dir);
  // The branch is gone upstream: fall back to the remote's default branch, one explicit ref, so FETCH_HEAD is that
  // ref and never whichever branch a plain `git fetch` happened to list first (round 15).
  if (!fetched.ok && !pin) fetched = await execGit(['fetch', 'origin', 'HEAD'], src.dir);
  if (!fetched.ok) return { ok: false, id, error: fetched.stderr || 'git fetch failed' };

  const localRes = await execGit(['rev-parse', 'HEAD'], src.dir);
  const remoteRes = await execGit(['rev-parse', 'FETCH_HEAD^{commit}'], src.dir);
  // A pinned plugin only ever moves to its pinned commit.
  if (pin && !(remoteRes.ok && remoteRes.stdout.toLowerCase().startsWith(pin))) {
    return { ok: false, id, error: `The repository no longer offers the pinned commit ${pin.slice(0, 12)}; not updating` };
  }
  const localSha = localRes.ok ? localRes.stdout : src.commitSha;
  const remoteSha = remoteRes.ok ? remoteRes.stdout : localSha;
  const behind = !!(localSha && remoteSha && localSha !== remoteSha);
  // Hunt 53: `commitSha` is the commit this plugin's skills and MCP definitions were synced from. In a shared
  // marketplace clone another plugin's update moves the clone, so the clone can be ahead of what this plugin has
  // installed ("moved"): that is an update to apply (a re-sync from the clone), never "up to date".
  const syncedSha = String(src.commitSha || '');
  const moved = !!(localSha && syncedSha && localSha !== syncedSha);
  const now = Date.now();

  if (checkOnly || (!behind && !moved)) {
    const sv = patchGitSource(id, {
      commitSha: syncedSha || localSha,
      remoteSha,
      updateAvailable: behind || moved,
      lastCheckedAt: now,
    });
    if (!sv.ok) return { ok: false, id, error: sv.error };
    return { ok: true, id, updated: false, updateAvailable: behind || moved, commitSha: syncedSha || localSha, remoteSha };
  }

  if (behind) {
    const ff = pin ? await execGit(['checkout', '-f', '--detach', 'FETCH_HEAD'], src.dir) : await execGit(['merge', '--ff-only', 'FETCH_HEAD'], src.dir);
    if (!ff.ok) return { ok: false, id, error: ff.stderr || 'git merge --ff-only failed (local modifications?)' };
  }

  const head = await inspectGitHead(src.dir);
  if (pin && !head.commitSha.toLowerCase().startsWith(pin)) {
    if (localSha) await execGit(['checkout', '-f', '--detach', localSha], src.dir);
    return { ok: false, id, error: `The repository is not at the pinned commit ${pin.slice(0, 12)}; not updating` };
  }
  // The updated tree may have turned the plugin folder (or a folder on its way) into a link: judge the real
  // paths again, as install does, and refuse a folder that is a link or leads out of the clone.
  const folder = containedPluginFolder(src.dir, src.subdir);
  if (!folder.ok) {
    if (localSha) await execGit(pin ? ['checkout', '-f', '--detach', localSha] : ['reset', '--hard', localSha], src.dir);
    return { ok: false, id, error: `${folder.error}; not updating` };
  }
  const { man: pack, synced: syncedSkills, error: syncErr } = syncGitPluginSkills(id, folder.dir, skillsDir, {
    url: src.url,
    commit: head.commitSha,
    excludeSkills: src.excludeSkills || [],
    legacyPrefixCleanup: true,
    repoRoot: src.dir,
  });
  if (syncErr) return { ok: false, id, error: syncErr };
  const sv2 = patchGitSource(id, {
    commitSha: head.commitSha,
    remoteSha: head.commitSha,
    branch: head.detached ? (src.branch || head.branch) : head.branch,
    syncedSkillsCount: syncedSkills.length,
    packCounts: pack ? pack.counts : null,
    needsReapproval: reapprovalNames(pack),
    updateAvailable: false,
    updatedAt: now,
    lastCheckedAt: now,
  });
  if (!sv2.ok) return { ok: false, id, error: sv2.error };
  // Hunt 53: the clone is shared with the other plugins of this marketplace, and it just moved. Each of them now
  // has new content on disk but stale installed skills and MCP definitions, so re-sync every one from the same
  // commit, with the same reapproval check. A sibling with its own operation queued is left to that operation
  // (it sees the clone moved under it, above) so two updates never work on one plugin at once.
  const siblings = behind ? await resyncSharedClonePlugins(id, src.dir, head.commitSha, skillsDir, now) : [];
  return {
    ok: true,
    id,
    needsReapproval: reapprovalNames(pack),
    updated: true,
    updateAvailable: false,
    previousSha: localSha,
    commitSha: head.commitSha,
    syncedSkills,
    siblings,
  };
}

async function resyncSharedClonePlugins(updatedId, cloneDir, commitSha, skillsDir, now) {
  const out = [];
  const st = getState();
  const dir = path.resolve(String(cloneDir || ''));
  for (const other of Object.values(st.gitSources || {})) {
    if (!other || !other.id || other.id === updatedId || !other.dir || path.resolve(String(other.dir)) !== dir) continue;
    if (String(other.commitSha || '') === String(commitSha || '')) continue; // already synced from this commit
    if (_idBusy.has(other.id)) { out.push({ id: other.id, ok: true, deferred: true }); continue; }
    const folder = containedPluginFolder(dir, other.subdir);
    if (!folder.ok) {
      patchGitSource(other.id, { updateAvailable: true, lastCheckedAt: now, lastError: `${folder.error}; not updated` });
      out.push({ id: other.id, ok: false, error: folder.error });
      continue;
    }
    const { man, synced, error } = syncGitPluginSkills(other.id, folder.dir, skillsDir, {
      url: other.url,
      commit: commitSha,
      excludeSkills: other.excludeSkills || [],
      legacyPrefixCleanup: true,
      repoRoot: dir,
    });
    if (error) {
      patchGitSource(other.id, { updateAvailable: true, lastCheckedAt: now, lastError: error });
      out.push({ id: other.id, ok: false, error });
      continue;
    }
    const sv = patchGitSource(other.id, {
      commitSha,
      remoteSha: commitSha,
      syncedSkillsCount: synced.length,
      packCounts: man ? man.counts : null,
      needsReapproval: reapprovalNames(man),
      updateAvailable: false,
      updatedAt: now,
      lastCheckedAt: now,
      lastError: undefined,
    });
    if (!sv.ok) { out.push({ id: other.id, ok: false, error: sv.error }); continue; }
    out.push({ id: other.id, ok: true, updated: true, needsReapproval: reapprovalNames(man), syncedSkills: synced });
  }
  return out;
}

// Removes exactly what the pack manifest recorded, the Akron-owned clone and
// the state rows. Never touches ~/.claude or files the pack did not write.
// With no install/update running for this id it runs at once and returns the result; while one
// is running it waits for it (an uninstall during a clone must not be undone by the clone) and
// returns a promise. `await` works for both.
function uninstallGitPlugin(id) {
  const pluginId = sanitizeGitPluginId(id);
  if (_idBusy.has(pluginId)) return withIdLock(pluginId, () => uninstallGitPluginNow(pluginId));
  return uninstallGitPluginNow(pluginId);
}
function uninstallGitPluginNow(id) {
  const pluginId = sanitizeGitPluginId(id);
  const state = getState();
  const src = state.gitSources && state.gitSources[pluginId];
  const res = repoPacks.uninstall(pluginId, packOpts());
  const root = path.resolve(gitPluginsDir());
  // A plugin inside a marketplace clone keeps the clone (other plugins use it).
  if (src && src.dir && (!src.subdir || src.ownsClone)) {
    const dir = path.resolve(src.dir);
    if (dir.startsWith(root + path.sep)) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  }
  if (state.gitSources) delete state.gitSources[pluginId];
  if (state.installed && state.installed[pluginId] && state.installed[pluginId].source === 'git') delete state.installed[pluginId];
  saveState(state);
  return { ok: true, id: pluginId, removed: res.removed || 0, wasInstalled: !!src || !res.missing };
}

// Item 53: an Orca plugin's MCP servers are listed through the same packs (off until enabled).
function installPack(dir, slug, extra = {}) { return repoPacks.installFromDir(dir, sanitizeGitPluginId(slug), packOpts(extra)); }
function uninstallPack(slug) { return repoPacks.uninstall(sanitizeGitPluginId(slug), packOpts()); }
function repoPackManifest(id) { return repoPacks.readManifest(sanitizeGitPluginId(id), packOpts()); }
function setRepoPackOptional(id, patch) { return repoPacks.setOptional(sanitizeGitPluginId(id), patch || {}, packOpts()); }

// Featured packs row (Customizations → Marketplace), decorated with live state.
function listFeaturedPacks() {
  const state = getState();
  return featuredPacks.FEATURED_PACKS.map((p) => {
    const src = state.gitSources && state.gitSources[p.id];
    const man = repoPackManifest(p.id);
    const opt = man ? {
      mcp: Object.keys((man.mcp && man.mcp.available) || {}).map((name) => ({ name, enabled: (man.mcp.enabled || []).includes(name), needsReapproval: ((man.mcp.needsReapproval || []).some((r) => r.name === name)), reapprovalReason: ((man.mcp.needsReapproval || []).find((r) => r.name === name) || {}).reason, command: [man.mcp.available[name].command, ...(man.mcp.available[name].args || [])].filter(Boolean).join(' ') || man.mcp.available[name].url || '' })),
      rules: ((man.rules && man.rules.available) || []).map((r) => r.file),
      rulesEnabled: !!(man.rules && man.rules.enabled),
      hooks: (man.hooks && man.hooks.found) || [],
    } : null;
    return {
      ...p,
      installed: !!(src || man),
      counts: man ? man.counts : null,
      commitSha: src ? src.commitSha : (man ? man.commit : ''),
      updateAvailable: !!(src && src.updateAvailable),
      optional: opt,
    };
  });
}

async function installFeaturedPack(id) {
  const p = featuredPacks.BY_ID.get(String(id || ''));
  if (!p) return { ok: false, error: `Unknown featured pack: ${id}` };
  if (p.kind === 'workflow') return { ok: false, error: `${p.name} is a workflow template — add it as an automation instead` };
  return installGitPlugin({ url: p.url, id: p.id });
}

// Hunt 42: `unattended` (start-up and timer runs, nobody clicked) only CHECKS: an update can add or change
// agents, commands and skills, so it is applied only by the user's click (Settings / status bar "Update
// plugins"), or automatically for a plugin the user explicitly set to auto-apply (setGitPluginAutoApply).
async function updateAllGitPlugins({ checkOnly = false, skillsDir, unattended = false } = {}) {
  // A look that nobody asked for is no reason to fetch Git (parts.js).
  const list = unattended && require('./parts').missing('git') ? [] : listGitPlugins();
  const results = [];
  let updatedCount = 0;
  let updatesAvailable = 0;
  for (const item of list) {
    const only = checkOnly || (unattended && item.autoApplyUpdates !== true);
    const res = await updateGitPlugin(item.id, { checkOnly: only, skillsDir });
    results.push(res);
    if (res.updated) updatedCount++;
    if (res.updateAvailable) updatesAvailable++;
  }
  return {
    ok: true,
    checkedCount: list.length,
    updatedCount,
    updatesAvailable,
    results,
  };
}

// The user's own choice (a click in the app): apply this plugin's updates without asking. Off by default.
function setGitPluginAutoApply(id, on) {
  const pluginId = sanitizeGitPluginId(id);
  const st = getState();
  if (!st.gitSources[pluginId]) return { ok: false, error: `Git plugin not found: ${pluginId}` };
  st.gitSources[pluginId] = { ...st.gitSources[pluginId], autoApplyUpdates: on === true, autoApplySetAt: Date.now() };
  const sv = saveState(st);
  return sv.ok ? { ok: true, id: pluginId, autoApplyUpdates: on === true } : sv;
}

module.exports = {
  CATALOG,
  listPlugins,
  categories,
  search,
  suggest,
  install,
  uninstall,
  markConnected,
  setConfig,
  getState,
  formatList,
  formatSuggest,
  get: lookup,
  getEntry,
  // registry surface
  registryStatus: () => registry.status(),
  refreshRegistry: (opts) => registry.refresh(opts),
  registryAll: () => registry.all(),
  // external git plugin / skill tracking & updates
  gitPluginsDir,
  sourceOwnerError,
  normGitUrl,
  sweepLeftovers,
  sweepAllLeftovers,
  installGitPlugin,
  sanitizeRendererInstall,
  installPluginFromFolder,
  installPluginFromFolderNow,
  withIdLock,
  syncRepo,
  isRemoteGitSource,
  isAllowedRemoteSource,
  SAFE_REF,
  SAFE_SHA,
  saveState,
  sanitizeGitPluginId,
  isAllowedGitSource,
  uninstallGitPlugin,
  listGitPlugins,
  listFeaturedPacks,
  installFeaturedPack,
  repoPackManifest,
  setRepoPackOptional,
  installPack,
  uninstallPack,
  updateGitPlugin,
  updateAllGitPlugins,
  setGitPluginAutoApply,
  pool,
  stats: () => {
    const p = pool();
    const reg = registry.status();
    return {
      total: p.length,
      connectors: p.filter((e) => e.type === 'connector').length,
      plugins: p.filter((e) => e.type === 'plugin').length,
      categories: categories().length,
      withEndpoint: p.filter((e) => e.endpoint).length,
      runnable: p.filter((e) => e.type === 'connector' && (e.endpoint || e.command || e.builtIn)).length,
      unavailable: p.filter((e) => e.available === false).length,
      curated: {
        connectors: CATALOG.filter((e) => e.type === 'connector').length,
        plugins: CATALOG.filter((e) => e.type === 'plugin').length,
        categories: new Set(CATALOG.map((e) => e.category)).size,
      },
      registry: reg,
    };
  },
};
