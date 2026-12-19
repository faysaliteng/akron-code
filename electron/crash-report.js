'use strict';
// Opt-in crash reports (roadmap Phase 0.2). Off by default: Settings › Give Feedback › "Send crash reports
// to Akron" (debug-config.json `autoSend`), and Settings › Network & Privacy › crashReports / Local-only.
//
// What a report holds, and nothing else:
//   kind 'crash', source (main | renderer | child), the error type (TypeError, ENOENT, or
//   render-process-gone:crashed …), the stack frames cut to Akron's own files (every other path becomes
//   [path], so no folder or project name leaves the computer), the exit code of a process that died,
//   the app version and the OS (platform, architecture, release).
// Never the error message (it can quote a prompt, a file or JSON), prompts, code, file contents,
// paths under the home folder, keys or emails.
//
// A crash is written to logs/outbox/ first (synchronously: the process may be about to end) and sent
// a moment later, or at the next start. The same crash is sent once a day at most, and at most
// 6 an hour / 20 a day in all; the rest stay counted in the local debug log only.
//
// Unhandled promise rejections in the main process (1.8.0) go the same way, typed
// "unhandledRejection:<ErrorType>". Known benign ones (aborts and cancellations, sockets closed or reset
// under us, a window destroyed mid-call, a network that is simply down) are not reported at all. The rest
// are grouped by a signature of the error type, the message with numbers, paths, quotes and ids taken out
// (hashed here, never sent), and the first frames; each signature is queued once per run and not again
// within a day, and at most 3 rejections an hour are queued in all (across restarts: the times are kept in
// crash-state.json), inside the crash limits above.
//
// Window (renderer) errors (1.8.1): unhandled errors, unhandled promise rejections and errors caught by a
// React error boundary in the window reach main through one narrow call (electron/renderer-errors.js
// validates their size and shape) and come here with source 'renderer': the same opt-in, the same
// scrubbing (type and Akron's own frames only, never the message), benign ones dropped, each signature
// once per run and not again within a day, and at most 3 window errors an hour (also kept across restarts) on top of the limits above.
// Window frames carry the page's URL: one inside app.asar keeps its path there (dist/assets/x.js), one from
// the local development server keeps its path on that server (src/App.jsx); any other URL becomes [path].
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dl = require('./debug-logger');

const LIMITS = { perHour: 6, perDay: 20, dedupeMs: 24 * 60 * 60 * 1000, outboxMax: 20, frames: 25, rejectionsPerHour: 3, rendererPerHour: 3 };
const HOUR = 60 * 60 * 1000;

let _seen = new Set(); // signatures captured by this process (one crash in a loop is queued once)
let _rejectionTimes = []; // when this process queued a rejection report (the hourly cap; also kept in crash-state.json)
let _rendererTimes = []; // when this process queued a window error report (the hourly cap; also kept in crash-state.json)
let _procInstalled = null; // the process object the rejection handler is on (installed once)
let _flushTimer = null;
let _flushing = null;
let _post = (payload) => dl.postToCollector(payload);

function stateFile() { return path.join(dl.logsDir(), 'crash-state.json'); }
function outbox() { return dl.outboxDir(); }

/** Sending is on: the user turned crash reports on, and Network & Privacy allows them. */
function enabled() {
  try {
    if (!dl.getConfig().autoSend) return false;
    return require('./net-policy').allowed('crashReports');
  } catch (_) { return false; }
}

/** TypeError, or TypeError[ERR_INVALID_ARG_TYPE] / Error[ENOENT] when the error carries a code. */
function errorType(err) {
  if (!err || typeof err !== 'object') return 'NonError'; // a thrown string or number: its text is never sent
  let name = '';
  try { name = String(err.name || (err.constructor && err.constructor.name) || ''); } catch (_) { name = ''; }
  if (!/^[A-Za-z_$][\w$.]{0,59}$/.test(name)) name = err instanceof Error ? 'Error' : 'NonError';
  const code = err && typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(err.code) ? err.code : '';
  return code ? `${name}[${code}]` : name;
}

// Akron's own folder (…/app.asar in a build, the source folder in development).
const APP_ROOT = path.resolve(__dirname, '..').replace(/\\/g, '/');

