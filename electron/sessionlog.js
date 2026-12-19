'use strict';
// ---- Event-sourced session log ---------------------------------------------
//
// DeepSeek Harness records every run as an append-only event log so a turn can
// be inspected and replayed after it ends. This is the same idea for Akron
// Bot: one JSONL file per turn under ~/.autobot/sessions/<conv>/<turn>.jsonl.
//
// Token deltas are not stored one by one (a long answer is thousands of
// events); they are coalesced into `text` / `thinking` events at each
// structural boundary, so the log stays small and still replays the reply.
// Tool results are capped, and nothing secret travels in run events.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { noDotSegment, isDirectChild } = require('./safe-path');

let ROOT = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'sessions');
const MAX_RESULT = 4000;
const MAX_FILE = 8 * 1024 * 1024;
const KEEP_TURNS = 200;

function setRoot(dir) { ROOT = dir; }
/** The sessions folder now in use (setRoot moves it); session-digest.js reads the logs from here. */
function root() { return ROOT; }
// One path segment: `.`/`..`/a leading dot get a `_` in front (5 Dec 2026 audit: a chat id of `..` made the
// folder ~/.autobot itself, and prune() then deleted audit-ledger.jsonl and other logs there).
const safe = (s) => noDotSegment(String(s || 'scratch').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120), 'scratch');
// The turn files main.js writes ('t' + Date.now()); prune() removes nothing else.
const TURN_FILE_RE = /^t\d+\.jsonl$/;
/** The chat's log folder, or '' when it would not be a direct child of ROOT. */
function convDir(convId) {
  const dir = path.join(ROOT, safe(convId));
  return isDirectChild(ROOT, dir) ? dir : '';
}

function clip(v, n) {
  const s = typeof v === 'string' ? v : (v == null ? '' : JSON.stringify(v));
  return s.length > n ? s.slice(0, n) + `… (${s.length - n} more chars)` : s;
}

const scrub = (t) => { try { return require('./secret-scrub').scrubSecrets(String(t)); } catch (_) { return String(t); } };
// Tools and actions that type or fill what the user or the model gives them: passwords, card numbers, codes.
const TYPING_TOOL_RE = /(?:^|[_.\-])(?:type|fill|form_?input|input|keys?|hold_key|paste|vault)(?:$|[_.\-])|sidepanel_send/i;
const TYPING_ACTION_RE = /^(?:type|fill|form_?input|key|press_key|paste|input)/i;
const TYPED_FIELD_RE = /^(?:text|value|values|keys?|input|chars|string)$/i;
const SECRET_FIELD_RE = /pass(?:word|wd|code)?|token|secret|api[_-]?key|(?:^|[_-])key$|card|cvc|cvv|(?:^|[_-])pin$|otp|credential|authorization|bearer/i;

/** Tool arguments for the log: typed text and secret-named fields fully masked, the rest scrubbed and clipped. */
function shapeArgs(name, args, depth = 0) {
  if (args == null || depth > 6) return args;
  if (typeof args === 'string') return clip(scrub(args), 600);
  if (Array.isArray(args)) return args.slice(0, 50).map((v) => shapeArgs(name, v, depth + 1));
  if (typeof args !== 'object') return args;
  const typing = TYPING_TOOL_RE.test(String(name || '')) || TYPING_ACTION_RE.test(String(args.action || ''));
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if ((typing && TYPED_FIELD_RE.test(k)) || SECRET_FIELD_RE.test(k)) {
      out[k] = v == null || v === '' ? v : '[REDACTED]';
    } else if (v && typeof v === 'object') out[k] = shapeArgs(name, v, depth + 1);
    else if (typeof v === 'string') out[k] = clip(scrub(v), ['content', 'new_string', 'old_string'].includes(k) ? 600 : MAX_RESULT);
    else out[k] = v;
  }
  return out;
}

