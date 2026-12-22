'use strict';
/**
 * Provider transports — speak each vendor's *native* wire format.
 *
 * Why not just use the OpenAI chat-completions shape for everything?
 * Because a subscription endpoint is not an API gateway. Anthropic's
 * `/v1/messages`, OpenAI's `responses` (what the ChatGPT subscription serves),
 * and Google's `cloudcode-pa` all differ in body shape, SSE event vocabulary,
 * and tool-call framing. Shoehorning them into `/chat/completions` produces
 * 404s at best and silently-mangled tool calls at worst.
 *
 * Contract
 * --------
 * Every adapter has the same signature as llm.chatCompletion and returns the
 * same internal message object:
 *
 *   chatCompletion(provider, messages, tools, onDelta, signal, maxTokensOverride)
 *     -> { role:'assistant', content, tool_calls:[{id,type,function:{name,arguments}}],
 *          finish_reason, usage }
 *
 * `onDelta(text, isReasoning)` streams visible text; reasoning text is passed
 * with the second argument so the UI can fold it instead of printing it.
 * `tool_calls[].function.arguments` is always a JSON *string*, matching what
 * the agent loop already parses.
 *
 * Verification honesty
 * --------------------
 * These adapters are used ONLY with an API key the owner pasted, against each
 * vendor's public API (api.anthropic.com, api.openai.com,
 * generativelanguage.googleapis.com, api.x.ai, api.z.ai). Subscription sign-ins
 * never come here: they run through the vendor's official CLI, which keeps its
 * own login (provider-oauth.resolve() always returns accessToken: '').
 * Formats follow the published API docs and are covered by unit tests.
 */

const { randomUUID } = require('node:crypto');

const _initialFetch = typeof fetch === 'function' ? fetch : null;
let _keepAliveDispatcher = null;
function undiciMatchesRuntime(runtime = process.versions && process.versions.undici, bundled) {
  try {
    const pkg = bundled || require('undici/package.json').version;
    const major = (v) => parseInt(String(v || ''), 10);
    return Number.isFinite(major(runtime)) && major(runtime) === major(pkg);
  } catch (_) { return false; }
}
function getKeepAliveDispatcher() {
  if (_keepAliveDispatcher !== null) return _keepAliveDispatcher || undefined;
  try {
    // An Agent from the npm `undici` package only plugs into the built-in fetch
    // when both share a major version: Electron 33 (Node 20) bundles undici 6,
    // matching ours, but Node 24+ bundles 7/8, whose fetch rejects a v6 Agent
    // ("invalid onError method") and every provider request fails. On a
    // mismatch, use the built-in fetch's own pool (it keeps connections alive too).
    if (!undiciMatchesRuntime()) { _keepAliveDispatcher = false; return undefined; }
    const { Agent } = require('undici');
    _keepAliveDispatcher = new Agent({
      keepAliveTimeout: 60000,
      keepAliveMaxTimeout: 300000,
      connections: 32,
      pipelining: 1,
      allowH2: true,
    });
    return _keepAliveDispatcher;
  } catch (_) {
    _keepAliveDispatcher = false;
    return undefined;
  }
}