/** The part of a file path inside Akron's own folder (electron/x.js, node_modules/ws/…/x.js), else [path]. */
function cleanLocation(loc, root = APP_ROOT) {
  const s = String(loc || '').replace(/\\/g, '/').replace(/^file:\/\/+/, '/');
  if (/^node:[\w/.-]+(:\d+){0,2}$/.test(s)) return s;
  if (s === 'native' || s === '<anonymous>') return s;
  // The window in development loads from the local Vite server: keep the path on that server, no query.
  const dev = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/([^?#\s]*?)(?:[?#][^:\s]*)?(:\d+(?::\d+)?)?$/i.exec(s);
  if (dev) {
    const p = dev[1].replace(/^@fs\/.*$/, '').replace(/^\/+/, '');
    if (p && !p.split('/').includes('..') && /^[\w@.\-/]+$/.test(p)) {
      const nm = /^node_modules\/(?:\.vite\/deps\/)?(.+)$/.exec(p);
      return `${nm ? `node_modules/…/${nm[1].split('/').pop()}` : p}${dev[2] || ''}`;
    }
    return `[path]${dev[2] || ''}`;
  }
  let rel = '';
  const r = String(root || '').replace(/\/+$/, '');
  if (r && s.toLowerCase().startsWith(r.toLowerCase() + '/')) rel = s.slice(r.length + 1);
  else { const m = /\/app\.asar(?:\.unpacked)?\/(.+)$/.exec(s); if (m) rel = m[1]; }
  if (rel && !rel.startsWith('..')) {
    const nm = /^node_modules\/((?:@[\w.-]+\/)?[\w.-]+)\/(?:.*\/)?([^/]+)$/.exec(rel); // a package file: its name and file only
    return nm ? `node_modules/${nm[1]}/…/${nm[2]}` : rel;
  }
  const lc = /(:\d+(?::\d+)?)$/.exec(s);
  return `[path]${lc ? lc[1] : ''}`;
}

/** "at fn (/abs/path/electron/x.js:1:2)" → "at fn (electron/x.js:1:2)"; anything else is dropped. */
function cleanFrame(line) {
  const t = String(line || '').trim();
  if (!t.startsWith('at ')) return '';
  let m = /^at (?:(async|new) )?([\w$.<>[\] ]{1,120}?) \((.+)\)$/.exec(t);
  if (m) {
    const fn = m[2].replace(/[^\w$.<>[\] ]/g, '').slice(0, 120);
    return `at ${m[1] ? m[1] + ' ' : ''}${fn} (${cleanLocation(m[3])})`;
  }
  m = /^at (?:(async) )?(.+)$/.exec(t);
  return m ? `at ${m[1] ? m[1] + ' ' : ''}${cleanLocation(m[2])}` : '';
}

/** Only the "at …" frames: the first stack line repeats the message, which is never sent. */
function cleanStack(stack) {
  return String(stack || '').split('\n').slice(1).map(cleanFrame).filter(Boolean).slice(0, LIMITS.frames);
}

/** Groups one crash across versions: its type and first frames without line numbers. */
function signatureOf(type, frames) {
  const top = (frames || []).slice(0, 5).map((f) => f.replace(/:\d+(:\d+)?(\)?)$/, '$2'));
  return crypto.createHash('sha256').update(`${type}\n${top.join('\n')}`).digest('hex').slice(0, 16);
}

function build({ source, type, frames = [], exitCode }) {
  const payload = {
    kind: 'crash',
    source,
    type: String(type).slice(0, 120),
    stack: frames.join('\n').slice(0, 8000),
    appVersion: String(dl.getAppVersion() || '0.0.0').slice(0, 48),
    os: dl.osInfo(),
    signature: signatureOf(type, frames),
  };
  if (Number.isInteger(exitCode)) payload.exitCode = exitCode;
  return payload;
}

function fromError(err, source = 'main') {
  return build({ source, type: errorType(err), frames: cleanStack(err && err.stack) });
}

/** render-process-gone / child-process-gone: the reason and exit code; there is no stack. */
function fromGone(kind, details = {}) {
  const word = (v) => String(v || 'unknown').replace(/[^\w-]/g, '').slice(0, 30) || 'unknown';
  const type = kind === 'renderer'
    ? `render-process-gone:${word(details.reason)}`
    : `child-process-gone:${word(details.type)}:${word(details.reason)}`;
  return build({ source: kind === 'renderer' ? 'renderer' : 'child', type, exitCode: Number.isInteger(details.exitCode) ? details.exitCode : undefined });
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return { sent: s.sent || {}, times: Array.isArray(s.times) ? s.times : [], rejections: Array.isArray(s.rejections) ? s.rejections.filter(Number.isFinite) : [], renderer: Array.isArray(s.renderer) ? s.renderer.filter(Number.isFinite) : [] };
  } catch (_) { return { sent: {}, times: [], rejections: [], renderer: [] }; }
}
function writeState(s) {
  try { fs.writeFileSync(stateFile(), JSON.stringify(s), { encoding: 'utf8', mode: 0o600 }); } catch (_) {}
}

