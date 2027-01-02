'use strict';
// Phone link (item 9): your phone talks to this desktop over ONE persistent,
// end-to-end encrypted connection through akroncode.dev's relay.
//
//   pairing   a room id and a 32-byte secret, created here; the phone gets them
//             from a QR code / link whose #fragment never reaches a server
//   relay     wss://akroncode.dev/v1/relay forwards frames between this desktop
//             ("host") and up to five phones; it cannot read them
//   phone ->  { id, op: hello | list | open | send | stop | permission | question | pending }
//   -> phone  { re: id, ok, result | error }  and live events
//             { ev: delta | tool | permission | done | error, convId, ... }
//   -> relay  { t: 'push', kind: 'finished' | 'question' } (plain, read by the relay): a phone whose
//             app is in the background or closed gets a push with that one fixed line, nothing
//             from the chat (roadmap Phase 8; website/app/lib/push.js). Sent even with no phone
//             connected: that is exactly when a push is needed.
//
// Reset pairing makes a new room and secret: every paired phone is cut off.
// The crypto below is the same as mobile/web/e2e.js (tested both ways).
const fs = require('fs');

/** A call's one-line argument on the phone: the command, else the file, pattern, query or URL,
 *  whatever the CLI names it (Antigravity: CommandLine, TargetFile, AbsolutePath…). The same keys as
 *  toolArgText in src/utils/agentTerminals.js (item 82 F41). */
// Item 82 F42: the same refusal wording as declinedResult in src/utils/agentTerminals.js.
const DECLINED_RE = /\buser (?:declined|denied|rejected)\b|declined in Akron|doesn't want to proceed|tool use was rejected|rejected by (?:the )?user|blocked by (?:the )?(?:user|settings|policy|your rules)|permission not granted for |skipped the question/i;
// Item 95: a question as the phone draws it (the gate's normalized questions, trimmed).
function phoneQuestions(list) {
  return (Array.isArray(list) ? list : []).slice(0, 4).map((q, i) => ({
    id: String((q && q.id) || 'q' + i).slice(0, 40),
    header: String((q && q.header) || '').slice(0, 40),
    question: String((q && q.question) || '').slice(0, 1000),
    multiSelect: Boolean(q && (q.multiSelect || q.isMultiSelect)),
    options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 12).map((o) => ({ label: String((o && (o.cleanLabel || o.label)) || o || '').slice(0, 200), description: String((o && o.description) || '').slice(0, 300) })),
  }));
}

/** The agent's list as the phone draws it ({ plan: [[state, text]] }), or nothing. The states of src/utils/planSteps.js. */
function phonePlan(args) {
  const a = args && typeof args === 'object' ? args : {};
  const list = [a.todos, a.plan].find((v) => Array.isArray(v) && v.every((x) => x && typeof x === 'object'));
  if (!list || a.merge === true) return {};
  const state = (x) => { const v = String(x.status || '').toLowerCase(); return /complet|done/.test(v) ? 'done' : /progress/.test(v) ? 'now' : /cancel|skip/.test(v) ? 'left' : 'open'; };
  return { plan: list.map((x) => [state(x), String(x.content || x.step || x.title || x.description || '').replace(/\s+/g, ' ').trim().slice(0, 160)]).filter((x) => x[1]).slice(0, 40) };
}
function phoneToolArg(args) {
  const a = args && typeof args === 'object' ? args : {};
  return String(a.command || a.cmd || a.script || a.CommandLine || a.commandLine || a.path || a.file_path || a.filePath || a.TargetFile
    || a.AbsolutePath || a.DirectoryPath || a.SearchPath || a.pattern || a.Pattern || a.query || a.Query || a.url || a.Url
    || a.description || a.question || (Array.isArray(a.questions) && a.questions.map((q) => q && q.question).filter(Boolean).join(' · ')) || '').replace(/\s+/g, ' ').trim().slice(0, 120); // item 95 F5: every question asked
}
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const subtle = crypto.webcrypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

function dataDir() { return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'); }
function stateFile() { return path.join(dataDir(), 'phone-link.json'); }
function replayFile() { return path.join(dataDir(), 'phone-link-replay.json'); }
// Highest counter seen per phone session, kept on disk so a recorded frame cannot be replayed after a restart.
// File: { v: 2, sessions: [[sid, counter, ts]], evictedBefore } (an older build wrote a bare array of [sid, counter]).
// Writes are coalesced (re-hunt 13): an accepted frame only marks the state dirty; the file is written at most about once a
// second, and at once on flush() (guard close, process exit). load() answers from the unsaved state first, so a guard made
// right after another one still sees its counters.
const REPLAY_SAVE_MS = 1000;
let replayPending = null; // { entries, meta } not yet on disk
let replayTimer = null;
let replayHooked = false;
let replayTmpSwept = false;
function readReplayFile() {
  try {
    const j = JSON.parse(fs.readFileSync(replayFile(), 'utf8'));
    if (Array.isArray(j)) return { entries: j, evictedBefore: 0 };
    if (j && Array.isArray(j.sessions)) return { entries: j.sessions, evictedBefore: Number.isFinite(j.evictedBefore) ? j.evictedBefore : 0 };
  } catch (_) { /* none yet */ }
  return { entries: [], evictedBefore: 0 };
}
function sweepReplayTmp() {
  if (replayTmpSwept) return; replayTmpSwept = true;
  try {
    const base = path.basename(replayFile()) + '.';
    for (const n of fs.readdirSync(dataDir())) {
      if (!n.startsWith(base) || !n.endsWith('.tmp') || n === base + process.pid + '.tmp') continue;
      const f = path.join(dataDir(), n);
      try { if (Date.now() - fs.statSync(f).mtimeMs > 60 * 1000) fs.unlinkSync(f); } catch (_) { /* gone or busy */ }
    }
  } catch (_) { /* no folder yet */ }
}
function writeReplay(p) {
  fs.mkdirSync(dataDir(), { recursive: true });
  sweepReplayTmp();
  const tmp = replayFile() + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, sessions: p.entries, evictedBefore: (p.meta && p.meta.evictedBefore) || 0 }), { mode: 0o600 });
    fs.renameSync(tmp, replayFile());
  } catch (e) { try { fs.unlinkSync(tmp); } catch (_) { /* nothing left */ } throw e; }
}
const replayStore = {
  load() { if (replayPending) return replayPending.entries; return readReplayFile().entries.filter((e) => Array.isArray(e) && typeof e[0] === 'string'); },
  loadMeta() { if (replayPending) return replayPending.meta || { evictedBefore: 0 }; return { evictedBefore: readReplayFile().evictedBefore }; },
  save(entries, meta) {
    replayPending = { entries, meta: meta || { evictedBefore: 0 } };
    if (!replayHooked) { replayHooked = true; process.on('exit', () => { try { replayStore.flush(); } catch (_) { /* quitting */ } }); }
    if (!replayTimer) {
      replayTimer = setTimeout(() => { replayTimer = null; try { replayStore.flush(); } catch (_) { /* disk full: the next frame retries */ } }, REPLAY_SAVE_MS);
      if (replayTimer.unref) replayTimer.unref(); // never keeps the process (or a test run) alive; the exit hook and flush() cover a pending write
    }
  },
  /** Writes the unsaved state now (guard close, app quit, tests). */
  flush() {
    if (replayTimer) { clearTimeout(replayTimer); replayTimer = null; }
    if (!replayPending) return;
    const p = replayPending;
    try { writeReplay(p); replayPending = null; } catch (e) { replayPending = replayPending || p; throw e; }
  },
};

