'use strict';
// Settings sync between machines (Cursor parity). Opt-in: off until the user turns it on with a
// sync passphrase in Settings › System › Settings sync. Four sections travel through the user's
// Akron account on akroncode.dev (website/app/routes/settings-sync.js):
//
//   settings     a WHITELIST of keys from settings.json (theme, fonts, UI look, editor and terminal
//                preferences...), then scrubbed of any key that looks like a secret
//   keybindings  ~/.autobot/keybindings.json
//   skills       ~/.autobot/skills/<name>/SKILL.md (text only)
//   commands     ~/.autobot/commands/**/*.md
//
// Never API keys, tokens, provider sign-ins or any other secret.
//
// End to end encrypted: key = scrypt(passphrase, salt), each section sealed with AES-256-GCM on this
// computer. The server stores only the sealed base64 blob and the salt (so another machine can
// derive the same key from the same passphrase); it never sees the passphrase, the key or plaintext.
// The passphrase is kept in Akron's secret store so automatic sync works; it cannot be recovered.
// Each blob carries a key-check marker (see seal), so a passphrase changed on another computer is
// told apart from damaged data: this computer then stops and asks for the new passphrase.
// "Delete synced data" on one computer stops sync on the others (nothing is uploaded again).
//
// Last writer wins per section: each side's change time is compared, and when both changed since
// the last sync the newer one is kept and a conflict note says which. Skills and commands are merged
// by file (the winner's copy of a file that both have), and a sync never deletes a local file.
// "Settings sync" in Settings › Permissions & Privacy (net-policy.js) turns all of it off.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const SECTIONS = ['settings', 'keybindings', 'skills', 'commands'];
const SETTINGS_KEYS = ['theme', 'typography', 'uiSettings', 'locale', 'modelPicker', 'editorPrefs', 'terminalPrefs'];
const NEVER_KEYS = new Set(['provider', 'providerKeys', 'autoRouter', 'accounts', 'orchestrator', 'license']);
const SECRET_KEY_RE = /key|token|secret|password|passwd|credential|oauth|auth|cookie|session/i;
// uiSettings keys that describe THIS computer (login item, sleep, tray, download folder): never synced, on push or apply.
const DEVICE_LOCAL_UI_KEYS = ['launchAtLogin', 'preventSleep', 'keepInTray', 'browserDownloadsDir'];
// uiSettings keys that can weaken safety. A pulled change that loosens one is held as a pending change, not applied.
const GUARDED_UI_KEYS = ['browserAllowUrls', 'browserDenyUrls', 'updateChannel'];
const PASSPHRASE_SECRET = 'settings-sync:passphrase';
const BLOB_VERSION = 2;
const MAX_SEALED = 4 * 1024 * 1024; // base64 characters; the server refuses more
const SKILL_CAP = { count: 500, fileBytes: 256 * 1024, totalBytes: 12 * 1024 * 1024 };
const COMMAND_CAP = { count: 1000, fileBytes: 128 * 1024, totalBytes: 8 * 1024 * 1024, depth: 4 };
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;
const AUTO_EVERY_MS = 30 * 60 * 1000;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const stateFile = () => path.join(home(), 'settings-sync.json');

let deps = null;
/** Tests (and the IPC module) can replace any of: call, signedIn, allowed, secrets, store, keybindings, now, deviceName, onApplied, onProblem. */
function configure(d) { deps = { ...(deps || {}), ...d }; }
function D() {
  const base = {
    call: (m, p, b) => require('./license').authedCall(m, p, b),
    signedIn: () => require('./license').signedIn(),
    allowed: () => require('./net-policy').allowed('settingsSync'),
    secrets: require('./secretstore'),
    store: require('./store'),
    keybindings: (() => { try { return require('./keybindings'); } catch (_) { return null; } })(),
    now: () => Date.now(),
    deviceName: () => os.hostname() || 'this computer',
    onApplied: null,
    onProblem: null, // ({ code, error }) when sync stopped and needs the user (new passphrase, data deleted elsewhere)
  };
  return { ...base, ...(deps || {}) };
}

// ---------- crypto ----------
const keyCache = new Map();
/** 32-byte key from the passphrase and the account's salt (base64). */
function deriveKey(passphrase, saltB64) {
  const id = crypto.createHash('sha256').update(String(saltB64)).update('\0').update(String(passphrase)).digest('hex');
  if (keyCache.has(id)) return keyCache.get(id);
  const key = crypto.scryptSync(String(passphrase).normalize('NFKC'), Buffer.from(String(saltB64), 'base64'), 32, SCRYPT);
  keyCache.clear(); // one passphrase in memory at a time
  keyCache.set(id, key);
  return key;
}
const newSalt = () => crypto.randomBytes(16).toString('base64');

