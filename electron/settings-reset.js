'use strict';
/**
 * Reset settings: backups, restore and the main-process half of a reset.
 *
 * A reset only ever touches preferences (the renderer's persisted UI settings
 * and the feature toggles in features.json). It never reads, writes or deletes
 * API keys / secrets, sign-ins, chats, memory, plugins / extensions or git
 * accounts. A backup is written before every reset and before every restore;
 * the newest five are kept in `<data dir>/settings-backups/`.
 *
 * Defaults come from the store (DEFAULT_FEATURES): there is no second list here.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const KEEP_BACKUPS = 5;
const BACKUP_DIRNAME = 'settings-backups';
const ID_RE = /^settings-[0-9TZ-]{15,32}-[a-f0-9]{6}$/;
// Never copied into a backup, whatever the caller hands over.
// Hunt 58: `token` only as a word end (accessToken, authToken, token, github_token): it also matched counts such as
// maxTokens or swarmBudgetTokens, which a backup then silently dropped and a restore deleted.
const SECRET_KEY_RE = /(api[-_]?key|apikey|token(?![a-z])|secret|password|passwd|cookie|credential|authorization)/i;
const NEVER_BACKED_UP = new Set(['provider', 'providerKeys', 'orchestrator', 'account', 'accounts', 'oauth']);
// What a reset leaves alone: shown in the UI and asserted by the tests.
const NEVER_RESET = Object.freeze([
  'API keys and secrets',
  'sign-ins and accounts',
  'chats and conversations',
  'memory and notebooks',
  'installed plugins, skills and extensions',
  'git accounts',
  'your projects and files',
]);

function dataDir(home) {
  if (home) return path.resolve(home);
  if (process.env.AUTOBOT_HOME) return path.resolve(process.env.AUTOBOT_HOME);
  return store.DATA_DIR;
}
function backupDir(home) { return path.join(dataDir(home), BACKUP_DIRNAME); }
function featuresFile(home) { return path.join(dataDir(home), 'features.json'); }
function settingsFile(home) { return path.join(dataDir(home), 'settings.json'); }

function readJSON(file, fallback) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  return fallback;
}
function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp.' + process.pid + '.' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}

/** Deep copy without anything that looks like a credential. */
function scrub(value, depth = 0) {
  if (value == null || depth > 8) return value == null ? value : undefined;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1)).filter((v) => v !== undefined);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k) || NEVER_BACKED_UP.has(k)) continue;
      const c = scrub(v, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  if (typeof value === 'function') return undefined;
  return value;
}

function defaults() {
  return { features: { ...store.DEFAULT_FEATURES }, settings: { ...store.DEFAULT_SETTINGS }, neverReset: [...NEVER_RESET], keep: KEEP_BACKUPS };
}

function readFeatures(home) {
  const f = readJSON(featuresFile(home), null);
  return (f && typeof f === 'object' && !Array.isArray(f)) ? f : { ...store.DEFAULT_FEATURES };
}

function listBackups(home) {
  const dir = backupDir(home);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const out = [];
  for (const n of names) {
    const id = n.replace(/\.json$/, '');
    if (!n.endsWith('.json') || !ID_RE.test(id)) continue;
    const b = readJSON(path.join(dir, n), null);
    if (!b || typeof b !== 'object') continue;
    out.push({
      id,
      createdAt: Number(b.createdAt) || 0,
      reason: String(b.reason || ''),
      section: String(b.section || ''),
      keys: Object.keys(b.settings || {}).length + Object.keys(b.features || {}).length,
    });
  }
  return out.sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? 1 : -1));
}

function prune(home, keep = KEEP_BACKUPS, protect = []) {
  const all = listBackups(home);
  const removed = [];
  // Hunt 58: a backup being restored is never pruned by the "before-restore" backup written just before it; the
  // newest ones make room so the total stays at `keep`.
  const guard = new Set((Array.isArray(protect) ? protect : [protect]).filter(Boolean).map(String));
  const guarded = all.filter((b) => guard.has(b.id));
  const others = all.filter((b) => !guard.has(b.id));
  const keepOthers = Math.max(0, keep - guarded.length);
  for (const b of others.slice(keepOthers)) {
    try { fs.unlinkSync(path.join(backupDir(home), b.id + '.json')); removed.push(b.id); } catch (_) {}
  }
  return removed;
}

/**
 * Write a backup of the current preferences. `settings` is the renderer's
 * persisted settings object; features come from the caller or from disk.
 */