// ---- crypto (mirror of mobile/web/e2e.js) ----
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

async function deriveRoom(secretB64url) {
  const secret = new Uint8Array(fromB64url(secretB64url));
  if (secret.length !== 32) throw new Error('bad pairing secret');
  const ikm = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('akron-relay-v1'), info: te.encode('e2e') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const hk = await subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const auth = Buffer.from(await subtle.sign('HMAC', hk, te.encode('akron-relay-auth'))).toString('hex');
  return { key, auth };
}

// Replay defence (same as mobile/web/e2e.js): each sealed frame carries this process's random
// session id and a strictly increasing counter; a receiver with a guard drops a frame whose counter is not
// higher than the last one it took from that sender session, and one whose IV it already saw (bounded).
const SESSION_ID = crypto.randomBytes(12).toString('base64url');
let counter = 0;
let sealChain = Promise.resolve();

function seal(key, obj) {
  const run = async () => {
    const n = ++counter;
    const iv = crypto.randomBytes(12);
    const ct = Buffer.from(await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify({ ...obj, ts: Date.now(), _sid: SESSION_ID, _n: n }))));
    return JSON.stringify({ v: 1, iv: iv.toString('base64'), c: ct.toString('base64') });
  };
  const p = sealChain.then(run, run);
  sealChain = p.catch(() => {});
  return p;
}

// The guard's memory is per process: a frame recorded before a restart would pass again within the window.
// So a guard made with minTs (this process's start, less a little clock skew) drops any frame stamped earlier.
// A restart-proof guard needs no clock agreement with the phone: pass `persist` ({ load() -> [[sid, n]], save([[sid, n]]) })
// and the highest counter taken per sender session survives the restart (minTs, a clock compare, stays available but is no longer used).
function createReplayGuard({ windowMs = 10 * 60 * 1000, maxIvs = 4096, maxSessions = 64, now = () => Date.now(), onReject = null, minTs = 0, persist = null } = {}) {
  const last = new Map(); // sender session id -> last counter
  const lastTs = new Map(); // sender session id -> ts of its last accepted frame
  let evictedBefore = 0; // newest ts of a session that fell out of `last`: a frame from an unknown session at or before it may be that session's replay
  if (persist && typeof persist.load === 'function') {
    try { for (const [k, v, ts] of persist.load().slice(-maxSessions)) if (typeof k === 'string' && Number.isSafeInteger(v)) { last.set(k, v); if (Number.isFinite(ts)) lastTs.set(k, ts); } } catch (_) {}
    try { if (typeof persist.loadMeta === 'function') { const m = persist.loadMeta(); if (m && Number.isFinite(m.evictedBefore)) evictedBefore = m.evictedBefore; } } catch (_) {}
  }
  const ivs = new Map(); // iv -> when seen
  const no = (why) => { try { if (onReject) onReject(why); } catch (_) {} return false; };
  return {
    check(msg, iv) {
      if (!msg || typeof msg._sid !== 'string' || msg._sid.length < 8 || msg._sid.length > 64 || !Number.isSafeInteger(msg._n) || msg._n < 1) return no('nocounter');
      if (minTs && !(typeof msg.ts === 'number' && msg.ts >= minTs)) return no('stale');
      const t = now();
      for (const [k, at] of ivs) { if (t - at > windowMs) ivs.delete(k); else break; }
      if (ivs.has(iv)) return no('iv');
      const prev = last.get(msg._sid);
      if (prev !== undefined && msg._n <= prev) return no('replay');
      // A session pushed out of the table forgot its counter; refuse its old frames by time instead (inside the freshness window only).
      if (prev === undefined && evictedBefore && t - evictedBefore < windowMs && !(typeof msg.ts === 'number' && msg.ts > evictedBefore)) return no('evicted');
      last.delete(msg._sid); last.set(msg._sid, msg._n);
      lastTs.delete(msg._sid); lastTs.set(msg._sid, typeof msg.ts === 'number' ? msg.ts : t);
      if (last.size > maxSessions) {
        const old = last.keys().next().value; last.delete(old);
        const ots = lastTs.get(old); lastTs.delete(old);
        evictedBefore = Math.max(evictedBefore, Math.min(Number.isFinite(ots) ? ots : t, t)); // never beyond now: a phone clock far ahead must not lock everyone out
      }
      ivs.set(iv, t);
      if (ivs.size > maxIvs) ivs.delete(ivs.keys().next().value);
      if (persist && typeof persist.save === 'function') { try { persist.save([...last].map(([k, v]) => [k, v, lastTs.get(k)]), { evictedBefore }); } catch (_) {} } // a counter changed
      return true;
    },
    /** Writes anything the persist object still holds in memory (it may coalesce saves). */
    flush() { try { if (persist && typeof persist.flush === 'function') persist.flush(); } catch (_) {} },
  };
}

async function open(key, text, { maxAgeMs = 10 * 60 * 1000, guard = null, onStale = null } = {}) {
  if (!onStale && guard && typeof guard.onStale === 'function') onStale = guard.onStale;
  try {
    const f = JSON.parse(String(text));
    if (!f || f.v !== 1 || !f.iv || !f.c) return null;
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(f.iv, 'base64') }, key, Buffer.from(f.c, 'base64'));
    const msg = JSON.parse(td.decode(pt));
    if (!msg || typeof msg !== 'object') return null;
    if (typeof msg.ts === 'number' && Math.abs(Date.now() - msg.ts) > maxAgeMs) { try { if (onStale) onStale(msg.ts - Date.now()); } catch (_) {} return null; }
    if (guard && !guard.check(msg, f.iv)) return null;
    return msg;
  } catch (_) {
    return null;
  }
}

