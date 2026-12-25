'use strict';
/**
 * Akron's adapters for the SwoopDive package (swoopdive/): the package takes a provider, a browser surface and
 * a few callbacks; this module builds them from Akron's own layers, so SwoopDive runs with whatever the user
 * chose in Settings → Models (an API key, a signed-in account through its CLI, a local model), with Akron
 * Tiny or a saved fast model as its fast tier, and with Akron's Browser pane as its web surface.
 *
 *   createAkronProvider()   the main provider: electron/llm.js chatCompletion over the resolved runtime
 *   fastProviderFor()       a fast tier: `settings.deepdiveFast` (a model id on the main provider's server, or a
 *                           base URL + key) else Akron Tiny when it is signed in
 *   realtimeFor()           the realtime session behind SwoopDive's live mode (OpenAI Realtime by default, Gemini Live
 *                           by setting) from a saved key or the macOS Keychain (services "openai" / "gemini", account
 *                           "api-key"); the key is read when a run needs it and kept nowhere else
 *   journalCipher()         Electron safeStorage as the journal's line cipher (Keychain-backed), when available
 */
const providers = require('../swoopdive/providers');

/** Keys for a realtime stream from the saved providers: an OpenAI key for api.openai.com, a Gemini key for Google. */
function liveKeysFromSettings(settings) {
  const out = {};
  const seen = [];
  const push = (p) => { if (p && typeof p === 'object') seen.push(p); };
  push(settings && settings.provider);
  const list = settings && settings.providers;
  if (Array.isArray(list)) list.forEach(push); else if (list && typeof list === 'object') Object.values(list).forEach(push);
  for (const p of seen) {
    const base = String(p.baseURL || p.baseUrl || '').toLowerCase();
    const key = String(p.apiKey || '').trim();
    if (!key) continue;
    if (/api\.openai\.com/.test(base) && !out.openai) out.openai = key;
    if (/generativelanguage\.googleapis\.com/.test(base) && !out.gemini) out.gemini = key;
  }
  return out;
}