// Blob format 2 (written now):  base64( 2 | keyCheck(8) | iv(12) | tag(16) | AES-256-GCM(gzip(JSON)) )
// Blob format 1 (still read):   base64( 1 | iv(12) | tag(16) | AES-256-GCM(gzip(JSON)) )
// keyCheck = first 8 bytes of HMAC-SHA256(key, KEY_CHECK_LABEL): a known marker that tells "sealed
// with another key" (the passphrase was changed on another computer, or a wrong passphrase) apart
// from "damaged" (right key, but the blob does not authenticate). It reveals nothing about the key.
const KEY_CHECK_LABEL = 'akron-settings-sync:key-check';
const keyCheckOf = (key) => crypto.createHmac('sha256', key).update(KEY_CHECK_LABEL).digest().subarray(0, 8);
const AAD = { 1: 'akron-settings-sync:v1', 2: 'akron-settings-sync:v2' };

function seal(key, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(AAD[BLOB_VERSION]));
  const ct = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'))), c.final()]);
  return Buffer.concat([Buffer.from([BLOB_VERSION]), keyCheckOf(key), iv, c.getAuthTag(), ct]).toString('base64');
}

function wrongPassphrase() {
  const e = new Error('Wrong sync passphrase: it does not open the settings synced to your account. Use the passphrase you chose on your other computer.');
  e.code = 'wrong_passphrase';
  return e;
}
function passphraseChanged() {
  const e = new Error('Your sync passphrase was changed on another computer. Enter the new passphrase to keep syncing.');
  e.code = 'passphrase_changed';
  return e;
}
function damaged() {
  const e = new Error('The synced copy on your account is damaged (it does not pass the integrity check), so nothing was taken from it. Sync again from the computer where it was last changed.');
  e.code = 'damaged';
  return e;
}

/** Whether `b64` was sealed with `key`: true, false, or null for a format-1 blob (no marker). */
function keyMatches(key, b64) {
  const buf = Buffer.from(String(b64 || ''), 'base64');
  if (buf[0] !== 2 || buf.length < 9) return null;
  return crypto.timingSafeEqual(buf.subarray(1, 9), keyCheckOf(key));
}

/** Throws wrong_passphrase when the blob was sealed with another key, damaged when it does not authenticate. */
function unseal(key, b64) {
  const buf = Buffer.from(String(b64 || ''), 'base64');
  const ver = buf[0];
  const head = ver === 2 ? 1 + 8 : 1;
  if (!AAD[ver] || buf.length < head + 12 + 16 + 1) throw ver === 2 ? damaged() : wrongPassphrase();
  if (ver === 2 && !keyMatches(key, b64)) throw wrongPassphrase();
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(head, head + 12));
    d.setAAD(Buffer.from(AAD[ver]));
    d.setAuthTag(buf.subarray(head + 12, head + 28));
    const plain = Buffer.concat([d.update(buf.subarray(head + 28)), d.final()]);
    return JSON.parse(zlib.gunzipSync(plain).toString('utf8'));
  } catch (_) {
    // Format 1 has no marker: a failure there cannot be told apart, and reads as the passphrase.
    throw ver === 2 ? damaged() : wrongPassphrase();
  }
}

// ---------- local data ----------
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; } }
function writeAtomic(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch (_) { return 0; } };
const lstatSafe = (p) => { try { return fs.lstatSync(p); } catch (_) { return null; } };

/** A copy without any key that looks like a secret (at any depth). */
function scrub(v, depth = 0) {
  if (depth > 12) return undefined;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1)).filter((x) => x !== undefined);
  if (!isObj(v)) return typeof v === 'function' ? undefined : v;
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (SECRET_KEY_RE.test(k) || NEVER_KEYS.has(k)) continue;
    const s = scrub(val, depth + 1);
    if (s !== undefined) out[k] = s;
  }
  return out;
}

/** Only the whitelisted settings keys, scrubbed. Read from settings.json as it is on disk. */
function pickSettings(raw) {
  const out = {};
  for (const k of SETTINGS_KEYS) if (raw && raw[k] !== undefined) out[k] = scrub(raw[k]);
  if (isObj(out.uiSettings)) for (const k of DEVICE_LOCAL_UI_KEYS) delete out.uiSettings[k];
  return out;
}

function deepMerge(local, remote) {
  if (!isObj(local) || !isObj(remote)) return remote;
  const out = { ...local };
  for (const [k, v] of Object.entries(remote)) out[k] = isObj(v) && isObj(local[k]) ? deepMerge(local[k], v) : v;
  return out;
}

function collectSkills() {
  const dir = path.join(home(), 'skills');
  const files = {};
  let total = 0;
  let skipped = 0;
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch (_) { return { files, skipped }; }
  for (const name of names) {
    if (!NAME_RE.test(name)) continue;
    const d = path.join(dir, name);
    const st = lstatSafe(d);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) continue;
    const f = path.join(d, 'SKILL.md');
    const fst = lstatSafe(f);
    if (!fst || !fst.isFile() || fst.isSymbolicLink()) continue;
    if (Object.keys(files).length >= SKILL_CAP.count || fst.size > SKILL_CAP.fileBytes || total + fst.size > SKILL_CAP.totalBytes) { skipped++; continue; }
    try { files[name] = fs.readFileSync(f, 'utf8'); total += fst.size; } catch (_) {}
  }
  return { files, skipped };
}

