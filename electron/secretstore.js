'use strict';
/**
 * OS-backed secret store (Desktop parity for the `secret:*` channel family).
 *
 * Uses Electron's safeStorage (Keychain on macOS, DPAPI on Windows,
 * libsecret on Linux) to encrypt values at rest in
 * `~/.autobot/secrets.json` (mode 0600). When safeStorage is unavailable
 * (plain node, headless test) it degrades to an obfuscated-at-rest store and
 * reports `encrypted: false` so the UI can warn.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DIR = process.env.AUTOBOT_HOME
  ? path.resolve(process.env.AUTOBOT_HOME)
  : path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
const FILE = path.join(DIR, 'secrets.json');

function realSafeStorage() {
  try {
    const { safeStorage: ss } = require('electron');
    if (ss && ss.isEncryptionAvailable && ss.isEncryptionAvailable()) return ss;
  } catch (_) {}
  return null;
}

function safeStorage() {
  if (process.env.AKRON_DISABLE_SAFE_STORAGE === '1') return null;
  return realSafeStorage();
}

function hasLegacySafeStorage() {
  try {
    const db = read();
    return Object.values(db).some((rec) => rec && rec.enc === 'safeStorage');
  } catch (_) {
    return false;
  }
}

// Old records encrypted with the OS keychain (Electron safeStorage) are moved to
// the app's own AES key once. This used to re-encrypt them with safeStorage
// again, so they never left the keychain and EVERY launch read it — which on
// macOS asks for the login password whenever the keychain does not recognise
// the build. Now: no keychain access at all when nothing is left to migrate,
// and a record that cannot be unlocked is retried at most once a week (or
// lazily, when that secret is actually needed).
const LEGACY_TRY_FILE = path.join(DIR, '.legacy-keychain-migration');
const LEGACY_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

function migrateLegacySafeStorage(opts = {}) {
  const db = read();
  const legacy = Object.keys(db).filter((k) => db[k] && db[k].enc === 'safeStorage');
  if (!legacy.length) return { migrated: 0, remaining: 0 };
  let migrated = 0;
  let dirty = false;
  // Records written under the mock keychain decrypt without touching the OS keychain.
  for (const k of legacy) {
    const plain = decryptMockSafeStorage(db[k].v);
    if (plain !== null) { db[k] = encryptAes(plain); migrated++; dirty = true; }
  }
  let locked = legacy.filter((k) => db[k] && db[k].enc === 'safeStorage');
  let lastTry = 0;
  try { lastTry = Number(fs.readFileSync(LEGACY_TRY_FILE, 'utf8').trim()) || 0; } catch (_) {}
  if (locked.length && process.platform !== 'darwin' && (opts.force || Date.now() - lastTry > LEGACY_RETRY_MS)) {
    try { ensureDir(); fs.writeFileSync(LEGACY_TRY_FILE, String(Date.now()), { mode: 0o600 }); } catch (_) {}
    const ss = realSafeStorage();
    if (ss) {
      for (const k of locked) {
        try {
          const plain = ss.decryptString(Buffer.from(db[k].v, 'base64'));
          if (plain != null) { db[k] = encryptAes(plain); migrated++; dirty = true; }
        } catch (_) {}
      }
    }
    locked = legacy.filter((k) => db[k] && db[k].enc === 'safeStorage');
  }
  if (dirty) {
    try { write(db); } catch (_) {}
  }
  return { migrated, remaining: locked.length };
}

// macOS: the keychain password is read by Apple's `security` tool in a child
// process, so its prompt never blocks the app. Records are decrypted the way
// Chromium does (v10, PBKDF2 of that password) and moved to the AES key. Tried
// at most once a week unless forced; a refusal leaves the record locked.
async function migrateLegacyFromKeychain(opts = {}) {
  const db = read();
  const locked = Object.keys(db).filter((k) => db[k] && db[k].enc === 'safeStorage');
  if (!locked.length) return { migrated: 0, remaining: 0 };
  let lastTry = 0;
  try { lastTry = Number(fs.readFileSync(LEGACY_TRY_FILE, 'utf8').trim()) || 0; } catch (_) {}
  if (!opts.force && Date.now() - lastTry <= LEGACY_RETRY_MS) return { migrated: 0, remaining: locked.length, skipped: true };
  try { ensureDir(); fs.writeFileSync(LEGACY_TRY_FILE, String(Date.now()), { mode: 0o600 }); } catch (_) {}
  const readPassword = opts.readPassword || (() => new Promise((resolve, reject) => {
    require('child_process').execFile('/usr/bin/security', ['find-generic-password', '-w', '-s', opts.service, '-a', opts.account],
      { timeout: 10 * 60 * 1000 }, (err, out) => (err ? reject(err) : resolve(String(out).trim())));
  }));
  let password = '';
  try { password = await readPassword(); } catch (_) { return { migrated: 0, remaining: locked.length, refused: true }; }
  if (!password) return { migrated: 0, remaining: locked.length, refused: true };
  const now = read();
  let migrated = 0;
  for (const k of locked) {
    if (!now[k] || now[k].enc !== 'safeStorage') continue;
    const plain = decryptChromiumV10(now[k].v, password);
    if (plain !== null) { now[k] = encryptAes(plain); migrated++; }
  }
  if (migrated) { try { write(now); } catch (_) {} }
  return { migrated, remaining: Object.keys(now).filter((k) => now[k] && now[k].enc === 'safeStorage').length };
}

// Linux: Chromium's v10 records use the fixed password "peanuts" with ONE PBKDF2 iteration (macOS uses 1003),
// and v11 records use the desktop keyring's password, which "peanuts" never opens. keychain-policy.js starts the
// app with --password-store=basic on Linux, where safeStorage reports no encryption at all, so a v10 record left
// by an older build could not be read by any path and the secret was lost. It is now opened here, in plain Node.
// macOS: the mock keychain's password was "peanuts" and is "mock_password" in the Chromium of Electron 43 (measured, 26 Dec 2026).
const cleanText = (out) => (out !== null && !out.includes('\uFFFD') && !/[\u0000-\u0008\u000E-\u001F]/.test(out) ? out : null);
function decryptMockSafeStorage(b64, platform = process.platform) {
  if (platform === 'linux') {
    let head = '';
    try { head = Buffer.from(String(b64 || ''), 'base64').slice(0, 3).toString('latin1'); } catch (_) {}
    if (head !== 'v10') return null;
    // Chromium on Linux uses one iteration; the mock keychain (--use-mock-keychain, the format older builds and
    // test runs wrote) uses macOS's 1003. A wrong key passes the padding check about 1 time in 256, so a result
    // only counts when it is clean UTF-8 text.
    for (const it of [1, 1003]) {
      const out = cleanText(decryptChromiumV10(b64, 'peanuts', it));
      if (out !== null) return out;
    }
    return null;
  }
  return cleanText(decryptChromiumV10(b64, 'mock_password')) ?? cleanText(decryptChromiumV10(b64, 'peanuts'));
}

function decryptChromiumV10(b64, password, iterations = 1003) {
  try {
    const buf = Buffer.from(b64, 'base64');
    const payload = buf.length > 3 && (buf.slice(0, 3).toString('utf8') === 'v10' || buf.slice(0, 3).toString('utf8') === 'v11')
      ? buf.slice(3)
      : buf;
    const key = crypto.pbkdf2Sync(String(password), 'saltysalt', iterations, 16, 'sha1');
    const iv = Buffer.alloc(16, 0x20);
    const d = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const out = Buffer.concat([d.update(payload), d.final()]).toString('utf8');
    return out || null;
  } catch (_) {
    return null;
  }
}

function read() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; }
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {}
}

// Reads that retry a few times on a transient error (antivirus / backup holding the file, EBUSY, EACCES).
// Returns { ok:true, text } (text null when the file does not exist) or { ok:false, error }.
function readFileRetry(file) {
  let last = null;
  for (let i = 0; i < 4; i++) {
    try { return { ok: true, text: fs.readFileSync(file, 'utf8') }; } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, text: null };
      last = e;
      if (i < 3) sleepSync(25 * (i + 1));
    }
  }
  return { ok: false, error: last };
}

function keyError(msg, code) { const e = new Error(msg); e.code = code || 'SECRETS_KEY_UNAVAILABLE'; return e; }

// The store as a writer must see it: a missing file is empty, but a file that cannot be read (after retries)
// stops the write, so one transient error never replaces every saved secret with just the new one. A file that
// is not valid JSON is kept as secrets.json.bad-<time> first.
function readForWrite() {
  const r = readFileRetry(FILE);
  if (!r.ok) throw keyError('the secrets file cannot be read right now (' + ((r.error && r.error.code) || 'error') + '); nothing was changed', 'SECRETS_READ_FAILED');
  if (r.text === null || !r.text.trim()) return {};
  try { const db = JSON.parse(r.text); return db && typeof db === 'object' && !Array.isArray(db) ? db : {}; } catch (_) {
    try { fs.writeFileSync(FILE + '.bad-' + Date.now(), r.text, { mode: 0o600 }); } catch (_) {}
    return {};
  }
}

// The data folder is private to the user. Created 0700; an existing Akron folder that is group/world readable
// is tightened on POSIX (only Akron's own ~/.autobot, or a folder created here, never an arbitrary AUTOBOT_HOME).
function ensureDir() {
  const made = fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  try {
    if (made || path.basename(DIR) === '.autobot') {
      const st = fs.statSync(DIR);
      if (st.isDirectory() && (st.mode & 0o077)) fs.chmodSync(DIR, 0o700);
    }
  } catch (_) {}
}

function write(db) {
  ensureDir();
  const tmp = FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  try { fs.chmodSync(FILE, 0o600); } catch (_) {}
}

// ---------------------------------------------------------------------------
// Cross-process lock around every read-modify-write of secrets.json (hunt 53, item 7).
// The app, the CLI and the daemon all write this file; without a lock, a write landing between another
// process's read and its rename was lost, e.g. an MCP refresh token rotated by one process and dropped by the
// other's save a moment later: a silent sign-out. The lock is an exclusive-create file beside the data that
// holds the writer's pid. A lock whose pid is gone, or that is older than LOCK_STALE_MS, is taken over (moved
// aside by a single rename, so two waiters never both think they cleared it). Re-entrant within one process.
// ---------------------------------------------------------------------------
const LOCK_FILE = FILE + '.lock';
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 15000;
let lockDepth = 0;

function pidAlive(pid) {
  if (!pid || pid === process.pid) return pid === process.pid;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function clearStaleLock() {
  let stale = false;
  try {
    const st = fs.statSync(LOCK_FILE);
    let pid = 0;
    try { pid = Number(String(fs.readFileSync(LOCK_FILE, 'utf8')).trim()) || 0; } catch (_) {}
    stale = (pid && !pidAlive(pid)) || Date.now() - st.mtimeMs > LOCK_STALE_MS;
  } catch (e) { return !!(e && e.code === 'ENOENT'); }
  if (!stale) return false;
  const aside = LOCK_FILE + '.stale-' + process.pid + '-' + Date.now();
  try { fs.renameSync(LOCK_FILE, aside); } catch (_) { return false; } // another waiter won the take-over
  try { fs.unlinkSync(aside); } catch (_) {}
  return true;
}

function acquireLock(waitMs) {
  if (lockDepth > 0) { lockDepth++; return; }
  const deadline = Date.now() + (waitMs == null ? LOCK_WAIT_MS : waitMs);
  for (let i = 0; ; i++) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx', 0o600);
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      lockDepth = 1;
      return;
    } catch (e) {
      if (e && e.code === 'ENOENT') { ensureDir(); continue; }
      if (!e || e.code !== 'EEXIST') throw keyError('the secrets lock could not be taken (' + ((e && e.code) || 'error') + '); nothing was changed', 'SECRETS_LOCK_FAILED');
      if (clearStaleLock()) continue;
      if (Date.now() >= deadline) throw keyError('another Akron process is writing the secrets file; nothing was changed, try again', 'SECRETS_LOCKED');
      sleepSync(Math.min(100, 10 + i * 5));
    }
  }
}

function releaseLock() {
  if (lockDepth <= 0) return;
  lockDepth--;
  if (lockDepth > 0) return;
  // Only our own lock is removed (a take-over may have replaced it meanwhile).
  try {
    const pid = Number(String(fs.readFileSync(LOCK_FILE, 'utf8')).trim()) || 0;
    if (pid === process.pid) fs.unlinkSync(LOCK_FILE);
  } catch (_) {}
}

function withLock(fn, waitMs) {
  acquireLock(waitMs);
  try { return fn(); } finally { releaseLock(); }
}

const MASTER_KEY_FILE = path.join(DIR, 'master.key');
// Windows (audit claim 5): the AES key is kept wrapped with DPAPI, so only this
// Windows user on this machine can unwrap it; file modes mean nothing there.
// Electron's safeStorage is DPAPI on Windows and never prompts (unlike the
// macOS keychain, which is why macOS keeps the 0600 file).
const MASTER_KEY_DPAPI_FILE = path.join(DIR, 'master.key.dpapi');
let cachedMasterKey = null;
let dpapiOverride; // tests only

function dpapi() {
  if (dpapiOverride !== undefined) return dpapiOverride;
  if (process.platform !== 'win32' || process.env.AKRON_DISABLE_DPAPI === '1') return null;
  return realSafeStorage();
}

// State of master.key: { state:'ok', key } | { state:'missing' } (ENOENT only) | { state:'bad', reason }
// (empty / truncated / not hex) | { state:'error', error } (still unreadable after retries).
function inspectPlainKey() {
  const r = readFileRetry(MASTER_KEY_FILE);
  if (!r.ok) return { state: 'error', error: r.error };
  if (r.text === null) return { state: 'missing' };
  const hex = r.text.trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) return { state: 'bad', reason: hex ? 'not a 64-digit hex key' : 'empty' };
  return { state: 'ok', key: Buffer.from(hex, 'hex') };
}

// A key file that looks damaged may only be half written by another process that is creating it right now (an
// exclusive create on a drive without hard links writes after creating). Look again for a moment before calling it
// damaged, so two processes never end up with two keys (round 18).
function settledPlainKey() {
  let k = inspectPlainKey();
  for (let i = 0; i < 10 && k.state === 'bad'; i++) {
    let young = false;
    try { const st = fs.statSync(MASTER_KEY_FILE); young = st.size < 65 || Date.now() - st.mtimeMs < 2000; } catch (_) {}
    if (!young) break;
    sleepSync(50);
    k = inspectPlainKey();
  }
  return k;
}

function readPlainKey() {
  const k = inspectPlainKey();
  return k.state === 'ok' ? k.key : null;
}

// Does secrets.json hold records only the master key can open? (kv:2 records)
function hasMasterKeyRecords() {
  const r = readFileRetry(FILE);
  if (!r.ok) throw keyError('the secrets file cannot be read, so a new secrets key was not created (' + ((r.error && r.error.code) || 'error') + ')');
  if (r.text === null) return false;
  let db;
  try { db = JSON.parse(r.text); } catch (_) { return false; }
  return !!db && typeof db === 'object' && Object.values(db).some((rec) => rec && rec.enc === 'aes-256-gcm' && rec.kv === 2);
}

function orphanMasterKeyRecords() {
  const r = readFileRetry(FILE);
  if (!r.ok || r.text === null) throw keyError('the secrets file cannot be read; nothing was changed');
  const stamp = Date.now();
  fs.copyFileSync(FILE, FILE + '.orphaned-' + stamp); // throws: never drop records without a copy
  try { fs.chmodSync(FILE + '.orphaned-' + stamp, 0o600); } catch (_) {}
  const db = JSON.parse(r.text);
  for (const [k, rec] of Object.entries(db)) if (rec && rec.enc === 'aes-256-gcm' && rec.kv === 2) delete db[k];
  write(db);
  try { console.warn('[secretstore] the secrets key was missing or damaged; unreadable secrets were kept in secrets.json.orphaned-' + stamp + ' and a new key was made'); } catch (_) {}
}

function keepBadKeyCopy() {
  try { fs.copyFileSync(MASTER_KEY_FILE, MASTER_KEY_FILE + '.bad-' + Date.now()); } catch (_) {}
}

// Writes master.key and reads it back; throws when it cannot be kept.
function persistPlainKey(key) {
  ensureDir();
  const tmp = MASTER_KEY_FILE + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, key.toString('hex') + '\n', { mode: 0o600 });
    // Exclusive: if another Akron process (CLI, daemon) made a key meanwhile, keep THAT one (round 15),
    // so two processes never encrypt with different keys. A damaged file was already copied aside.
    // An existing file: another process's key is used; one that cannot be read right now is never touched; a
    // DAMAGED one is moved aside by a single rename (only one process can win it), then the exclusive create is
    // tried again, so two processes that both found it damaged still end up with ONE key (round 19).
    const onExists = () => {
      const other = settledPlainKey();
      if (other.state === 'ok') { try { fs.unlinkSync(tmp); } catch (_) {} const err = new Error('raced'); err.code = 'AKRON_KEY_RACED'; err.key = other.key; throw err; }
      if (other.state === 'missing') return; // moved aside by another process meanwhile: try again
      if (other.state !== 'bad') { const err = new Error('the existing key file cannot be read right now'); err.code = (other.error && other.error.code) || 'EBUSY'; throw err; }
      const aside = MASTER_KEY_FILE + '.bad-' + process.pid + '-' + Date.now();
      try { fs.renameSync(MASTER_KEY_FILE, aside); } catch (e) { if (e && e.code === 'ENOENT') return; throw e; }
      // If what we moved is a good key after all (made between our look and the rename), put it back.
      let moved = null;
      try { moved = fs.readFileSync(aside, 'utf8').trim(); } catch (_) {}
      if (moved && /^[0-9a-f]{64}$/i.test(moved)) {
        // Put it back only where nothing is (round 20): if another process already placed a key, that one stays
        // and the next try uses it; the good key we moved is kept beside it as a copy, never written over a key.
        try { fs.linkSync(aside, MASTER_KEY_FILE); fs.unlinkSync(aside); } catch (e) {
          if (!(e && e.code === 'EEXIST')) {
            let fd = null;
            try { fd = fs.openSync(MASTER_KEY_FILE, 'wx', 0o600); } catch (_) { fd = null; }
            if (fd !== null) { try { fs.writeSync(fd, moved + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } try { fs.unlinkSync(aside); } catch (_) {} }
          }
        }
      }
    };
    const place = () => {
      try { fs.linkSync(tmp, MASTER_KEY_FILE); try { fs.unlinkSync(tmp); } catch (_) {} return true; } catch (e) {
        if (e && e.code === 'EEXIST') { onExists(); return false; }
      }
      // No hard links on this drive (FAT/exFAT, some network or synced folders): an exclusive create keeps the
      // same promise, never replacing a key another process just made (round 17).
      let fd = null;
      try { fd = fs.openSync(MASTER_KEY_FILE, 'wx', 0o600); } catch (e) { if (e && e.code === 'EEXIST') { onExists(); return false; } throw e; }
      try { fs.writeSync(fd, key.toString('hex') + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      try { fs.unlinkSync(tmp); } catch (_) {}
      return true;
    };
    let placed = false;
    for (let i = 0; i < 4 && !placed; i++) placed = place();
    if (!placed) throw new Error('the key file kept changing');
    try { fs.chmodSync(MASTER_KEY_FILE, 0o600); } catch (_) {}
    const back = readPlainKey();
    if (!back || !back.equals(key)) throw new Error('read-back did not match');
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    if (e && e.code === 'AKRON_KEY_RACED') throw e;
    throw keyError('the secrets key could not be saved (' + ((e && (e.code || e.message)) || 'error') + '); nothing was stored');
  }
}

function writeDpapiKey(dp, key) {
  ensureDir();
  const wrapped = dp.encryptString(key.toString('hex')).toString('base64');
  const tmp = MASTER_KEY_DPAPI_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, wrapped + '\n', { mode: 0o600 });
  // Only keep it if it unwraps to the same key.
  const back = dp.decryptString(Buffer.from(fs.readFileSync(tmp, 'utf8').trim(), 'base64'));
  if (back !== key.toString('hex')) { try { fs.unlinkSync(tmp); } catch (_) {} throw new Error('DPAPI round trip failed'); }
  fs.renameSync(tmp, MASTER_KEY_DPAPI_FILE);
}

function getOrCreateMasterKey() {
  if (cachedMasterKey && Buffer.isBuffer(cachedMasterKey) && cachedMasterKey.length === 32) {
    return cachedMasterKey;
  }
  const dp = dpapi();
  const hasWrapped = fs.existsSync(MASTER_KEY_DPAPI_FILE);
  if (hasWrapped) {
    if (!dp) throw new Error('the secrets key is protected by Windows (DPAPI), which is not available here yet');
    const hex = dp.decryptString(Buffer.from(fs.readFileSync(MASTER_KEY_DPAPI_FILE, 'utf8').trim(), 'base64'));
    const raw = /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : null;
    if (!raw) throw new Error('the DPAPI-protected secrets key is damaged');
    cachedMasterKey = raw;
    return raw;
  }
  const st = settledPlainKey();
  if (st.state === 'ok') { cachedMasterKey = st.key; if (dp) protectMasterKey(); return st.key; }
  if (st.state === 'error') {
    throw keyError('the secrets key cannot be read right now (' + ((st.error && st.error.code) || 'error') + '); existing secrets were left untouched');
  }
  // A new key is made only when there is none AND no saved secret depends on it.
  const dependent = hasMasterKeyRecords();
  if (dependent && st.state === 'missing' && inspectPlainKey().state === 'ok') {
    // Another process made the key between our look and now (round 16): use it, never orphan its fresh records.
    return getOrCreateMasterKey();
  }
  if (dependent) {
    // Round 14: the key is GONE (missing, or a damaged file) — those records can no longer be opened unless the
    // user restores the key from a backup. Never lock every later save out: keep a full copy of secrets.json (and of
    // the damaged key) beside it, drop only the unopenable records, and start a new key. Restoring both files
    // brings the old secrets back. (A key that merely cannot be READ right now was handled above: untouched.)
    if (st.state === 'bad') keepBadKeyCopy();
    orphanMasterKeyRecords();
  }
  if (st.state === 'bad') keepBadKeyCopy();
  const key = crypto.randomBytes(32);
  if (dp) {
    try { writeDpapiKey(dp, key); cachedMasterKey = key; return key; } catch (_) {}
  }
  try { persistPlainKey(key); } // throws when it cannot be saved: the key is never kept only in memory
  catch (e) { if (e && e.code === 'AKRON_KEY_RACED') { cachedMasterKey = e.key; return e.key; } throw e; }
  cachedMasterKey = key;
  return key;
}

/**
 * Windows: move a plain master.key (from older builds, or written before
 * safeStorage was ready) under DPAPI and remove the plain copy. No-op elsewhere.
 */