function outboxFiles() {
  try { return fs.readdirSync(outbox()).filter((n) => /^crash-[0-9a-f]{16}-\d+\.json$/.test(n)).sort(); } catch (_) { return []; }
}

/**
 * Records a crash: always a line in the local debug log; when crash reports are on, also a copy in the
 * outbox (synchronously) and a send shortly after. → { queued }
 */
function capture(payload, { flushDelayMs = 1500 } = {}) {
  try {
    dl.record('error', 'crash', payload.type, { source: payload.source, signature: payload.signature, exitCode: payload.exitCode });
    if (!enabled() || _seen.has(payload.signature)) return { queued: false };
    _seen.add(payload.signature);
    fs.mkdirSync(outbox(), { recursive: true, mode: 0o700 });
    const files = outboxFiles();
    if (files.length >= LIMITS.outboxMax) return { queued: false };
    fs.writeFileSync(path.join(outbox(), `crash-${payload.signature}-${Date.now()}.json`), JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    scheduleFlush(flushDelayMs);
    return { queued: true };
  } catch (_) { return { queued: false }; }
}

function captureError(err, source = 'main', { now = Date.now, flushDelayMs } = {}) {
  if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED' || err.code === 'EBADF')) return { queued: false };
  if (source !== 'renderer') return capture(fromError(err, source));
  return captureRenderer(err, { now, flushDelayMs });
}

/**
 * A window error (electron/renderer-errors.js built `err` from the window's report): benign ones are
 * dropped, then the rejection rules apply with their own cap: once per signature per run, not again
 * within a day, at most LIMITS.rendererPerHour an hour. → { queued, reason? }
 */
function captureRenderer(err, { now = Date.now, flushDelayMs } = {}) {
  try {
    if (isBenignRejection(err)) return { queued: false, reason: 'benign' };
    const payload = fromError(err, 'renderer');
    if (_seen.has(payload.signature)) return { queued: false, reason: 'duplicate' };
    if (enabled() && sentRecently(payload.signature, now())) { _seen.add(payload.signature); return { queued: false, reason: 'duplicate' }; }
    _rendererTimes = _rendererTimes.filter((t) => now() - t < HOUR);
    // The cap counts the last hour across restarts (crash-state.json `renderer`), as for rejections (hunt 58:
    // window errors only counted this process, so every restart started a fresh allowance).
    const persisted = enabled() ? (readState().renderer || []).filter((t) => now() - t < HOUR) : [];
    if (Math.max(_rendererTimes.length, persisted.length) >= LIMITS.rendererPerHour) {
      _seen.add(payload.signature);
      try { dl.record('warn', 'crash', 'renderer-rate-limited', { signature: payload.signature }); } catch (_) {}
      return { queued: false, reason: 'rate-limited' };
    }
    const res = capture(payload, flushDelayMs == null ? undefined : { flushDelayMs });
    _seen.add(payload.signature);
    if (res.queued) {
      const t = now();
      _rendererTimes.push(t);
      const st = readState();
      st.renderer = [...(st.renderer || []).filter((x) => t - x < HOUR), t];
      writeState(st);
    }
    return res;
  } catch (_) { return { queued: false }; }
}

// ---- unhandled promise rejections ----

// Error codes that mean "the other side went away" or "we stopped it on purpose", not a bug in Akron.
const BENIGN_CODES = new Set([
  'ABORT_ERR', 'ERR_CANCELED', 'ECANCELED', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END', 'EPIPE', 'EBADF', 'ECONNRESET', 'ECONNABORTED', 'ECONNREFUSED',
  'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'UND_ERR_ABORTED',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_HTTP2_STREAM_CANCEL',
]);
const BENIGN_NAMES = new Set(['AbortError', 'CanceledError', 'CancelledError', 'TimeoutError']);
const BENIGN_MESSAGES = [
  /\b(?:the |this )?(?:operation|request|user) (?:was )?abort(?:ed)?\b/i,
  /\baborted\b/i,
  /\bcancel(?:l)?ed\b/i,
  /Object has been destroyed/i,
  /(?:WebContents|BrowserWindow|Render frame) (?:was|has been) (?:destroyed|disposed)/i,
  /ResizeObserver loop/i,
  /socket hang up/i,
  /\b(?:ECONNRESET|EPIPE|ECONNREFUSED)\b/,
  /^(?:fetch failed|Failed to fetch|NetworkError when attempting to fetch resource\.?|net::ERR_[A-Z_]+)$/i,
];

function safeString(v) { try { return String(v == null ? '' : v); } catch (_) { return ''; } }

/** A rejection that is not a bug: an abort, a cancellation, a closed socket or window, the network being down. */
function isBenignRejection(reason) {
  if (reason == null) return true; // reject() with nothing: a cancellation by convention
  if (typeof reason !== 'object') return BENIGN_MESSAGES.some((re) => re.test(safeString(reason)));
  let name = ''; let code = ''; let message = '';
  try { name = safeString(reason.name); code = safeString(reason.code); message = safeString(reason.message); } catch (_) { /* a hostile getter */ }
  if (BENIGN_NAMES.has(name) || BENIGN_CODES.has(code)) return true;
  if (reason.cause && typeof reason.cause === 'object' && reason.cause !== reason) {
    let cc = '';
    try { cc = safeString(reason.cause.code); } catch (_) {}
    if (BENIGN_CODES.has(cc)) return true; // fetch failed → cause ECONNRESET
  }
  return BENIGN_MESSAGES.some((re) => re.test(message));
}

/** The message with what varies between occurrences taken out, so one bug is one signature (hashed, never sent). */
function normalizeMessage(msg) {
  return safeString(msg).slice(0, 2000)
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/'"`:,;()[\]{}<>]+){2,}[\\/]?/g, '<path>')
    .replace(/(["'`]).*?\1/g, '<q>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b(?:0x)?[0-9a-f]{12,}\b/gi, '<hex>')
    .replace(/\d+(?:\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/** Error type + normalised message + the first frames without line numbers. */
function rejectionSignature(type, message, frames) {
  const top = (frames || []).slice(0, 5).map((f) => f.replace(/:\d+(:\d+)?(\)?)$/, '$2'));
  return crypto.createHash('sha256').update(`unhandledRejection\n${type}\n${normalizeMessage(message)}\n${top.join('\n')}`).digest('hex').slice(0, 16);
}

/** The report for one rejection: like a crash (type, own frames, version, OS), never the message. */
function fromRejection(reason, source = 'main') {
  const isObj = reason && typeof reason === 'object';
  let stack = ''; let message = '';
  if (isObj) { try { stack = safeString(reason.stack); message = safeString(reason.message); } catch (_) {} }
  const inner = errorType(reason);
  const frames = cleanStack(stack);
  const payload = build({ source, type: `unhandledRejection:${inner}`, frames });
  payload.signature = rejectionSignature(inner, message, frames);
  return payload;
}

/** Sent within the last day (from the persisted state), so it is not queued again. */
function sentRecently(signature, now = Date.now()) {
  const at = readState().sent[signature];
  return Boolean(at) && now - at < LIMITS.dedupeMs;
}

/**
 * One unhandled rejection: benign ones are dropped; the rest are logged locally and, when crash reports
 * are on, queued once per signature per run, not again within a day, and at most LIMITS.rejectionsPerHour
 * an hour. → { queued, reason? }
 */
function captureRejection(reason, { source = 'main', now = Date.now, flushDelayMs } = {}) {
  try {
    if (isBenignRejection(reason)) return { queued: false, reason: 'benign' };
    const payload = fromRejection(reason, source);
    if (_seen.has(payload.signature)) return { queued: false, reason: 'duplicate' };
    if (enabled() && sentRecently(payload.signature, now())) {
      _seen.add(payload.signature);
      return { queued: false, reason: 'duplicate' };
    }
    // The hourly cap counts every process of the last hour: a restart (or an app that keeps restarting)
    // does not start a fresh allowance (1.8.1 round: a restart sent 2 more within the same hour).
    const win = source === 'renderer';
    const key = win ? 'renderer' : 'rejections';
    const times = (win ? _rendererTimes : _rejectionTimes).filter((t) => now() - t < HOUR);
    if (win) _rendererTimes = times; else _rejectionTimes = times;
    const persisted = enabled() ? (readState()[key] || []).filter((t) => now() - t < HOUR) : [];
    if (Math.max(times.length, persisted.length) >= (win ? LIMITS.rendererPerHour : LIMITS.rejectionsPerHour)) {
      _seen.add(payload.signature);
      try { dl.record('warn', 'crash', 'rejection-rate-limited', { signature: payload.signature }); } catch (_) {}
      return { queued: false, reason: 'rate-limited' };
    }
    const res = capture(payload, flushDelayMs == null ? undefined : { flushDelayMs });
    _seen.add(payload.signature); // also when off: a rejection in a loop is logged locally once per run
    if (res.queued) {
      const t = now();
      times.push(t);
      const st = readState();
      st[key] = [...(st[key] || []).filter((x) => t - x < HOUR), t];
      writeState(st);
    }
    return res;
  } catch (_) { return { queued: false }; }
}

/** process.on('unhandledRejection'), once per process. */
function installRejectionHandler(proc = process) {
  if (!proc || typeof proc.on !== 'function' || _procInstalled === proc) return false;
  _procInstalled = proc;
  proc.on('unhandledRejection', (reason) => { captureRejection(reason); });
  return true;
}

function scheduleFlush(ms) {
  if (_flushTimer) return;
  _flushTimer = setTimeout(() => { _flushTimer = null; flush().catch(() => {}); }, ms);
  if (typeof _flushTimer.unref === 'function') _flushTimer.unref();
}

/** Sends what waits in the outbox, within the limits. → { sent, skipped, kept } */
function flush({ now = Date.now } = {}) {
  if (_flushing) return _flushing;
  _flushing = (async () => {
    const out = { sent: 0, skipped: 0, kept: 0 };
    const files = outboxFiles();
    if (!files.length) return out;
    if (!enabled()) { // turned off since: what waited is dropped, never sent later
      for (const n of files) { try { fs.rmSync(path.join(outbox(), n), { force: true }); } catch (_) {} }
      out.skipped = files.length;
      return out;
    }
    const st = readState();
    for (const [sig, at] of Object.entries(st.sent)) if (now() - at > LIMITS.dedupeMs) delete st.sent[sig];
    st.times = st.times.filter((t) => now() - t < 24 * HOUR);
    for (const n of files) {
      const fp = path.join(outbox(), n);
      let payload = null;
      try { payload = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (_) { payload = null; }
      if (!payload || payload.kind !== 'crash' || st.sent[payload.signature]) {
        try { fs.rmSync(fp, { force: true }); } catch (_) {}
        out.skipped++;
        continue;
      }
      const lastHour = st.times.filter((t) => now() - t < HOUR).length;
      if (lastHour >= LIMITS.perHour || st.times.length >= LIMITS.perDay) { out.kept = files.length - out.sent - out.skipped; break; }
      const res = await _post(payload);
      if (res && res.ok) {
        st.sent[payload.signature] = now(); st.times.push(now());
        try { fs.rmSync(fp, { force: true }); } catch (_) {}
        out.sent++;
      } else if (res && res.status >= 400 && res.status < 500 && res.status !== 429) {
        try { fs.rmSync(fp, { force: true }); } catch (_) {} // the collector refused this one: never retried
        out.skipped++;
      } else { // offline, busy or blocked: try again at the next start
        out.kept = files.length - out.sent - out.skipped;
        break;
      }
    }
    // A rejection or window error queued while this flush awaited the network recorded its time meanwhile: the
    // hourly lists are taken from the file as it is now (only ever appended to, so a superset of what this flush
    // read), never from the copy read before the await (hunt 58: `renderer` times were written back stale and erased).
    const latest = readState();
    const recent = (a) => (a || []).filter((t) => Number.isFinite(t) && now() - t < HOUR);
    st.rejections = recent(latest.rejections);
    st.renderer = recent(latest.renderer);
    for (const [sig, at] of Object.entries(latest.sent || {})) if (!(sig in st.sent) && now() - at <= LIMITS.dedupeMs) st.sent[sig] = at;
    writeState(st);
    return out;
  })().finally(() => { _flushing = null; });
  return _flushing;
}

/**
 * Main process: renderer and helper-process crashes, unhandled promise rejections (in Electron's main
 * process, or the `proc` given), and what an earlier run left in the outbox.
 */
function install(app, { startupFlushMs = 30000, proc = (process.versions && process.versions.electron && process.type === 'browser') ? process : null } = {}) {
  if (proc) installRejectionHandler(proc);
  if (!app || typeof app.on !== 'function') return;
  app.on('render-process-gone', (_e, _wc, details) => {
    if (!details || details.reason === 'clean-exit') return;
    capture(fromGone('renderer', details));
  });
  app.on('child-process-gone', (_e, details) => {
    if (!details || details.reason === 'clean-exit' || details.reason === 'killed') return;
    capture(fromGone('child', details));
  });
  scheduleFlush(startupFlushMs);
}

function _reset({ post } = {}) {
  _seen = new Set();
  _rejectionTimes = [];
  _rendererTimes = [];
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  _post = post || ((payload) => dl.postToCollector(payload));
}

module.exports = {
  LIMITS, enabled, errorType, cleanLocation, cleanFrame, cleanStack, signatureOf, fromError, fromGone, capture, captureError, flush, install,
  isBenignRejection, normalizeMessage, rejectionSignature, fromRejection, captureRejection, captureRenderer, installRejectionHandler, _reset,
};