function collectCommands() {
  const root = path.join(home(), 'commands');
  const files = {};
  let total = 0;
  let skipped = 0;
  const walk = (dir, rel, depth) => {
    if (depth > COMMAND_CAP.depth) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch (_) { return; }
    for (const e of ents) {
      if (!NAME_RE.test(e.name) || e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(p, r, depth + 1); continue; }
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
      const st = lstatSafe(p);
      if (!st) continue;
      if (Object.keys(files).length >= COMMAND_CAP.count || st.size > COMMAND_CAP.fileBytes || total + st.size > COMMAND_CAP.totalBytes) { skipped++; continue; }
      try { files[r] = fs.readFileSync(p, 'utf8'); total += st.size; } catch (_) {}
    }
  };
  walk(root, '', 0);
  return { files, skipped };
}

function keybindingsFile() { return path.join(home(), 'keybindings.json'); }
function readBindings() {
  const doc = readJson(keybindingsFile(), null);
  const b = doc && isObj(doc.bindings) ? doc.bindings : {};
  const out = {};
  for (const [k, v] of Object.entries(b)) if (typeof k === 'string' && k.length <= 120 && (v === null || typeof v === 'string')) out[k] = v === null ? null : String(v).slice(0, 80);
  return out;
}

/** { data, changedAt } for a section as it is on this computer now. */
function collect(section) {
  if (section === 'settings') {
    const f = path.join(home(), 'settings.json');
    const raw = readJson(f, {});
    // When a synced key really changed (store.setSettings stamps it); the file time only for older files.
    const stamp = Number(raw && raw.syncChangedAt) || 0;
    return { data: pickSettings(raw), changedAt: stamp || mtime(f) };
  }
  if (section === 'keybindings') return { data: { bindings: readBindings() }, changedAt: mtime(keybindingsFile()) };
  if (section === 'skills') {
    const c = collectSkills();
    const dir = path.join(home(), 'skills');
    const times = Object.keys(c.files).map((n) => mtime(path.join(dir, n, 'SKILL.md')));
    return { data: { files: c.files }, skipped: c.skipped, changedAt: Math.max(0, ...times) };
  }
  const c = collectCommands();
  const dir = path.join(home(), 'commands');
  const times = Object.keys(c.files).map((r) => mtime(path.join(dir, ...r.split('/'))));
  return { data: { files: c.files }, skipped: c.skipped, changedAt: Math.max(0, ...times) };
}

const hashOf = (data) => crypto.createHash('sha256').update(stableJson(data)).digest('hex');
function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

const uiList = (v) => (Array.isArray(v) ? v.map(String) : (typeof v === 'string' && v.trim() ? [v.trim()] : []));
/** What applying `patch` over the settings on disk would loosen (ipc-confirm's check, as the normal setSettings path runs). */
function loosenessOf(raw, patch) {
  try { const c = require('./ipc-confirm'); return c.loosenings(raw, c.mergeSettings(raw, patch)); } catch (_) { return []; }
}

/** The incoming part of a held whole-key change: guarded and device-local uiSettings subkeys never travel in it. */
function pendingDelta(key, v) {
  if (key !== 'uiSettings' || !isObj(v)) return v;
  const o = { ...v };
  for (const g of GUARDED_UI_KEYS.concat(DEVICE_LOCAL_UI_KEYS)) delete o[g];
  return o;
}
const pendingHash = (p) => p.h || hashOf(p.value === undefined ? null : p.value);

