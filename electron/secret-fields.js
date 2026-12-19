'use strict';
/**
 * Secrets out of plain JSON files (roadmap Phase 9).
 *
 * Provider API keys (settings.json, orchestrator.json), push-channel tokens (push-channels.json) and the
 * phone pairing secret (phone-link.json) used to sit in plain JSON (mode 0600). They now live in the
 * secret store (secretstore.js: the OS keychain where the build can use it without prompting, else the
 * app's AES-256-GCM key, DPAPI-wrapped on Windows; never plain text). The JSON file keeps everything else.
 *
 * One accessor per file: the owner module reads the file and calls `hydrate`, which puts the secrets back
 * where they were, so every caller (store.getSettings(), push-channels loadConfig(), phone-link
 * readState()) sees the same object as before. Writes call `persist`, which splits the secrets out,
 * stores them (read back to check), and only then writes the file without them.
 *
 * Migration is the same path: a file that still holds a secret is split on the next write, or by
 * `migrateJsonFile` (run once in the background a few seconds after start-up, never on the start-up
 * path, so a keychain-backed store cannot block the first window). If the secret store cannot take the
 * value, the file is left exactly as it was: nothing is lost and it is tried again next time.
 *
 * Paths: a secret's place is an array of segments: an object key, `#id:<id>` for the array element with
 * that (unique) id, or `#<n>` for the n-th element. Stored as one JSON blob per file in the secret store.
 */
const fs = require('fs');
const path = require('path');

const MASK_PREFIX = '••••';
const NAME_PREFIX = 'file-secrets:';

let storeOverride = null; // tests only
function secretstore() { return storeOverride || require('./secretstore'); }

/** "••••abcd" for a set value (the last four only when the value is long enough to keep them secret). */
function mask(v) {
  const s = String(v == null ? '' : v);
  if (!s) return '';
  return MASK_PREFIX + (s.length >= 12 ? s.slice(-4) : '');
}
// Anything that starts with the mask prefix is never stored as a secret (storage level).
function looksMasked(v) { return typeof v === 'string' && v.startsWith(MASK_PREFIX); }
/**
 * A mask exactly as mask() makes it: the prefix alone, or the prefix and four characters. Only such a value
 * means "unchanged". Hunt 41: a key typed after the mask ("••••abcdX") also started with the prefix, so it
 * was read as "unchanged" and the edit was silently lost.
 */
function isMasked(v) {
  if (!looksMasked(v)) return false;
  const tail = v.slice(MASK_PREFIX.length);
  return tail === '' || (tail.length === 4 && !tail.includes(MASK_PREFIX[0]));
}
/** Starts like a mask but is not one: a key typed into (or pasted over) a masked field. Rejected, never stored. */
function isForgedMask(v) { return looksMasked(v) && !isMasked(v); }

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

/** Array segment for element i: by its id when that id is a unique string, else by index. */
function arraySeg(arr, i) {
  const el = arr[i];
  const id = el && typeof el === 'object' && typeof el.id === 'string' && el.id ? el.id : '';
  if (id && arr.filter((x) => x && x.id === id).length === 1) return '#id:' + id;
  return '#' + i;
}

/**
 * Collect secret leaves of `obj` per `spec`:
 *   fields:   field names that hold a secret anywhere in the tree (string values only)
 *   maps:     top-level keys whose every string value is a secret (e.g. providerKeys)
 *   paths:    exact paths (arrays of keys) that hold a secret
 * Returns [{ path: [...segments], value }]. Empty strings and masked values are not secrets.
 */