function createBackup({ home, reason = 'manual', section = '', settings = null, features = null, now = Date.now(), protect = [] } = {}) {
  const disk = readJSON(settingsFile(home), {}) || {};
  const snapSettings = scrub((settings && typeof settings === 'object') ? settings : (disk.uiSettings || {})) || {};
  const snapFeatures = scrub((features && typeof features === 'object') ? features : readFeatures(home)) || {};
  delete snapSettings._updatedAt;
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const id = 'settings-' + stamp + '-' + crypto.randomBytes(3).toString('hex');
  const backup = { id, createdAt: now, reason: String(reason).slice(0, 80), section: String(section).slice(0, 60), settings: snapSettings, features: snapFeatures };
  try {
    writeJSON(path.join(backupDir(home), id + '.json'), backup);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  prune(home, KEEP_BACKUPS, [id, ...(Array.isArray(protect) ? protect : [protect])]);
  return { ok: true, id, createdAt: now, dir: backupDir(home) };
}

function readBackup(home, id) {
  if (!ID_RE.test(String(id || ''))) return null;
  const b = readJSON(path.join(backupDir(home), id + '.json'), null);
  return (b && typeof b === 'object' && b.settings && b.features) ? b : null;
}

/**
 * Put feature toggles back to the store defaults. `keys` limits the reset to
 * those toggles; omitted means every toggle. Returns the features now on disk.
 */
function planReset({ home, keys = null } = {}) {
  const cur = readFeatures(home);
  const next = { ...cur };
  const list = Array.isArray(keys) ? keys.map(String) : [...new Set([...Object.keys(cur), ...Object.keys(store.DEFAULT_FEATURES)])];
  const changed = [];
  for (const k of list) {
    if (SECRET_KEY_RE.test(k)) continue;
    const has = Object.prototype.hasOwnProperty.call(store.DEFAULT_FEATURES, k);
    const before = cur[k];
    if (has) next[k] = store.DEFAULT_FEATURES[k]; else delete next[k];
    if (JSON.stringify(before) !== JSON.stringify(next[k])) changed.push(k);
  }
  return { cur, next, changed };
}

/** Same as planReset, then writes. The IPC handler confirms any loosening between the two. */
function resetFeatures({ home, keys = null } = {}) {
  const { next, changed } = planReset({ home, keys });
  if (changed.length) writeJSON(featuresFile(home), next);
  return { ok: true, features: next, changed };
}

/** The saved uiSettings on disk (what a restore replaces). */
function currentSettings(home) {
  const d = readJSON(settingsFile(home), {}) || {};
  return (d.uiSettings && typeof d.uiSettings === 'object') ? d.uiSettings : {};
}

/**
 * Restore a backup. The current preferences are backed up first, so a restore
 * can itself be undone. Only `uiSettings` and features.json are written; the
 * provider, keys and everything else in settings.json stay as they are.
 */
/**
 * The backup laid over the current values, keeping every key a backup never holds (secret-looking names and
 * NEVER_BACKED_UP, at any depth) from the current values. A restore used to replace uiSettings and features.json
 * wholesale with the scrubbed copy, so those keys were silently deleted.
 */
function mergeKept(backup, current, depth = 0) {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(backup)) return backup;
  const out = { ...backup };
  if (!isObj(current) || depth > 8) return out;
  for (const [k, v] of Object.entries(current)) {
    if (SECRET_KEY_RE.test(k) || NEVER_BACKED_UP.has(k)) { out[k] = v; continue; }
    if (isObj(out[k]) && isObj(v)) out[k] = mergeKept(out[k], v, depth + 1);
  }
  return out;
}

function restoreBackup({ home, id, current = null } = {}) {
  const b = readBackup(home, id);
  if (!b) return { ok: false, error: 'That backup no longer exists.' };
  const pre = createBackup({ home, reason: 'before-restore', settings: current && current.settings, features: current && current.features, protect: [id] });
  if (!pre.ok) return { ok: false, error: 'Could not back up the current settings first: ' + pre.error };
  let features = b.features;
  let settings = b.settings;
  try {
    features = mergeKept(b.features, readFeatures(home));
    writeJSON(featuresFile(home), features);
    const disk = readJSON(settingsFile(home), null);
    const curUi = (current && current.settings && typeof current.settings === 'object') ? current.settings : ((disk && disk.uiSettings) || {});
    settings = mergeKept(b.settings, curUi);
    delete settings._updatedAt;
    if (disk && typeof disk === 'object') writeJSON(settingsFile(home), { ...disk, uiSettings: { ...mergeKept(b.settings, (disk.uiSettings && typeof disk.uiSettings === 'object') ? disk.uiSettings : {}), _updatedAt: Date.now() } });
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  return { ok: true, id, settings, features, createdAt: b.createdAt, undoId: pre.id };
}

module.exports = {
  KEEP_BACKUPS, NEVER_RESET, SECRET_KEY_RE, dataDir, backupDir, defaults, scrub, mergeKept,
  createBackup, listBackups, readBackup, restoreBackup, resetFeatures, planReset, currentSettings, readFeatures, prune,
};