/** Write a section's data on this computer. Returns { changed, kept: [names only here] }. */
function apply(section, data, opts) {
  const d = D();
  if (section === 'settings') {
    const incoming = pickSettings(isObj(data) ? data : {});
    const raw = readJson(path.join(home(), 'settings.json'), {});
    const patch = {};
    const pending = [];
    const from = (opts && opts.device) || 'another device';
    const at = d.now();
    for (const k of Object.keys(incoming)) {
      let next = isObj(incoming[k]) && isObj(raw[k]) ? deepMerge(raw[k], incoming[k]) : incoming[k];
      if (k === 'uiSettings' && isObj(next)) {
        // Safety-relevant keys: a value that loosens stays as it is here and waits for the user.
        const localUi = isObj(raw.uiSettings) ? raw.uiSettings : {};
        next = { ...next };
        for (const g of GUARDED_UI_KEYS) {
          if (!(g in incoming.uiSettings) || stableJson(next[g]) === stableJson(localUi[g])) continue;
          const loosens = g === 'browserAllowUrls' ? (uiList(next[g]).some((x) => !uiList(localUi[g]).includes(x)) || (uiList(localUi[g]).length > 0 && uiList(next[g]).length === 0)) // emptying a non-empty allow list = unrestricted
            : g === 'browserDenyUrls' ? uiList(localUi[g]).some((x) => !uiList(next[g]).includes(x))
              : true; // updateChannel: any change of channel is the user's call
          if (!loosens) continue;
          pending.push({ key: 'uiSettings', sub: g, value: next[g], h: hashOf(next[g]), lines: [`${g} would change to ${JSON.stringify(next[g])}`], from, at });
          if (g in localUi) next[g] = localUi[g]; else delete next[g];
        }
      }
      if (stableJson(next) === stableJson(raw[k])) continue;
      const lines = loosenessOf(raw, { [k]: next });
      if (lines.length) {
        // Hold only what the other device sent (the delta), never the merged snapshot: accepting later rebuilds
        // deepMerge(current value, delta), so a local change made meanwhile is not reverted.
        const delta = pendingDelta(k, incoming[k]);
        pending.push({ key: k, sub: '', value: delta, h: hashOf(delta), lines, from, at });
        continue;
      }
      patch[k] = next;
    }
    if (Object.keys(patch).length) d.store.setSettings(patch);
    return { changed: Object.keys(patch).length > 0, kept: [], pending };
  }
  if (section === 'keybindings') {
    const want = {};
    const src = data && isObj(data.bindings) ? data.bindings : {};
    for (const [k, v] of Object.entries(src)) if (k.length <= 120 && (v === null || typeof v === 'string')) want[k] = v;
    if (stableJson(want) === stableJson(readBindings())) return { changed: false, kept: [] };
    const kb = d.keybindings;
    if (kb && typeof kb.writeKeybindings === 'function') kb.writeKeybindings(want);
    else writeAtomic(keybindingsFile(), JSON.stringify({ version: 1, bindings: want }, null, 2), 0o600);
    return { changed: true, kept: [] };
  }
  const files = data && isObj(data.files) ? data.files : {};
  let changed = false;
  if (section === 'skills') {
    const dir = path.join(home(), 'skills');
    const local = collectSkills().files;
    for (const [name, text] of Object.entries(files)) {
      if (!NAME_RE.test(name) || typeof text !== 'string' || text.length > SKILL_CAP.fileBytes) continue;
      const st = lstatSafe(path.join(dir, name));
      if (st && (st.isSymbolicLink() || !st.isDirectory())) continue; // a linked or odd entry stays as it is
      if (local[name] === text) continue;
      writeAtomic(path.join(dir, name, 'SKILL.md'), text);
      changed = true;
    }
    if (changed) { try { if (typeof d.store.invalidateSkillsCache === 'function') d.store.invalidateSkillsCache(); } catch (_) {} }
    return { changed, kept: Object.keys(local).filter((n) => !(n in files)) };
  }
  const root = path.join(home(), 'commands');
  const local = collectCommands().files;
  for (const [rel, text] of Object.entries(files)) {
    const parts = String(rel).split('/');
    if (parts.length > COMMAND_CAP.depth + 1 || !parts.every((p) => NAME_RE.test(p)) || !/\.md$/i.test(rel) || typeof text !== 'string' || text.length > COMMAND_CAP.fileBytes) continue;
    const target = path.join(root, ...parts);
    if (!target.startsWith(root + path.sep)) continue;
    // Hunt 58: an entry this computer cannot hold (a local file where the remote has a folder, or a folder where
    // it has a file) is skipped. writeAtomic threw on it and aborted the whole sync, every section, every run.
    let linked = false;
    let blocked = false;
    for (let i = 1; i <= parts.length; i++) {
      const st = lstatSafe(path.join(root, ...parts.slice(0, i)));
      if (st && st.isSymbolicLink()) linked = true;
      else if (st && (i < parts.length ? !st.isDirectory() : !st.isFile())) blocked = true;
    }
    if (linked || blocked || local[rel] === text) continue;
    try { writeAtomic(target, text); changed = true; } catch (_) { /* one bad entry never stops the rest */ }
  }
  return { changed, kept: Object.keys(local).filter((r) => !(r in files)) };
}

// ---------- state ----------
function readState() {
  const s = readJson(stateFile(), {});
  return {
    enabled: s.enabled === true,
    auto: s.auto !== false,
    salt: typeof s.salt === 'string' ? s.salt : '',
    sections: isObj(s.sections) ? s.sections : {},
    lastSync: Number(s.lastSync) || 0,
    lastResult: isObj(s.lastResult) ? s.lastResult : null,
    // The account's copy is sealed with a passphrase this computer does not have (changed elsewhere).
    needsPassphrase: s.needsPassphrase === true,
    // Changes pulled from another device that would loosen safety: held until the user accepts them.
    pending: Array.isArray(s.pending) ? s.pending.filter((p) => p && typeof p.key === 'string') : [],
  };
}
function writeState(s) { writeAtomic(stateFile(), JSON.stringify(s, null, 2), 0o600); }

/** Record a local change time for a section whose content differs from the last one seen. */
function noteLocal(st, section, cur, now) {
  const h = hashOf(cur.data);
  const rec = st.sections[section] || {};
  if (rec.hash !== h) {
    rec.hash = h;
    rec.localUpdatedAt = Math.max(Number(cur.changedAt) || 0, Number(rec.localUpdatedAt) || 0) || now;
    if (rec.syncedHash && rec.localUpdatedAt <= (Number(rec.syncedAt) || 0)) rec.localUpdatedAt = now;
  }
  st.sections[section] = rec;
  return rec;
}

// ---------- network ----------
const offError = () => ({ ok: false, off: true, error: 'Settings sync is turned off in Settings › Permissions & Privacy › Network & Privacy.' });
const signInError = () => ({ ok: false, needsSignIn: true, error: 'Sign in to your Akron account (Settings › Account) to sync settings.' });
const fail = (e) => ({ ok: false, error: String((e && e.message) || e || 'Could not reach akroncode.dev'), code: (e && e.code) || '', status: (e && e.status) || 0 });