function warmHttpEndpoint(baseURL) {
  try {
    const raw = String(baseURL || '').trim();
    if (!raw || !/^https?:\/\//i.test(raw)) return;
    if (globalThis.fetch !== _initialFetch) return;
    const u = new URL(raw);
    const dispatcher = getKeepAliveDispatcher();
    Promise.resolve(_initialFetch(u.origin, {
      method: 'HEAD',
      ...(dispatcher ? { dispatcher } : {}),
      signal: AbortSignal.timeout(1500),
    })).catch(() => {});
  } catch (_) {}
}

const DEFAULT_ANTHROPIC_BASE = 'https://api.anthropic.com';
const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_XAI_BASE = 'https://api.x.ai/v1';
const DEFAULT_ZAI_CODING_BASE = 'https://api.z.ai/api/coding/paas/v4';
const DEFAULT_ZAI_BASE = 'https://api.z.ai/api/paas/v4';
const OFFICIAL_USER_AGENT = 'akron-code/' + (() => { try { return require('../package.json').version; } catch (_) { return '1.7.0'; } })(); // follows the release

// Context windows + auto-compact budgets. Pure data module, no imports, so this
// does not create a cycle (and survives asar packing).
const catalog = require('./model-catalog');
const usageEstimator = require('./usage-estimator');

// Ask for the 1M beta once the request estimate passes Anthropic's default
// window with headroom for its tokenizer being a little finer than ours.
const LONG_CONTEXT_MIN_TOKENS = 190000;

/** No-op legacy shim retained for callers expecting setClientVersions(). */
function setClientVersions() {
  return {};
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

function trimBase(u) { return String(u || '').replace(/\/+$/, ''); }

/**
 * Yield the `data:` payload of each SSE event as a parsed object.
 * Tolerates CRLF, multi-line data blocks, `[DONE]`, and keep-alive comments.
 */
/**
 * Servers do not always label SSE: the ChatGPT Codex subscription endpoint
 * streams `event:`/`data:` frames with NO content-type header at all. Deciding
 * the parse strategy from `content-type` alone silently threw the whole answer
 * away (the frames were read as one JSON blob, parsed to null, and reported as
 * an empty success). Peek the first chunk, classify by its content, and replay
 * it so whichever parser runs still sees every byte.
 *
 * @returns {{stream: ReadableStream|null, isSse: boolean, empty: boolean}}
 */
const KEY_HEADER_RE = /^(x-api-key|x-goog-api-key|api-key|x-auth-token)$/i;
function carriesKeyHeader(h) {
  if (!h) return false;
  try {
    if (typeof h.forEach === 'function' && !Array.isArray(h)) { let hit = false; h.forEach((v, k) => { if (KEY_HEADER_RE.test(String(k))) hit = true; }); return hit; }
    if (Array.isArray(h)) return h.some((e) => Array.isArray(e) && KEY_HEADER_RE.test(String(e[0])));
    return Object.keys(h).some((k) => KEY_HEADER_RE.test(k));
  } catch (_) { return false; }
}
/**
 * fetch for requests that carry a key in a custom header (x-api-key, x-goog-api-key). undici drops
 * Authorization on a cross-origin redirect but keeps custom headers, so a 3xx to another host would carry
 * the key there. Redirects are handled by hand: the same origin is followed (key resent, up to 3 hops),
 * another origin is refused with a clear error. Requests without such a header behave as before.
 */
async function fetchNoKeyLeak(fn, url, options) {
  const f = fn || fetch;
  if (!options || !carriesKeyHeader(options.headers)) return f(url, options);
  let cur = String(url);
  let opts = { ...options, redirect: 'manual' };
  for (let hop = 0; hop < 4; hop++) {
    const res = await f(cur, opts);
    const st = Number(res && res.status);
    const loc = (st >= 300 && st < 400 && res.headers && typeof res.headers.get === 'function') ? res.headers.get('location') : null;
    if (!loc) return res;
    let next;
    try { next = new URL(loc, cur); } catch (_) { return res; }
    try { if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {}); } catch (_) {}
    if (next.origin !== new URL(cur).origin) {
      throw new Error('The provider redirected to another host (' + next.host + '); the API key was not sent there.');
    }
    if (st === 301 || st === 302 || st === 303) { opts = { ...opts }; opts.method = 'GET'; delete opts.body; }
    cur = next.href;
  }
  throw new Error('Too many redirects from the provider.');
}

async function fetchWithTimeout(url, options, label, customTimeoutMs = 0) {
  const timeoutMs = Number(process.env.HELIO_CONNECT_TIMEOUT_MS) || (Number(customTimeoutMs) > 0 ? Number(customTimeoutMs) : 120000);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { ctrl.abort(); } catch (_) {}
  }, timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  const parent = options && options.signal;
  const onParentAbort = () => { try { ctrl.abort(); } catch (_) {} };
  if (parent) {
    if (parent.aborted) { clearTimeout(timer); return fetch(url, options); }
    parent.addEventListener('abort', onParentAbort, { once: true });
  }
  const fn = (options && options.fetchImpl) || fetch;
  const fetchOpts = { ...options, signal: ctrl.signal };
  if (!fetchOpts.dispatcher && fn === _initialFetch) {
    const dispatcher = getKeepAliveDispatcher();
    if (dispatcher) fetchOpts.dispatcher = dispatcher;
  }
  let keepParentLink = false;
  try {
    const res = await fetchNoKeyLeak(fn, url, fetchOpts);
    // Keep Stop wired to `ctrl` while `res.body` streams so Stop mid-reply
    // immediately cancels the underlying socket; `openStream` / response cleanup
    // invokes `res._cleanupAbort()` when the body settles.
    if (parent && res && res.body) {
      keepParentLink = true;
      res._cleanupAbort = () => {
        try { parent.removeEventListener('abort', onParentAbort); } catch (_) {}
      };
    }
    return res;
  } catch (e) {
    if (timedOut && !(parent && parent.aborted)) {
      const err = new Error(`LLM ${label || 'provider'} connection timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.transient = true;
      err.isTimeout = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (parent && !keepParentLink) parent.removeEventListener('abort', onParentAbort);
  }
}

// Safety net for a stream that keeps the socket alive without ever finishing (hunt 53).
const STREAM_MAX_MS = 30 * 60 * 1000;

/**
 * Does a chunk of a streamed body carry any of the reply? Keep-alive traffic does not: SSE comment
 * lines (`: keep-alive`), `event: ping`, Anthropic's `data: {"type":"ping"}` frames, `id:`/`retry:`
 * fields and blank lines. The stall timer resets only on chunks that carry data, so a stream made of
 * pings alone ends with a stall error instead of hanging forever (hunt 53).
 */
function sseChunkCarriesData(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  for (const raw of s.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(':')) continue;
    if (/^event:\s*ping\s*$/i.test(line)) continue;
    if (/^(?:id|retry):/i.test(line)) continue;
    if (/^data:\s*\{\s*"type"\s*:\s*"ping"\s*\}\s*$/i.test(line)) continue;
    return true;
  }
  return false;
}

/**
 * What the first bytes of a 200 body are: 'sse', 'json', or '' when only whitespace and comment
 * lines have arrived (a keep-alive before the first event) and more bytes are needed to tell. A
 * first chunk of newlines alone used to read as JSON, so the whole SSE reply was parsed as one JSON
 * document, failed, and the real answer was lost to a retry (hunt 53).
 */
function sniffBodyKind(headText) {
  let s = String(headText || '').replace(/^\uFEFF/, '');
  for (;;) {
    s = s.replace(/^\s+/, '');
    if (!s.startsWith(':')) break;
    const nl = s.indexOf('\n');
    if (nl === -1) return '';
    s = s.slice(nl + 1);
  }
  if (s === '') return '';
  if (/^(?:event|data|id|retry)\s*:/.test(s)) return 'sse';
  // A JSON document: an object, an array, or a bare scalar (`null` from a gateway with no reply).
  return /^(?:[{\["]|-?\d|null\b|true\b|false\b)/.test(s) ? 'json' : 'sse';
}

async function openStream(res, signal) {
  const detachResAbort = () => {
    if (res && typeof res._cleanupAbort === 'function') {
      try { res._cleanupAbort(); } catch (_) {}
      res._cleanupAbort = null;
    }
  };
  const body = res && res.body;
  if (!body || typeof body.getReader !== 'function') {
    detachResAbort();
    return { stream: null, isSse: false, empty: true };
  }
  const reader = body.getReader();
  const stallMs = Number(process.env.HELIO_STREAM_STALL_MS) || 150000;
  const maxMs = Number(process.env.HELIO_STREAM_MAX_MS) || STREAM_MAX_MS;
  const openedAt = Date.now();
  let lastDataAt = openedAt; // last chunk that carried reply bytes (pings and comments do not count)
  const sniffDecoder = new TextDecoder();
  const noteChunk = (value) => {
    try { if (sseChunkCarriesData(sniffDecoder.decode(value, { stream: true }))) lastDataAt = Date.now(); } catch (_) { lastDataAt = Date.now(); }
  };

  let streamAbortHandler = null;
  const detachAll = () => {
    detachResAbort();
    if (signal && streamAbortHandler) {
      try { signal.removeEventListener('abort', streamAbortHandler); } catch (_) {}
      streamAbortHandler = null;
    }
  };

  const readWithGuards = () => {
    if (signal && signal.aborted) {
      try { reader.cancel().catch(() => {}); } catch (_) {}
      return Promise.reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
    }
    let stallTimer = null;
    const stallPromise = new Promise((_, reject) => {
      // Measured from the last chunk that carried data, not from the last read: pings must not
      // keep a dead reply open. The overall cap is the safety net behind that.
      const now = Date.now();
      const stallLeft = Math.max(1, stallMs - (now - lastDataAt));
      const totalLeft = Math.max(1, maxMs - (now - openedAt));
      const err = totalLeft < stallLeft
        ? Object.assign(new Error(`LLM stream ran for ${Math.round(maxMs / 60000)} min without finishing`), { transient: true, isTimeout: true })
        : Object.assign(new Error(`LLM stream stalled: no data for ${stallMs / 1000}s`), { transient: true });
      stallTimer = setTimeout(() => reject(err), Math.min(stallLeft, totalLeft));
      if (stallTimer && typeof stallTimer.unref === 'function') stallTimer.unref();
    });
    let onSigAbort = null;
    const abortPromise = signal ? new Promise((_, reject) => {
      onSigAbort = () => {
        try { reader.cancel().catch(() => {}); } catch (_) {}
        reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
      };
      signal.addEventListener('abort', onSigAbort, { once: true });
    }) : null;
    const races = abortPromise ? [reader.read(), stallPromise, abortPromise] : [reader.read(), stallPromise];
    return Promise.race(races).then((r) => {
      if (r && !r.done && r.value) noteChunk(r.value);
      return r;
    }).finally(() => {
      clearTimeout(stallTimer);
      if (signal && onSigAbort) {
        try { signal.removeEventListener('abort', onSigAbort); } catch (_) {}
      }
    });
  };

  // Read until the body's kind is known: leading whitespace and comment lines (a keep-alive sent
  // before the first event) decide nothing, so they are kept and replayed with the first real bytes.
  const firstChunks = [];
  const headDecoder = new TextDecoder();
  let headText = '';
  let kind = '';
  for (;;) {
    let r;
    try {
      r = await readWithGuards();
    } catch (e) {
      detachAll();
      if (signal && signal.aborted) throw e;
      try { reader.cancel().catch(() => {}); } catch (_) {}
      if (e && !e.transient && /ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR|terminated|socket hang up|network|fetch failed/i.test(String((e && (e.code || e.cause && e.cause.code)) || '') + ' ' + String(e && e.message || ''))) {
        try { e.transient = true; } catch (_) {}
      }
      throw e;
    }
    if (r.done) break;
    firstChunks.push(r.value);
    headText += headDecoder.decode(r.value, { stream: true });
    kind = sniffBodyKind(headText);
    if (kind) break;
  }
  if (!kind && !headText.trim()) {
    // EOF with nothing but whitespace: no reply at all.
    detachAll();
    return { stream: null, isSse: false, empty: true };
  }
  // EOF after comment lines only: an SSE stream that closed before its first event. Replayed as
  // such, so the caller raises its incomplete-stream error instead of committing an empty reply.
  const isSse = kind !== 'json';
  const stream = new ReadableStream({
    start(c) {
      for (const chunk of firstChunks) c.enqueue(chunk);
      if (signal) {
        streamAbortHandler = () => {
          try { reader.cancel().catch(() => {}); } catch (_) {}
          try { c.error(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })); } catch (_) {}
        };
        if (signal.aborted) streamAbortHandler();
        else signal.addEventListener('abort', streamAbortHandler, { once: true });
      }
    },
    async pull(c) {
      try {
        const resChunk = await readWithGuards();
        if (resChunk.done) {
          detachAll();
          c.close();
          return;
        }
        c.enqueue(resChunk.value);
      } catch (e) {
        detachAll();
        try { reader.cancel(e).catch(() => {}); } catch (_) {}
        c.error(e);
      }
    },
    cancel(reason) {
      detachAll();
      try { reader.cancel(reason).catch(() => {}); } catch (_) {}
    },
  });
  return { stream, isSse, empty: false };
}

async function* sseEvents(source, state) {
  const body = source && typeof source.getReader === 'function' ? source : (source && source.body);
  if (!body || typeof body.getReader !== 'function') return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const parseLine = (raw) => {
    const line = raw.replace(/\r$/, '');
    if (!line || line.startsWith(':') || !line.startsWith('data:')) return undefined;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') { if (state) state.doneSeen = true; return undefined; }
    if (!payload) return undefined;
    try { return JSON.parse(payload); } catch (_) { return undefined; }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        const obj = parseLine(raw);
        if (obj !== undefined) yield obj;
      }
    }
    buf += decoder.decode();
    for (const raw of buf.split('\n')) {
      const obj = parseLine(raw);
      if (obj !== undefined) yield obj;
    }
  } catch (e) {
    // A connection dropped mid-reply ("terminated", "other side closed") is transient for every
    // provider, not only the readers that wrap it themselves (Anthropic, OpenAI-compatible): mark it so
    // retry / failover run instead of the turn dying (re-hunt 42: Codex, Google, Grok, Z.ai).
    try { if (e && typeof e === 'object' && require('./reply-cut').isCutError(e)) { e.transient = true; e.replyCutStream = true; } } catch (_) {}
    throw e;
  } finally {
    try { reader.cancel().catch(() => {}); } catch (_) {}
  }
}

/** Read the whole body when the server ignored `stream: true`. */
async function readJsonBody(res) {
  const text = await res.text().catch(() => '');
  try { return JSON.parse(text); } catch (_) { return null; }
}

const TRANSPORT_LABEL = {
  anthropic: 'Claude',
  codex: 'ChatGPT',
  grok: 'Grok',
  google: 'Google Antigravity',
  antigravity: 'Google Antigravity',
  zai: 'Z.ai (GLM Coding Plan)',
};

function parseRetryAfterMs(res) {
  try {
    const getH = (k) => (res && res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
    const ra = getH('retry-after') || getH('x-ratelimit-reset-after');
    if (ra != null && String(ra).trim() !== '') {
      const secs = Number(ra);
      if (Number.isFinite(secs) && secs > 0) return { raw: String(ra), ms: Math.max(1000, Math.min(secs * 1000, 300000)) };
      const ts = Date.parse(String(ra));
      if (Number.isFinite(ts) && ts > Date.now()) {
        return { raw: String(ra), ms: Math.max(1000, Math.min(ts - Date.now(), 300000)) };
      }
    }
    const resetEpoch = Number(getH('x-ratelimit-reset'));
    if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
      const targetMs = resetEpoch > 1e12 ? resetEpoch : resetEpoch * 1000;
      if (targetMs > Date.now()) return { raw: String(resetEpoch), ms: Math.max(1000, Math.min(targetMs - Date.now(), 300000)) };
    }
  } catch (_) {}
  return { raw: null, ms: 0 };
}

function logRateLimitDiagnostic(entry) {
  try {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = process.env.AKRON_RATE_LOG_DIR || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'logs');
    // Same writer as the crash log: 0600, no links followed, rotated at 1 MB, keys scrubbed (fields capped first so
    // each line stays valid JSON under the 4000-character line cap).
    const capped = {};
    for (const [k, v] of Object.entries(entry || {})) capped[k] = typeof v === 'string' ? v.slice(0, 600) : v;
    require('./lifecycle').appendUncaughtLog(JSON.stringify({ t: new Date().toISOString(), ...capped }), path.join(dir, 'rate-limits.jsonl'));
  } catch (_) {}
}

/**
 * A 200 whose body is an error (`{"type":"error",...}`, `{"error":{...}}`, Gemini `{"error":{"code":503}}`)
 * or is not JSON at all used to come back as an empty success: a blank assistant turn, no retry.
 * Returns the provider error to throw, or null when the body is a normal reply.
 */
const TRANSIENT_BODY_RE = /overloaded|api_error|server_error|internal|unavailable|resource_exhausted|rate_?limit|too_many|capacity|timeout|timed out|deadline|busy|try again/i;
function jsonBodyError(label, data, text) {
  if (data == null || typeof data !== 'object') {
    const excerpt = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const err = new Error(`LLM ${label}: the provider sent a reply that is not readable JSON${excerpt ? ': ' + excerpt : ''}`);
    err.transient = true;
    return err;
  }
  const items = Array.isArray(data) ? data : [data];
  const bad = items.find((x) => x && typeof x === 'object' && (x.error || x.type === 'error'));
  if (!bad) return null;
  const e = bad.error && typeof bad.error === 'object' ? bad.error : { message: typeof bad.error === 'string' ? bad.error : '' };
  const typ = String(e.type || (typeof e.status === 'string' ? e.status : '') || (typeof e.code === 'string' ? e.code : '') || '');
  const numeric = [e.code, e.status, bad.status, bad.code].map(Number).find((n) => Number.isFinite(n) && n >= 100 && n < 600);
  const msg = String(e.message || bad.message || 'provider error');
  const err = new Error('LLM ' + (typ || label + ' error') + ': ' + msg.slice(0, 400));
  err.transient = (numeric !== undefined && (numeric >= 500 || numeric === 429 || numeric === 408)) || TRANSIENT_BODY_RE.test(typ + ' ' + msg);
  if (numeric !== undefined && numeric >= 400) err.status = numeric;
  if (typ) err.type = typ;
  return err;
}

/** A 200 with no body at all is a silent gateway failure, not an empty answer: a transient 502, so retry and
 * failover run as on the OpenAI-compatible path (re-hunt 43). Returning an empty "stop" ended the turn with
 * no reply and no error (hunt 60). */
function emptyReplyError(label) {
  return Object.assign(new Error(`LLM 502: ${label} returned an empty reply (no body)`), { status: 502, transient: true });
}

/** The stream ended cleanly but never sent its closing event: a cut reply, continued by chatWithFailover (reply-cut.js). */
function incompleteStreamError(label, message, startedAt, what) {
  return require('./reply-cut').cutError(new Error(`the stream ended without ${what || 'its closing event'}`), {
    startedAt, partialContent: message && message.content || '', label,
  });
}

function httpError(transport, res, text, meta = {}) {
  const body = String(text || '');
  // A 401 (or a 403 that names authentication) is a credential problem, not a
  // provider blip: retrying it five times burns ~37 s and blames the network.
  // Mark it so the agent loop stops at once and the composer asks for sign-in.
  const authBody = /authentication_error|invalid[_ ]?(?:token|grant|api[_ ]?key|credential)|oauth token|unauthori[sz]ed|not authenticated|token (?:has )?expired|sign ?in again/i.test(body);
  if (res.status === 401 || (res.status === 403 && authBody)) {
    const label = TRANSPORT_LABEL[transport] || 'This provider';
    const err = new Error(`${label} needs to be signed in again — open the model menu and choose Sign in.`);
    err.code = 'provider_needs_signin';
    err.human = true;
    err.status = res.status;
    err.transport = transport;
    err.body = body.slice(0, 400);
    return err;
  }
  const err = new Error('LLM ' + res.status + ': ' + body.slice(0, 400));
  err.status = res.status;
  err.transport = transport;
  // Which URL actually answered. A 404 is the one status where the banner is
  // otherwise undiagnosable: "model or endpoint does not exist" is true of a
  // wrong path, a gateway that never heard of the model, and a retired id, and
  // the body alone rarely says which. `Response.url` is the final URL after
  // redirects, so a proxy that rewrote the request is visible here too.
  if (res && typeof res.url === 'string' && res.url) err.endpoint = res.url;
  const parsedRa = parseRetryAfterMs(res);
  if (parsedRa.raw) err.retryAfter = parsedRa.raw;
  if (parsedRa.ms > 0) err.retryAfterMs = parsedRa.ms;
  if (res.status === 429) {
    err.rawBody = body.slice(0, 600);
    logRateLimitDiagnostic({
      status: 429,
      transport: String(transport || ''),
      model: String((meta && meta.model) || ''),
      oauthProvider: String((meta && meta.oauthProvider) || ''),
      endpoint: err.endpoint || '',
      retryAfter: parsedRa.raw || null,
      retryAfterMs: parsedRa.ms || 0,
      body: body.slice(0, 600),
    });
  }
  return err;
}

function sanitizeToolCallId(raw, fallbackSeq) {
  const clean = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  if (clean && /[A-Za-z0-9]/.test(clean)) return clean;
  return 'toolu_akron_' + (fallbackSeq || 1);
}

function newToolAcc(id, name) {
  // `unwireToolName` reverses the `x_` prefix added for Anthropic's tool-name
  // restriction, so the rest of the app always sees the real tool name.
  return { id: id || '', type: 'function', function: { name: unwireToolName(name) || '', arguments: '' } };
}

function pushToolArg(acc, frag) {
  if (frag == null) return;
  acc.function.arguments += typeof frag === 'string' ? frag : JSON.stringify(frag);
}

function toolDeltaPayload(acc) {
  const args = String((acc && acc.function && acc.function.arguments) || '');
  const lines = args ? (args.match(/\\n|\n/g) || []).length + 1 : 0;
  return {
    id: (acc && acc.id) || '',
    name: (acc && acc.function && acc.function.name) || '',
    argsPreview: args.slice(0, 360),
    argsTail: args.slice(-600),
    bytes: Buffer.byteLength(args, 'utf8'),
    lines,
  };
}

// ---------------------------------------------------------------------------
// Anthropic Messages API
//
// Live-verified. Two details are load-bearing and were both found the hard way:
// subscription traffic needs the `oauth-2025-04-20` beta header, and `x-api-key`
// is ignored on an OAuth token — it must be `Authorization: Bearer`.
// ---------------------------------------------------------------------------
const OFFICIAL_API_HOSTS = {
  anthropic: ['anthropic.com'],
  openai: ['openai.com'],
  google: ['googleapis.com'],
  grok: ['x.ai'],
  zai: ['z.ai', 'bigmodel.cn'],
};
function baseUrlIsOfficial(baseURL, label) {
  const raw = String(baseURL || '').trim();
  if (!raw) return true;
  let host = '';
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw).hostname.toLowerCase().replace(/\.$/, ''); } catch (_) { return false; }
  const allowed = OFFICIAL_API_HOSTS[label] || [];
  return allowed.some((h) => host === h || host.endsWith('.' + h));
}

function assertOfficialApiKey(provider, envVarNames, label) {
  const explicitKey = String((provider && provider.apiKey) || '').trim();
  const tok = String((provider && provider.accessToken) || '').trim();
  if ((provider && (provider.oauth || provider.oauthProvider)) && !explicitKey) {
    const err = new Error(`Subscription models for ${label} must run through the official CLI runner, not direct OAuth HTTPS transport.`);
    err.code = 'cli_transport_required';
    throw err;
  }
  if (/^sk-ant-oat/i.test(explicitKey || tok)) {
    const err = new Error('Anthropic subscription OAuth tokens cannot be sent via direct HTTPS transport; use Claude Code CLI mode or an official x-api-key.');
    err.code = 'cli_transport_required';
    throw err;
  }
  if (explicitKey) return explicitKey;
  // Environment fallback only for the vendor's own API host: a custom baseURL
  // (gateway, proxy, third-party compatible server) must never get the vendor key.
  if (!baseUrlIsOfficial(provider && provider.baseURL, label)) return '';
  for (const name of (envVarNames || [])) {
    const val = String(process.env[name] || '').trim();
    if (val) return val;
  }
  return '';
}

function formatResetIn(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const mins = Math.round((t - Date.now()) / 60000);
  const at = new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (mins <= 0) return at;
  if (mins < 90) return `${at}, in ${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `${at}, in ${hrs} h`;
  return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * Turn a Claude subscription 429 into a fact instead of a guess. The compliant source of a plan's
 * allowance is the official CLI's own `rate_limit_event`, which plan-usage.js keeps per account
 * (<AUTOBOT_HOME>/plan-usage.json); no sign-in token is read and no private endpoint is called.
 * Returns "the Claude plan's 5-hour allowance is 100% used (resets 2:30 AM, in 40 min); ..." or ''.
 * Never throws and never waits on the network, so the 429 keeps its status for backoff and failover.
 * Hunt 53: the function had been dropped with the OAuth transport while its call stayed, so every
 * Anthropic 429 threw a ReferenceError (no status, not transient) and the backoff ladder never ran.
 */
function claudeAllowanceHint(provider) {
  try {
    const p = provider && typeof provider === 'object' ? provider : {};
    const account = String(p.oauthProvider || p.id || '').trim();
    const vendor = account.split(':')[0].toLowerCase();
    const subscription = Boolean(p.oauth || p.oauthProvider || p.cliMode || p.transport === 'cli');
    if (!subscription || !/^(?:claude|anthropic)/.test(vendor)) return '';
    const planUsage = require('./plan-usage');
    let rows = [];
    try { rows = JSON.parse(require('fs').readFileSync(planUsage.file(), 'utf8')); } catch (_) { rows = []; }
    if (!Array.isArray(rows)) return '';
    const claudeRow = (r) => r && typeof r.account === 'string' && Array.isArray(r.windows) && /^claude/i.test(r.account.split(':')[0]);
    const row = rows.find((r) => claudeRow(r) && r.account === account) || rows.find(claudeRow);
    if (!row) return '';
    const now = Date.now();
    const wins = row.windows.filter((w) => w && Number.isFinite(Number(w.used)) && !(w.resetAtMs && w.resetAtMs <= now));
    if (!wins.length) return '';
    const spentWin = (w) => w.status === 'rejected' || Number(w.used) >= 0.995;
    const hit = wins.find(spentWin) || wins.slice().sort((a, b) => Number(b.used) - Number(a.used))[0];
    const pct = spentWin(hit) ? 100 : Math.max(0, Math.min(100, Math.round(Number(hit.used) * 100)));
    const label = hit.key === 'five_hour' ? '5-hour' : String(hit.name || hit.key || 'plan').trim();
    const when = hit.resetAtMs ? formatResetIn(new Date(Number(hit.resetAtMs)).toISOString()) : '';
    let hint = `the Claude plan's ${label} allowance is ${pct}% used${when ? ` (resets ${when})` : ''}`;
    if (pct >= 100) hint += '; send this request again after the reset — nothing in the conversation is lost';
    return hint;
  } catch (_) {
    return '';
  }
}

function anthropicAuth(provider) {
  const apiKey = assertOfficialApiKey(provider, ['ANTHROPIC_API_KEY'], 'anthropic');
  return {
    oauth: false,
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'anthropic-version': '2023-06-01',
      'x-api-key': apiKey,
      'user-agent': OFFICIAL_USER_AGENT,
    },
  };
}

/**
 * Convert the internal OpenAI-ish transcript into Anthropic blocks.
 * System prompts are hoisted; tool results become user `tool_result` blocks;
 * assistant tool calls become `tool_use` blocks. Consecutive same-role turns are
 * merged because Anthropic rejects two adjacent user messages.
 */
// Merging adjacent same-role turns drops a text block equal to the one before it only when it is an
// injected copy: the same block, a block from the same message (object or id), a message flagged
// injected / synthetic / duplicate, or an "[auto-continue]" nudge (the same rule sanitizeHistory uses).
// Equal text from two real messages ("Done." twice, a user who sends "continue" twice) is kept.
function concatDedupBlocks(prevBlocks, nextBlocks, blockSource) {
  const out = Array.isArray(prevBlocks) ? prevBlocks.slice() : [];
  const srcOf = (b) => (blockSource && b && typeof b === 'object' ? blockSource.get(b) : undefined);
  for (const b of (Array.isArray(nextBlocks) ? nextBlocks : [])) {
    const prev = out[out.length - 1];
    if (b && b.type === 'text' && prev && prev.type === 'text' && String(prev.text || '') === String(b.text || '')) {
      const sb = srcOf(b);
      const sp = srcOf(prev);
      const sameSource = !!(sb && sp && (sb === sp || (sb.id != null && sb.id === sp.id)));
      const flagged = !!(sb && (sb.injected === true || sb.synthetic === true || sb.duplicate === true));
      if (b === prev || sameSource || flagged || /^\s*\[auto-continue\]/.test(String(b.text || ''))) continue;
    }
    out.push(b);
  }
  return out;
}

function toAnthropicBody(provider, messages, tools, maxTokens) {
  // Item 72 (c)+(e): stable cached prefix (anthropic-cache.js).
  const ac = require('./anthropic-cache');
  const freeze = ac.frozenPrefixOn();
  const turnVolatile = [];
  const seenFiles = new Set();
  const attachBlocks = new WeakSet();
  // A user text with attached files: the files go first as their own block (a file
  // sent again with the same content becomes a pointer), the typed words after.
  const userTextBlocks = (text) => {
    if (!freeze) return [{ type: 'text', text }];
    const sp = ac.splitAttachment(text);
    if (!sp.files) return [{ type: 'text', text }];
    const fb = { type: 'text', text: ac.dedupFiles(sp.files, seenFiles) };
    attachBlocks.add(fb);
    return sp.typed.trim() ? [fb, { type: 'text', text: sp.typed }] : [fb];
  };
  // Hunt 61: Claude 4.7+ and 5.x take another request shape (claudeGeneration below).
  const gen = claudeGeneration(provider && provider.model);
  const systemParts = [];
  const rawMsgs = [];
  const rawToCleanId = new Map();
  let idSeq = 0;
  // Which transcript message each block came from: lets concatDedupBlocks tell an injected copy of a
  // message from two real messages that happen to say the same thing.
  const blockSource = new WeakMap();
  let curSource = null;

  const pushMsg = (role, content) => {
    if (curSource) for (const b of content) if (b && typeof b === 'object') blockSource.set(b, curSource);
    const last = rawMsgs[rawMsgs.length - 1];
    if (last && last.role === role) last.content = concatDedupBlocks(last.content, content, blockSource);
    else rawMsgs.push({ role, content });
  };

  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    curSource = m;
    const role = m.role || 'user';
    if (role === 'system' || role === 'developer') {
      if (typeof m.content === 'string' && m.content) {
        if (freeze) {
          const sp = ac.splitVolatileSystem(m.content);
          if (sp.stable.trim()) systemParts.push({ type: 'text', text: sp.stable });
          turnVolatile.push(...sp.volatile);
        } else {
          systemParts.push({ type: 'text', text: m.content });
        }
      }
      continue;
    }
    if (role === 'tool') {
      const rawId = m.tool_call_id || m.toolCallId || '';
      const mappedId = rawId ? (rawToCleanId.get(rawId) || sanitizeToolCallId(rawId, ++idSeq)) : '';
      const block = {
        type: 'tool_result',
        tool_use_id: mappedId || sanitizeToolCallId('', ++idSeq),
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content == null ? '' : m.content),
      };
      if (m.is_error || m.isError) block.is_error = true;
      pushMsg('user', [block]);
      continue;
    }
    if (role === 'assistant') {
      const blocks = [];
      // Claude 4.7+/5.x: a thinking block is bound to the exact conversation before it, and Akron rewrites
      // the newest user message on every request (turn context), so a replayed block is a 400. Leaving
      // all of them out is valid there.
      const canReplayThinking = !gen.adaptive && Array.isArray(m._anthropicThinkingBlocks) && m._anthropicThinkingBlocks.length > 0;
      if (canReplayThinking) {
        for (const tb of m._anthropicThinkingBlocks) {
          if (!tb || typeof tb !== 'object') continue;
          if (tb.type === 'thinking' && tb.thinking && tb.signature) {
            blocks.push({ type: 'thinking', thinking: tb.thinking, signature: tb.signature });
          } else if (tb.type === 'redacted_thinking' && tb.data) {
            blocks.push({ type: 'redacted_thinking', data: tb.data });
          }
        }
      }
      if (typeof m.content === 'string' && m.content) blocks.push({ type: 'text', text: m.content });
      else if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (p && typeof p.text === 'string' && p.text) blocks.push({ type: 'text', text: p.text });
        }
      }
      for (const tc of m.tool_calls || []) {
        let input = {};
        try {
          const parsed = typeof (tc.function && tc.function.arguments) === 'object'
            ? tc.function.arguments
            : JSON.parse((tc.function && tc.function.arguments) || '{}');
          input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch (_) { input = {}; }
        const rawId = tc.id || '';
        const cleanId = sanitizeToolCallId(rawId, ++idSeq);
        if (rawId) rawToCleanId.set(rawId, cleanId);
        blocks.push({ type: 'tool_use', id: cleanId, name: wireToolName((tc.function && tc.function.name) || tc.name || 'tool'), input });
      }
      if (blocks.length) pushMsg('assistant', blocks);
      continue;
    }
    // user
    if (typeof m.content === 'string') {
      if (m.content || !(m.tool_calls && m.tool_calls.length)) pushMsg('user', m.content ? userTextBlocks(m.content) : [{ type: 'text', text: m.content }]);
    } else if (Array.isArray(m.content)) {
      const blocks = [];
      for (const p of m.content) {
        if (typeof p === 'string') blocks.push(...userTextBlocks(p));
        else if (p && typeof p.text === 'string') blocks.push(...(p.text ? userTextBlocks(p.text) : [{ type: 'text', text: p.text }]));
        else if (p && p.type === 'image' && p.source) blocks.push(p);
        else if (p && p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string') {
          const dm = /^data:([^;]+);base64,(.+)$/.exec(p.image_url.url);
          if (dm) blocks.push({ type: 'image', source: { type: 'base64', media_type: dm[1], data: dm[2] } });
          else blocks.push({ type: 'image', source: { type: 'url', url: p.image_url.url } });
        }
      }
      if (blocks.length) pushMsg('user', blocks);
    }
  }

  // Anthropic invariant: every `tool_result` in a user message must match a
  // `tool_use.id` in the immediately preceding assistant message, and every
  // `tool_use` in an assistant message (followed by further turns) must have
  // a matching `tool_result` in the immediately next user message.
  const out = [];
  for (let i = 0; i < rawMsgs.length; i++) {
    const cur = { role: rawMsgs[i].role, content: rawMsgs[i].content.slice() };
    const prev = out[out.length - 1];
    const prevToolIds = new Set(
      prev && prev.role === 'assistant'
        ? prev.content.filter((b) => b && b.type === 'tool_use' && b.id).map((b) => b.id)
        : []
    );

    if (cur.role === 'user') {
      cur.content = cur.content.map((b) => {
        if (b && b.type === 'tool_result' && !prevToolIds.has(b.tool_use_id)) {
          const txt = typeof b.content === 'string' ? b.content : JSON.stringify(b.content == null ? '' : b.content);
          return { type: 'text', text: '[Tool output]: ' + txt };
        }
        return b;
      });
      if (prevToolIds.size) {
        const answered = new Set(cur.content.filter((b) => b && b.type === 'tool_result').map((b) => b.tool_use_id));
        const missing = [...prevToolIds].filter((id) => !answered.has(id));
        if (missing.length) {
          cur.content = missing.map((id) => ({ type: 'tool_result', tool_use_id: id, content: '(no output)' })).concat(cur.content);
        }
      }
    } else if (prevToolIds.size) {
      out.push({
        role: 'user',
        content: [...prevToolIds].map((id) => ({ type: 'tool_result', tool_use_id: id, content: '(interrupted)' })),
      });
    }

    const last = out[out.length - 1];
    if (last && last.role === cur.role) last.content = concatDedupBlocks(last.content, cur.content, blockSource);
    else if (cur.content.length) out.push(cur);
  }

  const wantMax = Number(maxTokens) > 0 ? Number(maxTokens) : 32000;
  const rLevel = String((provider && provider.reasoningLevel) || '').toLowerCase();
  const thinkingBudgets = { low: 2048, medium: 8192, high: 16384, xhigh: 16384, max: 16384 };
  const supportsThinking = anthropicSupportsThinking(provider && provider.model);
  // Only enable Anthropic extended thinking when all prior assistant tool-use turns either don't exist
  // or carry signed thinking blocks; otherwise Anthropic rejects unsigned prior turns with 400.
  const hasUnsignedToolTurn = out.some((bm) => bm.role === 'assistant'
    && Array.isArray(bm.content)
    && bm.content.some((b) => b && b.type === 'tool_use')
    && !bm.content.some((b) => b && (b.type === 'thinking' || b.type === 'redacted_thinking')));
  const budgetTokens0 = (!gen.adaptive && !provider._disableThinking && supportsThinking && thinkingBudgets[rLevel] && !hasUnsignedToolTurn)
    ? thinkingBudgets[rLevel]
    : 0;
  const outCap = anthropicOutputCap(provider.model);
  const wantCapped = outCap ? Math.min(wantMax, outCap) : wantMax;
  let budgetTokens = budgetTokens0;
  let maxTok = budgetTokens ? Math.max(wantCapped, budgetTokens + 4096) : wantCapped;
  if (outCap && maxTok > outCap) {
    // The model cannot emit budget+4096: shrink the thinking budget, or drop it.
    maxTok = outCap;
    budgetTokens = outCap - 4096 >= 1024 ? Math.min(budgetTokens, outCap - 4096) : 0;
  }
  const shape = gen.adaptive ? adaptiveThinkingShape(gen, provider, rLevel, wantMax) : null;
  if (shape) maxTok = outCap ? Math.min(shape.maxTokens, outCap) : shape.maxTokens;
  const body = {
    model: provider.model,
    max_tokens: maxTok,
    stream: true,
    messages: out,
  };
  if (budgetTokens) {
    body.thinking = { type: 'enabled', budget_tokens: budgetTokens };
  }
  if (shape && shape.thinking) body.thinking = shape.thinking;
  if (shape && shape.effort) body.output_config = { effort: shape.effort };
  if (systemParts.length) body.system = systemParts;
  if (tools && tools.length) {
    body.tools = tools.map((t) => {
      const fn = t.function || t;
      return {
        name: wireToolName(fn.name),
        description: fn.description || '',
        input_schema: fn.parameters || { type: 'object', properties: {} },
      };
    });
  }
  // Prompt caching (item 72): up to 4 breakpoints - the tools, the system text, the
  // newest large attached file, and the last user message - each only when the part
  // is large enough to be cacheable (>= 1024 chars). TTL (anthropic-cache.js): 1 hour
  // for the stable part and for the history at the start of a user turn, so a pause
  // of 5-60 minutes between turns still reads the cache; 5 minutes inside a turn.
  // Longer TTLs always come before shorter ones, as the API requires.
  try {
    const mode = ac.ttlMode();
    let lastRaw = null;
    for (let i = (messages || []).length - 1; i >= 0; i--) { const r = messages[i] && messages[i].role; if (r && r !== 'system' && r !== 'developer') { lastRaw = messages[i]; break; } }
    const turnStart = Boolean(lastRaw && lastRaw.role === 'user');
    const longTtl = mode === '5m' ? '5m' : '1h';
    const tailTtl = mode === 'auto' ? (turnStart ? '1h' : '5m') : mode;
    if (body.tools && body.tools.length && JSON.stringify(body.tools).length >= 1024) {
      body.tools[body.tools.length - 1] = { ...body.tools[body.tools.length - 1], cache_control: ac.cc(longTtl) };
    }
    if (body.system && body.system.length && JSON.stringify(body.system).length >= 1024) {
      body.system[body.system.length - 1] = { ...body.system[body.system.length - 1], cache_control: ac.cc(longTtl) };
    }
    if (body.messages && body.messages.length && JSON.stringify(body.messages).length >= 1024) {
      let tailAt = null;
      for (let i = body.messages.length - 1; i >= 0; i--) {
        const bm = body.messages[i];
        if (bm && bm.role === 'user' && Array.isArray(bm.content) && bm.content.length) {
          const lastIdx = bm.content.length - 1;
          bm.content[lastIdx] = { ...bm.content[lastIdx], cache_control: ac.cc(tailTtl) };
          tailAt = bm.content[lastIdx];
          break;
        }
      }
      // The newest large attached file gets its own breakpoint, so a prompt edited and
      // sent again (or a long tool loop after it) still reads the file from the cache.
      done: for (let i = body.messages.length - 1; i >= 0; i--) {
        const bm = body.messages[i];
        if (!bm || bm.role !== 'user' || !Array.isArray(bm.content)) continue;
        for (let k = bm.content.length - 1; k >= 0; k--) {
          const b = bm.content[k];
          if (attachBlocks.has(b) && b !== tailAt && String(b.text || '').length >= 4096) {
            bm.content[k] = { ...b, cache_control: ac.cc(longTtl) };
            break done;
          }
        }
      }
    }
  } catch (_) {}
  // The per-turn blocks cut out of the system text go after the last breakpoint:
  // the end of the newest user message (or, if the transcript ends on an assistant
  // turn, the end of the system text).
  if (turnVolatile.length) {
    const text = ac.turnContextBlock(turnVolatile);
    const lastMsg = body.messages[body.messages.length - 1];
    if (lastMsg && lastMsg.role === 'user' && Array.isArray(lastMsg.content)) lastMsg.content.push({ type: 'text', text });
    else (body.system || (body.system = [])).push({ type: 'text', text });
  }
  // Deliberately no `temperature`: the subscription path does not accept it the
  // way the public API does, and Claude Code itself never sends one.
  return body;
}

// ── Tool-name wire safety ───────────────────────────────────────────────────
// Anthropic's subscription (OAuth) endpoint rejects a tool whose name begins
// `mcp_` followed by a letter/digit, and returns a *billing* error
// ("Third-party apps now draw from your extra usage…") that says nothing about
// tools. Measured against the live endpoint:
//   mcp_probe / mcp_find_tools / mcp_a → 400      mcp__srv__tool → 200
//   MCP_probe / find_mcp_tools / mcp-1 → 200      mcp (bare)     → 200
// So `tools[].name` is sanitised on the way out and un-mapped on the way back,
// which keeps dispatch by name working and makes the class unrepeatable.
const UNSAFE_TOOL_NAME = /^mcp_[A-Za-z0-9]/;
function wireToolName(name) {
  const s = String(name || '');
  return UNSAFE_TOOL_NAME.test(s) ? 'x_' + s : s;
}
function unwireToolName(name) {
  const s = String(name || '');
  return s.startsWith('x_mcp_') ? s.slice(2) : s;
}

// Reduce first-party, Bedrock (`anthropic.`, `us.anthropic.`, `-v1:0`) and Vertex
// (`@20240229`) spellings of a Claude id to the bare first-party form.
function normalizeClaudeId(model) {
  return String(model || '').trim().toLowerCase()
    .replace(/^(?:[a-z]{2,4}\.)?anthropic\./, '')
    .replace(/@[a-z0-9-]*$/, '')
    .replace(/-v\d+(?::\d+)?$/, '');
}

/**
 * Which request shape a Claude id takes (Hunt 61, Anthropic's docs).
 *   adaptive:  Claude 4.7+ and 5.x. `thinking: {type:'enabled', budget_tokens}` and temperature/top_p/top_k
 *              are a 400; depth is `thinking: {type:'adaptive'}` with `output_config.effort`.
 *   thinksByDefault: 5.x thinks when the request says nothing, and thinking counts towards max_tokens.
 *   canDisable: `thinking: {type:'disabled'}` is accepted (Opus 5, Sonnet 5, Haiku 5.x; a 400 on
 *              Opus/Sonnet 5.5+ and every Fable/Mythos, where low effort is the least thinking there is).
 * Reads first-party, Bedrock, Vertex and gateway (`anthropic/claude-opus-5.6`) spellings.
 */
function claudeGeneration(model) {
  const m = normalizeClaudeId(String(model || '').replace(/^.*\//, '')).replace(/(\d)\.(?=\d)/g, '$1-');
  const v = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?/.exec(m);
  if (!v) return { adaptive: false, thinksByDefault: false, canDisable: false };
  const major = Number(v[2]);
  const minor = Number(v[3] || 0);
  const five = major >= 5;
  return {
    adaptive: five || (major === 4 && minor >= 7),
    thinksByDefault: five,
    canDisable: five && (v[1] === 'haiku' || ((v[1] === 'opus' || v[1] === 'sonnet') && major === 5 && minor < 5)),
  };
}

// Thinking, effort and max_tokens for a Claude 4.7+/5.x request. A picked level becomes the effort. A call
// that wants no thinking (`_disableThinking`), or a short helper call (a 32-token classifier, a 300-token
// commit message), must not have its few tokens eaten by thinking: the reply came back empty.
function adaptiveThinkingShape(gen, provider, level, wantMax) {
  const room = { low: 2048, medium: 8192, high: 16384, xhigh: 32768, max: 32768 };
  const picked = room[level] ? level : '';
  const quiet = Boolean(provider._disableThinking) || (!picked && wantMax < 2048);
  if (quiet) {
    if (!gen.thinksByDefault) return { maxTokens: wantMax };
    if (gen.canDisable) return { thinking: { type: 'disabled' }, maxTokens: wantMax };
    return { effort: 'low', maxTokens: Math.max(wantMax, Math.min(wantMax + 4096, 8192)) };
  }
  if (picked) return { thinking: { type: 'adaptive', display: 'summarized' }, effort: picked, maxTokens: Math.max(wantMax, room[picked] + 4096) };
  return { maxTokens: gen.thinksByDefault ? Math.max(wantMax, 8192) : wantMax };
}

// Extended thinking: Claude 3.7 Sonnet and the 4+ families. Not 3.5 Sonnet, not any claude-3 haiku/opus.
function anthropicSupportsThinking(model) {
  const m = normalizeClaudeId(model);
  return /^claude-(?:opus|sonnet|haiku|fable|mythos)-(?:[4-9]|\d{2,})(?!\d)|^claude-3-7-sonnet(?![a-z0-9])/.test(m);
}

// Caps learned from a 400 that stated the real limit; keyed by normalised model id.
const learnedOutputCaps = new Map();

// Known per-model output ceilings for models that cannot emit the 32k default.
function anthropicOutputCap(model) {
  const m = normalizeClaudeId(model);
  if (learnedOutputCaps.has(m)) return learnedOutputCaps.get(m);
  if (/claude-3-(?:haiku|opus)(?![a-z0-9])|claude-3-sonnet(?![a-z0-9])/.test(m)) return 4096;
  if (/claude-3-5-(?:haiku|sonnet)(?![a-z0-9])/.test(m)) return 8192;
  if (/claude-opus-4(?:-[01])?(?:-2025\d*|-latest)?$/.test(m)) return 32000;
  return 0;
}

// Pull the allowed output limit out of a "max_tokens too large" 400 message, else halve.
function anthropicStepDownMax(current, text) {
  const t = String(text || '');
  const m = t.match(/max_tokens\s*:\s*\d+\s*>\s*(\d+)/i)
    || t.match(/(?:maximum|max(?:imum)? allowed|limit|at most|<=)[^0-9]{0,40}(\d{3,7})/i);
  const n = m ? Number(m[1]) : 0;
  const next = n >= 256 && n < current ? n : Math.floor(current / 2);
  return next >= 256 ? next : 0;
}

function anthropicFinish(stop) {
  if (stop === 'tool_use') return 'tool_calls';
  // A reply cut by the output cap or by the context window is unfinished, not an answer.
  if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') return 'length';
  // `pause_turn`: the server paused a long turn (server tools) and expects it to be sent back to
  // continue. Treating it as 'stop' committed a half-done turn as the final answer.
  if (stop === 'pause_turn') return 'length';
  if (stop === 'refusal') return 'content_filter';
  return 'stop';
}

/**
 * An in-stream Anthropic `error` event. overloaded_error / api_error / rate_limit_error are worth a
 * retry or failover (a mid-stream rate limit used to end the turn); everything else is final.
 */
function anthropicStreamError(ev) {
  const e = (ev && ev.error && typeof ev.error === 'object') ? ev.error : {};
  const typ = String(e.type || '');
  const err = jsonBodyError('anthropic', { type: 'error', error: { ...e, type: typ || 'error', message: e.message || 'provider error' } })
    || new Error('LLM ' + (typ || 'error') + ': ' + (e.message || 'provider error'));
  if (typ === 'rate_limit_error') { err.transient = true; err.status = 429; }
  else if (typ === 'overloaded_error') { err.transient = true; if (!err.status) err.status = 529; }
  else if (typ === 'api_error') { err.transient = true; if (!err.status) err.status = 500; }
  return err;
}

async function anthropicChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  const base = trimBase(provider.baseURL || DEFAULT_ANTHROPIC_BASE);
  const { headers } = anthropicAuth(provider);
  const body = toAnthropicBody(provider, messages, tools, maxTokensOverride || provider.maxTokens);
  let payload = JSON.stringify(body);
  const model = String(provider.model || body.model || '');
  // Same key derivation llm.js uses to resolve the budget, so a demotion made
  // here is the number the next turn actually compacts against.
  const providerId = String(provider.oauthProvider || '').split(':')[0]
    || provider.id || provider.transport || 'anthropic';

  // 1M-token beta. Sent only when the request genuinely needs more than the
  // default 200k window and the id is one Anthropic serves at 1M. Sending it on
  // a small turn buys nothing and can trip a stricter entitlement check; not
  // sending it on a 300k-token turn guarantees a 400.
  const estTokens = catalog.tokensForChars(payload.length);
  const bigTurn = estTokens > LONG_CONTEXT_MIN_TOKENS;
  const longBeta = catalog.supportsLongContext(model) && bigTurn;
  const shortBeta = headers['anthropic-beta'] || '';
  if (longBeta) {
    headers['anthropic-beta'] = shortBeta ? (shortBeta + ',' + catalog.LONG_CONTEXT_BETA) : catalog.LONG_CONTEXT_BETA;
  }

  const connectTimeoutMs = (body.thinking || /(opus|fable|sonnet|pro)/i.test(model)) ? 180000 : 120000;
  const requestStartedAt = Date.now();
  const post = (hdrs) => fetchWithTimeout(base + '/v1/messages', {
    method: 'POST', headers: hdrs, body: payload, signal,
  }, 'anthropic', connectTimeoutMs);

  let res = await post(headers);
  let thinkingDropped = false;
  let stepLearn = null;
  const detachResAbort = (r) => {
    if (r && typeof r._cleanupAbort === 'function') {
      try { r._cleanupAbort(); } catch (_) {}
      r._cleanupAbort = null;
    }
  };
  // One bounded classify-and-retry loop (max 3 retries in all). Each 400 body is
  // read once (via clone, so an unclassified one still reaches the generic error
  // path below) and routed: context/max_tokens/budget step-downs, thinking
  // rejections, or a long-context beta the account is not entitled to. Chained
  // cases (a step-down answered by a thinking 400) are handled by the next pass.
  let reqHeaders = headers;
  let betaDemoted = false;
  for (let retries = 0; retries < 3 && !res.ok && res.status === 400; retries++) {
    let peek = '';
    try { peek = await res.clone().text(); } catch (_) {}
    const fixThinking = (next) => {
      if (body.thinking && body.thinking.budget_tokens >= next) {
        const nb = Math.min(body.thinking.budget_tokens, next - 1024);
        if (nb >= 1024) body.thinking = { ...body.thinking, budget_tokens: nb };
        else { delete body.thinking; thinkingDropped = true; }
      }
    };
    const ctx = peek.match(/(\d+)\s*\+\s*(\d+)\s*>\s*(\d+)/);
    let changed = false;
    if (body.max_tokens > 256 && /max_tokens/i.test(peek) && /context (?:limit|window|length)|input length/i.test(peek) && ctx) {
      // Context overflow: the prompt plus max_tokens does not fit. Size the reply to what is left.
      const next = Math.max(1024, Number(ctx[3]) - Number(ctx[1]) - 256);
      if (next < body.max_tokens) { body.max_tokens = next; fixThinking(next); changed = true; }
    } else if (body.max_tokens > 256 && body.thinking && body.thinking.budget_tokens && /budget_tokens/i.test(peek) && /max_tokens/i.test(peek) && /greater|less|must be/i.test(peek)) {
      // Thinking budget not below max_tokens: lower the budget, never the reply size.
      const nb = Math.min(Number(body.thinking.budget_tokens) || 0, body.max_tokens - 1024);
      if (nb >= 1024) body.thinking = { ...body.thinking, budget_tokens: nb };
      else { delete body.thinking; thinkingDropped = true; }
      changed = true;
    } else if (body.max_tokens > 256 && /max_tokens|max_output|output (?:token|limit)/i.test(peek) && /too large|exceed|greater|maximum|limit|>/i.test(peek)
      && !/budget_tokens/i.test(peek)) {
      const next = anthropicStepDownMax(body.max_tokens, peek);
      if (next) {
        const explicit = /max_tokens\s*:\s*\d+\s*>\s*(\d+)/i.test(peek);
        body.max_tokens = next;
        fixThinking(next);
        changed = true;
        const learnKey = explicit ? normalizeClaudeId(model) : null;
        if (learnKey) stepLearn = { key: learnKey, next };
      }
    }
    const hasThinkBlock = (bm) => bm.role === 'assistant' && Array.isArray(bm.content) && bm.content.some((b) => b && /^(?:redacted_)?thinking$/.test(b.type));
    if (!changed && (body.thinking || body.output_config || body.messages.some(hasThinkBlock)) && /thinking|signature|budget_tokens|redacted_thinking|output_config|\beffort\b/i.test(peek)) {
      if (body.thinking && body.thinking.type !== 'disabled') thinkingDropped = true;
      delete body.thinking;
      delete body.output_config;
      // Hunt 61: a refused signature is refused with thinking off too: the old blocks go as well.
      for (const bm of body.messages) if (hasThinkBlock(bm)) bm.content = bm.content.filter((b) => !(b && /^(?:redacted_)?thinking$/.test(b.type)));
      body.messages = body.messages.filter((bm) => !Array.isArray(bm.content) || bm.content.length);
      changed = true;
    }
    let peekMsg = '';
    try { const pj = JSON.parse(peek); peekMsg = String((pj && pj.error && pj.error.message) || (pj && pj.message) || ''); } catch (_) {}
    if (!changed && longBeta && !betaDemoted
      && /long[- ]context|context-1m|\bbeta\b|prompt is too long|not (?:available|entitled)/i.test(peekMsg)) {
      // The endpoint refused a turn sized for a window larger than the default:
      // the beta is not entitled, or the model does not serve the 1M its catalog
      // advertises. Drop the beta, record the honest window for the session, and
      // send once more; the agent loop then compacts against a real ceiling.
      betaDemoted = true;
      catalog.demote(providerId, model, catalog.SHORT_CONTEXT_WINDOW);
      reqHeaders = { ...headers, 'anthropic-beta': shortBeta };
      changed = true;
    }
    if (!changed) break;
    detachResAbort(res);
    payload = JSON.stringify(body);
    res = await post(reqHeaders);
    if (res.ok && stepLearn) {
      // Remember the stated ceiling so later turns do not pay the extra 400.
      learnedOutputCaps.set(stepLearn.key, stepLearn.next);
    }
    stepLearn = null;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    detachResAbort(res);
    // Opt-in forensic dump: when a subscription turn is rejected it is usually
    // the *shape* of the request, not the credential, so keep the exact payload
    // that was refused (never the headers — they carry the bearer token).
    if (process.env.AUTOBOT_REQDUMP) {
      try {
        const fs = require('fs');
        const path = require('path');
        const dir = process.env.AUTOBOT_REQDUMP;
        fs.mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.writeFileSync(path.join(dir, 'req-' + stamp + '.json'), payload);
        fs.writeFileSync(path.join(dir, 'req-' + stamp + '.meta.json'), JSON.stringify({
          status: res.status,
          model,
          maxTokens: body.max_tokens,
          stream: body.stream,
          tools: body.tools ? body.tools.length : 0,
          system: (body.system || []).map((b) => ({
            chars: String(b.text || '').length,
            head: String(b.text || '').slice(0, 120),
          })),
          beta: headers['anthropic-beta'],
          ua: headers['user-agent'],
          xapp: headers['x-app'],
          // Which credential was actually sent, fingerprinted rather than
          // stored: comparing sha12/len against the account store is how a
          // "the token works everywhere except in the app" bug gets pinned
          // without ever writing a bearer token to disk.
          auth: (() => {
            const tok = String(provider.accessToken || provider.apiKey || '');
            return {
              source: provider.accessToken ? 'accessToken' : (provider.apiKey ? 'apiKey' : 'none'),
              len: tok.length,
              sha12: require('crypto').createHash('sha256').update(tok).digest('hex').slice(0, 12),
            };
          })(),
          provider: {
            oauthProvider: provider.oauthProvider || '',
            account: provider.account || '',
            transport: provider.transport || '',
            model: provider.model || '',
            oauth: !!provider.oauth,
            tokenLen: String(provider.accessToken || '').length,
            apiKeyLen: String(provider.apiKey || '').length,
          },
          bodyModel: body.model,
          bodyChars: payload.length,
          rejected: errText.slice(0, 800),
        }, null, 2));
      } catch (_) { /* dumping must never mask the real error */ }
    }
    const err = httpError('anthropic', res, errText);
    // A subscription window that is genuinely spent is not a blip: retrying five
    // times only delays the answer. Read the real allowance and stop the ladder.
    if (err.status === 429) {
      // The hint is a courtesy: whatever happens while reading it, the 429 itself is thrown.
      let hint = '';
      try { hint = await claudeAllowanceHint(provider); } catch (_) { hint = ''; }
      if (hint) {
        err.hint = hint;
        if (/ 100% used/.test(hint)) err.retryHopeless = true;
      }
      // Anthropic answers a long-context request that the plan allowance does
      // not cover with `429 rate_limit_error: "Usage credits are required for
      // long context requests"`. No plan window will satisfy that, so the five
      // backoff rounds only burn ~40 s before printing the same sentence. Say it
      // once, in prose, and name the way out.
      if (/usage credits|credits? (?:are|is) required/i.test(err.body || errText)) {
        err.hint = 'Long context needs usage credits on this account — the plan allowance does not cover a request this large. Send a shorter conversation, or pick a model whose window fits it';
        err.retryHopeless = true;
      }
    }
    throw err;
  }

  const message = { role: 'assistant', content: '', tool_calls: [] };
  // The request had to be re-sent without extended thinking: tell the caller.
  if (thinkingDropped) message.thinkingDropped = true;

  // Classify by the body, not only the header: some backends stream SSE with no
  // content-type. `openStream` peeks one chunk and replays it.
  const opened = await openStream(res, signal);
  if (opened.empty) throw emptyReplyError('anthropic');
  if (!opened.isSse) {
    // A proxy collapsed the stream back to one JSON body.
    const text = await new Response(opened.stream).text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!(data && Array.isArray(data.content) && data.content.length)) {
      const be = jsonBodyError('anthropic', data, text);
      if (be) throw be;
    }
    if (data && Array.isArray(data.content)) {
      for (const block of data.content) {
        if (block.type === 'text') { message.content += block.text || ''; if (block.text) onDelta(block.text); }
        else if (block.type === 'tool_use') {
          const acc = newToolAcc(block.id, block.name);
          acc.function.arguments = JSON.stringify(block.input || {});
          message.tool_calls.push(acc);
          if (onToolDelta && acc.function.name) onToolDelta(toolDeltaPayload(acc));
        }
      }
    }
    message.finish_reason = anthropicFinish(data && data.stop_reason);
    if (data && data.model) message.model = String(data.model);
    if (data && data.usage) message.usage = usageEstimator.normalizeCallUsage(data.usage) || data.usage;
    if (!message.model) message.model = String(provider.model || '');
    return message;
  }

  const accs = new Map(); // block index -> tool acc
  const thinkBlocks = new Map(); // block index -> { type, thinking, signature, data }
  let rawUsage = null;
  const replyCut = require('./reply-cut');
  let terminal = false; // message_stop or a stop_reason
  try {
  for await (const ev of sseEvents(opened.stream)) {
    const type = ev.type;
    if (type === 'content_block_start') {
      const block = ev.content_block || {};
      if (block.type === 'tool_use') {
        const acc = newToolAcc(block.id, block.name);
        accs.set(ev.index, acc);
        message.tool_calls.push(acc);
        if (onToolDelta) onToolDelta(toolDeltaPayload(acc));
      } else if (block.type === 'thinking') {
        thinkBlocks.set(ev.index, { type: 'thinking', thinking: block.thinking || '', signature: block.signature || '' });
      } else if (block.type === 'redacted_thinking' && block.data) {
        thinkBlocks.set(ev.index, { type: 'redacted_thinking', data: block.data });
      }
    } else if (type === 'content_block_delta') {
      const d = ev.delta || {};
      if (d.type === 'text_delta' && d.text) {
        message.content += d.text;
        onDelta(d.text);
      } else if (d.type === 'thinking_delta' && d.thinking) {
        const tb = thinkBlocks.get(ev.index);
        if (tb && tb.type === 'thinking') tb.thinking += d.thinking;
        onDelta(d.thinking, true);
      } else if (d.type === 'signature_delta' && d.signature) {
        const tb = thinkBlocks.get(ev.index);
        if (tb && tb.type === 'thinking') tb.signature += d.signature;
      } else if (d.type === 'input_json_delta') {
        const acc = accs.get(ev.index);
        if (acc) {
          pushToolArg(acc, d.partial_json);
          if (onToolDelta) onToolDelta(toolDeltaPayload(acc));
        }
      }
    } else if (type === 'message_delta') {
      const d = ev.delta || {};
      if (d.stop_reason) { message.finish_reason = anthropicFinish(d.stop_reason); terminal = true; }
      if (ev.usage) rawUsage = usageEstimator.mergeUsageObjects(rawUsage, ev.usage);
    } else if (type === 'message_stop') {
      terminal = true;
    } else if (type === 'message_start') {
      if (ev.message && ev.message.model) message.model = String(ev.message.model);
      if (ev.message && ev.message.usage) rawUsage = usageEstimator.mergeUsageObjects(rawUsage, ev.message.usage);
    } else if (type === 'error') {
      throw anthropicStreamError(ev);
    }
  }
  } catch (e) {
    // The connection dropped mid-reply (a gateway that ends replies after a set time): keep the text
    // already written, drop any half-written tool call, and let chatWithFailover continue (reply-cut.js).
    if (replyCut.isCutError(e, signal)) {
      throw replyCut.cutError(e, { startedAt: requestStartedAt, partialContent: message.content, label: base.replace(/^https?:\/\//, '') });
    }
    throw e;
  }
  // A clean EOF with no message_stop/stop_reason is a cut reply, not a finished one: never commit the text or a
  // half-written tool call (`{"path":"a.txt","cont`) as the answer.
  if (!terminal) throw incompleteStreamError(base.replace(/^https?:\/\//, ''), message, requestStartedAt, 'message_stop');
  if (rawUsage) {
    message.usage = usageEstimator.normalizeCallUsage(rawUsage) || rawUsage;
  }
  // Not kept for Claude 4.7+/5.x: they are never sent back (toAnthropicBody).
  if (thinkBlocks.size && !claudeGeneration(model).adaptive) {
    message._anthropicThinkingBlocks = [...thinkBlocks.values()].filter((tb) => (tb.type === 'thinking' && tb.thinking && tb.signature) || (tb.type === 'redacted_thinking' && tb.data));
  }
  if (!message.finish_reason) message.finish_reason = message.tool_calls.length ? 'tool_calls' : 'stop';
  if (!message.model) message.model = String(provider.model || '');
  return message;
}

// ---------------------------------------------------------------------------
// OpenAI Codex `responses` — the ChatGPT subscription backend
//
// NOT field-verified (no ChatGPT-Plus credential on this machine). Built from
// the documented `responses` event vocabulary; the wire shape is pinned by
// test/providertransport.test.js so a regression is a failing test, not a
// silent empty reply.
// ---------------------------------------------------------------------------
function toCodexInput(messages) {
  const instructions = [];
  const input = [];
  const emittedCallIds = new Set();
  const rawToCleanId = new Map();
  let callSeq = 0;

  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role || 'user';
    if (role === 'system' || role === 'developer') {
      if (typeof m.content === 'string' && m.content) instructions.push(m.content);
      continue;
    }
    if (role === 'tool') {
      const rawId = m.tool_call_id || m.toolCallId || '';
      const cleanId = rawId ? (rawToCleanId.get(rawId) || sanitizeToolCallId(rawId, ++callSeq)) : '';
      const output = typeof m.content === 'string' ? m.content : JSON.stringify(m.content == null ? '' : m.content);
      if (cleanId && emittedCallIds.has(cleanId)) {
        input.push({
          type: 'function_call_output',
          call_id: cleanId,
          output,
        });
      } else {
        input.push({
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '[Tool output]: ' + output }],
        });
      }
      continue;
    }
    if (role === 'assistant') {
      if (typeof m.content === 'string' && m.content) {
        input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: m.content }] });
      } else if (Array.isArray(m.content)) {
        const txt = m.content.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
        if (txt) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: txt }] });
      }
      for (const tc of m.tool_calls || []) {
        const rawId = tc.id || '';
        const cleanId = sanitizeToolCallId(rawId, ++callSeq);
        if (rawId) rawToCleanId.set(rawId, cleanId);
        emittedCallIds.add(cleanId);
        const argsStr = typeof (tc.function && tc.function.arguments) === 'string'
          ? tc.function.arguments
          : JSON.stringify((tc.function && tc.function.arguments) || {});
        input.push({
          type: 'function_call',
          name: (tc.function && tc.function.name) || tc.name || 'tool',
          arguments: argsStr || '{}',
          call_id: cleanId,
        });
      }
      continue;
    }
    if (typeof m.content === 'string') {
      if (m.content) input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: m.content }] });
    } else if (Array.isArray(m.content)) {
      const parts = [];
      for (const p of m.content) {
        if (typeof p === 'string' && p) parts.push({ type: 'input_text', text: p });
        else if (p && typeof p.text === 'string' && p.text) parts.push({ type: 'input_text', text: p.text });
        else if (p && p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string') {
          parts.push({ type: 'input_image', image_url: p.image_url.url });
        }
      }
      if (parts.length) input.push({ type: 'message', role: 'user', content: parts });
    }
  }
  return { instructions: instructions.join('\n\n'), input };
}

