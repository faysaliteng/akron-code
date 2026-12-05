'use strict';
// Phone link (item 9): your phone talks to this desktop over ONE persistent,
// end-to-end encrypted connection through akroncode.dev's relay.
//
//   pairing   a room id and a 32-byte secret, created here; the phone gets them
//             from a QR code / link whose #fragment never reaches a server
//   relay     wss://akroncode.dev/v1/relay forwards frames between this desktop
//             ("host") and up to five phones; it cannot read them
//   phone ->  { id, op: hello | list | open | send | stop | permission }
//   -> phone  { re: id, ok, result | error }  and live events
//             { ev: delta | tool | permission | done | error, convId, ... }
//
// Reset pairing makes a new room and secret: every paired phone is cut off.
// The crypto below is the same as website/public/remote/e2e.js (tested both ways).
const fs = require('fs');

/** A call's one-line argument on the phone: the command, else the file, pattern, query or URL,
 *  whatever the CLI names it (Antigravity: CommandLine, TargetFile, AbsolutePath…). The same keys as
 *  toolArgText in src/utils/agentTerminals.js (item 82 F41). */
// Item 82 F42: the same refusal wording as declinedResult in src/utils/agentTerminals.js.
const DECLINED_RE = /\buser (?:declined|denied|rejected)\b|declined in Akron|doesn't want to proceed|tool use was rejected|rejected by (?:the )?user|blocked by (?:the )?(?:user|settings|policy|your rules)|skipped the question/i;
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

// ---- crypto (mirror of website/public/remote/e2e.js) ----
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

async function seal(key, obj) {
  const iv = crypto.randomBytes(12);
  const ct = Buffer.from(await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify({ ...obj, ts: Date.now() }))));
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), c: ct.toString('base64') });
}

async function open(key, text, { maxAgeMs = 10 * 60 * 1000 } = {}) {
  try {
    const f = JSON.parse(String(text));
    if (!f || f.v !== 1 || !f.iv || !f.c) return null;
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(f.iv, 'base64') }, key, Buffer.from(f.c, 'base64'));
    const msg = JSON.parse(td.decode(pt));
    if (!msg || typeof msg !== 'object') return null;
    if (typeof msg.ts === 'number' && Math.abs(Date.now() - msg.ts) > maxAgeMs) return null;
    return msg;
  } catch (_) {
    return null;
  }
}

// ---- pairing state ----
function readState() {
  try { const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); if (s && /^[0-9a-f]{32}$/.test(s.roomId) && s.secret) return s; } catch (_) {}
  return null;
}
function writeState(s) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = stateFile() + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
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
function relayUrl(site, roomId, auth) {
  const u = new URL(String(site));
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:';
  u.pathname = '/v1/relay';
  u.search = `?room=${roomId}&role=host&auth=${auth}`;
  return u.toString();
}

// ---- live link ----
/** The text of the last user message of a turn's messages (string or [{ type: 'text' }] parts). */
function lastUserText(messages) {
  const lastUser = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m && m.role === 'user');
  const c = lastUser ? lastUser.content : '';
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.map((p) => (p && p.type === 'text' ? String(p.text || '') : '')).join('') : '';
}