function protectMasterKey() {
  const dp = dpapi();
  if (!dp) return { protected: false, reason: 'no DPAPI here' };
  if (fs.existsSync(MASTER_KEY_DPAPI_FILE)) {
    if (fs.existsSync(MASTER_KEY_FILE)) {
      // Both present: the wrapped one is the key in use; the plain copy goes only
      // if it is the same key (never lose a key that unlocks existing secrets).
      try {
        const hex = dp.decryptString(Buffer.from(fs.readFileSync(MASTER_KEY_DPAPI_FILE, 'utf8').trim(), 'base64'));
        const plain = readPlainKey();
        if (plain && plain.toString('hex') === hex) shred(MASTER_KEY_FILE);
      } catch (_) {}
    }
    return { protected: true };
  }
  const plain = readPlainKey();
  if (!plain) return { protected: false, reason: 'no key yet' };
  try {
    writeDpapiKey(dp, plain);
    shred(MASTER_KEY_FILE);
    cachedMasterKey = plain;
    return { protected: true, migrated: true };
  } catch (e) {
    return { protected: false, reason: e.message };
  }
}

function shred(file) {
  try {
    const n = fs.statSync(file).size;
    fs.writeFileSync(file, Buffer.alloc(n, 0));
    fs.unlinkSync(file);
  } catch (_) {}
}

