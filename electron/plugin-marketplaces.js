'use strict';
// Item 52 (owner, 2 Dec 18:50: "adapt all Claude Code plugins"): Claude Code
// plugin marketplaces in Akron. A marketplace is a git repository with
// .claude-plugin/marketplace.json listing plugins; the official one,
// anthropics/claude-plugins-official, lists 316 (2 Dec 2026).
//
// Add a marketplace (a shallow clone, refreshed on demand), browse and search
// its plugins, install one: nothing is cloned or loaded before the user asks.
// Sources a marketplace may use for a plugin (all read from the real files):
//   "./plugins/x"                                   a folder of the marketplace repo
//   { source: "url", url, sha? }                    a whole repository
//   { source: "github", repo: "owner/name", ref? }  a whole GitHub repository
//   { source: "git-subdir", url, path, ref? }       a folder of another repository
// Installing goes through plugins.js (repo-packs): skills, agents and commands
// into Akron-owned folders; MCP servers listed and off until enabled.
//
// Item 53: an Orca catalog (orca-catalog.json, e.g. stablyai/orca-plugins) is a
// marketplace too. Its entries install through orca-plugins.js: data parts only
// (themes, terminal themes, fonts, syntaxes, icon themes, MCP servers); code
// plugins are listed with the reason they are not supported yet.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const OFFICIAL = Object.freeze({ spec: 'anthropics/claude-plugins-official', label: "Anthropic's official marketplace" });
const ORCA_CATALOGS = Object.freeze([
  Object.freeze({ spec: 'stablyai/orca-plugins', label: "Orca's official plugins" }),
  Object.freeze({ spec: 'stablyai/orca-community-plugins', label: "Orca's community plugins" }),
]);
function orca() { return require('./orca-plugins'); }

function home() { return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'); }
function root() { return process.env.AUTOBOT_MARKETPLACES_DIR || path.join(home(), 'marketplaces'); }
function stateFile() { return path.join(home(), 'marketplaces.json'); }
function plugins() { return require('./plugins'); }

function readState() {
  try { const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); return s && typeof s === 'object' && s.marketplaces ? s : { marketplaces: {} }; } catch (_) { return { marketplaces: {} }; }
}
// True when the state file exists but cannot be parsed: writing over it would forget every marketplace.
function stateFileCorrupt() {
  try {
    if (!fs.existsSync(stateFile())) return false;
    const raw = fs.readFileSync(stateFile(), 'utf8');
    if (!raw.trim()) return false;
    const s = JSON.parse(raw);
    return !(s && typeof s === 'object' && !Array.isArray(s));
  } catch (_) { return true; }
}
const CORRUPT_MSG = 'marketplaces.json is unreadable; it was kept as marketplaces.json.bak and not overwritten. Fix or remove it, then retry.';
// Atomic (temp file + rename), and never over an unreadable file (hunt 42): that one is kept as .bak.
function writeState(s) {
  const f = stateFile();
  if (stateFileCorrupt()) {
    try { fs.copyFileSync(f, f + '.bak'); } catch (_) {}
    throw new Error(CORRUPT_MSG);
  }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(s, null, 2)); fs.renameSync(tmp, f); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
}
function guardState() {
  if (!stateFileCorrupt()) return null;
  try { fs.copyFileSync(stateFile(), stateFile() + '.bak'); } catch (_) {}
  return { ok: false, error: CORRUPT_MSG };
}

function git(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'protocol.ext.allow=never', ...args], { cwd: cwd || undefined, timeout: 180000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() || (err ? err.message : '') });
    });
  });
}

/** "owner/repo", a GitHub URL or another git URL → { url, id }; null when not a repository. */
function normalizeSpec(spec) {
  const s = String(spec || '').trim().replace(/\/+$/, '');
  if (!s) return null;
  let url = s;
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) url = `https://github.com/${s}.git`;
  else if (/^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+$/i.test(s)) url = `${s.replace(/\.git$/i, '')}.git`;
  // A marketplace is added from a remote: never file:// or a local path.
  if (!plugins().isAllowedRemoteSource(url)) return null;
  const id = plugins().sanitizeGitPluginId(marketplaceIdOf(url));
  return { url, id };
}

// Hunt 42: the id names the host too, so https://evil.example/github.com/stablyai/orca-plugins can never take
// the id of the real stablyai/orca-plugins. A github.com owner/repo keeps its short id (owner-repo), as before.
function marketplaceIdOf(url) {
  const t = String(url || '').trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/|[\w.-]+@([\w.-]+):)(.*)$/i.exec(t);
  if (!m) return t.split(/[/:]/).slice(-2).join('-'); // a local test source (AUTOBOT_ALLOW_LOCAL_GIT_SOURCES)
  const host = String(m[1] || m[2] || '').toLowerCase();
  const parts = String(m[3] || '').split('/').filter(Boolean);
  if (host === 'github.com' && parts.length === 2) return parts.join('-');
  return [host, ...parts].join('-');
}