function toCodexTools(tools) {
  return (tools || []).map((t) => {
    const fn = t.function || t;
    return {
      type: 'function',
      name: fn.name,
      description: fn.description || '',
      parameters: fn.parameters || { type: 'object', properties: {} },
      strict: false,
    };
  });
}

function codexReasoning(level) {
  if (level === 'low' || level === 'medium' || level === 'high' || level === 'xhigh') return { effort: level, summary: 'auto' };
  if (level === 'max') return { effort: 'xhigh', summary: 'auto' };
  return { effort: 'medium', summary: 'auto' };
}

/**
 * Shared `responses` runner. Both the Codex subscription backend and the Grok
 * CLI proxy speak this event vocabulary, so the SSE absorb loop lives once and
 * only the URL/headers/body differ. Returns the internal message shape.
 */
async function responsesChat(o) {
  const label = o.label || 'codex';
  const startedAt = Date.now();
  const onDelta = o.onDelta || (() => {});
  const onToolDelta = o.onToolDelta || null;
  const mId = String((o.body && o.body.model) || '');
  const connectTimeoutMs = ((o.body && o.body.reasoning) || /(gpt-[5-9]|o[1-9]|codex|grok-[3-9])/i.test(mId)) ? 180000 : 120000;
  const res = o.fetchImpl
    ? await fetchNoKeyLeak(o.fetchImpl, o.url, { method: 'POST', headers: o.headers, body: JSON.stringify(o.body), signal: o.signal })
    : await fetchWithTimeout(o.url, { method: 'POST', headers: o.headers, body: JSON.stringify(o.body), signal: o.signal }, label, connectTimeoutMs);
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    if (res._cleanupAbort) { try { res._cleanupAbort(); } catch (_) {} res._cleanupAbort = null; }
    throw httpError(label, res, errTxt);
  }

  const opened = await openStream(res, o.signal);

  const message = { role: 'assistant', content: '', tool_calls: [] };
  const byItem = new Map(); // output item id -> tool acc
  const byCall = new Map(); // call id -> tool acc (stream and final body can both report it)

  const addCall = (callId, name) => {
    const id = String(callId || '');
    if (id && byCall.has(id)) return byCall.get(id);
    const acc = newToolAcc(callId, name);
    if (id) byCall.set(id, acc);
    message.tool_calls.push(acc);
    return acc;
  };

  const absorb = (resp) => {
    if (!resp) return;
    if (resp.usage) {
      // Keep the cached-prompt and reasoning detail (input_tokens_details.cached_tokens ...): cost is priced from it.
      message.usage = usageEstimator.normalizeCallUsage(resp.usage) || {
        input_tokens: num(resp.usage.input_tokens),
        output_tokens: num(resp.usage.output_tokens),
        total_tokens: num(resp.usage.total_tokens) ||
          num(resp.usage.input_tokens) + num(resp.usage.output_tokens),
      };
    }
    for (const item of resp.output || []) {
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (c && typeof c.text === 'string' && c.text && !message.content.includes(c.text)) {
            message.content += c.text;
          }
        }
      }
      if (item.type === 'function_call') {
        // The final body repeats what the stream already delivered — reuse the
        // accumulator instead of running the same tool twice.
        const acc = byCall.get(String(item.call_id || item.id || '')) || addCall(item.call_id || item.id, item.name);
        if (typeof item.arguments === 'string' && item.arguments) acc.function.arguments = item.arguments;
        if (item.name && !acc.function.name) acc.function.name = item.name;
        if (item.call_id) acc.id = item.call_id;
        if (onToolDelta && acc.function.name) onToolDelta(toolDeltaPayload(acc));
      }
    }
    if (resp.model) message.model = String(resp.model);
    if (resp.status === 'incomplete') message.finish_reason = responsesIncompleteFinish(resp);
  };

  const finish = () => {
    if (!message.finish_reason) message.finish_reason = message.tool_calls.length ? 'tool_calls' : 'stop';
    if (!message.model && o && o.body && o.body.model) message.model = String(o.body.model);
    return message;
  };

  if (opened.empty) throw emptyReplyError(label);

  if (!opened.isSse) {
    const rawText = await new Response(opened.stream).text().catch(() => '');
    let data = null;
    try { data = rawText ? JSON.parse(rawText) : null; } catch (_) { data = null; }
    if (!(data && Array.isArray(data.output) && data.output.length)) {
      const be = jsonBodyError(label, data, rawText);
      if (be) throw be;
    }
    absorb(data);
    if (!message.content) {
      for (const item of (data && data.output) || []) {
        if (item.type === 'message') {
          for (const c of item.content || []) if (c.text) { message.content += c.text; onDelta(c.text); }
        }
      }
    }
    return finish();
  }

  let terminal = false; // response.completed / done / incomplete
  for await (const ev of sseEvents(opened.stream)) {
    const type = ev.type || '';
    if (type === 'response.output_text.delta') {
      if (ev.delta) { message.content += ev.delta; onDelta(ev.delta); }
    } else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      if (ev.delta) onDelta(ev.delta, true);
    } else if (type === 'response.output_item.added') {
      const item = ev.item || {};
      if (item.type === 'function_call') {
        const acc = addCall(item.call_id || item.id, item.name);
        if (item.id) byItem.set(item.id, acc);
        if (onToolDelta) onToolDelta(toolDeltaPayload(acc));
      }
    } else if (type === 'response.function_call_arguments.delta') {
      const acc = byItem.get(ev.item_id);
      if (acc) {
        pushToolArg(acc, ev.delta);
        if (onToolDelta) onToolDelta(toolDeltaPayload(acc));
      }
    } else if (type === 'response.function_call_arguments.done') {
      const acc = byItem.get(ev.item_id);
      if (acc && typeof ev.arguments === 'string' && ev.arguments) acc.function.arguments = ev.arguments;
    } else if (type === 'response.output_item.done') {
      const item = ev.item || {};
      const acc = byItem.get(item.id) || byCall.get(String(item.call_id || ''));
      if (acc) {
        if (item.name && !acc.function.name) acc.function.name = item.name;
        if (item.call_id) acc.id = item.call_id;
        // A complete `arguments` string on the item is authoritative.
        if (typeof item.arguments === 'string' && item.arguments) acc.function.arguments = item.arguments;
      }
    } else if (type === 'response.completed' || type === 'response.done' || type === 'response.incomplete') {
      terminal = true;
      absorb(ev.response);
    } else if (type === 'response.failed' || type === 'response.error' || type === 'error') {
      throw responsesStreamError(label, ev);
    }
  }
  // A clean EOF before response.completed is a cut reply: text may end mid-sentence, a tool call mid-arguments.
  if (!terminal) throw incompleteStreamError(label, message, startedAt, 'response.completed');
  return finish();
}