function passphrase(d) {
  try { const v = d.secrets.get(PASSPHRASE_SECRET); return v ? String(v) : ''; } catch (_) { return ''; }
}

function mergeFiles(winner, loser) {
  return { files: { ...((loser && loser.files) || {}), ...((winner && winner.files) || {}) } };
}

let running = null;
let changing = false; // changePassphrase holds the running slot; syncNow answers busy meanwhile
// Bumped by enable / disable / changePassphrase / wipeRemote. A sync that started before one of them must
// not save the state it read at its start over theirs, nor forget the new passphrase (hunt, 12 Dec 2026).
let stateGen = 0;
async function idle() { if (running) { try { await running; } catch (_) {} } }

/**
 * Save what a sync owns (salt, sections, last result, passphrase flag) over the state as it is NOW, so a pending item
 * dismissed or accepted, or the auto switch changed, while the sync ran is not undone. Pending changes it pulled are
 * added (replacing the same key/sub).
 */
function commit(st, newPending) {
  const fresh = readState();
  fresh.salt = st.salt;
  fresh.sections = st.sections;
  fresh.lastSync = st.lastSync;
  fresh.lastResult = st.lastResult;
  fresh.needsPassphrase = st.needsPassphrase;
  fresh.enabled = st.enabled;
  if (newPending && newPending.length) fresh.pending = fresh.pending.filter((p) => !newPending.some((n) => n.key === p.key && n.sub === p.sub)).concat(newPending);
  writeState(fresh);
}

/**
 * One full sync of every section. Returns { ok, at, sections: { name: 'pushed'|'pulled'|'merged'|'same' },
 * conflicts: [{ section, kept, at }], keptLocal: { section: [names] }, changed: [sections applied here] }.
 */
