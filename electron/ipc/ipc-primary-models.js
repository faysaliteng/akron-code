'use strict';
/**
 * The model picker's list for the primary provider's own endpoint (Settings → Models & Accounts →
 * "LLM Provider (OpenAI-compatible)", Custom preset). Owner, 13 Dec 2026: a custom remote base
 * (e.g. https://host/v1) serving 12 models showed nothing in the composer picker, because picker rows
 * came only from built-in presets and Orchestrator paid providers.
 *
 * The window never holds the real key (key-boundary.js), so main lists GET {base}/models itself:
 *   - only for a base the app was configured with: settings.provider.baseURL or a providerKeys entry;
 *   - the key is the one stored for exactly that base (key-boundary realKeyFor matches by endpoint);
 *   - the request goes only to {base}/models, and redirects are refused, so the key never reaches
 *     any other host;
 *   - the reply carries model ids and whether a key exists, never the key itself.
 */
const keyBoundary = require('../key-boundary');

const SKIP_RE = /(embed|embedding|whisper|tts|moderation|rerank)/i;

/** The base as a clean http(s) URL string without trailing slashes, or '' when it is not one. */
function cleanBase(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  let u;
  try { u = new URL(s); } catch (_) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  return s;
}

/** True when `base` is one the owner configured: the primary provider's base or a providerKeys entry. */
function isConfiguredBase(settings, base) {
  const nb = keyBoundary.normBase(base);
  if (!nb) return false;
  const s = settings || {};
  if (s.provider && keyBoundary.normBase(s.provider.baseURL) === nb) return true;
  return Object.keys(s.providerKeys || {}).some((k) => keyBoundary.normBase(k) === nb);
}

/** { id, contextWindow }[] from an OpenAI-style { data: [...] } or { models: [...] } reply. */
function parseModels(payload) {
  const raw = Array.isArray(payload && payload.data) ? payload.data
    : Array.isArray(payload && payload.models) ? payload.models
      : Array.isArray(payload) ? payload : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String((item && typeof item === 'object' ? (item.id || item.name || item.model) : item) || '').trim();
    if (!id || seen.has(id) || SKIP_RE.test(id)) continue;
    seen.add(id);
    const ctx = Number(item && typeof item === 'object' && (item.context_length || item.contextWindow || item.max_context_length || item.max_model_len)) || 0;
    out.push({ id, contextWindow: ctx > 0 ? ctx : 0 });
    if (out.length >= 500) break;
  }
  return out;
}

/** GET {base}/models with the key for that base. Never throws. */
async function fetchEndpointModels(base, apiKey, { fetchImpl = fetch, timeout = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeout);
  try {
    const headers = { accept: 'application/json' };
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    // redirect 'manual': a 30x to another host must never carry the key there, and the picker says
    // where the server points instead of "Unreachable" (re-hunt 41: http→https, a missing /v1).
    const res = await fetchImpl(base + '/models', { method: 'GET', headers, redirect: 'manual', signal: ctrl.signal });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers && typeof res.headers.get === 'function' ? String(res.headers.get('location') || '') : '';
      return { ok: false, models: [], detail: 'Redirects' + (loc ? ' to ' + loc.slice(0, 120) : '') + ': use that address as the base URL' };
    }
    if (res.type === 'opaqueredirect') return { ok: false, models: [], detail: 'Redirects: use the final address as the base URL' };
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const detail = (res.status === 401 || res.status === 403) ? 'Key rejected (' + res.status + ')' : 'Status ' + res.status;
      return { ok: false, models: [], detail };
    }
    let payload = null;
    try { payload = JSON.parse(text); } catch (_) { return { ok: false, models: [], detail: 'Not a /models reply' }; }
    const models = parseModels(payload);
    return { ok: true, models, detail: models.length + ' model' + (models.length === 1 ? '' : 's') };
  } catch (e) {
    return { ok: false, models: [], detail: /abort/i.test(String((e && e.message) || e)) ? 'Timed out' : 'Unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/** The handler body, with its sources injectable for tests. */
async function primaryProviderModels(payload, { getSettings, resolveKey, fetchImpl, timeout } = {}) {
  const base = cleanBase(payload && payload.baseURL);
  if (!base) return { ok: false, base: '', hasKey: false, models: [], detail: 'No endpoint' };
  const settings = (getSettings ? getSettings() : {}) || {};
  if (!isConfiguredBase(settings, base)) return { ok: false, base, hasKey: false, models: [], detail: 'Not a configured endpoint' };
  // The key stored for exactly this base (by endpoint, never by position); the window's own value is ignored.
  const apiKey = String((resolveKey ? resolveKey(base) : keyBoundary.realKeyFor(base, '')) || '').trim();
  const hasKey = Boolean(apiKey);
  if (!hasKey && !keyBoundary.isLocalRouterBase(base) && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(base)) {
    return { ok: false, base, hasKey: false, models: [], detail: 'No API key' };
  }
  const r = await fetchEndpointModels(base, apiKey, { fetchImpl, timeout });
  return { ...r, base, hasKey };
}

function register({ ipcMain, store }) {
  ipcMain.handle('autobot:primaryProviderModels', async (event, payload) => {
    try {
      return await primaryProviderModels(payload, { getSettings: () => (store.getSettings ? store.getSettings() : {}) });
    } catch (e) {
      return { ok: false, base: '', hasKey: false, models: [], detail: String((e && e.message) || e).slice(0, 160) };
    }
  });
}

module.exports = { register, primaryProviderModels, fetchEndpointModels, parseModels, isConfiguredBase, cleanBase };
