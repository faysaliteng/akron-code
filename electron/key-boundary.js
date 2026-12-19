'use strict';
/**
 * The window never holds a full provider key.
 *
 * Provider API keys (and OAuth tokens) live in the secret store and reach main through
 * store.getSettings() / store.getOrchestrator() (secret-fields.js hydrate). Before this module the
 * renderer received them whole (Settings, the orchestrator, the FreeLLM router token), kept a copy in
 * localStorage `autobot:providerKeys`, and sent them back on every chat turn.
 *
 * Now:
 *   - out: the channels that return settings, the orchestrator or a router token give the window masked
 *     values only ("••••abcd", secret-fields.js mask()). OUTBOUND below lists them.
 *   - in:  every IPC argument is scanned once; a masked value in a secret field (apiKey, accessToken,
 *     refreshToken, or a providerKeys entry) is put back to the real key here in main, before the
 *     handler runs. The real key is found by the row's endpoint (baseURL), never just by position, so
 *     a masked key for endpoint B never turns into the stored key of endpoint A. A masked value with no
 *     stored key behind it becomes '' on a provider row (an OAuth token is fetched again by provider
 *     hydration); on any other object (Slack, Linear settings) it stays masked, which their own handlers
 *     read as "unchanged".
 *   - settings/orchestrator saves: a masked value means "unchanged"; secret-fields.js persist() is the
 *     store-level backstop for the same rule (restoreMasked). This layer resolves by endpoint first,
 *     because persist() can only match by path.
 *
 * A value the user has just typed (not masked) passes through unchanged: that is how a new key arrives.
 */
const sf = require('./secret-fields');

const SECRET_FIELDS = new Set(['apiKey', 'accessToken', 'refreshToken']);
const KEY_MAPS = new Set(['providerKeys']);
// Payload branches that never hold a key and can be large: not walked.
const SKIP = new Set(['messages', 'convs', 'conversations', 'content', 'attachments', 'history', 'text', 'events', 'files', 'dataUrl', 'image', 'images']);
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 8;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const { mask, isMasked } = sf;

function normBase(u) {
  return String(u || '').trim().replace(/\/+$/, '').replace(/^(https?:\/\/)localhost\b/i, '$1127.0.0.1').toLowerCase();
}
/** True only for this machine's own router: http(s), host exactly localhost / 127.0.0.1 / [::1], port 3001, 31415
 *  or the moved local-router port, no user:password. (An unanchored pattern matched https://evil.example/localhost:3001/v1.) */