function legacyDeterministicFallbackKey() {
  const seed = [os.hostname(), os.userInfo().username, 'helio-bot-secret-store'].join('|');
  return crypto.createHash('sha256').update(seed).digest();
}

// New secrets use the app's own AES-256-GCM key (~/.autobot/master.key, 0600).
// The OS keychain is opt-in (AKRON_USE_SAFE_STORAGE=1): reading it can prompt
// for the login password on every launch of a locally signed build.
function encrypt(value) {
  if (process.env.AKRON_USE_SAFE_STORAGE === '1') {
    const ss = safeStorage();
    if (ss) return { enc: 'safeStorage', v: ss.encryptString(String(value)).toString('base64') };
  }
  return encryptAes(value);
}

function encryptAes(value) {
  const iv = crypto.randomBytes(12);
  const key = getOrCreateMasterKey();
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(String(value), 'utf8'), c.final()]);
  return { enc: 'aes-256-gcm', kv: 2, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), v: body.toString('base64') };
}

function decrypt(rec) {
  if (!rec) return null;
  if (rec.enc === 'safeStorage') {
    // macOS: never ask the keychain here. A synchronous keychain read on the main
    // thread froze the whole app (black window) for as long as macOS's password
    // prompt stayed open: 110 s, then 10 min (5 Dec). Such a record is moved by
    // migrateLegacyFromKeychain in the background instead.
    if (process.platform === 'darwin') {
      const plain = decryptMockSafeStorage(rec.v);
      if (plain !== null) return plain;
      throw new Error('secret is still locked in the macOS keychain');
    }
    if (process.platform === 'linux') {
      const plain = decryptMockSafeStorage(rec.v, 'linux');
      if (plain !== null) return plain;
    }
    const ss = safeStorage();
    if (ss) {
      try { return ss.decryptString(Buffer.from(rec.v, 'base64')); } catch (_) {}
    }
    throw new Error('secret was encrypted with the OS keychain, which is unavailable in this context');
  }
  if (rec.enc === 'aes-256-gcm') {
    const keysToTry = rec.kv === 2 ? [getOrCreateMasterKey()] : [getOrCreateMasterKey(), legacyDeterministicFallbackKey()];
    for (const key of keysToTry) {
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(rec.iv, 'base64'));
        d.setAuthTag(Buffer.from(rec.tag, 'base64'));
        return Buffer.concat([d.update(Buffer.from(rec.v, 'base64')), d.final()]).toString('utf8');
      } catch (_) {}
    }
  }
  return null;
}