// ---- pairing state ----
// The pairing secret lives in the secret store (secret-fields.js); phone-link.json keeps the room id and
// the on/off flag. A file from an older build that still holds the secret is read as it is and moved by
// migrateSecret (background, after start-up) or on the next write.
const PHONE_SECRETS = 'file-secrets:phone-link.json';
function secretFields() { return require('./secret-fields'); }
function readState() {
  try {
    let s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (s && typeof s === 'object' && !s.secret) { try { s = secretFields().hydrate(s, PHONE_SECRETS); } catch (_) {} }
    if (s && /^[0-9a-f]{32}$/.test(s.roomId) && s.secret) return s;
  } catch (_) {}
  return null;
}
function writeState(s) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const sf = secretFields();
  sf.persist(stateFile(), s, sf.SPECS.phone, { name: PHONE_SECRETS });
}
function migrateSecret() {
  const sf = secretFields();
  return sf.migrateJsonFile(stateFile(), sf.SPECS.phone, { name: PHONE_SECRETS });
}
function newPairing(enabled = false) {
  const s = { roomId: crypto.randomBytes(16).toString('hex'), secret: b64url(crypto.randomBytes(32)), enabled, createdAt: Date.now() };
  writeState(s);
  return s;
}
function ensureState() { return readState() || newPairing(false); }

function pairingUrl(site, s = ensureState()) {
  return `${String(site).replace(/\/+$/, '')}/remote/#r=${s.roomId}&k=${s.secret}`;
}
// Hunt 43: the auth goes in the Sec-WebSocket-Protocol header (relayProtocols), never in the URL a proxy or CDN may
// log. Without { header: true } the URL carries ?auth= as before (phone-invite.js, and a relay too old to read the
// header, which answers 400).
const RELAY_PROTOCOL = 'akron-relay.v1';
function relayUrl(site, roomId, auth, { header = false } = {}) {
  const u = new URL(String(site));
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:';
  u.pathname = '/v1/relay';
  u.search = header ? `?room=${roomId}&role=host` : `?room=${roomId}&role=host&auth=${auth}`;
  return u.toString();
}
function relayProtocols(auth) { return [RELAY_PROTOCOL, `auth.${auth}`]; }

// ---- live link ----
/** The text of the last user message of a turn's messages (string or [{ type: 'text' }] parts). */
function lastUserText(messages) {
  const lastUser = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m && m.role === 'user');
  const c = lastUser ? lastUser.content : '';
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.map((p) => (p && p.type === 'text' ? String(p.text || '') : '')).join('') : '';
}

/** True when a phone's permission card showed the whole request: the summary was not cut by the app or by the 500-character phone limit. */
const PHONE_SUMMARY_MAX = 500;
function phoneReviewComplete(summary) {
  const t = String(summary == null ? '' : summary);
  return t.length <= PHONE_SUMMARY_MAX && !/… \(\+\d+ more characters\)/.test(t);
}
/** A phone may deny anything; it may allow only what it saw in full. */
function phoneMayAllow(allow, complete) { return !allow || complete === true; }

// Hunt 43: the relay closes a socket whose frame is over 256 KB (1009). An 'open' reply (the last 40 messages,
// up to 6000 characters each, plus tool rows) could pass that once sealed; the host reconnected, the phone opened
// the same chat again, and the two hammered the server. No frame over PHONE_FRAME_MAX ever leaves now.
const PHONE_FRAME_MAX = 200 * 1024;
const TOO_BIG = 'This is too large to send to the phone. Open it on the computer.';
const CUT_NOTE = '\n\n… (cut here: too long for the phone; the whole message is on the computer)';
/** Upper bound of a sealed frame's length for obj: base64 of the JSON (+ ts, _sid, _n) and the GCM tag, in the frame's JSON. */
function sealedSize(obj) { return Math.ceil((Buffer.byteLength(JSON.stringify(obj)) + 16 + 96) / 3) * 4 + 48; }
/** Pieces of a string of at most n UTF-16 units, never splitting a surrogate pair. */
function cutAt(s, n) { let k = Math.min(n, s.length); if (k > 0 && k < s.length && /[\uDC00-\uDFFF]/.test(s[k])) k -= 1; return k; }
/**
 * The frames that carry obj to the phones, each under max once sealed: a big delta is split into several, an
 * 'open' reply loses its oldest messages first and then has long texts cut (result.truncated: true), an array
 * result keeps what fits from its start. Anything that still does not fit becomes an error reply, or (an event)
 * a stub with its type and ids and its texts cut (hunt 44).
 */
function fitForPhone(obj, max = PHONE_FRAME_MAX) {
  if (!obj || typeof obj !== 'object' || sealedSize(obj) <= max) return [obj];
  if (obj.ev === 'delta' && typeof obj.text === 'string') {
    const out = []; let rest = obj.text;
    let n = Math.max(1, Math.floor(max / 2));
    while (rest.length) {
      let k = cutAt(rest, n);
      while (k > 1 && sealedSize({ ...obj, text: rest.slice(0, k) }) > max) k = cutAt(rest, Math.floor(k / 2));
      out.push({ ...obj, text: rest.slice(0, k) });
      rest = rest.slice(k);
      n = k;
    }
    return out;
  }
  if (obj.re != null && obj.ok && obj.result && typeof obj.result === 'object') {
    if (Array.isArray(obj.result)) {
      const list = obj.result.slice();
      while (list.length && sealedSize({ ...obj, result: list }) > max) list.pop();
      return [{ ...obj, result: list }];
    }
    if (Array.isArray(obj.result.messages)) {
      const r = { ...obj.result, messages: obj.result.messages.slice(), truncated: true };
      const fits = () => sealedSize({ ...obj, result: r }) <= max;
      let dropped = 0;
      while (r.messages.length > 1 && !fits()) { r.messages.shift(); dropped += 1; }
      r.dropped = dropped;
      for (let lim = 4000; !fits() && lim >= 100; lim = Math.floor(lim / 2)) {
        r.messages = r.messages.map((m) => {
          if (!m || typeof m !== 'object') return m;
          const c = { ...m };
          if (typeof c.text === 'string' && c.text.length > lim) c.text = c.text.slice(0, cutAt(c.text, lim)) + CUT_NOTE;
          if (Array.isArray(c.tools) && c.tools.length > 20) c.tools = c.tools.slice(-20);
          if (Array.isArray(c.tools)) c.tools = c.tools.map((t) => (t && typeof t === 'object' && typeof t.arg === 'string' && t.arg.length > 200 ? { ...t, arg: t.arg.slice(0, 200) } : t));
          return c;
        });
      }
      if (fits()) return [{ ...obj, result: r }];
    }
    return [{ re: obj.re, ok: false, error: TOO_BIG }];
  }
  if (obj.re != null) return [{ re: obj.re, ok: false, error: TOO_BIG }];
  // Hunt 44: an event (a tool row, an error, a question...) that is too big still goes, as a stub with the same
  // type and ids and its long texts cut with a marker. Dropping it left a tool on the phone that never finished.
  const stub = stubForPhone(obj, max);
  return stub ? [stub] : [];
}
const STUB_KEEP = new Set(['ev', 'convId', 'id', 'permId', 'qId', 'name', 'tool', 'cancelled', 'declined', 'isError']);
const STUB_NOTE = '… (cut: too long for the phone)';