function collect(obj, spec) {
  const out = [];
  const fields = new Set(spec.fields || []);
  const maps = new Set(spec.maps || []);
  const take = (p, v) => { if (typeof v === 'string' && v && !looksMasked(v)) out.push({ path: p, value: v }); };
  for (const p of spec.paths || []) {
    let cur = obj;
    for (const k of p.slice(0, -1)) cur = isObj(cur) ? cur[k] : undefined;
    if (isObj(cur)) take(p.slice(), cur[p[p.length - 1]]);
  }
  const walk = (node, p, depth) => {
    if (depth > 8 || node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((el, i) => walk(el, p.concat(arraySeg(node, i)), depth + 1));
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (DANGEROUS.has(k)) continue;
      if (depth === 0 && maps.has(k) && isObj(v)) {
        for (const [mk, mv] of Object.entries(v)) if (!DANGEROUS.has(mk)) take([k, mk], mv);
        continue;
      }
      if (fields.has(k) && typeof v === 'string') { take(p.concat(k), v); continue; }
      walk(v, p.concat(k), depth + 1);
    }
  };
  if (fields.size || maps.size) walk(obj, [], 0);
  // One entry per path (a `paths` entry may also match `fields`).
  const seen = new Set();
  return out.filter((e) => { const k = JSON.stringify(e.path); if (seen.has(k)) return false; seen.add(k); return true; });
}