const keychainCache = new Map(); // service → { at, key }
/** A key from the macOS Keychain (generic password, account "api-key"); '' when absent. Never logged. */
function keychainKey(service, { platform = process.platform, execFileSync = null, ttlMs = 60000, now = Date.now } = {}) {
  if (platform !== 'darwin') return '';
  const c = keychainCache.get(service);
  if (c && now() - c.at < ttlMs) return c.key;
  let key = '';
  try {
    const ex = execFileSync || require('child_process').execFileSync;
    key = String(ex('/usr/bin/security', ['find-generic-password', '-s', service, '-a', 'api-key', '-w'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim();
  } catch (_) { key = ''; }
  keychainCache.set(service, { at: now(), key });
  return key;
}

function parseArgs(a) { if (a && typeof a === 'object') return a; try { return JSON.parse(String(a || '{}')); } catch (_) { return { _raw: String(a || '') }; } }

const isCli = (p) => { try { return require('./cli-runner').isCliProvider(p); } catch (_) { return false; } };
/**
 * SwoopDive has a loop of its own and asks the model for one answer after the other. Google does not allow its Antigravity
 * plan to be used like that ("repurposing the Antigravity harness as a raw model proxy for an external agent loop",
 * antigravity.google/docs/faq, read 24 Dec 2026) and may close the user's access. A Gemini API key is fine, and so are chats
 * and teams with Antigravity: there Google's own program does the work.
 */
const onGooglePlan = (p) => { if (!isCli(p)) return false; try { return /^(?:antigravity|agy|google|gemini)$/.test(require('./cli-runner').providerKind(p)); } catch (_) { return false; } };
const NO_GOOGLE_PLAN = 'SwoopDive cannot use your Google Antigravity plan: Google does not allow that use and could close your access. Choose another model for this chat, or add a Gemini API key in Settings → Models.';

/**
 * The main provider over Akron's layer. The runtime is resolved per call (the saved provider may change
 * between runs), normalised like a chat turn's; CLI-backed accounts work because llm.chatCompletion routes them.
 */
function createAkronProvider({ resolve = null, llm = null, now = Date.now, env = process.env } = {}) {
  // Developer override: SWOOPDIVE_PROVIDER / SWOOPDIVE_BASE_URL (+ SWOOPDIVE_API_KEY, SWOOPDIVE_MODEL) in the environment
  // name a provider directly, bypassing the saved one. Keys stay in the environment; nothing is written anywhere.
  if (env && (env.SWOOPDIVE_PROVIDER || env.SWOOPDIVE_BASE_URL)) {
    const p = providers.providerFromEnv(env);
    if (p) return { ...p, id: `env:${p.id}`, describe: async () => ({ id: p.id, model: p.model, baseURL: p.baseUrl || '', cli: false, env: true }), hydrated: async () => ({ model: p.model, baseURL: p.baseUrl || '', apiKey: '' }) };
  }
  const theLlm = () => llm || require('./llm');
  const theResolve = resolve || (() => require('./provider-hydrate').resolveRuntimeForTurn({}));
  let last = null;
  async function hydrated() {
    const rt = await theResolve();
    const ph = require('./provider-hydrate');
    if (!(rt && rt.provider && ph.isUsableProviderNode(rt.provider))) throw Object.assign(new Error('No model is configured. Pick a provider in Settings → Models first.'), { code: 'no_provider' });
    const L = theLlm();
    const p = typeof L.normalizeProvider === 'function' ? { ...rt.provider, ...L.normalizeProvider(rt.provider) } : rt.provider;
    if (onGooglePlan(p)) throw Object.assign(new Error(NO_GOOGLE_PLAN), { code: 'google_plan' });
    last = p;
    return p;
  }
  async function complete({ messages, tools = null, maxTokens = 400, signal = null, onDelta = null } = {}) {
    const t0 = now();
    const p = await hydrated();
    let text = '';
    const res = await theLlm().chatCompletion(p, messages, tools && tools.length ? tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } } })) : null,
      (t, think) => { if (think || !t) return; text += t; if (onDelta) { try { onDelta(t); } catch (_) {} } }, signal, maxTokens);
    if (!text && res) { const t = typeof res === 'string' ? res : (res.content || res.text || (res.message && res.message.content) || ''); if (t) { text = String(t); if (onDelta) { try { onDelta(text); } catch (_) {} } } }
    const toolCalls = res && Array.isArray(res.tool_calls) ? res.tool_calls.map((c, i) => ({ id: c.id || `call_${i}`, name: c.function ? c.function.name : c.name, args: parseArgs(c.function ? c.function.arguments : c.args) })).filter((c) => c.name) : [];
    return { text, toolCalls, usage: (res && res.usage) || null, ms: now() - t0, model: p.model || '' };
  }
  /** One tiny request (HTTP providers only: a CLI account has no connection to keep warm). */
  async function warm({ signal = null } = {}) {
    const t0 = now();
    const p = await hydrated();
    if (isCli(p)) return { ms: 0, skipped: 'cli' };
    try { await complete({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 1, signal }); } catch (_) {}
    return { ms: now() - t0 };
  }
  return { id: 'akron', kind: 'akron', get model() { return last ? String(last.model || '') : ''; }, complete, warm, hydrated, describe: async () => { const p = await hydrated(); return { id: p.id || '', model: p.model || '', baseURL: p.baseURL || '', cli: isCli(p) }; }, streams: true, supportsTools: true, supportsImages: true };
}

/**
 * The fast tier. `settings.deepdiveFast`: a string (a model id served by the main provider's base URL) or
 * `{ model, baseURL?, apiKey? }`. Without it, Akron Tiny when it is signed in; else none.
 */