async function syncNow(opts = {}) {
  if (changing) return { ok: false, busy: true, error: 'The sync passphrase is being changed. Try again in a moment.' };
  if (running) return running;
  running = syncInner(opts);
  try { return await running; } finally { running = null; }
}
async function syncInner(opts = {}) {
  {
    const d = D();
    if (!d.allowed()) return offError();
    const st = readState();
    const gen = stateGen;
    const newPending = [];
    if (!st.enabled && !opts.force) return { ok: false, error: 'Settings sync is off. Turn it on first.' };
    if (!d.signedIn()) return signInError();
    const pw = passphrase(d);
    if (!pw) return { ok: false, needsPassphrase: true, error: 'Enter your sync passphrase again to keep syncing.' };
    const now = d.now();
    const result = { ok: true, at: now, sections: {}, conflicts: [], keptLocal: {}, changed: [], skipped: {} };
    try {
      const list = await d.call('GET', '/api/app/sync');
      const remoteSalt = list && list.salt;
      // A new salt on the account means a new passphrase (changePassphrase makes a new salt).
      if (remoteSalt && st.salt && remoteSalt !== st.salt) throw passphraseChanged();
      // Nothing on the account although this computer synced before: the synced copy was deleted on
      // another computer ("Delete synced data"). Sending ours now would bring back what the user
      // deleted, so sync stops here until it is turned on again.
      if (!remoteSalt && st.salt && Object.values(st.sections).some((x) => x && Number(x.remoteVersion) > 0)) {
        const e = new Error('Your synced settings were deleted from akroncode.dev on another computer, so settings sync is now off here. Turn it on again to start over (with the new passphrase, if it was changed).');
        e.code = 'remote_wiped';
        throw e;
      }
      if (!st.salt) st.salt = remoteSalt || newSalt();
      const key = deriveKey(pw, st.salt);
      const remote = (list && isObj(list.sections)) ? list.sections : {};
      for (const section of SECTIONS) {
        const cur = collect(section);
        if (cur.skipped) result.skipped[section] = cur.skipped;
        const rec = noteLocal(st, section, cur, now);
        const r = remote[section];
        const remoteVersion = r ? Number(r.version) || 0 : 0;
        const seenVersion = Number(rec.remoteVersion) || 0;
        const firstTime = !rec.syncedHash;
        const localChanged = firstTime || rec.hash !== rec.syncedHash;
        const remoteChanged = remoteVersion > seenVersion;
        const push = async (data, base) => {
          const blob = seal(key, { section, data, updatedAt: rec.localUpdatedAt || now, device: d.deviceName() });
          if (blob.length > MAX_SEALED) { const e = new Error(`${section} is too large to sync (more than 4 MB after compression and encryption).`); e.code = 'too_large'; throw e; }
          const res = await d.call('PUT', `/api/app/sync/${section}`, { ciphertext: blob, salt: st.salt, base_version: base });
          rec.remoteVersion = Number(res && res.version) || base + 1;
        };
        const settle = () => {
          const after = collect(section);
          rec.hash = hashOf(after.data);
          rec.syncedHash = rec.hash;
          rec.syncedAt = now;
          if (!rec.localUpdatedAt) rec.localUpdatedAt = after.changedAt || now;
        };
        if (!remoteChanged && !localChanged) { result.sections[section] = 'same'; continue; }
        let raced = false;
        if (!remoteChanged || !r) {
          if (!r && firstTime && !Object.keys(cur.data.files || cur.data.bindings || cur.data).length) { settle(); result.sections[section] = 'same'; continue; }
          try {
            await push(cur.data, remoteVersion);
            settle();
            result.sections[section] = 'pushed';
            continue;
          } catch (e) {
            if (e && e.code !== 'conflict') throw e;
            raced = true; // another machine wrote in between: settle it as a two-sided change
          }
        }
        const got = await d.call('GET', `/api/app/sync/${section}`);
        let env;
        try { env = unseal(key, got && got.ciphertext); } catch (e) {
          // The passphrase kept here opened this account before: another key now means it changed.
          if (e && e.code === 'wrong_passphrase') throw passphraseChanged();
          throw e;
        }
        const remoteAt = Number(env && env.updatedAt) || 0;
        const remoteDevice = String((got && got.device_name) || (env && env.device) || 'another computer').slice(0, 80);
        const gotVersion = Number(got && got.version) || remoteVersion;
        const fileSection = section === 'skills' || section === 'commands';
        // On a machine that never synced this section, the account's copy wins (a fresh install must
        // not overwrite your other computer with its defaults); otherwise the newer change wins.
        const localWins = localChanged && !firstTime && (rec.localUpdatedAt || 0) > remoteAt;
        if (localChanged && !firstTime && (remoteChanged || raced)) {
          result.conflicts.push({ section, kept: localWins ? 'this computer' : remoteDevice, at: localWins ? rec.localUpdatedAt : remoteAt });
        }
        if (localWins) {
          const data = fileSection ? mergeFiles(cur.data, env.data) : cur.data;
          if (fileSection) { const a = apply(section, data); if (a.changed) result.changed.push(section); }
          await push(data, gotVersion);
          settle();
          result.sections[section] = fileSection ? 'merged' : 'pushed';
          continue;
        }
        const data = fileSection ? mergeFiles(env.data, cur.data) : env.data;
        const a = apply(section, data, { device: remoteDevice });
        if (a.changed) result.changed.push(section);
        if (a.pending && a.pending.length) {
          for (const n of a.pending) {
            const i = newPending.findIndex((p) => p.key === n.key && p.sub === n.sub);
            if (i >= 0) newPending.splice(i, 1);
            newPending.push(n);
          }
        }
        // Files only this computer has (the account's copy lacks them): kept, never deleted.
        const remoteFiles = (env && env.data && isObj(env.data.files)) ? env.data.files : {};
        const onlyHere = fileSection ? Object.keys((cur.data && cur.data.files) || {}).filter((n) => !(n in remoteFiles)) : [];
        if (onlyHere.length) result.keptLocal[section] = onlyHere;
        rec.remoteVersion = gotVersion;
        rec.localUpdatedAt = remoteAt || now;
        settle();
        rec.localUpdatedAt = remoteAt || now;
        // Files only this computer had go up too, so every machine ends with the union.
        if (fileSection && onlyHere.length) { await push(collect(section).data, gotVersion); settle(); result.sections[section] = 'merged'; } else result.sections[section] = 'pulled';
      }
      st.lastSync = now;
      st.lastResult = { ok: true, at: now, sections: result.sections, conflicts: result.conflicts, keptLocal: Object.fromEntries(Object.entries(result.keptLocal).map(([k, v]) => [k, v.length])) };
      if (gen === stateGen) commit(st, newPending);
      result.pending = readState().pending;
      if (result.changed.length && typeof d.onApplied === 'function') { try { d.onApplied(result.changed); } catch (_) {} }
      return result;
    } catch (e0) {
      // The server refuses a write sealed under an old salt: the passphrase changed in between.
      const e = e0 && e0.code === 'salt_mismatch' ? passphraseChanged() : e0;
      const f = fail(e);
      if (gen !== stateGen) return f; // the user changed sync while this ran: their state stands
      st.lastResult = { ok: false, at: now, error: f.error, code: f.code };
      if (f.code === 'passphrase_changed' || f.code === 'wrong_passphrase') { f.needsPassphrase = true; st.needsPassphrase = true; }
      if (f.code === 'remote_wiped') {
        try { d.secrets.del(PASSPHRASE_SECRET); } catch (_) {}
        keyCache.clear();
        Object.assign(st, { enabled: false, salt: '', sections: {}, needsPassphrase: false });
      }
      try { commit(st, newPending); } catch (_) {}
      if ((f.needsPassphrase || f.code === 'remote_wiped') && typeof d.onProblem === 'function') { try { d.onProblem({ code: f.code, error: f.error }); } catch (_) {} }
      return f;
    }
  }
}

function status() {
  const d = D();
  const st = readState();
  return {
    ok: true,
    enabled: st.enabled,
    auto: st.auto,
    signedIn: Boolean(d.signedIn()),
    netAllowed: Boolean(d.allowed()),
    hasPassphrase: Boolean(passphrase(d)),
    passphraseChanged: st.enabled && st.needsPassphrase,
    lastSync: st.lastSync || 0,
    lastResult: st.lastResult,
    pendingLoosenings: st.pending.map((p) => ({ ...p, h: pendingHash(p) })),
    sections: SECTIONS,
  };
}