function shape(evt) {
  if (!evt || typeof evt !== 'object') return null;
  const e = { ...evt };
  delete e.messages; // whole transcripts live in the conversation, not the log
  if (e.type === 'toolResult') e.result = clip(scrub(clip(e.result, MAX_RESULT * 2)), MAX_RESULT);
  if (e.type === 'tool' && e.args) {
    try { e.args = shapeArgs(e.name, e.args); } catch (_) { e.args = '[unloggable]'; }
  }
  if (e.type === 'swarm' && typeof e.answer === 'string') e.answer = clip(scrub(e.answer), MAX_RESULT);
  return e;
}

/** Remove a chat's whole log folder (chat deleted for good). */
function removeConv(convId) {
  try {
    const dir = convDir(convId);
    if (!dir || !fs.existsSync(dir)) return false; // "removed" only when there was something to remove
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch (_) { return false; }
}

function open(convId, turnId, meta = {}) {
  const dir = convDir(convId);
  const file = dir ? path.join(dir, safe(turnId) + '.jsonl') : '';
  let ok = Boolean(dir) && path.dirname(file) === dir;
  let size = 0;
  const pend = { text: '', thinking: '', who: null };
  const t0 = Date.now();
  if (ok) try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify({ t: 0, type: 'turn', turnId, convId, startedAt: t0, title: meta.title || '' }) + '\n', { mode: 0o600 });
    prune(dir);
  } catch (_) { ok = false; }
  const write = (obj) => {
    if (!ok || size > MAX_FILE) return;
    try {
      const line = JSON.stringify({ t: Date.now() - t0, ...obj }) + '\n';
      size += line.length;
      fs.appendFileSync(file, line);
    } catch (_) { ok = false; }
  };
  const flush = () => {
    if (pend.text) write({ type: 'text', text: pend.text, subagent: pend.who || undefined });
    if (pend.thinking) write({ type: 'thinking', text: pend.thinking.slice(0, 4000), subagent: pend.who || undefined });
    pend.text = ''; pend.thinking = ''; pend.who = null;
  };
  return {
    file,
    append(evt) {
      if (!evt || typeof evt !== 'object') return;
      // Security & Audit drawer tap (electron/audit-stream.js): every run event passes here.
      try { require('./audit-stream').observeRunEvent(evt, { convId }); } catch (_) {}
      const who = evt.subagent || null;
      if (evt.type === 'delta' || evt.type === 'thinking') {
        if (pend.who !== who && (pend.text || pend.thinking)) flush();
        pend.who = who;
        if (evt.type === 'delta') pend.text += String(evt.text || '');
        else pend.thinking += String(evt.text || '');
        return;
      }
      if (evt.type === 'usage' || evt.type === 'retry' || evt.type === 'toolStream') return;
      flush();
      const s = shape(evt);
      if (s) write(s);
    },
    close() { flush(); write({ type: 'turn-end' }); ok = false; },
  };
}

function prune(dir) {
  if (!isDirectChild(ROOT, dir)) return;
  try {
    const files = fs.readdirSync(dir).filter((f) => TURN_FILE_RE.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - KEEP_TURNS))) fs.unlinkSync(path.join(dir, f));
  } catch (_) {}
}

function read(convId, opts = {}) {
  const dir = convDir(convId);
  if (!dir) return { turns: [] };
  const limit = Math.max(1, Math.min(Number(opts.limit) || 20, KEEP_TURNS));
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort(); } catch (_) { return { turns: [] }; }
  if (opts.turnId) files = files.filter((f) => f === safe(opts.turnId) + '.jsonl');
  const turns = [];
  for (const f of files.slice(-limit)) {
    const events = [];
    try {
      for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { events.push(JSON.parse(line)); } catch (_) {}
      }
    } catch (_) { continue; }
    const head = events[0] && events[0].type === 'turn' ? events[0] : {};
    turns.push({ turnId: head.turnId || f.replace(/\.jsonl$/, ''), startedAt: head.startedAt || 0, title: head.title || '', events });
  }
  return { turns };
}

module.exports = { open, read, setRoot, root, shape, safe, prune, removeConv, shapeArgs };