/** finish_reason for a Responses API reply with status `incomplete`: why it stopped, not always "too long". */
function responsesIncompleteFinish(resp) {
  const reason = String((resp && resp.incomplete_details && resp.incomplete_details.reason) || '');
  if (reason === 'content_filter') return 'content_filter';
  return 'length'; // max_output_tokens, or no reason given
}

/**
 * A failed Responses stream: `response.failed` / `response.error` (error under `response.error`)
 * or the plain `{type:'error', code, message}` event (fields on the event, or under `error`).
 */
function responsesStreamError(label, ev) {
  const r = (ev && ev.response) || ev || {};
  let e = (r && r.error && typeof r.error === 'object') ? r.error : null;
  if (!e && ev && ev.type === 'error') e = { code: ev.code, type: ev.error_type || '', message: ev.message || (typeof ev.error === 'string' ? ev.error : '') };
  if (!e) e = {};
  const err = new Error('LLM ' + label + ': ' + (e.message || 'the response failed'));
  const code = String(e.code || '');
  const typ = String(e.type || '');
  const re = /server_error|rate_limit_exceeded|rate_limit|overloaded/i;
  err.transient = re.test(code) || re.test(typ);
  if (e.code) err.code = e.code;
  if (e.type) err.type = e.type;
  if (r && r.status && /^\d+$/.test(String(r.status))) err.status = Number(r.status);
  if (/rate_limit/i.test(code) || /rate_limit/i.test(typ)) err.status = 429;
  return err;
}

