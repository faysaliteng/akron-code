'use strict';
// What a maker's program says when a turn fails, turned into an error the chat and the failover understand.
// One place for both ways Akron runs a CLI: a process per turn or session (cli-runner.js) and the Codex
// app-server (codex-app-server.js), whose errors used to reach the chat as raw JSON with no meaning.

const cliNotices = require('./cli-notices');

const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const stripAnsi = (s) => String(s == null ? '' : s).replace(ANSI_RE, '');

function dig(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return null;
  const status = Number(o.status) || Number(o.status_code) || Number(o.statusCode) || 0;
  const e = o.error;
  const inner = (e && typeof e === 'object' && dig(e, depth + 1)) || (o.detail && typeof o.detail === 'object' && dig(o.detail, depth + 1)) || null;
  if (inner) return { text: inner.text, status: inner.status || status };
  const text = [o.message, e, o.detail, o.error_description].find((x) => typeof x === 'string' && x.trim());
  if (!text) return null;
  const again = /^\s*\{/.test(text) ? unwrap(text, depth + 1) : null;
  return { text: again ? again.text : text.trim(), status: (again && again.status) || status };
}
function unwrap(s, depth = 0) {
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let got = null;
  try { got = dig(JSON.parse(s.slice(a, b + 1)), depth); } catch (_) { return null; }
  return got ? { text: `${s.slice(0, a)}${got.text}${s.slice(b + 1)}`.trim(), status: got.status } : null;
}
/** `{ text, status }`: the message as a person can read it, without colour codes and out of its JSON envelope. */
function plainError(raw) {
  const s = stripAnsi(raw).trim();
  return unwrap(s) || { text: s, status: 0 };
}

const OUTDATED_RE = /\b426\b|upgrade\s+required|client\s+version.*(?:outdated|unsupported|too\s+old|must\s+be\s+updated)|minimum\s+supported\s+version|please\s+(?:upgrade|update)\s+(?:your\s+)?(?:grok|claude|codex|gemini|agy|antigravity|kimi|cursor|opencode)|version\s+[0-9.]+\s+(?:or\s+newer\s+)?is\s+required|requires\s+a\s+newer\s+version\s+of\s+(?:grok|claude|codex|gemini|agy|antigravity|kimi|cursor|opencode)/i;
const isOutdatedCliError = (text) => OUTDATED_RE.test(String(text || ''));

const MODEL_REFUSED_RE = /does not support this model|version .* required|unknown.*model|model.*not.*found|not available|invalid.*model|not recognized as a known model|invalid model selection|cannot use this model|\bmodel\b[^\n]{0,80}\b(?:is not supported|does not exist)/i;

/** The program refused the model, not the work: another model can do it. */
const refusesModel = (text, kind = '') => MODEL_REFUSED_RE.test(String(text || '')) && (!/^(?:codex|chatgpt)$/.test(kind) || /\bmodel\b/i.test(String(text || '')));

const SUSPENDED_RE = /disabled in this account|violation of (?:the )?terms of service|submit an appeal|account (?:has been |was |is )?(?:suspended|disabled|banned)/i;
const CREDIT_RE = /\b402\b|\b403\b.*(?:subscription does not have access|upgrade your plan)|payment required|usage balance exhausted|out of credit|insufficient[_ ]?(?:credit|balance)|credits? balance|balance is too low|upgrade your plan to keep coding/i;
const SIGNIN_RE = /\b401\b|missing bearer|not authenticated|authentication required|please set an auth method|no longer supported for gemini code assist|login required|sign in|unauthorized|not (?:logged|signed) in|to authenticate without a browser|please run \/login|invalid api key/i;

/**
 * Give `err` its meaning: { status, code, transient, subscriptionLimit, resetAtMs, creditExhausted … } or, when
 * nothing is recognised and nothing had run yet, `cliFailover`.
 * `status` is the number inside the program's JSON; `info` is Codex's own word for the error (codexErrorInfo).
 */
function classify(err, { kind = '', status = 0, info = '', midTurn = false, signedOut = false, limited = false, onSignedOut = null } = {}) {
  const msg = String(err.message || '');
  const word = typeof info === 'string' ? info : '';
  const http = Number(status) || Number(info && typeof info === 'object' && (Object.values(info).find((v) => v && v.httpStatusCode) || {}).httpStatusCode) || 0;
  const spent = word === 'usageLimitExceeded'; // Codex says it itself, whatever else the sentence names
  if (SUSPENDED_RE.test(msg)) {
    err.status = 403;
    err.accountSuspended = true;
    err.retryHopeless = true;
    err.human = true;
  } else if (!spent && (CREDIT_RE.test(msg) || http === 402)) {
    err.status = /\b403\b/.test(msg) ? 403 : 402;
    err.creditExhausted = true;
    err.retryHopeless = true;
    err.human = true;
  } else if (!spent && (signedOut || word === 'unauthorized' || http === 401 || SIGNIN_RE.test(msg))) {
    err.status = 401;
    err.code = 'provider_needs_signin';
    err.human = true;
    if (onSignedOut) onSignedOut();
  } else if (spent || limited || http === 429 || /429|rate limit|allowance|quota/i.test(msg) || cliNotices.LIMIT_RE.test(msg)) {
    err.status = 429;
    err.transient = true;
    const lim = cliNotices.classify(msg, { synthetic: true });
    if (spent || (lim && lim.kind === 'limit')) {
      const l = lim && lim.kind === 'limit' ? lim : { scope: 'account', resetAtMs: cliNotices.parseResetMs(msg) };
      err.subscriptionLimit = true;
      err.limitScope = l.scope;
      err.limitFamily = l.family || '';
      if (l.resetAtMs > Date.now()) { err.resetAtMs = l.resetAtMs; err.retryAfterMs = l.resetAtMs - Date.now(); }
      err.human = true;
    }
  } else if (!midTurn) {
    err.cliFailover = true;
  }
  return err;
}

/**
 * Did the user's Stop end this turn? A dropped connection ("read ECONNABORTED") or a program that crashed ("Aborted (core
 * dumped)") has the word in it too: those were shown as stopped, with no word on what happened.
 */
function wasStopped(err, signal) {
  if (signal && signal.aborted) return true;
  return Boolean(err) && (err.name === 'AbortError' || /^\s*(?:(?:this |the )?(?:operation|request) was )?aborted\.?\s*$/i.test(String(err.message || '')));
}

module.exports = { wasStopped, stripAnsi, plainError, isOutdatedCliError, refusesModel, classify };