function isLocalRouterBase(base) {
  let u;
  try { u = new URL(String(base || '').trim()); } catch (_) { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') return false;
  const ports = new Set(['3001', '31415']);
  try {
    const lr = require('./local-router-url');
    if (lr.hasMoved && lr.hasMoved()) ports.add(String(new URL(lr.localRouterBase()).port));
  } catch (_) {}
  return ports.has(u.port);
}

/** The last four characters a mask shows ('' when it shows none). */
function maskTail(v) {
  const s = String(v || '');
  return isMasked(s) ? s.slice(sf.MASK_PREFIX.length) : '';
}

// ---------------------------------------------------------------- out: mask

/** Deep copy of `obj` with every secret field and every providerKeys value masked. */
function maskDeep(obj, depth = 0) {
  if (depth > MAX_DEPTH || obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((v) => maskDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (DANGEROUS.has(k)) continue;
    if (SECRET_FIELDS.has(k) && typeof v === 'string') { out[k] = isMasked(v) ? v : mask(v); continue; }
    if (KEY_MAPS.has(k) && isObj(v)) {
      const m = {};
      for (const [mk, mv] of Object.entries(v)) if (!DANGEROUS.has(mk)) m[mk] = typeof mv === 'string' ? (isMasked(mv) ? mv : mask(mv)) : mv;
      out[k] = m;
      continue;
    }
    out[k] = maskDeep(v, depth + 1);
  }
  return out;
}

/** True when `obj` still carries a full (unmasked) secret anywhere a key lives. */
function hasFullKey(obj, depth = 0) {
  if (depth > MAX_DEPTH || obj == null || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) return obj.some((v) => hasFullKey(v, depth + 1));
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_FIELDS.has(k) && typeof v === 'string' && v && !isMasked(v)) return true;
    if (KEY_MAPS.has(k) && isObj(v) && Object.values(v).some((x) => typeof x === 'string' && x && !isMasked(x))) return true;
    if (hasFullKey(v, depth + 1)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- in: real keys by endpoint

function defaultSources() {
  const out = { settings: {}, orchestrator: {}, extra: () => [] };
  try { const store = require('./store'); out.settings = store.getSettings() || {}; out.orchestrator = (store.getOrchestrator && store.getOrchestrator()) || {}; } catch (_) {}
  out.extra = (base, settings) => {
    const found = [];
    try {
      const orchRouter = require('./orch-router');
      const k = orchRouter.resolvePaidProviderApiKey({ baseURL: base }, { settings, secretstore: require('./secretstore') });
      if (k) found.push(String(k));
    } catch (_) {}
    if (isLocalRouterBase(base)) {
      try { const c = require('./freellm').loadConfig(); if (c && c.token) found.push(String(c.token)); } catch (_) {}
    }
    return found;
  };
  return out;
}

/** Every real key the stores hold for endpoint `base`, best first. */
function candidatesFor(base, src) {
  const nb = normBase(base);
  if (!nb) return [];
  const out = [];
  const add = (v) => { const s = typeof v === 'string' ? v.trim() : ''; if (s && !isMasked(s) && !out.includes(s)) out.push(s); };
  const s = src.settings || {};
  for (const [k, v] of Object.entries(s.providerKeys || {})) if (normBase(k) === nb) add(v);
  if (s.provider && normBase(s.provider.baseURL) === nb) add(s.provider.apiKey);
  const walk = (node, depth) => {
    if (depth > 6 || node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x) => walk(x, depth + 1)); return; }
    if (typeof node.apiKey === 'string' && normBase(node.baseURL) === nb) add(node.apiKey);
    for (const [k, v] of Object.entries(node)) if (!DANGEROUS.has(k) && k !== 'providerKeys' && v && typeof v === 'object') walk(v, depth + 1);
  };
  walk(src.orchestrator, 0);
  walk(s.orchPaidProviders, 0);
  if (typeof src.extra === 'function') { try { for (const v of src.extra(base, s) || []) add(v); } catch (_) {} }
  return out;
}

/** The real key behind masked value `masked` for endpoint `base`, or '' when none is stored. */
function realKeyFor(base, masked, src = null) {
  const list = candidatesFor(base, src || defaultSources());
  if (!list.length) return '';
  const tail = maskTail(masked);
  if (tail) { const hit = list.find((k) => k.endsWith(tail)); if (hit) return hit; }
  return list[0];
}

/**
 * A copy of `value` with every masked secret put back to the real one. `ref` is the stored object the
 * value mirrors (settings for a settings save, the orchestrator for an orchestrator save): a masked
 * leaf whose stored twin at the same place belongs to the same endpoint keeps that stored value.
 */
function unmaskDeep(value, src, ref = undefined, depth = 0) {
  if (depth > MAX_DEPTH || value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((el, i) => {
      let twin;
      if (Array.isArray(ref)) {
        twin = el && typeof el === 'object' && typeof el.id === 'string' && el.id ? ref.find((r) => r && r.id === el.id) : ref[i];
      }
      return unmaskDeep(el, src, twin, depth + 1);
    });
  }
  let out = null; // copy on first change only
  const set = (k, v) => { if (!out) out = { ...value }; out[k] = v; };
  const refObj = isObj(ref) ? ref : null;
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS.has(k) || SKIP.has(k)) continue;
    if (SECRET_FIELDS.has(k)) {
      if (!isMasked(v)) continue;
      const twin = refObj ? refObj[k] : undefined;
      const sameEndpoint = refObj && normBase(refObj.baseURL) === normBase(value.baseURL);
      if (sameEndpoint && typeof twin === 'string' && twin && !isMasked(twin) && (!maskTail(v) || twin.endsWith(maskTail(v)))) { set(k, twin); continue; }
      // API keys are looked up by endpoint; OAuth tokens are fetched fresh by provider hydration.
      const real = k === 'apiKey' ? realKeyFor(value.baseURL, v, src) : '';
      if (real) { set(k, real); continue; }
      // Nothing stored for it: a provider row goes on with no key (hydration may still find one). Any
      // other object keeps its mask, so a handler that reads "masked = unchanged" (Slack, Linear) still can.
      if (looksLikeProvider(value)) set(k, '');
      continue;
    }
    if (KEY_MAPS.has(k) && isObj(v)) {
      const refMap = refObj && isObj(refObj[k]) ? refObj[k] : {};
      let m = null;
      for (const [mk, mv] of Object.entries(v)) {
        if (DANGEROUS.has(mk) || !isMasked(mv)) continue;
        if (!m) m = { ...v };
        const twin = refMap[mk];
        const real = (typeof twin === 'string' && twin && !isMasked(twin)) ? twin : realKeyFor(mk, mv, src);
        if (real) m[mk] = real; else delete m[mk];
      }
      if (m) set(k, m);
      continue;
    }
    if (v && typeof v === 'object') {
      const next = unmaskDeep(v, src, refObj ? refObj[k] : undefined, depth + 1);
      if (next !== v) set(k, next);
    }
  }
  return out || value;
}

/** A provider / orchestrator row: the only objects whose unresolvable mask becomes ''. */
function looksLikeProvider(o) {
  return Boolean(o && (o.baseURL || o.oauthProvider || o.transport || o.model || o.routingMode));
}