function resolveSeg(container, seg) {
  if (Array.isArray(container)) {
    if (seg.startsWith('#id:')) { const id = seg.slice(4); return container.findIndex((x) => x && x.id === id); }
    if (/^#\d+$/.test(seg)) { const i = Number(seg.slice(1)); return i < container.length ? i : -1; }
    return -1;
  }
  return seg;
}

/** Blank the collected secrets in a deep copy of `obj`. Returns { clean, secrets: { pathJson: value } }. */
function split(obj, spec) {
  const clean = clone(obj) || {};
  const secrets = {};
  for (const { path: p, value } of collect(clean, spec)) {
    let cur = clean;
    for (const seg of p.slice(0, -1)) { const k = resolveSeg(cur, seg); cur = (k === -1 || cur == null) ? undefined : cur[k]; }
    if (!isObj(cur)) continue;
    // Left as "" (not deleted) so the file keeps its shape and key order; the store fills it back.
    cur[p[p.length - 1]] = '';
    secrets[JSON.stringify(p)] = value;
  }
  return { clean, secrets };
}

/**
 * Put stored secrets back into `obj` (in place; returns it). A value the file already holds wins (an older
 * build may have written one after the move; the next write moves it again). Array elements must exist;
 * missing object keys are created, so a map such as providerKeys comes back whole.
 */
function merge(obj, secrets) {
  const target = isObj(obj) ? obj : {};
  for (const [pj, value] of Object.entries(secrets || {})) {
    let p;
    try { p = JSON.parse(pj); } catch (_) { continue; }
    if (!Array.isArray(p) || !p.length || p.some((s) => typeof s !== 'string' || DANGEROUS.has(s))) continue;
    let cur = target;
    let ok = true;
    for (const seg of p.slice(0, -1)) {
      const k = resolveSeg(cur, seg);
      if (k === -1) { ok = false; break; }
      if (Array.isArray(cur)) { cur = cur[k]; if (!cur || typeof cur !== 'object') { ok = false; break; } continue; }
      if (seg.startsWith('#')) { ok = false; break; }
      if (cur[k] == null) cur[k] = {};
      if (typeof cur[k] !== 'object') { ok = false; break; }
      cur = cur[k];
    }
    if (!ok || !cur || typeof cur !== 'object' || Array.isArray(cur)) continue;
    const leaf = p[p.length - 1];
    if (typeof cur[leaf] === 'string' && cur[leaf] && !looksMasked(cur[leaf])) continue;
    cur[leaf] = value;
  }
  return target;
}

// ---- the blob in the secret store, cached by the store file's change stamp ----
const cache = new Map(); // name -> { stamp, value }

/**
 * { value, ok }: ok is false when a record exists but cannot be read right now (for example the Windows
 * key is not unwrapped yet early in start-up). Such a result is never cached, and never overwritten.
 */
function loadBlob(name) {
  const ss = secretstore();
  const stamp = typeof ss.fileStamp === 'function' ? ss.fileStamp() : '';
  const hit = cache.get(name);
  if (hit && stamp && hit.stamp === stamp) return { value: hit.value, ok: true };
  let raw = null;
  try { raw = ss.get(name); } catch (_) { raw = null; }
  if (raw == null) {
    let exists = false;
    try { exists = typeof ss.has === 'function' ? Boolean(ss.has(name)) : false; } catch (_) { exists = true; }
    if (exists) return { value: {}, ok: false };
    cache.set(name, { stamp, value: {} });
    return { value: {}, ok: true };
  }
  let value;
  try { value = JSON.parse(raw); } catch (_) { return { value: {}, ok: false }; }
  if (!isObj(value)) return { value: {}, ok: false };
  cache.set(name, { stamp, value });
  return { value, ok: true };
}
function readBlob(name) { return loadBlob(name).value; }

function sameBlob(a, b) {
  const ka = Object.keys(a || {}).sort();
  const kb = Object.keys(b || {}).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

/** Store `secrets` as the blob `name` (checked by reading back). Returns true when the store holds exactly them. */
function writeBlob(name, secrets) {
  const ss = secretstore();
  const cur = loadBlob(name);
  // A record that exists but cannot be read now is left alone: overwriting it would drop the keys in it.
  if (!cur.ok) return false;
  if (sameBlob(cur.value, secrets)) return true;
  if (!Object.keys(secrets).length) {
    try { ss.del(name); } catch (_) { return false; }
    cache.set(name, { stamp: typeof ss.fileStamp === 'function' ? ss.fileStamp() : '', value: {} });
    return true;
  }
  const json = JSON.stringify(secrets);
  let ok = false;
  try {
    if (typeof ss.setVerified === 'function') ok = Boolean(ss.setVerified(name, json).ok);
    else { ss.set(name, json); ok = ss.get(name) === json; }
  } catch (_) { ok = false; }
  cache.delete(name);
  if (!ok) return false;
  const back = loadBlob(name);
  return back.ok && sameBlob(back.value, secrets);
}

function blobName(file) { return NAME_PREFIX + String(file); }

// ---- JSON file helpers ----
function readJsonRaw(file) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  return undefined;
}
// temp file -> write -> fsync -> close -> rename -> best-effort fsync of the folder, so a power loss
// leaves the old file or the new one, never a 0-byte file.
function writeFileDurable(file, text) {
  const tmp = file + '.tmp.' + process.pid + '.' + Math.random().toString(36).slice(2, 6);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeSync(fd, text, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    // Windows: an antivirus scan, the search indexer or another Akron process can hold the target for a moment;
    // a rename over it then fails with EPERM/EBUSY/EACCES. Try again briefly before giving up (round 23).
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); break; } catch (e) {
        if (i >= 5 || !(e && (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES'))) throw e;
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1)); } catch (_) {}
      }
    }
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
  if (process.platform !== 'win32') {
    try {
      const dfd = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(dfd); } catch (_) {} finally { try { fs.closeSync(dfd); } catch (_) {} }
    } catch (_) {}
  }
}
function writeJsonAtomic(file, data, { trailingNewline = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileDurable(file, JSON.stringify(data, null, 2) + (trailingNewline ? '\n' : ''));
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}

/** The file's object with its secrets put back. `name` is the blob name (see blobName). */
function hydrate(obj, name) {
  if (!isObj(obj)) return obj;
  const blob = readBlob(name);
  return Object.keys(blob).length ? merge(obj, blob) : obj;
}

/** Put stored values back where `obj` holds a masked value (in place; returns it). */
function restoreMasked(obj, secrets) {
  for (const [pj, value] of Object.entries(secrets || {})) {
    let p; try { p = JSON.parse(pj); } catch (_) { continue; }
    if (!Array.isArray(p) || !p.length || p.some((x) => typeof x !== 'string' || DANGEROUS.has(x))) continue;
    let cur = obj;
    for (const seg of p.slice(0, -1)) { const k = resolveSeg(cur, seg); cur = (k === -1 || cur == null || typeof cur !== 'object') ? undefined : cur[k]; if (cur === undefined) break; }
    if (!isObj(cur)) continue;
    const leaf = p[p.length - 1];
    if (looksMasked(cur[leaf])) cur[leaf] = value;
  }
  return obj;
}
function countMasked(node, depth = 0) {
  if (depth > 10 || node == null || typeof node !== 'object') return looksMasked(node) ? 1 : 0;
  let n = 0; for (const v of Object.values(node)) n += countMasked(v, depth + 1); return n;
}

/**
 * Write `full` (an object WITH its secrets) to `file`: the secrets go to the store first, then the file is
 * written without them. If the store cannot take them, the file is written as before (with them), so a
 * failing keychain never loses a key; the next write tries again. Returns { inStore, moved }.
 */
function persist(file, full, spec, { name = blobName(path.basename(file)), trailingNewline = false } = {}) {
  // A masked value ("••••abcd", what the window is shown) means "unchanged": put the stored value back
  // first, or the split below would drop that key from the store. An empty string still clears a key.
  const cur = loadBlob(name);
  if (!cur.ok && collect(full, spec).length + countMasked(full) > 0) {
    // The stored record exists but cannot be read right now: do not touch the store or blank the file.
    writeJsonAtomic(file, full, { trailingNewline });
    return { inStore: false, moved: 0 };
  }
  full = restoreMasked(clone(full) || {}, cur.value);
  const { clean, secrets } = split(full, spec);
  const stored = writeBlob(name, secrets);
  writeJsonAtomic(file, stored ? clean : full, { trailingNewline });
  return { inStore: stored, moved: stored ? Object.keys(secrets).length : 0 };
}

/**
 * One-time move for a file that still holds secrets: read, hydrate (file values win), store the secrets,
 * check them, then rewrite the file without them, and check the result reads back the same.
 * Returns { file, moved, ok, reason? }. A file with nothing to move is left untouched.
 */
function migrateJsonFile(file, spec, { name = blobName(path.basename(file)), trailingNewline = false } = {}) {
  const raw = readJsonRaw(file);
  if (!isObj(raw)) return { file, moved: 0, ok: true };
  const inFile = collect(raw, spec);
  if (!inFile.length) return { file, moved: 0, ok: true };
  const full = hydrate(clone(raw), name);
  const { clean, secrets } = split(full, spec);
  if (!writeBlob(name, secrets)) return { file, moved: 0, ok: false, reason: 'the secret store did not take the values; the file was left as it was' };
  // Check the round trip before the plain copy goes.
  const back = merge(clone(clean), readBlob(name));
  if (!inFile.every(({ path: p, value }) => pathValue(back, p) === value)) return { file, moved: 0, ok: false, reason: 'read-back check failed; the file was left as it was' };
  writeJsonAtomic(file, clean, { trailingNewline });
  return { file, moved: inFile.length, ok: true };
}

function pathValue(obj, p) {
  let cur = obj;
  for (const seg of p) {
    if (cur == null || typeof cur !== 'object') return undefined;
    const k = resolveSeg(cur, seg);
    if (k === -1) return undefined;
    cur = cur[k];
  }
  return cur;
}

// Which fields are secrets, per file.
const SPECS = Object.freeze({
  // Provider API keys: the active provider's key, the per-endpoint key map, any row's key or token.
  settings: Object.freeze({ fields: ['apiKey', 'accessToken', 'refreshToken'], maps: ['providerKeys'] }),
  orchestrator: Object.freeze({ fields: ['apiKey', 'accessToken', 'refreshToken'] }),
  push: Object.freeze({ paths: [['ntfy', 'token'], ['telegram', 'botToken'], ['webhook', 'secret']] }),
  phone: Object.freeze({ paths: [['secret']] }),
});

module.exports = {
  SPECS, MASK_PREFIX, mask, isMasked, isForgedMask, looksMasked, collect, split, merge, hydrate, persist, migrateJsonFile, blobName,
  readJsonRaw, writeJsonAtomic, writeFileDurable,
  // tests only
  _setStoreForTest(s) { storeOverride = s || null; cache.clear(); },
  _clearCache() { cache.clear(); },
};