function createPhoneLink({ siteUrl = 'https://akroncode.dev', requestRenderer = null, permGate = null, questionGate = null, version = '', wsFactory = null, timers = { setTimeout, clearTimeout, setInterval, clearInterval } } = {}) {
  let ws = null;
  let key = null;
  let wantOn = false;
  let connected = false;
  let phones = 0;
  let retryMs = 1000;
  let retryTimer = null;
  let lastError = '';
  const deltaBuf = new Map(); // convId -> text waiting to be sent
  let flushTimer = null;
  // Item 82 F50 (hand test 4 Dec, 15:51): a run ends with 'done' and then 'complete' (main.js), and both went
  // to phones as the turn's end: the page asked for the chat twice, and the phone app, in the background,
  // showed "Akron finished" twice. A turn's end now goes once; its start (seen even while no phone is
  // connected, so one that joins mid-turn still hears the end) clears the mark.
  const turnEnded = new Set(); // convIds whose current turn's end went to phones

  const makeWs = wsFactory || ((url) => new (require('ws'))(url, { perMessageDeflate: false }));

  // Item 82 F45: each frame's sealing is awaited on its own, so two events could leave in either
  // order (seen in the suite, 4 Dec 09:46). Frames are sealed and sent one after another.
  let sendChain = Promise.resolve();
  function sendToPhones(obj) {
    if (!ws || !connected || !key || phones < 1) return Promise.resolve(false);
    const p = sendChain.then(async () => {
      try { const frame = await seal(key, obj); if (!ws || !connected) return false; ws.send(frame); return true; } catch (_) { return false; }
    });
    sendChain = p;
    return p;
  }

  async function handle(msg) {
    const reply = (ok, result, error) => sendToPhones(ok ? { re: msg.id, ok: true, result } : { re: msg.id, ok: false, error: String(error || 'failed') });
    try {
      switch (msg.op) {
        case 'hello':
          return reply(true, { app: 'Akron Code', version, host: os.hostname().replace(/\.local$/, '') });
        case 'permission': {
          if (!permGate || typeof permGate.answer !== 'function') return reply(false, null, 'permissions unavailable');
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
          const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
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
          if (result && result.error) return reply(false, null, result.error);
          return reply(true, result);
        }
        default:
          return reply(false, null, 'unknown request');
      }
    } catch (e) {
      return reply(false, null, e && e.message);
    }
  }

  function scheduleRetry() {
    if (!wantOn || retryTimer) return;
    retryTimer = timers.setTimeout(() => { retryTimer = null; connect(); }, retryMs);
    retryMs = Math.min(30000, retryMs * 2);
  }

  async function connect() {
    if (!wantOn || ws) return;
    const s = ensureState();
    let room;
    try { room = await deriveRoom(s.secret); } catch (e) { lastError = e.message; return; }
    key = room.key;
    let sock;
    try { sock = makeWs(relayUrl(siteUrl, s.roomId, room.auth)); } catch (e) { lastError = e.message; scheduleRetry(); return; }
    ws = sock;
    sock.on('open', () => { connected = true; retryMs = 1000; lastError = ''; });
    let openChain = Promise.resolve(); // F45: the phone's frames are opened in the order they came
    sock.on('message', (data) => {
      const text = String(data);
      if (text.startsWith('{"t":"peer"')) { try { phones = Number(JSON.parse(text).phones) || 0; } catch (_) {} return; }
      openChain = openChain.then(() => open(key, text)).then((msg) => { if (msg && msg.id && msg.op) handle(msg); }, () => {});
    });
    sock.on('close', (code) => {
      connected = false; phones = 0; ws = null;
      if (code === 4000) { lastError = 'replaced by another Akron on the same pairing'; return; }
      scheduleRetry();
    });
    sock.on('error', (e) => { lastError = (e && e.message) || 'connection error'; });
  }

  function flushDeltas() {
    flushTimer = null;
    for (const [convId, text] of deltaBuf) if (text) sendToPhones({ ev: 'delta', convId, text });
    deltaBuf.clear();
  }

  /** Tap on every run event (main.js send): a compact copy goes to paired phones. */
  function forward(convId, evt) {
    if (evt && evt.type === 'turnStart' && convId) turnEnded.delete(convId);
    if (!connected || phones < 1 || !evt || !convId) return;
    // A Swarm worker's own words, calls and end show in its card on the computer, not in the chat;
    // its 'done' used to end the phone's turn while the team still worked. Its questions still go.
    if ((evt.subagent != null || evt.agentId != null) && !/^(permission|question)(Cleared)?$/.test(String(evt.type))) return;
    switch (evt.type) {
      case 'turnStart': { // hand test of item 82, 4 Dec 06:52: a message typed on the computer showed on the phone only when its answer ended
        const text = evt.text != null ? String(evt.text) : lastUserText(evt.messages);
        if (text.trim()) sendToPhones({ ev: 'user', convId, text: text.slice(0, 4000) });
        return;
      }
      case 'delta':
        deltaBuf.set(convId, (deltaBuf.get(convId) || '') + String(evt.text || ''));
        if (!flushTimer) flushTimer = timers.setTimeout(flushDeltas, 250); // ~4 frames a second, well under the relay's limit
        return;
      case 'tool': {
        if (/^subagenthandback$/i.test(String(evt.name || ''))) return; // item 93 F3: a helper's hand-back, not a call to show
        if (evt.name) sendToPhones({ ev: 'tool', convId, id: String(evt.id || '').slice(0, 80), name: String(evt.name), arg: phoneToolArg(evt.args) });
        return;
      }
      case 'toolResult': // a declined or failed call reads so on the phone too (item 82 F41)
        if (evt.isError && evt.id) sendToPhones({ ev: 'toolFailed', convId, id: String(evt.id).slice(0, 80), ...(DECLINED_RE.test(String(evt.result || '').slice(0, 600)) ? { declined: true } : {}) });
        return;
      case 'permission':
        sendToPhones({ ev: 'permission', convId, permId: evt.id, tool: evt.tool || '', summary: String(evt.summary || '').slice(0, 500) });
        return;
      case 'permissionCleared': // answered at the computer (or on another phone), timed out, or the run ended: phones drop the card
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
        sendToPhones({ ev: 'error', convId, message: String(evt.message || 'error').slice(0, 400) });
        return;
      default:
    }
  }

  function start() {
    const s = ensureState();
    if (!s.enabled) writeState({ ...s, enabled: true });
    wantOn = true; retryMs = 1000;
    connect();
    return status();
  }
  function stop() {
    wantOn = false;
    const s = readState(); if (s && s.enabled) writeState({ ...s, enabled: false });
    if (retryTimer) { timers.clearTimeout(retryTimer); retryTimer = null; }
    if (ws) { try { ws.close(1000, 'off'); } catch (_) {} ws = null; }
    connected = false; phones = 0;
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
    return { enabled: Boolean(s.enabled), connected, phones, pairingUrl: pairingUrl(siteUrl, s), error: lastError };
  }
  function autostart() { const s = readState(); if (s && s.enabled) start(); }

  return { start, stop, reset, status, forward, autostart, _handle: handle };
}

module.exports = { createPhoneLink, deriveRoom, seal, open, pairingUrl, relayUrl, readState, newPairing, phoneQuestions };