async function codexChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  const apiKey = assertOfficialApiKey(provider, ['OPENAI_API_KEY'], 'openai');
  const { instructions, input } = toCodexInput(messages);
  const body = {
    model: provider.model,
    instructions: instructions || 'You are a helpful assistant.',
    input,
    tools: toCodexTools(tools),
    tool_choice: 'auto',
    parallel_tool_calls: true,
    reasoning: codexReasoning(provider.reasoningLevel),
    store: false,
    stream: true,
    include: ['reasoning.encrypted_content'],
  };
  const maxOut = Number(maxTokensOverride || provider.maxTokens) > 0
    ? Number(maxTokensOverride || provider.maxTokens)
    : 0;
  if (maxOut) body.max_output_tokens = maxOut;
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: 'Bearer ' + apiKey,
    'user-agent': OFFICIAL_USER_AGENT,
  };
  const base = trimBase(provider.baseURL || DEFAULT_OPENAI_BASE);
  const url = /\/responses$/.test(base) ? base : base + '/responses';

  return responsesChat({
    label: 'openai',
    url,
    headers,
    body,
    onDelta,
    onToolDelta,
    signal,
  });
}

// ---------------------------------------------------------------------------
// Google Gemini — public Gemini API (`generativelanguage.googleapis.com/v1beta`)
// with the owner's own API key (`x-goog-api-key`). An Antigravity subscription
// is never used here: it runs only through the official `agy` CLI.
// ---------------------------------------------------------------------------
function toGeminiContents(messages, model) {
  const systemParts = [];
  const contents = [];
  const callNamesById = new Map();
  const rawToCleanId = new Map();
  let callSeq = 0;
  const isGeminiThoughtModel = /^gemini-(?:2\.5|[3-9])/i.test(String(model || '')) || /thinking/i.test(String(model || ''));

  const pushPart = (role, part) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      const prev = last.parts[last.parts.length - 1];
      if (prev && typeof prev.text === 'string' && !prev.thought && part && typeof part.text === 'string' && !part.thought && Object.keys(prev).length === 1 && Object.keys(part).length === 1) {
        const sep = /\s$/.test(prev.text) || /^\s/.test(part.text) ? '' : '\n\n';
        prev.text = prev.text + sep + part.text;
        return;
      }
      last.parts.push(part);
    } else {
      contents.push({ role, parts: [part] });
    }
  };
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role || 'user';
    if (role === 'system' || role === 'developer') {
      if (typeof m.content === 'string' && m.content) systemParts.push({ text: m.content });
      continue;
    }
    if (role === 'tool') {
      const rawId = m.tool_call_id || m.toolCallId || '';
      const id = rawId ? (rawToCleanId.get(rawId) || sanitizeToolCallId(rawId, ++callSeq)) : '';
      const fnName = m.tool_name || m.name || (id && callNamesById.get(id)) || 'tool';
      pushPart('user', {
        functionResponse: {
          ...(id ? { id } : {}),
          name: fnName,
          response: { result: typeof m.content === 'string' ? m.content : JSON.stringify(m.content == null ? '' : m.content) },
        },
      });
      continue;
    }
    if (role === 'assistant') {
      if (typeof m.content === 'string' && m.content) pushPart('model', { text: m.content });
      else if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (typeof p === 'string' && p) pushPart('model', { text: p });
          else if (p && typeof p.text === 'string' && p.text) pushPart('model', { text: p.text });
        }
      }
      for (const tc of m.tool_calls || []) {
        let args = {};
        try {
          const parsed = typeof (tc.function && tc.function.arguments) === 'object'
            ? tc.function.arguments
            : JSON.parse((tc.function && tc.function.arguments) || '{}');
          args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch (_) { args = {}; }
        const rawId = tc.id || '';
        const id = sanitizeToolCallId(rawId, ++callSeq);
        if (rawId) rawToCleanId.set(rawId, id);
        const fnName = (tc.function && tc.function.name) || tc.name || 'tool';
        callNamesById.set(id, fnName);
        const fcPart = { functionCall: { id, name: fnName, args } };
        const sig = tc.thoughtSignature || tc.thought_signature || (isGeminiThoughtModel ? 'skip_thought_signature_validator' : '');
        if (sig) fcPart.thoughtSignature = sig;
        pushPart('model', fcPart);
      }
      continue;
    }
    if (typeof m.content === 'string') {
      if (m.content) pushPart('user', { text: m.content });
    } else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (typeof p === 'string' && p) pushPart('user', { text: p });
        else if (p && typeof p.text === 'string' && p.text) pushPart('user', { text: p.text });
        else if (p && p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string') {
          const dm = /^data:([^;]+);base64,(.+)$/.exec(p.image_url.url);
          if (dm) pushPart('user', { inlineData: { mimeType: dm[1], data: dm[2] } });
        }
      }
    }
  }
  return { systemParts, contents };
}

