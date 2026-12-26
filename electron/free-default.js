'use strict';
// "auto" with nothing behind it (found 26 Dec 2026 on a first start with new data).
//
// Until something else is picked, "auto" in the message box means Akron's own free-model router. Whoever
// presses "Set up later" in the welcome steps keeps that, and without a key there every message ended in
// "no AI model is connected yet", also when Claude Code or Codex was signed in on this computer.
// So Akron looks first whether the router has any model for it. When it has none, "auto" means what it
// says: Akron picks from what the user is signed in to. A model that was picked by name stays as it is.
const local = require('./local-router-url');

function routerConfig() {
  try { return require('./freellm').loadConfig(); } catch (_) { return null; }
}

/** Does this copy's router stand there without a single key of its own? */
function withoutKeys(config = routerConfig) {
  const cfg = config();
  return Boolean(cfg && !require('./freellm').hasInternalProviders(cfg));
}

/**
 * Has the router no model for this copy of Akron? With a key of its own it has one. Without, only another
 * router behind it could, so it is asked for its list (which runs no model): "none" (503), "not with your
 * token" (401/403), an empty list and nobody listening all mean that a message would fail there.
 */
async function hasNothing(base, { fetchImpl = fetch, config = routerConfig } = {}) {
  if (!withoutKeys(config)) return false;
  const cfg = config();
  try {
    const r = await fetchImpl(local.routeLocal(String(base).replace(/\/+$/, '')) + '/models', { headers: { accept: 'application/json', ...(cfg.token ? { authorization: 'Bearer ' + cfg.token } : {}) }, signal: AbortSignal.timeout(2500) });
    if (r.status === 503 || r.status === 401 || r.status === 403) return true;
    if (r.status !== 200) return false;
    const list = await r.json();
    return Boolean(list && Array.isArray(list.data) && !list.data.length);
  } catch (e) {
    return /ECONNREFUSED/.test(String((e && e.cause && (e.cause.code || e.cause)) || (e && e.code) || ''));
  }
}

/** The window sends the router's own token along as the key; that is no key of the user's. */
function ownToken(key, config) {
  const k = String(key || '').trim();
  return !k || k === String((config() || {}).token || '');
}

/** The provider a turn really starts with. */
async function settle(provider, { fetchImpl, config = routerConfig } = {}) {
  const p = provider;
  if (!p || typeof p !== 'object' || p.oauthProvider || p.accessToken) return p;
  if (p.routingMode && p.routingMode !== 'direct') return p;
  if (String(p.model || 'auto').trim().toLowerCase() !== 'auto' || !local.isLocalRouterBase(p.baseURL) || !ownToken(p.apiKey, config)) return p;
  return (await hasNothing(p.baseURL, { fetchImpl, config })) ? { ...p, routingMode: 'auto' } : p;
}

module.exports = { settle, hasNothing, withoutKeys };