// Hunt 53 (2, 4): what a phone may send. PHONE_TEXT_MAX is the phone page's MESSAGE_MAX (mobile/web/remote.js): a longer
// message is refused with the reason, never cut. The owner's approval dialog showed 200 characters of a folder and 80 of
// a setting value with no mark, while the window got 400: a stolen phone could hide the real target past what the dialog
// showed. The dialog now shows exactly the value that is applied (PHONE_VALUE_MAX, what runRendererOp passes on); a value
// too long to show whole, or a folder that is relative or has ".." parts, is refused.
const PHONE_TEXT_MAX = 20000;
const PHONE_VALUE_MAX = 400;
const CWD_ERROR = `The working folder must be a full path without ".." parts, of at most ${PHONE_VALUE_MAX} characters.`;
/** The folder a phone named, normalized, or null when it is relative, has ".." parts or control characters, or is too long. */
function cleanPhoneCwd(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > PHONE_VALUE_MAX || /[\u0000-\u001f\u007f]/.test(s) || !path.isAbsolute(s)) return null;
  if (s.split(/[\\/]+/).some((seg) => seg === '..')) return null;
  const out = path.normalize(s);
  return out.length <= PHONE_VALUE_MAX ? out : null;
}
/** A setting value as the dialog shows it, whole (JSON, so spaces and line breaks are visible), or null when too long to show. */
function shownValue(v) {
  if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return String(v);
  const s = typeof v === 'string' ? v : '';
  return s.length > PHONE_VALUE_MAX ? null : JSON.stringify(s);
}
function cutDeep(v, lim, depth = 0) {
  if (typeof v === 'string') return v.length > lim ? v.slice(0, cutAt(v, lim)) + STUB_NOTE : v;
  if (depth > 4 || v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, Math.max(1, Math.min(v.length, Math.floor(lim / 20)))).map((x) => cutDeep(x, lim, depth + 1));
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = cutDeep(x, lim, depth + 1);
  return o;
}
function stubForPhone(obj, max) {
  try {
    for (let lim = 4000; lim >= 50; lim = Math.floor(lim / 2)) {
      const c = { ...cutDeep(obj, lim), truncated: true };
      if (sealedSize(c) <= max) return c;
    }
    // Still too big: only the type, the ids (each cut) and the flag.
    const bare = { truncated: true };
    for (const k of STUB_KEEP) if (obj[k] != null) bare[k] = typeof obj[k] === 'string' ? obj[k].slice(0, 200) : obj[k];
    return sealedSize(bare) <= max ? bare : null;
  } catch (_) {
    return null;
  }
}

const killSwitchOn = () => { try { return require('./remote-server').isKillSwitchActive(); } catch (_) { return false; } };

const RETRY_CAP_MS = 30000;
const STABLE_MS = 30000; // hunt 43: up this long before the retry delay goes back to 1 s
const REPLACED_RETRY_MS = 5 * 60 * 1000; // hunt 43: after 4000 (another host took the room), try again this much later