// Gemini finishReasons. STOP (and the unset value) is a finished answer, MAX_TOKENS a cut one, the
// filter family a blocked one. Everything else (MALFORMED_FUNCTION_CALL, UNEXPECTED_TOOL_CALL,
// TOO_MANY_TOOL_CALLS, OTHER, IMAGE_OTHER, MISSING_THOUGHT_SIGNATURE, any future reason) is a failed
// generation: never a finished answer.
const GEMINI_FILTER_RE = /^(?:SAFETY|RECITATION|PROHIBITED_CONTENT|BLOCKLIST|SPII|LANGUAGE|NO_IMAGE|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT|IMAGE_RECITATION|MODEL_ARMOR)$/i;
function geminiAbnormalFinish(reason) {
  const r = String(reason || '').toUpperCase();
  if (!r || r === 'STOP' || r === 'FINISH_REASON_UNSPECIFIED' || r === 'MAX_TOKENS') return false;
  return !GEMINI_FILTER_RE.test(r);
}
/**
 * finish_reason for a Gemini finishReason. `ctx` ({ text, toolCalls }) is what the turn produced so far:
 * a failed generation with partial text is a cut reply ('length', so the loop continues); with tool calls
 * the calls run; with nothing at all it throws a transient error so retry / failover runs.
 */
function geminiFinish(reason, ctx) {
  if (!reason) return 'stop';
  const r = String(reason).toUpperCase();
  if (r === 'STOP' || r === 'FINISH_REASON_UNSPECIFIED') return 'stop';
  if (r === 'MAX_TOKENS') return 'length';
  if (GEMINI_FILTER_RE.test(r)) return 'content_filter';
  const c = ctx || {};
  if (c.toolCalls) return 'tool_calls';
  if (c.text || !ctx) return 'length';
  const err = new Error('LLM google: the model ended the turn with ' + r + ' and sent no reply');
  err.transient = true;
  err.status = 502;
  err.finishReason = r;
  throw err;
}

/**
 * An id for a Gemini functionCall that came without one. Unique per call (a per-request counter
 * repeated `call_1_x` across turns, and Anthropic rejects duplicate tool_use ids after failover),
 * and valid for every provider: letters, digits, `_` and `-` only, at most 64 characters.
 */
function geminiToolCallId(name) {
  const safe = String(name || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  return 'call_' + randomUUID().replace(/-/g, '').slice(0, 12) + (safe ? '_' + safe : '');
}

// Antigravity's own Cloud Code deployment issues per-model context windows
// (`maxTokens`, verified live: 1 048 576 for Gemini, 1 000 000 for the Vertex
// Claude models) and thinking capability flags. This is the authoritative
// catalog — no hardcoded table needed, and it tracks new models automatically.
// Antigravity's catalog is half marketing copy ("Gemini 4 Neon (High)") and
// half bare slugs ("gemini-3.8-flash-tiered"), and it also enumerates the
// editor's *internal* tab-completion models (`tab_*_preview`, 16K window).
// A chat-model picker that shows those mixes two naming styles and offers
// completion models as if they were chat models. Prettify the slug-only rows
// and drop the internal ones.
function prettyModelId(id) {
  const s = String(id || '');
  if (!s) return s;
  // Tokens the vendor itself upper-cases; title-casing them reads as a typo.
  const ABBR = { xhigh: 'XHigh', oss: 'OSS', gpt: 'GPT', api: 'API', agy: 'AGY', pro: 'Pro', xl: 'XL' };
  // Reasoning levels are a parenthesised suffix in the vendor's own naming
  // ("Claude Opus 5.5 (High)"), so a slug's trailing level should read the same
  // way instead of landing as a bare word beside its neighbours.
  const LEVELS = new Set(['high', 'xhigh', 'medium', 'low', 'minimal', 'thinking', 'orchestrator']);
  const words = [];
  for (const tok of s.split(/[-_]+/).filter(Boolean)) {
    const low = tok.toLowerCase();
    let w;
    if (ABBR[low]) w = ABBR[low];
    // "120b" / "3b" — keep the number, upper-case the size suffix (120B, 3B).
    else if (/^[0-9]+(\.[0-9]+)*[a-z]+$/.test(tok)) w = tok.replace(/^([0-9.]+)([a-z]+)$/, (m, a, b) => a + b.toUpperCase());
    else if (/^[0-9]+(\.[0-9]+)*$/.test(tok)) w = tok;
    else w = tok.charAt(0).toUpperCase() + tok.slice(1);
    // "claude-sonnet-5-5-medium" is version 5.5, not version 5 word 5.
    const prev = words[words.length - 1];
    if (/^[0-9]$/.test(w) && prev && /^[0-9]$/.test(prev)) { words[words.length - 1] = prev + '.' + w; continue; }
    words.push(w);
  }
  const last = words[words.length - 1];
  if (words.length > 1 && last && LEVELS.has(last.toLowerCase())) {
    return words.slice(0, -1).join(' ') + ' (' + last + ')';
  }
  return words.join(' ');
}

// Ids that exist only to serve the editor's inline completion, not chat.
function isInternalAntigravityModel(id) {
  return /^tab_/i.test(String(id || '')) || /_preview$/i.test(String(id || ''));
}

function googleModelList(json) {
  const models = (json && json.models) || {};
  const out = [];
  const variantGroups = new Map(); // baseSlug -> { low?: id, medium?: id, high?: id, xhigh?: id, minimal?: id }
  for (const [id, m] of Object.entries(models)) {
    if (!m || typeof m !== 'object') continue;
    if (isInternalAntigravityModel(id)) continue;
    const vMatch = /^(.*)-(minimal|low|medium|high|xhigh)$/i.exec(id);
    if (vMatch) {
      const baseSlug = vMatch[1].toLowerCase();
      const tierKey = vMatch[2].toLowerCase();
      const map = variantGroups.get(baseSlug) || {};
      map[tierKey] = id;
      variantGroups.set(baseSlug, map);
    }
    const prov = String(m.apiProvider || '');
    const display = String(m.displayName || '').trim();
    // A displayName that is byte-identical to the id is not a friendly name —
    // fall back to the prettified slug so every row reads the same way.
    const label = display && display !== id ? display : prettyModelId(id);
    out.push({
      id,
      label,
      contextWindow: num(m.maxTokens),
      maxOutput: num(m.maxOutputTokens),
      thinking: !!m.supportsThinking,
      image: !!m.supportsImages,
      video: !!m.supportsVideo,
      recommended: !!m.recommended,
      tag: String(m.tagTitle || ''),
      tagDescription: String(m.tagDescription || ''),
      group: prov.indexOf('ANTHROPIC') !== -1 ? 'Claude' : (prov.indexOf('GOOGLE') !== -1 ? 'Gemini' : prov),
      apiProvider: prov,
    });
  }
  const LEVEL_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh'];
  for (const item of out) {
    const vMatch = /^(.*)-(minimal|low|medium|high|xhigh)$/i.exec(item.id);
    const baseSlug = vMatch ? vMatch[1].toLowerCase() : item.id.toLowerCase();
    const sibs = variantGroups.get(baseSlug);
    if (sibs && Object.keys(sibs).length > 1) {
      item.thinkingVariants = { ...sibs };
      item.thinkingLevels = ['auto', ...LEVEL_ORDER.filter((lv) => sibs[lv])];
      item.thinking = true;
    } else if (item.thinking) {
      item.thinkingLevels = ['auto', 'low', 'medium', 'high'];
    } else {
      item.thinkingLevels = [];
    }
  }
  // Antigravity ships several models with an identical displayName (four are
  // all "Gemini 3.5 Flash Lite"), so a raw catalog would render
  // indistinguishable rows. For a colliding name, drop the vendor name and use
  // the prettified id as the label — it is the accurate name and reads the same
  // as its neighbours. The exact id stays in the row title for reference.
  const seen = new Map();
  for (const m of out) seen.set(m.label, (seen.get(m.label) || 0) + 1);
  for (const m of out) if (seen.get(m.label) > 1) m.label = prettyModelId(m.id);
  // Two ids can prettify to one label (separator-only differences); keep rows
  // unique by falling back to the raw id for the stragglers.
  const dup = new Map();
  for (const m of out) dup.set(m.label, (dup.get(m.label) || 0) + 1);
  for (const m of out) if (dup.get(m.label) > 1) m.label = m.label + ' · ' + m.id;
  const rank = (m) => (m.group === 'Gemini' ? 0 : 1);
  out.sort((a, b) => (rank(a) - rank(b)) || a.label.localeCompare(b.label, 'en'));
  return out;
}

async function googleModels(provider, signal) {
  const apiKey = assertOfficialApiKey(provider, ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], 'google');
  const base = trimBase(provider.baseURL || DEFAULT_GEMINI_BASE);
  const res = await fetchNoKeyLeak(fetch, base + '/models', {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'x-goog-api-key': apiKey,
      'user-agent': OFFICIAL_USER_AGENT,
    },
    signal,
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw httpError('google', res, text);
  let json = null;
  try { json = JSON.parse(text); } catch (_) { return []; }
  const rawModels = Array.isArray(json && json.models) ? json.models : [];
  if (rawModels.length) {
    return rawModels.map((m) => {
      const id = String(m.name || m.id || '').replace(/^models\//, '');
      const cap = num(m.inputTokenLimit || m.contextWindow || m.maxTokens);
      const thinks = /^gemini-(?:2\.5|[3-9])/i.test(id) || /thinking/i.test(id);
      return {
        id,
        label: String(m.displayName || id),
        contextWindow: cap,
        thinking: thinks,
        thinkingLevels: thinks ? ['auto', 'low', 'medium', 'high'] : [],
        group: 'Gemini',
      };
    }).filter((m) => m.id);
  }
  return googleModelList(json || {});
}

// ── Gemini function declarations ───────────────────────────────────────────
// `tools[].functionDeclarations[].parameters` on the Cloud Code endpoint is an
// OpenAPI 3.0 *subset*, not JSON Schema. Anything outside that subset makes the
// whole request fail with 400 INVALID_ARGUMENT *after* it parses — reported as
// `value.enum[0]: ...` / `value.required[13]: ...` with no tool name attached,
// which is exactly the error that used to kill every Antigravity turn. The
// lowering below is deliberately lossy for the model but lossless for dispatch:
// tool arguments are validated on our side, so dropping a schema keyword never
// makes a call uncallable.
const GEMINI_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
const GEMINI_BOUNDS = ['minimum', 'maximum', 'minItems', 'maxItems', 'minProperties', 'maxProperties'];
// Gemini matches declaration names against this before it validates anything
// else in the schema.
const GEMINI_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function geminiEnumValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch (_) { return ''; }
  }
  // Gemini only models string enums: `type: 'boolean'` with `enum: [true]`
  // (and numeric enums) are rejected outright.
  return String(v);
}