/** Turn sync on with a passphrase (checked against what the account already has), then sync once. */
async function enable({ passphrase: pw = '', auto = true } = {}) {
  const d = D();
  if (!d.allowed()) return offError();
  if (!d.signedIn()) return signInError();
  const phrase = String(pw || '');
  if (phrase.length < 8) return { ok: false, error: 'Use a sync passphrase of at least 8 characters.' };
  if (phrase.length > 512) return { ok: false, error: 'That passphrase is too long.' };
  let list;
  try { list = await d.call('GET', '/api/app/sync'); } catch (e) { return fail(e); }
  const salt = (list && list.salt) || newSalt();
  if (list && list.salt) {
    // The account already has synced data: the passphrase must open it.
    const first = SECTIONS.find((s) => list.sections && list.sections[s]);
    if (first) {
      try {
        const got = await d.call('GET', `/api/app/sync/${first}`);
        unseal(deriveKey(phrase, salt), got && got.ciphertext);
      } catch (e) { return { ...fail(e), needsPassphrase: e && e.code === 'wrong_passphrase' }; }
    }
  }
  await idle();
  try { d.secrets.set(PASSPHRASE_SECRET, phrase); } catch (e) { return { ok: false, error: 'Could not keep the passphrase in the secret store: ' + ((e && e.message) || e) }; }
  stateGen += 1;
  const st = readState();
  // A new salt (first time, or a passphrase changed elsewhere) starts this computer's sections
  // afresh: the account's copy then wins over anything not yet synced here.
  writeState({ ...st, enabled: true, auto: auto !== false, salt, sections: st.salt === salt ? st.sections : {}, lastResult: null, needsPassphrase: false });
  const r = await syncNow();
  return { ...r, status: status() };
}

/** The passphrase was changed on another computer: take the new one (checked against the account) and go on. */
async function updatePassphrase({ passphrase: pw = '' } = {}) {
  const st = readState();
  if (!st.enabled) return { ok: false, error: 'Settings sync is off. Turn it on first.' };
  return enable({ passphrase: pw, auto: st.auto });
}

/** Turn sync off on this computer: the passphrase is forgotten; the synced copy stays on the account. */
function disable() {
  const d = D();
  stateGen += 1;
  try { d.secrets.del(PASSPHRASE_SECRET); } catch (_) {}
  const st = readState();
  writeState({ ...st, enabled: false, sections: {}, lastResult: null, needsPassphrase: false, pending: [] });
  keyCache.clear();
  return { ok: true, status: status() };
}

/** Delete every synced section from akroncode.dev and turn sync off here. */
async function wipeRemote() {
  const d = D();
  if (!d.allowed()) return offError();
  if (!d.signedIn()) return signInError();
  if (changing) return { ok: false, busy: true, error: 'The sync passphrase is being changed. Try again in a moment.' };
  while (running && !changing) await idle();
  if (changing) return { ok: false, busy: true, error: 'The sync passphrase is being changed. Try again in a moment.' };
  // Holds the running slot, so a syncNow started during the DELETE answers busy instead of putting sections back.
  changing = true;
  running = wipeInner(d);
  try { return await running; } finally { running = null; changing = false; }
}
async function wipeInner(d) {
  try {
    const r = await d.call('DELETE', '/api/app/sync');
    disable();
    writeState({ ...readState(), salt: '' });
    return { ok: true, deleted: Number(r && r.deleted) || 0, status: status() };
  } catch (e) { return fail(e); }
}