function set(name, value) {
  // The key comes first: making it may set unreadable records aside and rewrite secrets.json (round 15),
  // so the file is read only after that, never a stale copy that brings them back.
  const rec = encrypt(value);
  withLock(() => { const db = readForWrite(); db[name] = rec; write(db); });
  return true;
}
function get(name) {
  const db = read();
  const rec = db[name];
  if (!rec) return null;
  try {
    const plain = decrypt(rec);
    // Upgrade legacy deterministic fallback records or unencrypted contexts seamlessly.
    // ...and a legacy keychain record read on demand moves to the AES key, so
    // the keychain is never needed for it again.
    if (plain != null && (rec.enc === 'safeStorage' || (rec.enc === 'aes-256-gcm' && !rec.kv))) {
      try {
        const upgraded = encrypt(plain);
        // Re-read under the lock: the file may have moved on since `read()` above.
        withLock(() => {
          const cur = readForWrite();
          const now = cur[name];
          if (now && now.enc === rec.enc && now.v === rec.v) { cur[name] = upgraded; write(cur); }
        }, 500);
      } catch (_) {}
    }
    return plain;
  } catch (_) {
    return null;
  }
}
/**
 * Write a secret and read it back before reporting success. Used when a value is MOVED here from a
 * plain file (secret-fields.js): the old copy is removed only after this says ok. These values are
 * read at start-up, so only a backend that never prompts is used: on Windows the store's normal way
 * (DPAPI never prompts); elsewhere, or if that does not read back, the app's own AES key (the macOS
 * keychain is never read on the main thread, and a Linux keyring may ask to be unlocked). Never plain
 * text. Returns { ok, enc }.
 */