function toGeminiSchema(schema, depth) {
  const d = depth || 0;
  if (d > 8) return {};
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return {};

  // Unions: Gemini has no anyOf/oneOf. Keep the branch that carries the shape
  // and remember a null branch as `nullable` instead of a second type.
  let nullable = schema.nullable === true;
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const branches = Array.isArray(schema[key]) ? schema[key] : null;
    if (!branches || !branches.length) continue;
    const isNull = (b) => b && (b.type === 'null' || (Array.isArray(b.type) && b.type.includes('null')));
    if (branches.some(isNull)) nullable = true;
    const typed = branches.filter((b) => b && typeof b === 'object' && b.type !== 'null');
    if (typed.length > 1 && typed.every((b) => Array.isArray(b.enum))) {
      const vals = [];
      for (const b of typed) for (const v of b.enum) { const s = geminiEnumValue(v); if (!vals.includes(s)) vals.push(s); }
      const merged = { type: 'string' };
      if (vals.length) merged.enum = vals;
      if (nullable) merged.nullable = true;
      return merged;
    }
    const out = toGeminiSchema(typed[0] || branches[0], d + 1);
    if (nullable) out.nullable = true;
    return out;
  }

  // A JSON-Schema `type` may be an array (`['string','object']`, `['string','null']`).
  let type = Array.isArray(schema.type)
    ? schema.type.find((t) => t && t !== 'null')
    : schema.type;
  if (Array.isArray(schema.type) && schema.type.includes('null')) nullable = true;
  if (!type && schema.properties) type = 'object';
  if (!type && schema.items) type = 'array';
  if (!type && Array.isArray(schema.enum) && schema.enum.length) type = 'string';
  const enumVals = Array.isArray(schema.enum) && schema.enum.length
    ? [...new Set(schema.enum.map(geminiEnumValue))]
    : null;
  if (enumVals) type = 'string';
  if (!GEMINI_TYPES.has(type)) type = undefined;

  const out = {};
  if (type) out.type = type;
  if (nullable) out.nullable = true;
  if (enumVals && enumVals.length) out.enum = enumVals;
  if (typeof schema.description === 'string' && schema.description.trim()) {
    out.description = schema.description.trim().slice(0, 900);
  }

  if (out.type === 'object') {
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : null;
    if (props) {
      const lowered = {};
      for (const [k, v] of Object.entries(props)) lowered[k] = toGeminiSchema(v, d + 1);
      if (Object.keys(lowered).length) {
        out.properties = lowered;
        // `required` must name a property that actually survived the lowering —
        // Gemini 400s the whole request on one stale entry.
        const req = Array.isArray(schema.required)
          ? schema.required.filter((k) => typeof k === 'string' && lowered[k])
          : [];
        if (req.length) out.required = req;
      }
    }
  } else if (out.type === 'array') {
    out.items = toGeminiSchema(schema.items || {}, d + 1);
  }
  for (const k of GEMINI_BOUNDS) {
    if (typeof schema[k] === 'number' && Number.isFinite(schema[k])) out[k] = schema[k];
  }
  return out;
}

// One advertised tool → one Gemini declaration, or null when the name cannot be
// represented (a 400 for the whole request is worse than losing one tool).
function toGeminiDeclarations(tools) {
  const out = [];
  const seen = new Set();
  for (const t of tools || []) {
    const fn = (t && (t.function || t)) || null;
    const name = String((fn && fn.name) || '');
    if (!GEMINI_NAME.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      description: String((fn.description) || '').replace(/\s+/g, ' ').trim().slice(0, 900),
      parameters: toGeminiSchema(fn.parameters || { type: 'object', properties: {} }),
    });
  }
  return out;
}

async function googleChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  const apiKey = assertOfficialApiKey(provider, ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], 'google');
  const { systemParts, contents } = toGeminiContents(messages, provider && provider.model);
  const want = Number(maxTokensOverride || provider.maxTokens) > 0
    ? Number(maxTokensOverride || provider.maxTokens) : 32000;
  const generationConfig = { maxOutputTokens: want };
  const rLevel = String((provider && provider.reasoningLevel) || '').toLowerCase();
  const modelStr = String((provider && provider.model) || '');
  const geminiThinkingBudgets = { low: 2048, medium: 8192, high: 24576, xhigh: 24576, max: 24576 };
  const isGeminiThinkingCapable = /^gemini-(?:2\.5|[3-9])/i.test(modelStr) && !/-(?:low|medium|high|xhigh)$/i.test(modelStr);
  if (!provider._disableThinking && isGeminiThinkingCapable && geminiThinkingBudgets[rLevel]) {
    generationConfig.thinkingConfig = { includeThoughts: true, thinkingBudget: geminiThinkingBudgets[rLevel] };
  }
  const startedAt = Date.now();
  const request = { contents, generationConfig };
  if (systemParts.length) request.systemInstruction = { parts: systemParts };
  if (tools && tools.length) {
    const declarations = toGeminiDeclarations(tools);
    if (declarations.length) request.tools = [{ functionDeclarations: declarations }];
  }
  const base = trimBase(provider.baseURL || DEFAULT_GEMINI_BASE).replace(/\/openai$/, '');
  const modelPath = encodeURIComponent(modelStr.replace(/^models\//, ''));
  const endpointUrl = `${base}/models/${modelPath}:streamGenerateContent?alt=sse`;
  const isSlowThinkingModel = !!(generationConfig.thinkingConfig || /(carbon|neon|opus|fable|sonnet|pro|gemini-(?:2\.5|[3-9]))/i.test(modelStr));
  const connectTimeoutMs = isSlowThinkingModel ? 180000 : 120000;
  const postGoogle = (payloadObj) => fetchWithTimeout(endpointUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-goog-api-key': apiKey,
      'user-agent': OFFICIAL_USER_AGENT,
    },
    body: JSON.stringify(payloadObj),
    signal,
  }, 'google', connectTimeoutMs);

  let res = await postGoogle(request);
  const detachGoogleAbort = (r) => {
    if (r && typeof r._cleanupAbort === 'function') {
      try { r._cleanupAbort(); } catch (_) {}
      r._cleanupAbort = null;
    }
  };
  if (!res.ok && generationConfig.thinkingConfig && res.status === 400) {
    const errBody = await res.text().catch(() => '');
    detachGoogleAbort(res);
    if (/thinking|thinkingConfig|thinking_budget/i.test(errBody)) {
      const strippedReq = { ...request, generationConfig: { maxOutputTokens: want } };
      res = await postGoogle(strippedReq);
    } else {
      throw httpError('google', res, errBody);
    }
  }
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    detachGoogleAbort(res);
    throw httpError('google', res, errBody);
  }

  const message = { role: 'assistant', content: '', tool_calls: [] };
  const absorb = (resp) => {
    if (!resp) return;
    if (resp.modelVersion) message.model = String(resp.modelVersion);
    if (resp.promptFeedback && resp.promptFeedback.blockReason) {
      message.finish_reason = 'content_filter';
    }
    const cand = (resp.candidates || [])[0];
    if (cand) {
      for (const part of (cand.content && cand.content.parts) || []) {
        // Thinking parts carry `thought: true`. Route them through onDelta(text, true)
        // so the UI ThinkBlock streams live without splicing into visible prose.
        if (part.thought) {
          if (typeof part.text === 'string' && part.text) onDelta(part.text, true);
          continue;
        }
        if (typeof part.text === 'string' && part.text) {
          message.content += part.text;
          onDelta(part.text);
        }
        const fc = part.functionCall;
        if (fc) {
          const name = fc.name || '';
          const acc = newToolAcc(fc.id || geminiToolCallId(name), name);
          acc.function.arguments = JSON.stringify(fc.args || {});
          if (part.thoughtSignature) acc.thoughtSignature = part.thoughtSignature;
          message.tool_calls.push(acc);
          if (onToolDelta) onToolDelta(toolDeltaPayload(acc));
        }
      }
      if (cand.finishReason) {
        message.finish_reason = geminiFinish(cand.finishReason, {
          text: String(message.content || '').trim().length > 0,
          toolCalls: message.tool_calls.length > 0,
        });
      }
    }
    if (resp.usageMetadata) {
      const u = resp.usageMetadata;
      // promptTokenCount INCLUDES the cached part. Report the uncached tail as input_tokens and the
      // cached part under cache_read_input_tokens (Anthropic shape): normalizeCallUsage adds the two
      // back together once. Reporting the total as input_tokens counted every cached token twice
      // in the meter and the cost (hunt 53).
      const cachedIn = num(u.cachedContentTokenCount);
      message.usage = {
        input_tokens: Math.max(0, num(u.promptTokenCount) - cachedIn),
        output_tokens: num(u.candidatesTokenCount),
        total_tokens: num(u.totalTokenCount),
      };
      // Thinking tokens are billed and consumed from the context budget but are
      // not part of `candidatesTokenCount`; keep the visible count honest.
      if (num(u.thoughtsTokenCount) > 0) { message.usage.reasoning_tokens = num(u.thoughtsTokenCount); message.usage.reasoning_separate = true; }
      // The cached part is kept apart so the cost prices it at the cache rate.
      if (cachedIn > 0) message.usage.cache_read_input_tokens = cachedIn;
    }
  };

  // Gemini reports `STOP` even when the turn ends in a functionCall, so a
  // pending tool call always wins: the agent loop decides what to do next from
  // `tool_calls.length`, and a `stop` here would end the run early.
  const settle = () => {
    if (message.tool_calls.length && (!message.finish_reason || message.finish_reason === 'stop')) {
      message.finish_reason = 'tool_calls';
    } else if (!message.tool_calls.length && /^(?:This request was blocked by (?:Gemini's|Google's) (?:filters|safety)|I cannot fulfill this request due to safety)/i.test(String(message.content || '').trim())) {
      message.finish_reason = 'content_filter';
    } else if (!message.finish_reason) {
      message.finish_reason = 'stop';
    }
    if (!message.model) message.model = String(provider.model || '');
    return message;
  };
  const opened = await openStream(res, signal);
  if (opened.empty) throw emptyReplyError('google');
  if (!opened.isSse) {
    const text = await new Response(opened.stream).text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    const be = jsonBodyError('google', data, text);
    if (be) {
      // Candidates alongside an error key are a real reply; an error with nothing else is a failed request.
      const hasCand = data && !Array.isArray(data) && Array.isArray(data.candidates) && data.candidates.length;
      if (!hasCand) throw be;
    }
    for (const part of (Array.isArray(data) ? data : [data])) absorb(part);
    return settle();
  }
  let terminal = false; // a candidate finishReason, or a blocked prompt
  for await (const ev of sseEvents(opened.stream)) {
    if (ev.error) throw jsonBodyError('google', ev);
    absorb(ev.response || ev);
    if (message.finish_reason) terminal = true;
  }
  // A clean EOF with no finishReason is a cut reply (settle() would otherwise stamp it "stop").
  if (!terminal) throw incompleteStreamError('google', message, startedAt, 'a finishReason');
  return settle();
}

// ---------------------------------------------------------------------------
// xAI Grok — official API (`/responses` on `https://api.x.ai/v1`)
// ---------------------------------------------------------------------------
function grokChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  const apiKey = assertOfficialApiKey(provider, ['XAI_API_KEY'], 'grok');
  const { instructions, input } = toCodexInput(messages);
  const toolDefs = toCodexTools(tools);
  const body = {
    model: provider.model,
    instructions: instructions || 'You are a helpful assistant.',
    input,
    store: false,
    stream: true,
    include: ['reasoning.encrypted_content'],
    text: { verbosity: 'low' },
  };
  if (toolDefs.length) {
    body.tools = toolDefs;
    body.tool_choice = 'auto';
    body.parallel_tool_calls = true;
  }
  if (provider.reasoningLevel && provider.reasoningLevel !== 'auto') {
    body.reasoning = { effort: /^(?:xhigh|max)$/.test(provider.reasoningLevel) ? 'high' : provider.reasoningLevel, summary: 'auto' }; // Grok stops at high
  }
  const maxOut = Number(maxTokensOverride || provider.maxTokens) > 0
    ? Number(maxTokensOverride || provider.maxTokens) : 0;
  if (maxOut) body.max_output_tokens = maxOut;

  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: 'Bearer ' + apiKey,
    'user-agent': OFFICIAL_USER_AGENT,
  };

  const root = trimBase(provider.baseURL || DEFAULT_XAI_BASE);
  const url = /\/responses$/.test(root) ? root : root + '/responses';

  return responsesChat({
    label: 'grok',
    url,
    headers,
    body,
    onDelta,
    onToolDelta,
    signal,
  });
}

// ---------------------------------------------------------------------------
// Z.ai (GLM Coding Plan & PaaS v4) — official API / Coding Plan key transport
// ---------------------------------------------------------------------------
const ZAI_DEFAULT_MODELS = [
  { id: 'glm-5.4', label: 'GLM-5.4 (Coding Plan)', contextWindow: 1000000, thinking: true, thinkingLevels: ['auto', 'low', 'medium', 'high'] },
  { id: 'glm-5.3', label: 'GLM-5.3 (Coding Plan)', contextWindow: 1000000, thinking: true, thinkingLevels: ['auto', 'low', 'medium', 'high'] },
  { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash (Coding Plan)', contextWindow: 1000000, thinking: true, thinkingLevels: ['auto', 'low', 'medium', 'high'] },
  { id: 'glm-5', label: 'GLM-5', contextWindow: 1000000, thinking: true, thinkingLevels: ['auto', 'low', 'medium', 'high'] },
  { id: 'glm-4.7', label: 'GLM-4.7', contextWindow: 200000, thinking: true, thinkingLevels: ['auto', 'low', 'medium', 'high'] },
];

function resolveZaiBase(provider) {
  const raw = trimBase(provider && provider.baseURL);
  if (raw) return raw.replace(/\/chat\/completions$/i, '');
  if (provider && provider.useStandardEndpoint) return DEFAULT_ZAI_BASE;
  return DEFAULT_ZAI_CODING_BASE;
}

function toZaiMessages(messages) {
  const out = [];
  // Assistant call ids are sanitized; the tool results that answer them must carry the same clean id.
  const rawToCleanId = new Map();
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role === 'developer' ? 'system' : (m.role || 'user');
    if (role === 'tool') {
      const rawId = m.tool_call_id || m.toolCallId || '';
      out.push({
        role: 'tool',
        tool_call_id: rawId ? (rawToCleanId.get(rawId) || sanitizeToolCallId(rawId, 1)) : 'tool_0',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content == null ? '' : m.content),
      });
      continue;
    }
    if (role === 'assistant') {
      const msg = {
        role: 'assistant',
        content: typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map((p) => (p && p.text) || '').join('') : ''),
      };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        msg.tool_calls = m.tool_calls.map((tc, idx) => ({
          id: (() => {
            // A call that never had an id gets a fresh unique one, never the fixed 'toolu_akron_N'
            // fallback: that id repeated in every turn and Anthropic rejected the history (400) after
            // a failover (hunt 53).
            const clean = tc.id ? sanitizeToolCallId(tc.id, idx + 1) : geminiToolCallId(tc.function && tc.function.name);
            if (tc.id) rawToCleanId.set(tc.id, clean);
            return clean;
          })(),
          type: 'function',
          function: {
            name: (tc.function && tc.function.name) || tc.name || 'tool',
            arguments: typeof (tc.function && tc.function.arguments) === 'string'
              ? tc.function.arguments
              : JSON.stringify((tc.function && tc.function.arguments) || {}),
          },
        }));
      }
      out.push(msg);
      continue;
    }
    if (Array.isArray(m.content)) {
      const parts = [];
      for (const p of m.content) {
        if (typeof p === 'string' && p) parts.push({ type: 'text', text: p });
        else if (p && typeof p.text === 'string' && p.text) parts.push({ type: 'text', text: p.text });
        else if (p && p.type === 'image_url' && p.image_url) parts.push(p);
      }
      if (parts.length) out.push({ role, content: parts });
    } else if (m.content != null) {
      out.push({ role, content: String(m.content) });
    }
  }
  return out;
}