async function fastProviderFor({ settings = {}, mainProvider = null, tiny = undefined } = {}) {
  const cfg = settings && settings.deepdiveFast;
  const spec = typeof cfg === 'string' ? { model: cfg.trim() } : (cfg && typeof cfg === 'object' ? cfg : null);
  if (spec && spec.model) {
    let base = String(spec.baseURL || spec.baseUrl || '').trim();
    let key = String(spec.apiKey || '').trim();
    if ((!base || !key) && mainProvider && typeof mainProvider.describe === 'function') {
      try { const d = await mainProvider.hydrated(); if (d && d.baseURL && !/^cli:/i.test(String(d.baseURL))) { base = base || String(d.baseURL); key = key || String(d.apiKey || ''); } } catch (_) {}
    }
    if (base) { try { return providers.createOpenAICompatible({ baseUrl: base, apiKey: key, model: String(spec.model), name: `fast:${spec.model}` }); } catch (_) {} }
  }
  const tn = tiny !== undefined ? tiny : (() => { try { return require('./akron-tiny'); } catch (_) { return null; } })();
  if (tn && typeof tn.chat === 'function' && (typeof tn.isReady !== 'function' || tn.isReady())) { try { return providers.createAkronTiny({ tiny: tn }); } catch (_) {} }
  return null;
}

/**
 * The realtime session factory behind SwoopDive (its only mode): OpenAI Realtime (`gpt-realtime-2.1`) by default,
 * Gemini Live when `settings.deepdiveLiveBackend` is "gemini" or only a Gemini key exists; null without a key.
 * `settings.deepdiveLiveModel` overrides the model id. The key is read when a run needs it and kept nowhere else.
 */
function realtimeFor({ settings = {}, keychain = keychainKey, WebSocketImpl = null } = {}) {
  const saved = liveKeysFromSettings(settings);
  const want = String((settings && settings.deepdiveLiveBackend) || 'openai').toLowerCase();
  const oai = saved.openai || keychain('openai');
  const gem = saved.gemini || keychain('gemini');
  const id = String((settings && settings.deepdiveLiveModel) || '');
  // A saved model id belongs to one of the two: the other one runs its own default.
  const model = (backend) => (/gemini/i.test(id) === (backend === 'gemini') ? id : '');
  const make = (backend, apiKey) => Object.assign(providers.createRealtime({ backend, apiKey, model: model(backend), WebSocketImpl }), { has: { openai: !!oai, gemini: !!gem } });
  if (want !== 'gemini' && oai) return make('openai', oai);
  if (gem) return make('gemini', gem);
  if (oai) return make('openai', oai);
  return null;
}
/** A run that ended because the key's account is empty: how to go on with the other saved key (never switched by itself: the pictures of the screen would go to another company). */
function withKeyHint(end, has = {}) {
  if (!end || end.status !== 'failed' || !/\bcredits?\b|\bquota\b|\bbilling\b/i.test(String(end.message || ''))) return end;
  const other = /gemini|google/i.test(`${end.backend || ''} ${end.message}`) ? (has.openai ? 'OpenAI' : '') : (has.gemini ? 'Gemini' : '');
  return other ? { ...end, message: `${end.message} You also have a ${other} key: choose ${other} as the live model in Settings → Permissions & Privacy → SwoopDive.` } : end;
}
/** The one-line explanation when no realtime key exists (the panel and the CLI show it). */
const NO_LIVE_HINT = process.platform === 'darwin'
  ? 'SwoopDive needs a live-video model. Add an OpenAI key (Keychain service "openai", account "api-key") or a Gemini key (service "gemini"), or a saved OpenAI / Gemini provider in Settings → Models.'
  : 'SwoopDive needs a live-video model. Save an OpenAI or Gemini provider with an API key in Settings → Models.';

/** Electron's safeStorage as the journal's cipher; null when it is not available (tests, Linux without a keyring). */
function journalCipher() {
  try {
    const { safeStorage } = require('electron');
    if (!safeStorage || !safeStorage.isEncryptionAvailable || !safeStorage.isEncryptionAvailable()) return null;
    return { encrypt: (s) => safeStorage.encryptString(String(s)).toString('base64'), decrypt: (b) => safeStorage.decryptString(Buffer.from(String(b), 'base64')) };
  } catch (_) { return null; }
}

module.exports = { createAkronProvider, onGooglePlan, NO_GOOGLE_PLAN, fastProviderFor, realtimeFor, withKeyHint, journalCipher, liveKeysFromSettings, keychainKey, NO_LIVE_HINT };
