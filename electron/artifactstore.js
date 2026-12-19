'use strict';
// Akron Bot — persisted edits for interactive Design / Slides canvas artifacts.
//
// A canvas artifact is generated once by the model and then edited by hand
// (rename artboards, reorder slides, drop comment pins, retype a slide body).
// Those edits must survive closing the artifact window, switching panels,
// switching models and restarting the app. They are stored here, keyed by a
// stable hash of the generated content, and resolved before every build so the
// artifact window, the in-chat preview and print-to-PDF all show the same
// edited deck.
//
// Pure Node, no Electron. `setDataDir()` / AUTOBOT_ARTIFACT_DIR keep tests off
// the real home directory.

const fs = require('fs');
const path = require('path');

let dataDirOverride = process.env.AUTOBOT_ARTIFACT_DIR || null;

function dataDir() {
  return dataDirOverride || (process.env.AUTOBOT_HOME || path.join(require('os').homedir(), '.autobot'));
}

function setDataDir(dir) {
  dataDirOverride = dir ? String(dir) : null;
  return dataDir();
}

function file() {
  return path.join(dataDir(), 'artifact-edits.json');
}

const MAX_ENTRIES = 400;
const MAX_BYTES = 4 * 1024 * 1024;
// Hunt 53: one artifact's edits stay under 1 MB and the whole store under MAX_BYTES; a patch that
// would pass either limit is refused (patch() returns null) instead of being written anyway.
const MAX_ENTRY_BYTES = 1024 * 1024;

// FNV-1a over `language \0 content`. Stable across processes and platforms, so
// an edit slot survives an app restart without any server-side bookkeeping.
function keyFor(language, content) {
  const s = String(language || '') + '\u0000' + String(content == null ? '' : content);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'canvas-' + h.toString(16).padStart(8, '0') + '-' + s.length.toString(16);
}

function blank() {
  return { version: 1, entries: {} };
}

// Hunt 53: the parsed store is kept in memory and re-read only when the file on disk changed
// (another window or process wrote it), instead of being parsed on every get()/patch().
let cache = { path: '', mtimeMs: -1, size: -1, db: null };
function statOf(f) {
  try { const st = fs.statSync(f); return { mtimeMs: st.mtimeMs, size: st.size }; } catch (_) { return { mtimeMs: -1, size: -1 }; }
}
function load() {
  const f = file();
  const st = statOf(f);
  if (cache.db && cache.path === f && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.db;
  let db;
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) db = blank();
    else db = { version: 1, entries: raw.entries && typeof raw.entries === 'object' ? raw.entries : {} };
  } catch (_) {
    db = blank();
  }
  cache = { path: f, ...st, db };
  return db;
}
// A copy whose entry map can be changed without touching the cached one (a refused patch leaves no trace).
function working() {
  const db = load();
  return { version: 1, entries: Object.assign({}, db.entries) };
}

// Atomic: written to a temp file beside the store and renamed over it, so a crash mid-write leaves
// the previous edits intact instead of a truncated file (and no edits at all).
function save(db, encoded = null) {
  const f = file();
  const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(tmp, encoded == null ? JSON.stringify(db) : encoded);
    fs.renameSync(tmp, f);
    cache = { path: f, ...statOf(f), db };
    return true;
  } catch (_) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    return false;
  }
}

// Newest-first trim: keep the most recently touched slots only.
function prune(db) {
  const rows = Object.entries(db.entries);
  if (rows.length <= MAX_ENTRIES) return db;
  rows.sort((a, b) => Number(b[1] && b[1].at || 0) - Number(a[1] && a[1].at || 0));
  db.entries = Object.fromEntries(rows.slice(0, MAX_ENTRIES));
  return db;
}

function get(key) {
  if (!key) return null;
  const db = load();
  const row = db.entries[key];
  if (!row || typeof row !== 'object' || !row.edits || typeof row.edits !== 'object') return null;
  return row.edits;
}

// Merge a patch into an existing slot. Arrays are replaced wholesale (an edited
// board list is the complete new list), objects are shallow-merged.
function patch(key, edits) {
  if (!key || !edits || typeof edits !== 'object') return null;
  const db = working();
  const prev = (db.entries[key] && db.entries[key].edits) || {};
  const next = Object.assign({}, prev);
  for (const [k, v] of Object.entries(edits)) {
    if (v === undefined) continue;
    if (v === null) delete next[k];
    else if (v && typeof v === 'object' && !Array.isArray(v) && prev[k] && typeof prev[k] === 'object' && !Array.isArray(prev[k])) {
      next[k] = Object.assign({}, prev[k], v);
    } else next[k] = v;
  }
  const row = { at: Date.now(), edits: next };
  let rowEncoded;
  try { rowEncoded = JSON.stringify(row); } catch (_) { return null; }
  if (rowEncoded.length > MAX_ENTRY_BYTES) return null; // this artifact's edits would pass 1 MB: refused
  db.entries[key] = row;
  prune(db);
  let encoded = JSON.stringify(db);
  if (encoded.length > MAX_BYTES) {
    // Drop the oldest half (never this slot) and retry once; still too big: refused, nothing written.
    const rows = Object.entries(db.entries).filter(([k]) => k !== key).sort((a, b) => Number(b[1].at || 0) - Number(a[1].at || 0));
    db.entries = Object.fromEntries([[key, row], ...rows.slice(0, Math.floor(rows.length / 2))]);
    encoded = JSON.stringify(db);
    if (encoded.length > MAX_BYTES) return null;
  }
  if (!save(db, encoded)) {
    // read-only home: the edits stay in memory for this process only (the cache is the store)
    cache = { path: file(), ...statOf(file()), db };
  }
  return next;
}

function remove(key) {
  if (!key) return false;
  const db = working();
  if (!db.entries[key]) return false;
  delete db.entries[key];
  return save(db);
}

function reset() {
  return save(blank());
}

function size() {
  const db = load();
  return Object.keys(db.entries).length;
}

module.exports = { keyFor, get, patch, remove, reset, size, load, file, dataDir, setDataDir, MAX_ENTRIES, MAX_BYTES, MAX_ENTRY_BYTES };