async function zaiChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  const apiKey = assertOfficialApiKey(provider, ['ZAI_CODING_API_KEY', 'ZAI_API_KEY', 'ZHIPUAI_API_KEY', 'GLM_API_KEY'], 'zai');
  const base = resolveZaiBase(provider);
  const url = require('./local-router-url').routeLocal(`${base}/chat/completions`);
  const modelId = String((provider && provider.model) || 'glm-5.4');
  const maxOut = Number(maxTokensOverride || (provider && provider.maxTokens)) > 0
    ? Number(maxTokensOverride || (provider && provider.maxTokens))
    : 16384;
  const rLevel = String((provider && provider.reasoningLevel) || '').toLowerCase();
  const buildBody = (allowThinking) => {
    const b = {
      model: modelId,
      messages: toZaiMessages(messages),
      stream: true,
      max_tokens: maxOut,
    };
    if (Array.isArray(tools) && tools.length) {
      b.tools = tools.map((t) => {
        const fn = t.function || t;
        return {
          type: 'function',
          function: {
            name: fn.name,
            description: fn.description || '',
            parameters: fn.parameters || { type: 'object', properties: {} },
          },
        };
      });
      b.tool_choice = 'auto';
    }
    if (allowThinking && /^glm-5/i.test(modelId) && ['low', 'medium', 'high', 'xhigh', 'max'].includes(rLevel)) {
      b.thinking = { type: 'enabled' };
    }
    return b;
  };
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: 'Bearer ' + apiKey,
    'user-agent': OFFICIAL_USER_AGENT,
  };
  const postZai = (payloadObj) => fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payloadObj),
    signal,
  }, 'zai', 180000);

  const firstBody = buildBody(true);
  let res = await postZai(firstBody);
  if (!res.ok && firstBody.thinking && res.status === 400) {
    const errTxt = await res.text().catch(() => '');
    if (res._cleanupAbort) { try { res._cleanupAbort(); } catch (_) {} res._cleanupAbort = null; }
    if (/thinking/i.test(errTxt)) {
      res = await postZai(buildBody(false));
    } else {
      throw httpError('zai', res, errTxt);
    }
  }
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    if (res._cleanupAbort) { try { res._cleanupAbort(); } catch (_) {} res._cleanupAbort = null; }
    throw httpError('zai', res, errTxt);
  }

  const startedAt = Date.now();
  const opened = await openStream(res, signal);
  const message = { role: 'assistant', content: '', tool_calls: [], model: modelId };
  const byIndex = new Map();
  const settle = () => {
    if (!message.finish_reason) message.finish_reason = message.tool_calls.length ? 'tool_calls' : 'stop';
    return message;
  };
  if (opened.empty) throw emptyReplyError('zai');
  if (!opened.isSse) {
    const text = await new Response(opened.stream).text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    const ch = data && data.choices && data.choices[0];
    const msg = ch && ch.message;
    if (!msg) { const be = jsonBodyError('zai', data, text); if (be) throw be; }
    if (msg) {
      if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) onDelta(msg.reasoning_content, true);
      if (typeof msg.content === 'string' && msg.content) { message.content = msg.content; onDelta(msg.content, false); }
      if (Array.isArray(msg.tool_calls)) message.tool_calls = msg.tool_calls;
    }
    if (ch && ch.finish_reason) message.finish_reason = ch.finish_reason;
    if (data && data.model) message.model = String(data.model);
    if (data && data.usage) message.usage = usageEstimator.normalizeCallUsage(data.usage) || data.usage;
    return settle();
  }
  const sseState = { doneSeen: false };
  let terminal = false; // a finish_reason, or the [DONE] sentinel
  for await (const ev of sseEvents(opened.stream, sseState)) {
    if (ev.error) throw jsonBodyError('zai', ev);
    if (ev.model) message.model = String(ev.model);
    if (ev.usage) message.usage = usageEstimator.normalizeCallUsage(ev.usage) || ev.usage;
    const ch = ev.choices && ev.choices[0];
    if (!ch) continue;
    const d = ch.delta || {};
    if (typeof d.reasoning_content === 'string' && d.reasoning_content) {
      onDelta(d.reasoning_content, true);
    }
    if (typeof d.content === 'string' && d.content) {
      message.content += d.content;
      onDelta(d.content, false);
    }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const idx = Number.isFinite(Number(tc.index)) ? Number(tc.index) : 0;
        let acc = byIndex.get(idx);
        if (!acc) {
          acc = {
            // Z.ai sometimes streams a call without an id: a fresh unique id, not the fixed fallback
            // that made every turn's call 'toolu_akron_1' (duplicate ids in history, hunt 53).
            id: tc.id ? sanitizeToolCallId(tc.id, idx + 1) : geminiToolCallId(tc.function && tc.function.name),
            type: 'function',
            function: { name: (tc.function && tc.function.name) || '', arguments: '' },
          };
          byIndex.set(idx, acc);
          message.tool_calls.push(acc);
        }
        if (tc.id) acc.id = sanitizeToolCallId(tc.id, idx + 1);
        if (tc.function && tc.function.name) acc.function.name = tc.function.name;
        if (tc.function && tc.function.arguments) pushToolArg(acc, tc.function.arguments);
        if (onToolDelta && acc.function.name) onToolDelta(toolDeltaPayload(acc));
      }
    }
    if (ch.finish_reason) { message.finish_reason = ch.finish_reason; terminal = true; }
  }
  // A clean EOF with neither finish_reason nor [DONE] is a cut reply.
  if (!terminal && !sseState.doneSeen) throw incompleteStreamError('zai', message, startedAt, 'finish_reason');
  return settle();
}

async function zaiModels(provider, signal) {
  const apiKey = assertOfficialApiKey(provider, ['ZAI_CODING_API_KEY', 'ZAI_API_KEY', 'ZHIPUAI_API_KEY', 'GLM_API_KEY'], 'zai');
  const base = resolveZaiBase(provider);
  let live = [];
  try {
    const res = await fetch(base + '/models', {
      headers: {
        accept: 'application/json',
        authorization: 'Bearer ' + apiKey,
        'user-agent': OFFICIAL_USER_AGENT,
      },
      signal,
    });
    const text = await res.text().catch(() => '');
    if (res.ok) {
      const json = JSON.parse(text);
      const arr = json.data || json.models || (Array.isArray(json) ? json : []);
      live = arr.map((m) => {
        const id = String(m.id || m.model || '');
        const cap = num(m.context_window || m.contextLength || m.contextWindow || (/^glm-5/i.test(id) ? 1000000 : 200000));
        return {
          id,
          label: String(m.display_name || m.name || id),
          contextWindow: cap,
          thinking: /^glm-5/i.test(id),
          thinkingLevels: /^glm-5/i.test(id) ? ['auto', 'low', 'medium', 'high'] : [],
        };
      }).filter((m) => m.id);
    } else if (res.status === 401 || res.status === 403) {
      throw httpError('zai', res, text);
    }
  } catch (e) {
    if (e && e.code === 'provider_needs_signin') throw e;
  }
  const seen = new Set(live.map((m) => m.id));
  for (const def of ZAI_DEFAULT_MODELS) {
    if (!seen.has(def.id)) live.push({ ...def });
  }
  return live;
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------
const ADAPTERS = {
  anthropic: anthropicChat,
  codex: codexChat,
  google: googleChat,
  grok: grokChat,
  zai: zaiChat,
  // Akron CyberHunt (verified security companies): replies and tool calls through akroncode.dev.
  cyberhunt: (...a) => require('./cyberhunt').chatAdapter(...a),
};

/** True when this provider uses a non-`/chat/completions` official REST adapter. */
function needsTransport(provider) {
  return !!(provider && ADAPTERS[provider.transport]);
}

async function cliChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  const cliRunner = require('./cli-runner');
  const isHealthPing = Number(maxTokensOverride) > 0
    && Number(maxTokensOverride) <= 32
    && Array.isArray(messages)
    && messages.length === 1
    && String((messages[0] && messages[0].content) || '').trim().toLowerCase() === 'ping';

  if (isHealthPing) {
    const resolved = await cliRunner.resolveCliBinary(provider);
    if (!resolved || !resolved.bin) {
      const kind = cliRunner.providerKind(provider) || 'CLI';
      throw new Error(`${kind} CLI binary is not installed — check Settings → Runtimes & Updates.`);
    }
    const kind = cliRunner.providerKind(provider);
    if (kind) {
      try {
        const providerOauth = require('./provider-oauth');
        const auth = await providerOauth.probeCliAuthStatus(kind).catch(() => null);
        if (auth && auth.ok && auth.loggedIn === false) {
          const err = new Error(`${auth.label || kind} is not signed in — click Sign in / Reconnect first.`);
          err.code = 'provider_needs_signin';
          err.human = true;
          throw err;
        }
      } catch (e) {
        if (e && e.code === 'provider_needs_signin') throw e;
      }
    }
    return cliRunner.runCliTurn({
      provider,
      messages: [{ role: 'user', content: 'Reply with OK only.' }],
      onDelta: onDelta || (() => {}),
      onToolDelta,
      signal,
      singleTurn: true,
      timeoutMs: 25000,
    });
  }

  return cliRunner.runCliTurn({
    provider,
    messages,
    onDelta: onDelta || (() => {}),
    onToolDelta,
    signal,
    singleTurn: !tools || tools.length === 0,
  });
}

function chatCompletion(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta) {
  // Organisation policy: provider tests and model pickers call this directly, not through llm.chatCompletion.
  try { require('./org-policy').assertProviderAllowed(provider); } catch (e) { return Promise.reject(e); }
  const cliRunner = require('./cli-runner');
  const explicitAdapter = provider && provider.transport && ADAPTERS[provider.transport];
  if ((provider && (provider.transport === 'cli' || provider.cliMode === true)) || (!explicitAdapter && cliRunner.isCliProvider(provider))) {
    return cliChat(provider, messages, tools, onDelta, signal, maxTokensOverride, onToolDelta);
  }
  const fn = explicitAdapter;
  if (!fn) throw new Error('no transport for ' + (provider && provider.transport));
  return fn(provider, messages, tools, onDelta || (() => {}), signal, maxTokensOverride, onToolDelta);
}

/**
 * Fetch a provider's model catalog using official API keys or CLI probes.
 */
async function listModels(provider, signal) {
  const effSignal = signal || AbortSignal.timeout(15000);
  const transport = String((provider && provider.transport) || '');
  const cliRunner = require('./cli-runner');

  if (transport === 'cli' || cliRunner.isCliProvider(provider)) {
    const kind = cliRunner.providerKind(provider);
    const resolved = await cliRunner.resolveCliBinary(provider).catch(() => ({ bin: '' }));
    const live = (kind && resolved && resolved.bin && typeof cliRunner.probeCliModels === 'function')
      ? await cliRunner.probeCliModels(kind, resolved.bin).catch(() => [])
      : [];
    let fallback = [];
    try {
      const def = kind ? require('./provider-oauth').provider(kind) : null;
      if (def && Array.isArray(def.models)) fallback = def.models;
    } catch (_) {}
    const seen = new Set(live.map((m) => String((m && m.id) || '').toLowerCase()));
    const merged = [...live];
    for (const fm of fallback) {
      if (fm && fm.id && !seen.has(String(fm.id).toLowerCase())) {
        merged.push({ ...fm });
      }
    }
    return merged;
  }

  if (transport === 'google') {
    return googleModels(provider, effSignal);
  }

  if (transport === 'anthropic') {
    const base = trimBase(provider.baseURL || DEFAULT_ANTHROPIC_BASE);
    const { headers } = anthropicAuth(provider);
    const res = await fetchNoKeyLeak(fetch, base + '/v1/models?limit=100', {
      headers: Object.assign({}, headers, { accept: 'application/json' }),
      signal: effSignal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw httpError('anthropic', res, text);
    let json = null;
    try { json = JSON.parse(text); } catch (_) { return []; }
    const winOf = (m) => num(m.max_input_tokens || m.context_window || m.max_context_window || m.contextWindow);
    return (json.data || []).map((m) => {
      const id = String(m.id || '');
      const cap = m.capabilities && m.capabilities.thinking;
      const supportsThink = typeof m.thinking === 'boolean'
        ? m.thinking
        : (typeof cap === 'boolean'
          ? cap
          : !/^claude-(?:3-(?:haiku|sonnet|opus)|2)/i.test(id));
      const levels = supportsThink
        ? (/^claude-(?:opus|fable)-5/i.test(id) ? ['auto', 'low', 'medium', 'high', 'xhigh'] : ['auto', 'low', 'medium', 'high'])
        : [];
      return {
        id,
        label: String(m.display_name || id || ''),
        contextWindow: winOf(m),
        thinking: supportsThink,
        thinkingLevels: levels,
      };
    }).filter((m) => m.id);
  }

  if (transport === 'codex') {
    const apiKey = assertOfficialApiKey(provider, ['OPENAI_API_KEY'], 'openai');
    const base = trimBase(provider.baseURL || DEFAULT_OPENAI_BASE).replace(/\/responses$/, '');
    const res = await fetch(base + '/models', {
      headers: {
        accept: 'application/json',
        authorization: 'Bearer ' + apiKey,
        'user-agent': OFFICIAL_USER_AGENT,
      },
      signal: effSignal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw httpError('openai', res, text);
    let json = null;
    try { json = JSON.parse(text); } catch (_) { return []; }
    const list = json.data || json.models || (Array.isArray(json) ? json : []);
    return list.map((m) => {
      const id = String(m.id || m.model || m.slug || '');
      const thinks = /\b(gpt-5|o[1-4]|codex)\b/i.test(id);
      const levels = thinks ? ['auto', 'low', 'medium', 'high', 'xhigh'] : [];
      return {
        id,
        label: String(m.display_name || m.displayName || id),
        contextWindow: num(m.context_window || m.contextWindow || m.max_tokens),
        thinking: thinks,
        thinkingLevels: levels,
      };
    }).filter((m) => m.id);
  }

  if (transport === 'grok') {
    const apiKey = assertOfficialApiKey(provider, ['XAI_API_KEY'], 'grok');
    const base = trimBase(provider.baseURL || DEFAULT_XAI_BASE).replace(/\/responses$/, '');
    const res = await fetch(base + '/models', {
      headers: {
        accept: 'application/json',
        authorization: 'Bearer ' + apiKey,
        'user-agent': OFFICIAL_USER_AGENT,
      },
      signal: effSignal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw httpError('grok', res, text);
    let json = null;
    try { json = JSON.parse(text); } catch (_) { return []; }
    const list = json.data || json.models || (Array.isArray(json) ? json : []);
    return list.map((m) => {
      const id = String(m.id || m.model || '');
      const thinks = /grok-[3-9]/.test(id);
      return {
        id,
        label: String(m.display_name || m.displayName || m.name || id),
        contextWindow: num(m.context_window || m.contextLength || m.max_context_window || m.max_tokens),
        thinking: thinks,
        thinkingLevels: thinks ? ['auto', 'low', 'medium', 'high'] : [],
      };
    }).filter((m) => m.id);
  }

  if (transport === 'zai') {
    return zaiModels(provider, effSignal);
  }

  return [];
}

module.exports = { sseEvents, fetchNoKeyLeak,
  chatCompletion,
  openStream, sseChunkCarriesData, sniffBodyKind,
  needsTransport, claudeGeneration,
  listModels,
  setClientVersions,
  undiciMatchesRuntime,
  warmHttpEndpoint,
  adapters: ADAPTERS,
  // exported for tests
  _internal: {
    httpError, sseEvents, openStream, toAnthropicBody, anthropicAuth, anthropicFinish, sanitizeToolCallId,
    toCodexInput, toCodexTools, toGeminiContents, geminiFinish, responsesChat, zaiChat, zaiModels, resolveZaiBase, toZaiMessages,
    googleModels, googleModelList, OFFICIAL_USER_AGENT,
    toGeminiSchema, toGeminiDeclarations, anthropicSupportsThinking, anthropicOutputCap, normalizeClaudeId, learnedOutputCaps,
    setClientVersions, formatResetIn, assertOfficialApiKey, baseUrlIsOfficial, cliChat,
    DEFAULT_ANTHROPIC_BASE, DEFAULT_OPENAI_BASE, DEFAULT_GEMINI_BASE, DEFAULT_XAI_BASE, DEFAULT_ZAI_CODING_BASE, DEFAULT_ZAI_BASE,
    jsonBodyError, anthropicStreamError, responsesStreamError, responsesIncompleteFinish,
    geminiAbnormalFinish, geminiToolCallId, concatDedupBlocks,
    claudeAllowanceHint, sseChunkCarriesData, sniffBodyKind, STREAM_MAX_MS,
  },
};