function createPhoneLink({ siteUrl = 'https://akroncode.dev', requestRenderer = null, permGate = null, questionGate = null, version = '', wsFactory = null, confirmLoosen = null, timers = { setTimeout, clearTimeout, setInterval, clearInterval } } = {}) {
  let ws = null;
  let key = null;
  let wantOn = false;
  let connected = false;
  let phones = 0;
  let retryMs = 1000;
  let retryTimer = null;
  let stableTimer = null; // hunt 43: the retry delay is reset only once a socket has stayed up STABLE_MS
  let legacyAuth = false; // the relay answered 400 to header auth (an older relay): use ?auth= until that socket ends
  let lastError = '';
  let wasOnBeforeKill = false; // the link was on when the kill switch cut it
  // Replay guard for the phones' frames (counter per sender session + seen IVs). A phone from before the
  // counter existed is told so instead of being dropped without a word.
  // The guard remembers each phone session's highest counter on disk (no comparison of the phone's clock with the host's start time).
  const guard = createReplayGuard({ persist: replayStore, onReject: (why) => { if (why === 'nocounter') lastError = 'A phone is using an older Akron Remote. Update the app or reload the page, then try again.'; } });
  guard.onStale = () => { lastError = 'A phone message was ignored: its clock is more than 10 minutes away from this computer. Set the phone to automatic time.'; };
  const deltaBuf = new Map(); // convId -> text waiting to be sent
  let flushTimer = null;
  // Item 82 F50 (hand test 4 Dec, 15:51): a run ends with 'done' and then 'complete' (main.js), and both went
  // to phones as the turn's end: the page asked for the chat twice, and the phone app, in the background,
  // showed "Akron finished" twice. A turn's end now goes once; its start (seen even while no phone is
  // connected, so one that joins mid-turn still hears the end) clears the mark.
  const phoneRuns = new Set(); // convIds of runs a phone started with 'send' and that have not ended: stopped by the kill switch
  const turnEnded = new Set(); // convIds whose current turn's end went to phones
  const pushedEnd = new Set(); // convIds whose current turn's end was pushed
  const phoneSawAll = new Map(); // permId -> the phone's card showed the whole request
  const pushedAsk = new Set(); // 'permission:<id>' / 'question:<id>' already pushed
  // Hunt 46: the questions still open (qId -> { convId, questions }), kept even while no phone is connected, so a phone
  // that joins later gets them with 'pending' (permissions come from permGate.listPending).
  const openAsks = new Map();
  // Hunt 46: a 'send' the phone retries after its own timeout carries the same rid: it is run once and the retry gets
  // the first one's answer (rid -> { at, p }). A failed one is forgotten, so a retry after a real error runs again.
  const sentRids = new Map();
  const RID_TTL_MS = 10 * 60 * 1000;
  const RID_RE = /^[A-Za-z0-9_.-]{8,100}$/;

  const makeWs = wsFactory || ((url, protocols) => new (require('ws'))(url, protocols || [], { perMessageDeflate: false }));

  // Item 82 F45: each frame's sealing is awaited on its own, so two events could leave in either
  // order (seen in the suite, 4 Dec 09:46). Frames are sealed and sent one after another.
  let sendChain = Promise.resolve();
  function sendToPhones(obj) {
    if (!ws || !connected || !key || phones < 1) return Promise.resolve(false);
    const p = sendChain.then(async () => {
      try {
        let sent = false;
        for (const piece of fitForPhone(obj)) {
          const frame = await seal(key, piece);
          if (!ws || !connected) return false;
          if (frame.length > PHONE_FRAME_MAX) continue; // hunt 43: never a frame the relay would close the socket for
          ws.send(frame); sent = true;
        }
        return sent;
      } catch (_) { return false; }
    });
    sendChain = p;
    return p;
  }

  // Bug 1 (hunt 41): the phone may only TIGHTEN what the computer allows. Anything that loosens permissions or
  // approvals, or moves the working folder, needs the owner's click in a native dialog drawn by the main process.
  const askOwner = async (lines) => {
    try {
      if (typeof confirmLoosen === 'function') return (await confirmLoosen(lines)) === true;
      return (await require('./ipc-confirm').confirm(null, { lines })) === true;
    } catch (_) { return false; }
  };
  // Hunt 42 fix: the exact ids from src/utils/phoneSettingsCatalog.js that loosen security (every security.* entry,
  // the agent extras that load other people's tools or open a server, and sharing data off the computer). It was an
  // unanchored word list, so harmless ids such as notif.permissions and notif.sound.permissions asked the owner too.
  // Hunt 46: also the second-model review, the Swarm limits (0 = no limit) and the desktop alert for approvals: switching
  // them off or raising them from the phone loosens what watches the agent. The two toggles ask only when turned off.
  const SECURITY_ID_RE = /^(?:security\..+|agents\.(?:extensions|developer|remote|review|swarm(?:Usd|Tokens|Minutes))|models\.tinyShare|notif\.permissions)$/;
  const ASK_WHEN_OFF = new Set(['agents.review', 'notif.permissions']);
  /** null when the request may go on; otherwise { error } to send back to the phone. */
  async function gatePhoneRequest(msg) {
    if (msg.op === 'send' && msg.newChat !== true && !msg.convId) return { error: 'Open a chat on the phone first: a message needs to say which chat it is for.' };
    // Hunt 53 (2): a message over the shared limit is refused with the reason, not cut to 20000 while the phone showed it all.
    if (msg.op === 'send' && typeof msg.text === 'string' && msg.text.length > PHONE_TEXT_MAX) return { error: `This message is too long (max ${PHONE_TEXT_MAX} characters). Shorten it, or send it in parts.` };
    let lines = null;
    if (msg.op === 'set') {
      const field = typeof msg.field === 'string' ? msg.field : '';
      const value = typeof msg.value === 'string' ? msg.value : '';
      if (field === 'permissions') {
        if (value === 'ask' || value === 'plan') return null; // tightening: no question
        if (value === 'auto' || value === 'acceptEdits') lines = [`Permission mode: a paired phone asks to change it to "${value}"`];
        else return { error: 'Full access can be turned on only at the computer.' };
      } else if (field === 'cwd') {
        const dir = cleanPhoneCwd(msg.value);
        if (!dir) return { error: CWD_ERROR };
        msg.value = dir; // hunt 53 (4): the owner sees exactly the folder that is applied
        lines = [`Working folder: a paired phone asks to change it to "${dir}"`];
      }
    } else if (msg.op === 'setting') {
      if (typeof msg.settingId === 'string' && msg.settingId.length > 80) return { error: 'unknown setting' }; // hunt 53 (4): never a cut id
      const id = typeof msg.settingId === 'string' ? msg.settingId : '';
      if (id === 'security.permissions') {
        const v = typeof msg.value === 'string' ? msg.value : '';
        if (v === 'ask' || v === 'plan') return null;
        if (v === 'auto' || v === 'acceptEdits') lines = [`Permission mode: a paired phone asks to change it to "${v}"`];
        else return { error: 'Full access can be turned on only at the computer.' };
      } else if (ASK_WHEN_OFF.has(id) && msg.value === true) return null; // turning a check back on: tightening
      else if (SECURITY_ID_RE.test(id)) {
        const shown = shownValue(msg.value);
        if (shown === null) return { error: `That value is too long to review at the computer (max ${PHONE_VALUE_MAX} characters).` };
        lines = [`Permissions setting "${id}": a paired phone asks to change it to ${shown}`];
      }
    } else if (msg.op === 'send' && msg.newChat === true && typeof msg.cwd === 'string' && msg.cwd.trim()) {
      const dir = cleanPhoneCwd(msg.cwd);
      if (!dir) return { error: CWD_ERROR };
      msg.cwd = dir;
      lines = [`Working folder: a paired phone asks to start a chat in "${dir}"`];
    }
    if (!lines) return null;
    if (await askOwner(lines)) return null;
    return { error: 'The computer did not allow this change. Change it at the computer.' };
  }

  async function handleRequest(msg) {
    if (killSwitchOn()) { halt(); return false; }
    const reply = (ok, result, error) => sendToPhones(ok ? { re: msg.id, ok: true, result } : { re: msg.id, ok: false, error: String(error || 'failed') });
    try {
      switch (msg.op) {
        case 'hello':
          return reply(true, { app: 'Akron Code', version, host: os.hostname().replace(/\.local$/, '') });
        case 'pending': { // hunt 46: the approvals and questions still waiting (for one chat, or all), for a phone that missed them
          const want = typeof msg.convId === 'string' && msg.convId ? msg.convId : null;
          let perms = [];
          try { perms = permGate && typeof permGate.listPending === 'function' ? permGate.listPending(want) || [] : []; } catch (_) { perms = []; }
          const permissions = perms.filter((p) => p && p.id && p.kind === 'permission').slice(0, 50).map((p) => {
            phoneSawAll.set(String(p.id), phoneReviewComplete(p.summary));
            if (phoneSawAll.size > 200) phoneSawAll.delete(phoneSawAll.keys().next().value);
            return { permId: String(p.id), convId: p.convId || null, tool: String(p.tool || ''), summary: String(p.summary || '').slice(0, PHONE_SUMMARY_MAX) };
          });
          const questions = [...openAsks].filter(([, q]) => !want || q.convId === want).slice(-50).map(([qId, q]) => ({ qId, convId: q.convId, questions: q.questions }));
          return reply(true, { permissions, questions });
        }
        case 'permission': {
          if (!permGate || typeof permGate.answer !== 'function') return reply(false, null, 'permissions unavailable');
          // Hunt 46: an id the gate no longer holds (answered, timed out, its run ended, an old card) is refused as gone.
          if (typeof permGate.listPending === 'function' && !permGate.listPending().some((p) => p && p.id === String(msg.permId || ''))) return reply(false, null, 'Permission request not found or already closed.');
          if (msg.allow && !approves()) return reply(false, null, 'Allowing from the phone is switched off on the computer. You can still say no here.');
          if (!phoneMayAllow(Boolean(msg.allow), phoneSawAll.get(String(msg.permId || '')))) return reply(false, null, 'This request is too long to review on the phone. Open Akron on the computer to allow it.');
          const r = permGate.answer(String(msg.permId || ''), { allow: Boolean(msg.allow), scope: 'once' });
          return reply(Boolean(r && r.ok), r, r && r.error);
        }
        case 'question': { // item 95: the phone answers a question the agent asked (option labels or typed text, or Skip)
          if (!questionGate || typeof questionGate.answer !== 'function') return reply(false, null, 'questions unavailable');
          const clean = (v) => (Array.isArray(v) ? v.slice(0, 20).map((x) => String(x).slice(0, 400)) : String(v == null ? '' : v).slice(0, 400));
          const given = msg.answers && typeof msg.answers === 'object' && !Array.isArray(msg.answers) ? msg.answers : {};
          const answers = Object.fromEntries(Object.entries(given).slice(0, 8).map(([k, v]) => [String(k).slice(0, 40), clean(v)]));
          const r = questionGate.answer(String(msg.qId || ''), msg.skipped === true ? { skipped: true } : { answers });
          return reply(Boolean(r && r.ok), r, r && r.error);
        }
        case 'list': case 'open': case 'send': case 'stop': case 'state': case 'set': case 'settings': case 'setting': {
          if (typeof requestRenderer !== 'function') return reply(false, null, 'Akron is not showing a window');
          const rid = msg.op === 'send' && typeof msg.rid === 'string' && RID_RE.test(msg.rid) ? msg.rid : '';
          if (!rid) return finishRendererOp(msg, await runRendererOp(msg), reply);
          const now = Date.now();
          for (const [k, v] of sentRids) { if (now - v.at > RID_TTL_MS) sentRids.delete(k); else break; }
          // Hunt 47: the key is the rid AND what is sent, so a reused rid with another message or chat (an older
          // phone page reused one for a deliberate repeat) runs instead of getting the earlier answer.
          const ridKey = JSON.stringify([rid, msg.convId || null, msg.newChat === true, msg.cwd || null, msg.model || null, String(msg.text || '')]);
          let seen = sentRids.get(ridKey);
          if (!seen) {
            seen = { at: now, p: runRendererOp(msg) };
            sentRids.set(ridKey, seen);
            if (sentRids.size > 500) sentRids.delete(sentRids.keys().next().value);
            seen.p.then((out) => { if (!out || !out.ok) sentRids.delete(ridKey); }, () => sentRids.delete(ridKey));
          }
          return finishRendererOp(msg, await seen.p, reply);
        }
        default:
          return reply(false, null, 'unknown request');
      }
    } catch (e) {
      return reply(false, null, e && e.message);
    }
  }

  /** The window's part of a request: { ok, result } or { ok: false, error }, or null when the link went off meanwhile. */
  async function runRendererOp(msg) {
    try {
      const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
      const refused = await gatePhoneRequest(msg);
      if (refused) return { ok: false, error: refused.error };
      if (!wantOn || killSwitchOn()) return null; // switched off while the owner was asked
      const result = await requestRenderer({
        op: msg.op,
        convId: msg.convId || null,
        text: str(msg.text, 20000),
        newChat: msg.op === 'send' && msg.newChat === true,
        model: msg.op === 'send' ? str(msg.model, 80) : '',
        cwd: msg.op === 'send' ? str(msg.cwd, 400) : '',
        // 'set' (item 9b): one composer setting at a time; the window checks the field and value.
        ...(msg.op === 'set' ? { field: str(msg.field, 20), value: typeof msg.value === 'boolean' ? msg.value : str(msg.value, 400) } : {}),
        // 'setting' (owner, 3 Dec: "app must have all kinds of settings remote control"): one
        // entry of the computer's Settings by its id; the window checks the id, type and range.
        ...(msg.op === 'setting' ? { id: str(msg.settingId, 80), value: typeof msg.value === 'boolean' || (typeof msg.value === 'number' && Number.isFinite(msg.value)) ? msg.value : str(msg.value, 400) } : {}),
      });
      if (msg.op === 'send' && !(result && result.error)) {
        const cid = String((result && result.convId) || msg.convId || '');
        if (cid) phoneRuns.add(cid);
      } else if (msg.op === 'stop' && msg.convId) phoneRuns.delete(String(msg.convId));
      if (result && result.error) return { ok: false, error: result.error };
      return { ok: true, result };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'failed' };
    }
  }
  function finishRendererOp(msg, out, reply) {
    if (!out) return false;
    return out.ok ? reply(true, out.result) : reply(false, null, out.error);
  }

  // Hunt 43: `delay` waits that long once (the slow retry after 4000); otherwise the delay doubles up to capMs.
  function scheduleRetry({ delay = null, capMs = RETRY_CAP_MS } = {}) {
    if (!wantOn || retryTimer) return;
    retryTimer = timers.setTimeout(() => { retryTimer = null; connect(); }, delay != null ? delay : retryMs);
    if (delay == null) retryMs = Math.min(capMs, retryMs * 2);
  }

  async function connect() {
    if (!wantOn || ws) return;
    if (killSwitchOn()) { lastError = 'Remote access is switched off (kill switch).'; return; }
    // Settings › Network & Privacy: the relay can be switched off (or Local-only); no retry until it is back on.
    const np = require('./net-policy');
    if (!np.allowed('phoneRelay')) { lastError = np.offMessage('phoneRelay'); return; }
    const s = ensureState();
    let room;
    try { room = await deriveRoom(s.secret); } catch (e) { lastError = e.message; return; }
    if (!wantOn || ws) return; // turned off, or another connect() got there first, while the key was derived
    key = room.key;
    let sock;
    const legacy = legacyAuth;
    let opened = false;
    try { sock = legacy ? makeWs(relayUrl(siteUrl, s.roomId, room.auth)) : makeWs(relayUrl(siteUrl, s.roomId, room.auth, { header: true }), relayProtocols(room.auth)); } catch (e) { lastError = e.message; scheduleRetry(); return; }
    ws = sock;
    require('./line-watch').watchLine(sock, { timers }); // a line that died without a word is ended, and made again
    // Bug 4: a frame queued before stop(), reset() or the kill switch is dropped when its turn comes. (Deliberately
    // shadows the outer handler: only this socket's frames pass, and only while the link is wanted.)
    const handle = (msg) => (ws === sock && wantOn ? handleRequest(msg) : false);
    sock.on('open', () => {
      if (ws !== sock) return;
      connected = true; opened = true; lastError = '';
      // Hunt 43: a socket the relay closes right after it opens (an oversize frame, the rate limit) must not reset the
      // back-off, or host and phone loop once a second. Only a socket that stays up STABLE_MS does.
      if (stableTimer) timers.clearTimeout(stableTimer);
      stableTimer = timers.setTimeout(() => { stableTimer = null; if (ws === sock && connected) retryMs = 1000; }, STABLE_MS);
      if (stableTimer && typeof stableTimer.unref === 'function') stableTimer.unref();
    });
    let openChain = Promise.resolve(); // F45: the phone's frames are opened in the order they came
    sock.on('message', (data) => {
      if (ws !== sock) return; // a socket that was replaced or switched off no longer talks to the phones
      const text = String(data);
      if (text.startsWith('{"t":"peer"')) { try { phones = Number(JSON.parse(text).phones) || 0; } catch (_) {} return; }
      // Bug 4: frames queued before stop(), reset() or the kill switch are dropped, not handled.
      openChain = openChain.then(() => open(key, text, { guard })).then((msg) => { if (msg && msg.id && msg.op) handle(msg); }, () => {});
    });
    sock.on('close', (code) => {
      if (ws !== sock) return; // an old socket's close must not clear the live one (after reset() or a quick off and on)
      connected = false; phones = 0; ws = null;
      if (stableTimer) { timers.clearTimeout(stableTimer); stableTimer = null; }
      if (legacy && opened) legacyAuth = false; // the relay may have been updated since: try the header again next time
      // Hunt 43: 4000 was final, so whoever learned the auth could cut this computer off for good. It now comes back
      // slowly (about five minutes, with jitter, so two copies on one pairing do not fight every second).
      if (code === 4000) { lastError = 'replaced by another Akron on the same pairing'; scheduleRetry({ delay: Math.round(REPLACED_RETRY_MS * (0.8 + Math.random() * 0.4)) }); return; }
      // Too big a frame (1009) or the rate limit (4008): back off for real, up to five minutes.
      if (code === 1009 || code === 4008) { retryMs = Math.max(retryMs, 10000); scheduleRetry({ capMs: 5 * 60 * 1000 }); return; }
      scheduleRetry();
    });
    sock.on('error', (e) => {
      if (ws !== sock) return;
      lastError = (e && e.message) || 'connection error';
      // An older relay reads the auth from the query only and answers 400 to a header-only handshake.
      // Hunt 44: one that ignores the protocol header completes the handshake without one, which ws refuses as
      // "Server sent no subprotocol": that is an older relay too.
      if (!legacy && !opened && /Unexpected server response: 400\b|Server sent no subprotocol/.test(lastError)) legacyAuth = true;
    });
  }

  // Bug 2: a tool call, question, permission or error must not overtake the words before it.
  function flushConv(convId) {
    const text = deltaBuf.get(convId);
    deltaBuf.delete(convId);
    if (text) sendToPhones({ ev: 'delta', convId, text });
    if (!deltaBuf.size && flushTimer) { timers.clearTimeout(flushTimer); flushTimer = null; }
  }
  function flushDeltas() {
    flushTimer = null;
    for (const [convId, text] of deltaBuf) if (text) sendToPhones({ ev: 'delta', convId, text });
    deltaBuf.clear();
  }

  function sendPush(kind) {
    if (!ws || !connected) return false;
    try { ws.send(JSON.stringify({ t: 'push', kind })); return true; } catch (_) { return false; }
  }
  /** A turn's end and each approval or question ask the relay once for a push (it skips phones open on screen). */
  function pushFor(convId, evt) {
    if (evt && /^(done|complete|cancelled|error)$/.test(String(evt.type))) phoneRuns.delete(convId);
    // Hunt 46: open questions are remembered here too (no phone needed) for a phone that asks with 'pending'.
    if (evt.type === 'question' && evt.id) {
      openAsks.set(String(evt.id), { convId, questions: phoneQuestions(evt.questions) });
      if (openAsks.size > 200) openAsks.delete(openAsks.keys().next().value);
    } else if (evt.type === 'questionCleared' && evt.id) openAsks.delete(String(evt.id));
    // Record that a phone's card showed the whole request even before a phone is there to take it (one that joins later answers it).
    if (evt.type === 'permission' && evt.id) { phoneSawAll.set(String(evt.id), phoneReviewComplete(evt.summary)); if (phoneSawAll.size > 200) phoneSawAll.delete(phoneSawAll.keys().next().value); }
    if (!ws || !connected) return;
    const worker = evt.subagent != null || evt.agentId != null;
    if ((evt.type === 'done' || evt.type === 'complete') && !worker) {
      if (pushedEnd.has(convId)) return;
      pushedEnd.add(convId);
      sendPush('finished');
    } else if ((evt.type === 'permission' || evt.type === 'question') && evt.id) {
      const k = `${evt.type}:${evt.id}`;
      if (pushedAsk.has(k)) return;
      pushedAsk.add(k);
      if (pushedAsk.size > 500) pushedAsk.delete(pushedAsk.values().next().value);
      sendPush('question');
    }
  }

  /** Tap on every run event (main.js send): a compact copy goes to paired phones. */
  function forward(convId, evt) {
    if (evt && evt.type === 'turnStart' && convId) { turnEnded.delete(convId); pushedEnd.delete(convId); }
    if (evt && convId) pushFor(convId, evt);
    if (!connected || phones < 1 || !evt || !convId) return;
    // A Swarm worker's own words, calls and end show in its card on the computer, not in the chat;
    // its 'done' used to end the phone's turn while the team still worked. Its questions still go.
    if ((evt.subagent != null || evt.agentId != null) && !/^(permission|question)(Cleared)?$/.test(String(evt.type))) return;
    if (evt.type !== 'delta') flushConv(convId);
    switch (evt.type) {
      case 'turnStart': { // hand test of item 82, 4 Dec 06:52: a message typed on the computer showed on the phone only when its answer ended
        const text = require('./user-words').userWordsOnly(evt.text != null ? String(evt.text) : lastUserText(evt.messages)); // without the note for the AI in front of them
        if (text.trim()) sendToPhones({ ev: 'user', convId, text: text.slice(0, 4000) });
        return;
      }
      case 'delta':
        deltaBuf.set(convId, (deltaBuf.get(convId) || '') + String(evt.text || ''));
        if (!flushTimer) flushTimer = timers.setTimeout(flushDeltas, 250); // ~4 frames a second, well under the relay's limit
        return;
      case 'tool': {
        if (/^subagenthandback$/i.test(String(evt.name || ''))) return; // item 93 F3: a helper's hand-back, not a call to show
        if (evt.name) sendToPhones({ ev: 'tool', convId, id: String(evt.id || '').slice(0, 80), name: String(evt.name), arg: phoneToolArg(evt.args), ...phonePlan(evt.args) });
        return;
      }
      case 'toolResult': // a declined or failed call reads so on the phone too (item 82 F41)
        if (evt.isError && evt.id) sendToPhones({ ev: 'toolFailed', convId, id: String(evt.id).slice(0, 80), ...(DECLINED_RE.test(String(evt.result || '').slice(0, 600)) ? { declined: true } : {}) });
        return;
      case 'permission':
        if (evt.id) { phoneSawAll.set(String(evt.id), phoneReviewComplete(evt.summary)); if (phoneSawAll.size > 200) phoneSawAll.delete(phoneSawAll.keys().next().value); }
        sendToPhones({ ev: 'permission', convId, permId: evt.id, tool: evt.tool || '', summary: String(evt.summary || '').slice(0, PHONE_SUMMARY_MAX) });
        return;
      case 'permissionCleared': // answered at the computer (or on another phone), timed out, or the run ended: phones drop the card
        if (evt.id) phoneSawAll.delete(String(evt.id));
        if (evt.id) sendToPhones({ ev: 'permissionCleared', convId, permId: evt.id });
        return;
      case 'question': // item 95: the same question card on the phone
        if (evt.id) sendToPhones({ ev: 'question', convId, qId: evt.id, questions: phoneQuestions(evt.questions) });
        return;
      case 'questionCleared':
        if (evt.id) sendToPhones({ ev: 'questionCleared', convId, qId: evt.id });
        return;
      case 'done': case 'complete': case 'cancelled':
        if (flushTimer) { timers.clearTimeout(flushTimer); flushDeltas(); }
        if (turnEnded.has(convId)) return;
        turnEnded.add(convId);
        sendToPhones({ ev: 'done', convId, cancelled: evt.type === 'cancelled' });
        return;
      case 'error':
        // An error is the end of a turn, and nothing comes after it: without a "done" the phone went on with "Akron is working…".
        if (flushTimer) { timers.clearTimeout(flushTimer); flushDeltas(); }
        turnEnded.add(convId);
        sendToPhones({ ev: 'error', convId, message: String(evt.message || 'error').slice(0, 400) });
        sendToPhones({ ev: 'done', convId, failed: true });
        return;
      default:
    }
  }

  // Kill switch: close the link without changing the saved on/off flag.
  // Stops every turn a phone started and forgets what belonged to the phones (kill switch, off, reset).
  function stopPhoneRuns() {
    if (phoneRuns.size && typeof requestRenderer === 'function') {
      for (const convId of [...phoneRuns]) { try { Promise.resolve(requestRenderer({ op: 'stop', convId, text: '', newChat: false, model: '', cwd: '' })).catch(() => {}); } catch (_) {} }
    }
    phoneRuns.clear();
    phoneSawAll.clear();
    sentRids.clear();
    deltaBuf.clear();
    if (flushTimer) { timers.clearTimeout(flushTimer); flushTimer = null; }
  }
  function halt() {
    stopPhoneRuns();
    if (wantOn) wasOnBeforeKill = true;
    wantOn = false;
    if (retryTimer) { timers.clearTimeout(retryTimer); retryTimer = null; }
    if (stableTimer) { timers.clearTimeout(stableTimer); stableTimer = null; }
    if (ws) { const w = ws; ws = null; try { w.close(1000, 'kill_switch'); } catch (_) {} }
    connected = false; phones = 0;
    lastError = 'Remote access is switched off (kill switch).';
    try { guard.flush(); } catch (_) {}
  }
  try {
    require('./remote-server').onKillSwitch((active) => {
      if (active === false) { // switched off again: resume what was on before, and drop the kill-switch message
        const resume = wasOnBeforeKill; wasOnBeforeKill = false;
        if (/kill switch/i.test(lastError)) lastError = '';
        if (resume) autostart();
        return;
      }
      halt();
    });
  } catch (_) {}

  function start() {
    if (killSwitchOn()) { lastError = 'Remote access is switched off (kill switch).'; return status(); }
    const s = ensureState();
    if (!s.enabled) writeState({ ...s, enabled: true });
    wantOn = true; retryMs = 1000;
    connect();
    return status();
  }
  function stop() {
    wantOn = false;
    stopPhoneRuns();
    const s = readState(); if (s && s.enabled) writeState({ ...s, enabled: false });
    if (retryTimer) { timers.clearTimeout(retryTimer); retryTimer = null; }
    if (stableTimer) { timers.clearTimeout(stableTimer); stableTimer = null; }
    if (ws) { try { ws.close(1000, 'off'); } catch (_) {} ws = null; }
    connected = false; phones = 0;
    try { guard.flush(); } catch (_) {}
    return status();
  }
  function reset() {
    const was = wantOn;
    stop();
    newPairing(was);
    if (was) start();
    return status();
  }
  function status() {
    const s = ensureState();
    return { enabled: Boolean(s.enabled), approve: s.approve !== false, connected, phones, pairingUrl: pairingUrl(siteUrl, s), error: lastError };
  }
  /** Whether a phone may allow what the agent asks for (yes unless switched off in the panel). It may always say no. */
  const approves = () => { const s = readState(); return !s || s.approve !== false; };
  function setApprove(on) { writeState({ ...ensureState(), approve: on === true }); }
  function autostart() { const s = readState(); if (s && s.enabled) start(); }

  return { start, stop, reset, status, setApprove, forward, autostart, halt, _handle: handleRequest };
}

module.exports = { PHONE_TEXT_MAX, PHONE_VALUE_MAX, cleanPhoneCwd, shownValue, createPhoneLink, createReplayGuard, flushReplay: () => replayStore.flush(), replayStore, deriveRoom, seal, open, pairingUrl, relayUrl, relayProtocols, RELAY_PROTOCOL, fitForPhone, sealedSize, PHONE_FRAME_MAX, readState, newPairing, migrateSecret, phoneQuestions, phoneReviewComplete, phoneMayAllow };