/** New passphrase: the account's copy is replaced by this computer's, sealed with the new key. Runs inside the running slot. */
async function changePassphrase({ passphrase: pw = '' } = {}) {
  const d = D();
  if (!d.allowed()) return offError();
  if (!d.signedIn()) return signInError();
  const phrase = String(pw || '');
  if (phrase.length < 8) return { ok: false, error: 'Use a sync passphrase of at least 8 characters.' };
  if (changing) return { ok: false, busy: true, error: 'The sync passphrase is already being changed.' };
  while (running && !changing) await idle();
  if (changing) return { ok: false, busy: true, error: 'The sync passphrase is already being changed.' };
  changing = true;
  running = changeInner(d, phrase);
  try { return await running; } finally { running = null; changing = false; }
}
const TURNED_OFF = { ok: false, error: 'Sync was turned off while the passphrase was being changed.' };
async function changeInner(d, phrase) {
  const gen = ++stateGen;
  const st = readState();
  if (!st.enabled) return { ok: false, error: 'Settings sync is off. Turn it on first.' };
  // Store the new passphrase and salt FIRST: if that fails nothing on the account was touched. Then wipe and
  // re-upload; if the wipe fails, put the old passphrase and salt back.
  const oldPhrase = passphrase(d);
  try { d.secrets.set(PASSPHRASE_SECRET, phrase); } catch (e) { return { ok: false, error: 'Could not keep the new passphrase in the secret store, so nothing was changed: ' + ((e && e.message) || e) }; }
  const own = (o) => ({ ...readState(), ...o }); // re-read: keep pending / auto changed meanwhile
  const restore = () => {
    try { if (oldPhrase) d.secrets.set(PASSPHRASE_SECRET, oldPhrase); else d.secrets.del(PASSPHRASE_SECRET); } catch (_) {}
    try { writeState(own({ enabled: st.enabled, salt: st.salt, sections: st.sections, lastSync: st.lastSync, lastResult: st.lastResult, needsPassphrase: st.needsPassphrase })); } catch (_) {}
    keyCache.clear();
  };
  // disable() during the await bumps stateGen, deletes the passphrase and writes enabled:false: stop, write nothing.
  try { await d.call('DELETE', '/api/app/sync'); } catch (e) { if (gen !== stateGen) return { ...TURNED_OFF }; restore(); return fail(e); }
  if (gen !== stateGen) return { ...TURNED_OFF };
  // Every section counts as changed here, so all of it goes up under the new salt.
  const sections = {};
  for (const s of SECTIONS) sections[s] = { localUpdatedAt: d.now(), syncedHash: 'reseal' };
  try { writeState(own({ enabled: true, salt: newSalt(), sections, lastResult: null, needsPassphrase: false })); } catch (e) {
    // The account's copy is already gone; keep the old passphrase and say so (sync turns it back on from this computer).
    restore();
    return { ok: false, error: 'The synced copy on your account was cleared but the new passphrase state could not be saved on this computer (' + ((e && e.message) || e) + '). Turn sync off and on again to upload from this computer.' };
  }
  keyCache.clear();
  const r = await syncInner();
  return { ...r, status: status() };
}

/**
 * The user accepts held changes from another device (all, or one `key` / `key.sub`): applied through store.setSettings.
 * `entries` ([{ key, sub, at, h }], what the confirm box showed) limits it to those exact entries: one that was replaced
 * or added since stays held.
 */
function acceptPending({ id = '', entries = null } = {}) {
  const d = D();
  const st = readState();
  let take = st.pending.filter((p) => !id || id === p.key || id === `${p.key}.${p.sub}`);
  if (Array.isArray(entries)) {
    take = take.filter((p) => entries.some((e) => e && e.key === p.key && String(e.sub || '') === String(p.sub || '') && Number(e.at) === Number(p.at) && e.h === pendingHash(p)));
  }
  if (!take.length) return { ok: true, applied: 0, status: status() };
  const raw = readJson(path.join(home(), 'settings.json'), {});
  const patch = {};
  for (const p of take) {
    if (p.sub) patch[p.key] = { ...(isObj(patch[p.key]) ? patch[p.key] : (isObj(raw[p.key]) ? raw[p.key] : {})), [p.sub]: p.value };
    else {
      const delta = pendingDelta(p.key, p.value);
      const cur = isObj(patch[p.key]) ? patch[p.key] : raw[p.key];
      patch[p.key] = isObj(delta) && isObj(cur) ? deepMerge(cur, delta) : delta;
    }
  }
  try { d.store.setSettings(patch); } catch (e) { return fail(e); }
  const fresh = readState();
  writeState({ ...fresh, pending: fresh.pending.filter((p) => !take.some((t) => t.key === p.key && t.sub === p.sub && t.at === p.at)) });
  return { ok: true, applied: take.length, status: status() };
}
/** The user turns held changes down (all, or one). Local values stay. */
function dismissPending({ id = '' } = {}) {
  const st = readState();
  const left = st.pending.filter((p) => id && id !== p.key && id !== `${p.key}.${p.sub}`);
  writeState({ ...st, pending: left });
  return { ok: true, status: status() };
}

function setAuto(on) {
  const st = readState();
  writeState({ ...st, auto: on !== false });
  return { ok: true, status: status() };
}

// ---------- automatic sync ----------
let timers = null;
/** On start (after a short wait) and every 30 minutes, only while sync is on and automatic. */
function startAuto({ firstDelayMs = 25000, everyMs = AUTO_EVERY_MS } = {}) {
  stopAuto();
  const tick = () => {
    const st = readState();
    if (!st.enabled || !st.auto || st.needsPassphrase) return; // waits for the new passphrase
    const d = D();
    if (!d.allowed() || !d.signedIn()) return;
    syncNow().catch(() => {});
  };
  const t1 = setTimeout(tick, firstDelayMs);
  const t2 = setInterval(tick, everyMs);
  if (t1.unref) t1.unref();
  if (t2.unref) t2.unref();
  timers = [t1, t2];
}
function stopAuto() {
  if (!timers) return;
  clearTimeout(timers[0]);
  clearInterval(timers[1]);
  timers = null;
}

module.exports = {
  configure, SECTIONS, SETTINGS_KEYS, PASSPHRASE_SECRET, MAX_SEALED,
  deriveKey, seal, unseal, newSalt, scrub, pickSettings, collect, apply,
  acceptPending, dismissPending, DEVICE_LOCAL_UI_KEYS, GUARDED_UI_KEYS,
  status, enable, updatePassphrase, disable, syncNow, wipeRemote, changePassphrase, setAuto, startAuto, stopAuto, keyMatches,
  _readState: readState,
};