/** Cheap check before the copy: does `value` carry any masked secret? */
function hasMasked(value, depth = 0) {
  if (depth > MAX_DEPTH || value == null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => hasMasked(v, depth + 1));
  for (const [k, v] of Object.entries(value)) {
    if (SKIP.has(k)) continue;
    if (SECRET_FIELDS.has(k) && isMasked(v)) return true;
    if (KEY_MAPS.has(k) && isObj(v) && Object.values(v).some(isMasked)) return true;
    if (v && typeof v === 'object' && hasMasked(v, depth + 1)) return true;
  }
  return false;
}

const looksLikeUrl = (s) => typeof s === 'string' && /^https?:\/\//i.test(s.trim());

/**
 * IPC arguments with masked keys put back. Objects are matched by endpoint; a bare masked string
 * argument (ollamaModels(baseURL, apiKey)) uses the nearest URL argument before it.
 * `refs` maps an argument index to the stored object it mirrors (for saves).
 */
function unmaskArgs(args, { sources = null, refs = null } = {}) {
  let src = null;
  const getSrc = () => (src || (src = sources ? (typeof sources === 'function' ? sources() : sources) : defaultSources()));
  let changed = false;
  const out = args.map((a, i) => {
    if (typeof a === 'string' && isMasked(a)) {
      changed = true;
      let base = '';
      for (let j = i - 1; j >= 0; j--) if (looksLikeUrl(args[j])) { base = args[j]; break; }
      // A bare masked string with no endpoint before it is not ours to change.
      return base ? realKeyFor(base, a, getSrc()) : a;
    }
    if (!a || typeof a !== 'object' || !hasMasked(a)) return a;
    changed = true;
    const ref = refs && typeof refs[i] === 'function' ? refs[i](getSrc()) : undefined;
    return unmaskDeep(a, getSrc(), ref);
  });
  return changed ? out : args;
}

// ---------------------------------------------------------------- the IPC boundary

const maskResult = (r) => maskDeep(r);
/** Channels whose result reaches the window masked. */
const OUTBOUND = Object.freeze({
  'autobot:getSettings': maskResult,
  'autobot:setSettings': maskResult,
  'autobot:getOrchestrator': maskResult,
  'autobot:setOrchestrator': maskResult,
  'autobot:poolsPreset': maskResult,
  'autobot:orchPaidProvidersGet': maskResult,
  'autobot:orchPaidProviderSave': maskResult,
  'autobot:orchPaidProviderDelete': maskResult,
  // The local FreeLLM router token: the picker only needs to know it exists.
  'autobot:freellmDetect': (r) => (isObj(r) && typeof r.unifiedKey === 'string' && r.unifiedKey ? { ...r, unifiedKey: mask(r.unifiedKey) } : r),
  // The export is written to a file in main; the window only shows where.
  'autobot:freellmExportKeys': (r) => { if (!isObj(r)) return r; const { payload, ...rest } = r; void payload; return rest; },
  // The settings / orchestrator secret blobs are never read by the window, and no other secret either:
  // the store also holds provider keys under plain names (media keys by provider id, the Auto router's
  // OpenRouter / DeepSeek keys), and secretGet handed them out whole. The window only learns whether a
  // secret exists, as a mask; main reads the real value itself.
  'autobot:secretGet': (r, args) => {
    if (String(args[1] || '').startsWith(sf.blobName(''))) return null;
    return typeof r === 'string' && r ? mask(r) : r;
  },
  'autobot:secretList': (r) => (Array.isArray(r) ? r.filter((n) => !String((n && n.name) || n).startsWith(sf.blobName(''))) : r),
});

/** For saves: the stored object the incoming argument mirrors, so "masked" can mean "unchanged". */
const SAVE_REFS = Object.freeze({
  'autobot:setSettings': { 0: (src) => src.settings },
  'autobot:setOrchestrator': { 0: (src) => src.orchestrator },
});

/**
 * Wrap ipcMain.handle so every handler gets real keys in and every OUTBOUND channel gives masked keys
 * out. Call before any handler is registered.
 */
function install(ipcMain, { sources = null } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function' || ipcMain.__akronKeyBoundary) return;
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = function keyBoundaryHandle(channel, fn) {
    if (typeof fn !== 'function') return handle(channel, fn);
    const outFn = OUTBOUND[channel];
    const refs = SAVE_REFS[channel] || null;
    return handle(channel, function keyBoundaryInvoke(event, ...rest) {
      let args = rest;
      try { args = unmaskArgs(rest, { sources, refs }); } catch (_) { args = rest; }
      const res = fn.call(this, event, ...args);
      if (!outFn) return res;
      const shape = (r) => { try { return outFn(r, [event, ...rest]); } catch (_) { return maskDeep(r); } };
      return res && typeof res.then === 'function' ? res.then(shape) : shape(res);
    });
  };
  Object.defineProperty(ipcMain, '__akronKeyBoundary', { value: true });
}

module.exports = {
  install, maskDeep, hasFullKey, unmaskDeep, unmaskArgs, realKeyFor, candidatesFor, normBase, OUTBOUND,
  mask, isMasked, isLocalRouterBase,
};
