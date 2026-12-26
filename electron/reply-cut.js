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
 *     endpoint and model, and retries, continuing from where it stopped;
 *   - one cut sets a PROVISIONAL limit for a few minutes (long enough to finish
 *     the turn that was cut in shorter steps); the SAME cut happening again (two
 *     cuts at about the same elapsed time within a few hours) confirms it for
 *     14 days (hunt 53: one Wi-Fi drop used to degrade a host for 14 days);
 *     while a limit holds, every request to that endpoint tells the model to work
 *     in steps small enough to finish inside it (guidanceFor);
 *   - a few replies that then ran well past the limit and finished (noteOk)
 *     clear it again.
 * The limits live in ~/.autobot/reply-limits.json:
 *   { "<host>|<model>": { limitS, provisionalS, at, cuts, samples: [{ s, at }], okLong } }
 * (limitS is 0 while the evidence is a single cut; provisionalS is that cut).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

// undici: "terminated" (UND_ERR_SOCKET "other side closed"); node http: "socket hang up", ECONNRESET.
const CUT_RE = /\bterminated\b|other side closed|socket hang up|premature close|UND_ERR_SOCKET|ECONNRESET|ERR_STREAM_PREMATURE_CLOSE|aborted by the server|connection (?:was )?(?:closed|reset)/i;
const MIN_LEARN_MS = 20000;   // a cut sooner than this is a network blip, not a limit
const FORGET_MS = 14 * 86400000;
const MAX_RETRIES = 3;
// Hunt 53: a limit needs repeated evidence. Two cuts within this window whose elapsed times agree
// (within SIMILAR_RATIO, or SIMILAR_S seconds) confirm it; one cut alone is remembered but not acted on.
const CONFIRM_CUTS = 2;
const EVIDENCE_WINDOW_MS = 6 * 3600000;
const PROVISIONAL_MS = 10 * 60000;
const SIMILAR_RATIO = 0.25;
const SIMILAR_S = 15;
const MAX_SAMPLES = 8;
// Replies that ran past the limit by this much and finished are evidence the limit is gone;
// OK_CLEARS of them in a row clear it.
const OK_MARGIN = 1.2;
const OK_CLEARS = 3;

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

/** The store key: host plus the model when it is known (one model's gateway limit is not another's). */
function keyOf(p) {
  const host = hostOf(p);
  if (!host) return '';
  const model = String((p && p.model) || '').trim().toLowerCase();
  return model ? `${host}|${model}` : host;
}

const similar = (a, b) => Math.abs(a - b) <= Math.max(SIMILAR_S, Math.min(a, b) * SIMILAR_RATIO);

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

/**
 * Remember a cut. Returns the endpoint's limit in seconds (0 when the cut was too early to count): after
 * one cut a provisional limit that lasts PROVISIONAL_MS; confirmed for FORGET_MS by CONFIRM_CUTS cuts at
 * about the same elapsed time within EVIDENCE_WINDOW_MS, at the shortest of those agreeing cuts (hunt 53).
 */
function noteCut(p, elapsedMs, now = Date.now()) {
  const key = keyOf(p);
  const minMs = Number(process.env.AKRON_REPLY_CUT_MIN_MS) || MIN_LEARN_MS; // tests shorten it
  if (!key || !(elapsedMs >= minMs)) return limitFor(p, now);
  const all = readAll();
  const prev = all[key] && now - (all[key].at || 0) < FORGET_MS ? all[key] : null;
  const s = Math.max(1, Math.floor(elapsedMs / 1000));
  const samples = ((prev && Array.isArray(prev.samples)) ? prev.samples : [])
    .filter((x) => x && Number(x.s) > 0 && now - (Number(x.at) || 0) < EVIDENCE_WINDOW_MS)
    .concat([{ s, at: now }])
    .slice(-MAX_SAMPLES);
  const agreeing = samples.filter((x) => similar(Number(x.s), s));
  let limitS = prev && prev.limitS > 0 ? prev.limitS : 0;
  if (agreeing.length >= CONFIRM_CUTS) {
    const confirmed = Math.max(1, Math.min(...agreeing.map((x) => Number(x.s))));
    // A confirmed limit only shrinks when the new evidence agrees with it; a lone shorter cut (a
    // network drop) is kept as a sample and nothing more.
    limitS = limitS > 0 ? Math.min(limitS, confirmed) : confirmed;
  }
  all[key] = { limitS, provisionalS: s, at: now, cuts: ((prev && prev.cuts) || 0) + 1, samples, okLong: 0 };
  writeAll(all);
  return limitFor(p, now);
}

/**
 * A reply that finished. One that ran well past the remembered limit is evidence the limit is gone:
 * OK_CLEARS of them in a row forget it (hunt 53: a limit used to live 14 days whatever happened).
 * Returns true when the limit was cleared.
 */
function noteOk(p, elapsedMs, now = Date.now()) {
  const key = keyOf(p);
  if (!key) return false;
  const all = readAll();
  const e = all[key];
  const lim = limitFor(p, now);
  if (!e || !(lim > 0)) return false;
  if (!(Number(elapsedMs) >= lim * 1000 * OK_MARGIN)) return false;
  const okLong = (Number(e.okLong) || 0) + 1;
  if (okLong >= OK_CLEARS) { delete all[key]; writeAll(all); return true; }
  all[key] = { ...e, okLong };
  writeAll(all);
  return false;
}

function limitFor(p, now = Date.now()) {
  const key = keyOf(p);
  if (!key) return 0;
  const e = readAll()[key];
  if (!e) return 0;
  if (e.limitS > 0 && now - (e.at || 0) < FORGET_MS) return e.limitS;
  if (e.provisionalS > 0 && now - (e.at || 0) < PROVISIONAL_MS) return e.provisionalS;
  return 0;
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
  // Hunt 53: a system message with array content (text parts, cache markers) gets the guidance as one
  // more text part; a second system message in front of it used to break providers that take one.
  if (first && first.role === 'system' && Array.isArray(first.content)) {
    const has = first.content.some((part) => part && typeof part === 'object' && typeof part.text === 'string' && part.text.includes('<reply_time_limit>'));
    if (has) return messages;
    return [{ ...first, content: [...first.content, { type: 'text', text: g }] }, ...messages.slice(1)];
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
  const secs = limitS || Math.round(((e && e.replyCut && e.replyCut.elapsedMs) || 0) / 1000);
  // Dropped within seconds each time: that is no limit on the length of a reply, and a shorter request does not help.
  const err = new Error(secs * 1000 < MIN_LEARN_MS
    ? `${host} closed the connection ${MAX_RETRIES + 1} times before the reply was finished. Try again in a moment, or use another provider for this one.`
    : `${host} ends every reply after about ${secs} seconds, and this reply could not finish in time even in short steps with thinking off. Try again with a shorter request, or use another provider for this one.`);
  err.replyCutFinal = true;
  err.transient = false;
  err.cause = e;
  return err;
}

module.exports = { shapeForLimit, giveUpError, isCutError, cutError, noteCut, noteOk, limitFor, guidanceFor, withGuidance, hostOf, keyOf, MAX_RETRIES, MIN_LEARN_MS, CONFIRM_CUTS, EVIDENCE_WINDOW_MS, PROVISIONAL_MS, OK_CLEARS };
