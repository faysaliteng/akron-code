'use strict';
/**
 * Replies a provider cuts off part-way.
 *
 * Owner, 9 Dec 2026: a third-party Claude gateway (FableAI) closed every reply
 * that ran longer than about 60 seconds, while data was still flowing. A real
 * project (several files in one reply) failed with "terminated" every time.
 *
 * What Akron does about it:
 *   - the stream readers mark a dropped connection as a cut (`err.replyCut`),
 *     keeping the text already written (`err.partialContent`) and dropping a
 *     half-written tool call;
 *   - chatWithFailover records how long the reply ran before the cut, per
 *     endpoint, and retries, continuing from where it stopped;
 *   - from then on every request to that endpoint tells the model to work in
 *     steps small enough to finish inside the limit (guidanceFor).
 * The limits live in ~/.autobot/reply-limits.json: { "<host>": { limitS, at, cuts } }.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

// undici: "terminated" (UND_ERR_SOCKET "other side closed"); node http: "socket hang up", ECONNRESET.
const CUT_RE = /\bterminated\b|other side closed|socket hang up|premature close|UND_ERR_SOCKET|ECONNRESET|ERR_STREAM_PREMATURE_CLOSE|aborted by the server|connection (?:was )?(?:closed|reset)/i;
const MIN_LEARN_MS = 20000;   // a cut sooner than this is a network blip, not a limit
const FORGET_MS = 14 * 86400000;
const MAX_RETRIES = 3;

function file() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'reply-limits.json');
}

function isCutError(e, signal) {
  if (!e || (signal && signal.aborted)) return false;
  if (e.name === 'AbortError') return false;
  const cause = e.cause || {};
  return CUT_RE.test([e.message, e.code, cause.code, cause.message].filter(Boolean).join(' '));
}

/** The error a stream reader throws when the connection dropped mid-reply. */
function cutError(original, { startedAt, partialContent = '', label = 'The provider' } = {}) {
  const elapsedMs = Math.max(0, Date.now() - (Number(startedAt) || Date.now()));
  const err = new Error(`${label} closed the reply after ${Math.round(elapsedMs / 1000)} s (${String((original && original.message) || 'connection closed')})`);
  err.replyCut = { elapsedMs };
  err.transient = true;
  if (partialContent) err.partialContent = partialContent;
  err.cause = original;
  return err;
}

function hostOf(p) {
  try { return new URL(String((p && p.baseURL) || '')).host.toLowerCase(); } catch (_) { return ''; }
}

function readAll() {
  try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; }
}
function writeAll(all) {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file());
  } catch (_) {}
}

/** Remember a cut. Returns the endpoint's limit in seconds (0 when the cut was too early to count). */
function noteCut(p, elapsedMs, now = Date.now()) {
  const host = hostOf(p);
  const minMs = Number(process.env.AKRON_REPLY_CUT_MIN_MS) || MIN_LEARN_MS; // tests shorten it
  if (!host || !(elapsedMs >= minMs)) return limitFor(p, now);
  const all = readAll();
  const prev = all[host] && now - (all[host].at || 0) < FORGET_MS ? all[host] : null;
  const s = Math.max(1, Math.floor(elapsedMs / 1000));
  all[host] = { limitS: prev ? Math.min(prev.limitS, s) : s, at: now, cuts: ((prev && prev.cuts) || 0) + 1 };
  writeAll(all);
  return all[host].limitS;
}

function limitFor(p, now = Date.now()) {
  const host = hostOf(p);
  if (!host) return 0;
  const e = readAll()[host];
  return e && now - (e.at || 0) < FORGET_MS && e.limitS > 0 ? e.limitS : 0;
}

function guidanceFor(p) {
  const s = limitFor(p);
  if (!s) return '';
  return [
    '<reply_time_limit>',
    `This model's provider closes any single reply that runs longer than about ${s} seconds, even mid-sentence.`,
    'Keep every reply short enough to finish well inside that time:',
    '- create or edit at most ONE file per reply;',
    '- keep each file write under about 200 lines; build a bigger file in several steps (write the first part, then add the rest with edits);',
    '- keep text before a tool call to a sentence or two.',
    'Long tasks are fine: do them across many short steps.',
    '</reply_time_limit>',
  ].join('\n');
}

/** The request messages with the guidance added to the system prompt (unchanged when there is no limit). */
function withGuidance(p, messages) {
  const g = guidanceFor(p);
  if (!g || !Array.isArray(messages)) return messages;
  const first = messages[0];
  if (first && first.role === 'system' && typeof first.content === 'string') {
    if (first.content.includes('<reply_time_limit>')) return messages;
    return [{ ...first, content: first.content + '\n\n' + g }, ...messages.slice(1)];
  }
  return [{ role: 'system', content: g }, ...messages];
}


// Thinking happens before any text, so a model thinking hard can be cut with nothing written,
// and a retry with the same thinking is cut at the same point (owner's "Google Earth universe"
// request, 9 Dec 11:56: three cuts at 61 s with 0 tokens, then an endless retry). On an endpoint
// with a short reply limit thinking is capped at "low"; after a cut with nothing written it is off.
const SHORT_LIMIT_S = 120;
function shapeForLimit(p, { noThinking = false, now } = {}) {
  if (!p) return p;
  if (noThinking) return { ...p, _disableThinking: true, reasoningLevel: 'low' };
  const lim = limitFor(p, now);
  const lvl = String(p.reasoningLevel || '').toLowerCase();
  if (lim && lim < SHORT_LIMIT_S && ['medium', 'high', 'xhigh', 'max'].includes(lvl)) return { ...p, reasoningLevel: 'low' };
  return p;
}

/** The error once the retries are used up: final (no endless "transient" retry), and plain. */
function giveUpError(e, p, limitS) {
  const host = hostOf(p) || 'This provider';
  const err = new Error(`${host} ends every reply after about ${limitS || 60} seconds, and this reply could not finish in time even in short steps with thinking off. Try again with a shorter request, or use another provider for this one.`);
  err.replyCutFinal = true;
  err.transient = false;
  err.cause = e;
  return err;
}

module.exports = { shapeForLimit, giveUpError, isCutError, cutError, noteCut, limitFor, guidanceFor, withGuidance, hostOf, MAX_RETRIES, MIN_LEARN_MS };