function setVerified(name, value) {
  const v = String(value);
  if (process.platform === 'win32') {
    try { set(name, v); if (get(name) === v) return { ok: true, enc: (read()[name] || {}).enc || '' }; } catch (_) {}
  }
  try {
    const rec = encryptAes(v); // key first (see set)
    withLock(() => { const db = readForWrite(); db[name] = rec; write(db); });
    if (get(name) === v) return { ok: true, enc: 'aes-256-gcm' };
  } catch (e) { return { ok: false, enc: '', error: String((e && e.message) || e) }; }
  return { ok: false, enc: '' };
}
/** A cheap change stamp of the store file (mtime, size, inode), for callers that cache a decrypted value. */
function fileStamp() {
  try { const st = fs.statSync(FILE); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch (_) { return 'none'; }
}
function del(name) { return withLock(() => { const db = readForWrite(); const had = name in db; delete db[name]; write(db); return had; }); }
function list() { const db = read(); return Object.keys(db).map((k) => ({ name: k, enc: db[k].enc })); }
function has(name) { return name in read(); }
// Reports the backend without touching the keychain (calling safeStorage here
// made the Settings page itself a keychain read).
function status() {
  const kc = process.env.AKRON_USE_SAFE_STORAGE === '1' && !!safeStorage();
  const dpapiKey = fs.existsSync(MASTER_KEY_DPAPI_FILE);
  // The real protection of the key: the OS keychain / DPAPI, or a plain 0600 file next to the data (weak: anyone
  // who can read the folder, a backup of it, or malware running as this user can open every secret).
  const keyProtection = kc ? 'keychain' : (dpapiKey ? 'windows-dpapi' : 'file-0600');
  const weak = keyProtection === 'file-0600';
  // `encrypted` is the header's promise: true only when the key is held by the OS (keychain / DPAPI). With the
  // key in a 0600 file beside the data the values are still AES-256-GCM at rest (`atRest`), but anyone who can
  // read the folder can open them, so the store is degraded and the UI should say so (hunt 53, item 9).
  return { encrypted: !weak, atRest: 'aes-256-gcm', backend: kc ? 'safeStorage' : (dpapiKey ? 'aes-256-gcm+dpapi' : 'aes-256-gcm-fallback'), keyProtection, weak, file: FILE };
}

// Names the window may set or delete itself. Everything the app uses internally (licence token, device keys,
// file-secrets blobs, MCP OAuth records, environment tokens, sync passphrase, provider slots, plugin keys) is
// reserved: a compromised window must not overwrite or wipe them.
const RESERVED_PREFIXES = ['akron:', 'file-secrets:', 'mcp-oauth:', 'env:', 'settings-sync:', 'paradev:', 'provider-api:', 'plugin:', 'deepseek-router:', 'autobot.orch_', 'remote_relay', 'license', 'master.key', 'vault:', 'gdrive:', 'git.accounts', 'autobot.autoswitch.'];
function checkUserSecretName(name) {
  const n = String(name == null ? '' : name);
  const t = n.trim().toLowerCase();
  if (!t) return { ok: false, error: 'secret name is empty' };
  if (n.length > 200 || /[\u0000-\u001f]/.test(n)) return { ok: false, error: 'secret name is not valid' };
  if (['__proto__', 'constructor', 'prototype'].includes(t)) return { ok: false, error: 'secret name is not valid' };
  if (RESERVED_PREFIXES.some((p) => t.startsWith(p))) return { ok: false, error: 'secret name "' + n.slice(0, 40) + '" is reserved for internal use and cannot be changed from the window' };
  return { ok: true };
}

module.exports = {
  set, get, del, list, has, status, setVerified, fileStamp, hasLegacySafeStorage, checkUserSecretName, migrateLegacySafeStorage, migrateLegacyFromKeychain, protectMasterKey,
  // tests only: a fake DPAPI ({ encryptString, decryptString }) and a key cache reset
  _setDpapiForTest(fake) { dpapiOverride = fake; cachedMasterKey = null; },
  // tests only: the cross-process lock primitives
  _lock: { acquireLock, releaseLock, withLock, LOCK_FILE, LOCK_STALE_MS },
};