function readMarketplaceFile(dir) {
  const p = path.join(dir, '.claude-plugin', 'marketplace.json');
  const o = path.join(dir, 'orca-catalog.json');
  if (!fs.existsSync(p) && fs.existsSync(o)) return readOrcaCatalog(o);
  let j;
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return { ok: false, error: fs.existsSync(p) ? `marketplace.json is not valid JSON: ${e.message}` : 'This repository has no .claude-plugin/marketplace.json or orca-catalog.json, so it is not a Claude Code marketplace or an Orca catalog.' }; }
  if (!j || !Array.isArray(j.plugins)) return { ok: false, error: 'marketplace.json has no plugins list.' };
  return { ok: true, data: j, format: 'claude' };
}

/** orca-catalog.json (catalogVersion 2): tolerant like Orca, entries it cannot read are skipped. */
function readOrcaCatalog(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { ok: false, error: `orca-catalog.json is not valid JSON: ${e.message}` }; }
  if (!j || !Array.isArray(j.plugins)) return { ok: false, error: 'orca-catalog.json has no plugins list.' };
  if (Number(j.catalogVersion) > 2) return { ok: false, error: 'This Orca catalog uses a newer format than Akron reads.' };
  const seen = new Set();
  const list = j.plugins.slice(0, 2048).filter((e) => {
    if (!e || typeof e.id !== 'string' || !e.source || typeof e.source.url !== 'string' || !Array.isArray(e.releases) || !e.releases.length || seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
  return { ok: true, format: 'orca', data: { name: j.name, description: '', owner: { name: typeof j.owner === 'string' ? j.owner : '' }, plugins: list.map((e) => ({ ...e, name: e.id })) } };
}

/** Never deletes a working clone: a failed fetch or an invalid marketplace keeps (or restores) the previous checkout. */
function cloneOrUpdate(url, dir, opts = {}) {
  return plugins().syncRepo(url, dir, opts);
}

/** Add (or refresh) a marketplace by "owner/repo" or git URL. */
async function addMarketplace(spec) {
  const n = normalizeSpec(spec);
  if (!n) return { ok: false, error: 'Enter a repository as owner/name or a git URL.' };
  const bad = guardState();
  if (bad) return bad;
  const dir = path.join(root(), n.id);
  let mf = null;
  const got = await cloneOrUpdate(n.url, dir, { validate: (d) => { mf = readMarketplaceFile(d); return mf.ok ? '' : mf.error; } });
  if (!got.ok) return { ok: false, error: got.error };
  if (!mf || !mf.ok) mf = readMarketplaceFile(dir);
  const st = readState();
  const entry = {
    id: n.id,
    url: n.url,
    name: String(mf.data.name || n.id),
    description: String(mf.data.description || ''),
    owner: (mf.data.owner && mf.data.owner.name) || '',
    count: mf.data.plugins.length,
    format: mf.format,
    dir,
    addedAt: (st.marketplaces[n.id] && st.marketplaces[n.id].addedAt) || Date.now(),
    fetchedAt: Date.now(),
  };
  st.marketplaces[n.id] = entry;
  writeState(st);
  return { ok: true, marketplace: entry };
}

function listMarketplaces() { return Object.values(readState().marketplaces).sort((a, b) => a.addedAt - b.addedAt); }

async function refreshMarketplace(id) {
  const m = readState().marketplaces[id];
  if (!m) return { ok: false, error: `No marketplace ${id}` };
  return addMarketplace(m.url);
}

/** Remove a marketplace (its clone). Plugins installed from it stay installed. */
function removeMarketplace(id) {
  const bad = guardState();
  if (bad) return bad;
  const st = readState();
  const m = st.marketplaces[id];
  if (!m) return { ok: false, error: `No marketplace ${id}` };
  const dir = path.resolve(m.dir || '');
  if (dir.startsWith(path.resolve(root()) + path.sep)) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  delete st.marketplaces[id];
  writeState(st);
  return { ok: true };
}

function sourceKind(src) {
  if (typeof src === 'string') return 'folder';
  return (src && String(src.source || '')) || 'unknown';
}

/** Plugins of one marketplace, with search, category filter and installed state. */
function marketplacePlugins(id, { query = '', category = '' } = {}) {
  const m = readState().marketplaces[id];
  if (!m) return { ok: false, error: `No marketplace ${id}`, plugins: [] };
  const mf = readMarketplaceFile(m.dir);
  if (!mf.ok) return { ok: false, error: mf.error, plugins: [] };
  const installed = plugins().getState().gitSources || {};
  const q = String(query || '').trim().toLowerCase();
  const all = mf.format === 'orca' ? mf.data.plugins.map(orcaEntry) : mf.data.plugins.filter((p) => p && p.name).map((p) => ({
    name: String(p.name),
    id: plugins().sanitizeGitPluginId(p.name),
    description: String(p.description || ''),
    category: String(p.category || ''),
    version: p.version ? String(p.version) : '',
    author: (p.author && (p.author.name || p.author)) || '',
    homepage: String(p.homepage || ''),
    kind: sourceKind(p.source),
  })).map((p) => ({ ...p, installed: Boolean(installed[p.id]), update: mf.format !== 'orca' && hasUpdate(m, mf.data.plugins.find((x) => x && String(x.name) === p.name), installed[p.id]) }));
  const categories = [...new Set(all.map((p) => p.category).filter(Boolean))].sort();
  const list = all.filter((p) => (!category || p.category === category) && (!q || `${p.name} ${p.title || ''} ${p.description} ${p.category}`.toLowerCase().includes(q)));
  return { ok: true, marketplace: m, format: mf.format, total: all.length, categories, plugins: list };
}

/** One orca-catalog.json entry as the plugin list shows it, with what Akron can install from it. */
function orcaEntry(e) {
  const rel = e.releases[0] || {};
  const support = orca().classifyRelease(rel);
  const cats = Array.isArray(e.categories) ? e.categories.filter((c) => typeof c === 'string').slice(0, 16) : [];
  const key = String(e.id).toLowerCase();
  return {
    name: String(e.id),
    id: key,
    title: String(rel.name || e.id),
    description: String(e.description || ''),
    category: cats.find((c) => c !== 'official') || cats[0] || '',
    version: rel.version ? String(rel.version) : '',
    author: key.includes('.') ? key.split('.')[0] : '',
    homepage: String(rel.homepage || rel.repository || ''),
    kind: 'orca',
    format: 'orca',
    ...support,
    installed: orca().isInstalled(key),
  };
}

const SAFE_REL = (p) => { const r = String(p || '').replace(/^\.\//, ''); return r && !r.split(/[\\/]/).includes('..') && !path.isAbsolute(r) ? r : null; };

/** Install one plugin from a marketplace. */
async function installFromMarketplace(id, name, opts = {}) {
  const m = readState().marketplaces[id];
  if (!m) return { ok: false, error: `No marketplace ${id}` };
  const mf = readMarketplaceFile(m.dir);
  if (!mf.ok) return { ok: false, error: mf.error };
  const p = mf.data.plugins.find((x) => x && x.name === name);
  if (!p) return { ok: false, error: `${name} is not in ${m.name}` };
  if (mf.format === 'orca') return orca().installFromCatalog(m, p, { confirmOverwrite: Boolean(opts && opts.confirmOverwrite) });
  const pl = plugins();
  const pid = pl.sanitizeGitPluginId(p.name);
  const src = p.source;
  const prevRec = (pl.getState().gitSources || {})[pid] || null;
  if (prevRec && prevRec.marketplace && prevRec.marketplace !== id) return { ok: false, error: `A plugin named ${pid} is already installed from marketplace ${prevRec.marketplace}; remove it first` };
  if (typeof src === 'string') {
    const rel = SAFE_REL(src);
    if (!rel) return { ok: false, error: `${name}: its folder is outside the marketplace` };
    const r = await pl.installPluginFromFolder({ id: pid, repoDir: m.dir, subdir: rel, url: `${m.url}#${rel}`, name: p.name, description: p.description || '', marketplace: id });
    if (r && r.ok) markMarketplace(pid, id, p, m);
    return r;
  }
  const kind = sourceKind(src);
  if (kind === 'url' || kind === 'github') {
    const url = kind === 'github' ? `https://github.com/${String(src.repo || '').replace(/\.git$/, '')}.git` : String(src.url || '');
    if (!pl.isAllowedRemoteSource(url)) return { ok: false, error: `${name}: its source must be an https or ssh git URL` };
    const r = await pl.installGitPlugin({ url, id: pid, branch: src.ref || undefined, sha: src.sha || undefined, marketplace: id });
    if (r && r.ok) markMarketplace(pid, id, p, m);
    return r;
  }
  if (kind === 'git-subdir') {
    const url = String(src.url || '');
    const rel = SAFE_REL(src.path);
    if (!pl.isAllowedRemoteSource(url) || !rel) return { ok: false, error: `${name}: its source must be an https or ssh git URL and a folder` };
    const ref = src.ref ? String(src.ref).trim() : '';
    const sha = src.sha ? String(src.sha).trim().toLowerCase() : '';
    if (ref && !pl.SAFE_REF.test(ref)) return { ok: false, error: `${name}: invalid ref` };
    if (sha && !pl.SAFE_SHA.test(sha)) return { ok: false, error: `${name}: invalid sha` };
    // Same lock as install/update: a double click or an uninstall never interleaves with the clone.
    return pl.withIdLock(pid, async () => {
      // Under a dot folder no plugin id can name (ids never start with a dot), so a plugin
      // called "foo--src" can never share a directory with the clone of "foo".
      const ownerErr = pl.sourceOwnerError(pid, { url: `${url}#${rel}`, marketplace: id });
      if (ownerErr) return { ok: false, error: ownerErr };
      const clone = path.join(pl.gitPluginsDir(), '.src', pid);
      const oldClone = path.join(pl.gitPluginsDir(), `${pid}--src`);
      const got = await cloneOrUpdate(url, clone, { ref, sha });
      if (!got.ok) return { ok: false, error: got.error };
      const r = await pl.installPluginFromFolderNow({ id: pid, repoDir: clone, subdir: rel, url: `${url}#${rel}`, name: p.name, description: p.description || '', marketplace: id, ownsClone: true, ref, pinSha: sha });
      if (r && r.ok) {
        markMarketplace(pid, id, p, m);
        // An earlier version cloned to <id>--src: drop it only if it was this plugin's own clone.
        if (prevRec && prevRec.ownsClone && prevRec.dir && path.resolve(prevRec.dir) === path.resolve(oldClone) && path.resolve(oldClone) !== path.resolve(clone)) { try { fs.rmSync(oldClone, { recursive: true, force: true }); } catch (_) {} }
      }
      return r;
    });
  }
  return { ok: false, error: `${name}: this kind of source (${kind}) is not supported yet` };
}

function markMarketplace(pid, mpId, p, m) {
  try {
    const pl = plugins();
    const st = pl.getState();
    if (st.gitSources && st.gitSources[pid]) {
      st.gitSources[pid] = { ...st.gitSources[pid], marketplace: mpId, name: p.name, description: p.description || st.gitSources[pid].description, mpVersion: p.version ? String(p.version) : '', mpPrint: m ? entryPrint(m, p) : '', updateAvailable: false };
      pl.saveState(st);
    }
  } catch (_) {}
}

// ---- Updates (item 52: "install one plugin from a marketplace, update, remove") ----
// A plugin installed from a marketplace remembers a fingerprint of its marketplace
// entry: the entry itself (version, source, ref, sha) and, for a plugin that lives in
// the marketplace's own folder, the files of that folder. After Refresh pulls the
// marketplace, a changed fingerprint means an update. A plugin in its own repository
// is also checked against that repository (git ls-remote, nothing downloaded).
// Update installs it again from the new files; nothing changes before the user clicks.

const MAX_PRINT_FILES = 3000;
const MAX_PRINT_BYTES = 32 * 1024 * 1024;

function folderPrint(dir, hash) {
  const files = [];
  const walk = (d, rel) => {
    if (files.length > MAX_PRINT_FILES) return;
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) files.push(r);
    }
  };
  walk(dir, '');
  let bytes = 0;
  for (const r of files.slice(0, MAX_PRINT_FILES)) {
    hash.update(r + '\0');
    try {
      const buf = fs.readFileSync(path.join(dir, r));
      bytes += buf.length;
      if (bytes > MAX_PRINT_BYTES) break;
      hash.update(buf);
    } catch (_) {}
  }
}

/** Fingerprint of one marketplace entry (and its folder when it lives in the marketplace). */
function entryPrint(m, p) {
  const hash = require('crypto').createHash('sha256');
  hash.update(JSON.stringify({ version: p.version || '', source: p.source || '' }));
  if (typeof p.source === 'string') {
    const rel = SAFE_REL(p.source);
    if (rel) {
      const f = path.join(m.dir, rel);
      // Never read through a symlink that leaves the marketplace clone.
      let inside = false;
      try { const r = path.relative(fs.realpathSync(m.dir), fs.realpathSync(f)); inside = !r.startsWith('..') && !path.isAbsolute(r); } catch (_) {}
      if (inside) folderPrint(f, hash);
    }
  }
  return hash.digest('hex').slice(0, 32);
}

/** Whether an installed plugin (its gitSources record) has a newer version in marketplace m. */
function hasUpdate(m, p, rec) {
  if (!p || !rec || rec.marketplace !== m.id) return false;
  if (rec.updateAvailable) return true;
  if (!rec.mpPrint) return Boolean(p.version && rec.mpVersion && String(p.version) !== rec.mpVersion);
  try { return entryPrint(m, p) !== rec.mpPrint; } catch (_) { return false; }
}

async function remoteHead(url, ref) {
  // Hunt 58: the ref comes from marketplace JSON; one starting with "-" was read by git as an option. The same
  // SAFE_REF check the install path uses, and `--` before the repository.
  if (ref && !plugins().SAFE_REF.test(String(ref))) return '';
  if (!url || String(url).startsWith('-')) return '';
  const r = await git(['ls-remote', '--', String(url), ref ? String(ref) : 'HEAD']);
  if (!r.ok) return '';
  const want = ref ? String(ref) : 'HEAD';
  const rows = r.stdout.split('\n').map((l) => l.split('\t')).filter((x) => x.length === 2);
  const hit = rows.find((x) => x[1] === want || x[1] === `refs/heads/${want}` || x[1] === `refs/tags/${want}`) || rows[0];
  return hit ? hit[0] : '';
}

/**
 * Check the plugins installed from marketplace `id` for updates. The marketplace's own
 * files are compared without the network (call after Refresh); a plugin in its own
 * repository asks that repository for its newest commit. Returns the names with updates.
 */
async function checkMarketplaceUpdates(id) {
  const m = readState().marketplaces[id];
  if (!m) return { ok: false, error: `No marketplace ${id}`, updates: [] };
  const mf = readMarketplaceFile(m.dir);
  if (!mf.ok) return { ok: false, error: mf.error, updates: [] };
  if (mf.format === 'orca') return { ok: true, updates: [] };
  const pl = plugins();
  const updates = [];
  const errors = [];
  for (const p of mf.data.plugins) {
    if (!p || !p.name) continue;
    const pid = pl.sanitizeGitPluginId(p.name);
    const rec = (pl.getState().gitSources || {})[pid];
    if (!rec || rec.marketplace !== id) continue;
    let newer = false;
    const kind = sourceKind(p.source);
    if (kind === 'url' || kind === 'github' || kind === 'git-subdir') {
      const url = kind === 'github' ? `https://github.com/${String(p.source.repo || '').replace(/\.git$/, '')}.git` : String(p.source.url || '');
      if (pl.isAllowedRemoteSource(url)) {
        const pin = p.source.sha ? String(p.source.sha).trim().toLowerCase() : '';
        if (pin) {
          // A pinned plugin is newer only when the marketplace now pins another commit.
          if (rec.commitSha && !rec.commitSha.toLowerCase().startsWith(pin)) newer = true;
        } else {
          const head = await remoteHead(url, p.source.ref);
          if (!head) errors.push(`${p.name}: could not reach its repository`);
          else if (rec.commitSha && head !== rec.commitSha) newer = true;
        }
      }
    }
    if (!newer) newer = hasUpdate(m, p, { ...rec, updateAvailable: false });
    const st = pl.getState();
    if (st.gitSources && st.gitSources[pid]) { st.gitSources[pid] = { ...st.gitSources[pid], updateAvailable: newer, lastCheckedAt: Date.now() }; pl.saveState(st); }
    if (newer) updates.push(p.name);
  }
  return { ok: true, updates, errors };
}

/** Update one installed plugin from its marketplace: install it again from the newest files. */
async function updateFromMarketplace(id, name) {
  const m = readState().marketplaces[id];
  if (!m) return { ok: false, error: `No marketplace ${id}` };
  const pl = plugins();
  const rec = (pl.getState().gitSources || {})[pl.sanitizeGitPluginId(name)];
  if (!rec) return { ok: false, error: `${name} is not installed` };
  if (rec.marketplace !== id) return { ok: false, error: rec.marketplace ? `${name} is installed from marketplace ${rec.marketplace}, not ${id}; remove it first` : `${name} was not installed from marketplace ${id}; remove it first` };
  const r = await installFromMarketplace(id, name);
  return r && r.ok ? { ...r, updated: true } : r;
}

module.exports = { remoteHead, OFFICIAL, ORCA_CATALOGS, normalizeSpec, readMarketplaceFile, addMarketplace, listMarketplaces, refreshMarketplace, removeMarketplace, marketplacePlugins, installFromMarketplace, checkMarketplaceUpdates, updateFromMarketplace, root, stateFile };
