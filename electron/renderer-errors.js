'use strict';
/**
 * Window (renderer) errors → opt-in crash reports (1.8.1).
 *
 * The window's unhandled errors, unhandled promise rejections and errors caught by a React error
 * boundary arrive here through one narrow preload call (`reportRendererError`, IPC
 * 'autobot:rendererError', one-way). This module:
 *   - accepts it only from one of Akron's own windows (not a web view, the browser bot or a guest page),
 *   - checks its shape and size (a plain object of a few short strings; anything else is dropped),
 *   - limits how often a window may call (20 a minute per window; the rest are dropped unread),
 *   - and hands it to electron/crash-report.js with source 'renderer', where the same opt-in, scrubbing
 *     (error type and Akron's own frames only; never the message), benign filter, dedupe and caps apply
 *     as for main-process reports.
 * The message is used only for the rejection signature (hashed there, never sent).
 */
const KINDS = new Set(['error', 'rejection', 'boundary']);
const MAX = { name: 80, message: 2000, stack: 8000, componentStack: 4000, total: 16000 };
const PER_MINUTE = 20;
const NAME_RE = /^[A-Za-z_$][\w$.]{0,79}$/;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * The window's report, or null when it is not one: { kind, name, message, stack, componentStack }.
 * Only these keys are read; each must be a string (or missing); the whole is at most MAX.total chars.
 */
function validateReport(raw) {
  if (!isPlain(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length > 8) return null;
  if (!KINDS.has(raw.kind)) return null;
  let total = 0;
  const out = { kind: raw.kind };
  for (const k of ['name', 'message', 'stack', 'componentStack']) {
    const v = raw[k];
    if (v == null) { out[k] = ''; continue; }
    if (typeof v !== 'string') return null;
    if (v.length > MAX[k] * 2) return null; // far over the limit: not something the window's own code sends
    out[k] = v.slice(0, MAX[k]);
    total += out[k].length;
  }
  if (total > MAX.total) return null;
  if (out.name && !NAME_RE.test(out.name)) out.name = '';
  return out;
}

/**
 * An Error-like object crash-report.js can read: the name (its type), the message (benign check and
 * rejection signature only) and a stack whose first line stands for the message line, so cleanStack keeps
 * every frame. A boundary's component stack ("at Panel (url)") follows the error's own frames.
 */
function toErrorLike(rep) {
  const name = rep.name || (rep.kind === 'rejection' && !rep.stack ? '' : 'Error');
  const err = name ? new Error(rep.message) : { message: rep.message };
  if (name) { try { Object.defineProperty(err, 'name', { value: name, enumerable: false, configurable: true, writable: true }); } catch (_) {} }
  const frames = String(rep.stack || '').split('\n').filter((l) => /^\s*at\s/.test(l));
  // Component frames with a location only ("at Panel (url)"); a bare "at div" names an HTML tag.
  const comp = String(rep.componentStack || '').split('\n').filter((l) => /^\s*at\s.+\(.+\)\s*$/.test(l));
  const stack = [`${name || 'NonError'}: <message>`, ...frames, ...comp].join('\n');
  try { Object.defineProperty(err, 'stack', { value: stack, enumerable: false, configurable: true, writable: true }); } catch (_) { err.stack = stack; }
  return err;
}

/** Sliding one-minute window per sender id. → true when this call may go on. */
function makeLimiter({ perMinute = PER_MINUTE, now = Date.now } = {}) {
  const hits = new Map();
  return function allow(id) {
    const t = now();
    const list = (hits.get(id) || []).filter((x) => t - x < 60000);
    if (list.length >= perMinute) { hits.set(id, list); return false; }
    list.push(t);
    hits.set(id, list);
    if (hits.size > 64) { for (const k of hits.keys()) { if (k !== id) { hits.delete(k); break; } } }
    return true;
  };
}

/** One report, already from an allowed sender. → crash-report's result, or { queued: false, reason }. */
function handleReport(raw, { crash = require('./crash-report') } = {}) {
  const rep = validateReport(raw);
  if (!rep) return { queued: false, reason: 'invalid' };
  const err = toErrorLike(rep);
  if (rep.kind === 'rejection') return crash.captureRejection(rep.name ? err : (rep.message || undefined), { source: 'renderer' });
  return crash.captureError(err, 'renderer');
}

/** True when the IPC came from the main frame of one of Akron's own BrowserWindows. */
function fromOwnWindow(event, BrowserWindow) {
  try {
    const wc = event && event.sender;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
    if (typeof wc.getType === 'function' && wc.getType() !== 'window') return false;
    if (BrowserWindow && typeof BrowserWindow.fromWebContents === 'function' && !BrowserWindow.fromWebContents(wc)) return false;
    if (event.senderFrame && wc.mainFrame && event.senderFrame !== wc.mainFrame) return false;
    return true;
  } catch (_) { return false; }
}

/** The rendererError listener: own windows only, rate-limited, validated, then crash-report. */
function register({ ipcMain, BrowserWindow, crash, now } = {}) {
  if (!ipcMain || typeof ipcMain.on !== 'function') return null;
  const allow = makeLimiter({ now });
  const listener = (event, raw) => {
    try {
      if (!fromOwnWindow(event, BrowserWindow)) return;
      const id = event.sender && event.sender.id != null ? event.sender.id : 0;
      if (!allow(id)) return;
      handleReport(raw, crash ? { crash } : undefined);
    } catch (_) { /* a report must never break the window or main */ }
  };
  ipcMain.on('autobot:rendererError', listener);
  return listener;
}

module.exports = { KINDS, MAX, PER_MINUTE, validateReport, toErrorLike, makeLimiter, handleReport, fromOwnWindow, register };
