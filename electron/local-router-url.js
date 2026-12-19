'use strict';
// This copy's own free-model router address (item 111, from item 92 F2, 5 Dec 2026).
//
// Akron's FreeLLM router listens on 127.0.0.1:3001. With two Akron copies on one Mac (another profile,
// a demo copy) the second one cannot bind 3001; the router there belongs to the first copy and wants
// the first copy's token, so the second copy's "auto (free)" turns came back "invalid router token".
// The second copy now starts its own router on the next free port, records it here, and every place
// that calls the local router asks this module for the address instead of writing :3001 itself.

const DEFAULT_PORT = 3001;
let current = ''; // e.g. 'http://127.0.0.1:3002/v1' once this copy's router had to move

function setLocalRouterBase(url) {
  current = String(url || '').replace(/\/+$/, '');
}

/** This copy's router base URL, ending in /v1. */
function localRouterBase(port = DEFAULT_PORT) {
  return current || `http://127.0.0.1:${port || DEFAULT_PORT}/v1`;
}

/**
 * Points a URL aimed at the default local router (http://127.0.0.1:3001/… or http://localhost:3001/…)
 * at this copy's router when it had to move; any other URL comes back unchanged.
 */
function routeLocal(url) {
  const s = String(url == null ? '' : url);
  if (!current) return s;
  const origin = current.replace(/\/v1$/, '');
  return s.replace(/^http:\/\/(?:127\.0\.0\.1|localhost):3001(?=\/|$)/i, origin);
}

function parseHttp(url) {
  let u;
  try { u = new URL(String(url == null ? '' : url).trim()); } catch (_) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null; // http://127.0.0.1:3001@evil.test/ is host evil.test
  return u;
}
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True only for a loopback server: http(s), no user:password, host exactly localhost / 127.0.0.1 / ::1. */
function isLoopbackBase(url) {
  const u = parseHttp(url);
  return Boolean(u && LOOPBACK_HOSTS.has(u.hostname.toLowerCase()));
}

/**
 * True only for this machine's own free-model router: a loopback base (see isLoopbackBase) on port 3001
 * or 31415 (or this copy's moved port). The one place that decides whether a URL may receive the local
 * router token; an unanchored pattern also matched http://127.0.0.1:3001@evil.test/v1 and
 * https://evil.test/x?localhost:3001.
 */
function isLocalRouterBase(url) {
  const u = parseHttp(url);
  if (!u || !LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
  const ports = new Set(['3001', '31415']);
  if (current) { try { ports.add(String(new URL(current).port)); } catch (_) {} }
  return ports.has(u.port);
}

/** The port (string) of a local router base, '' when it is not one. */
function localRouterPort(url) {
  if (!isLocalRouterBase(url)) return '';
  return new URL(String(url).trim()).port;
}

/** True once this copy's router had to leave the default port. */
function hasMoved() {
  return !!current;
}

/** True when a probe of the router on the default port says our token is not good there. */
function belongsToAnotherCopy(status) {
  return status === 401 || status === 403;
}

/**
 * Reads a token probe's answer. The probe posts a body that is not JSON to /chat/completions, the one
 * route that checks the token (GET /models answers anyone), so no model is ever called:
 *   'share'   our token works there (Akron's router says "invalid JSON body"),
 *   'own'     another copy's router (401/403 "invalid router token"), or one with nothing behind it,
 *   'unknown' something else answered (another kind of router).
 */
function probeVerdict(status, text) {
  const t = String(text || '');
  if (belongsToAnotherCopy(status)) return 'own';
  if (status === 400 && /invalid JSON/i.test(t)) return 'share';
  if (status === 400 && /no AI model is connected/i.test(t)) return 'own';
  return 'unknown';
}

function logRefused(base) {
  let host = '';
  try { host = new URL(String(base)).host; } catch (_) { host = '(unparseable)'; }
  try { console.warn(`[local-router] not probing ${host}: the router token is only sent to loopback servers`); } catch (_) {}
}

/** Probes a router base (…/v1) with this copy's auth headers; 'unreachable' when nothing answers. */
async function probeRouter(base, headers, fetchImpl) {
  const f = fetchImpl || fetch;
  // The probe carries this copy's token: it only ever goes to a loopback server.
  if (!isLoopbackBase(base)) { logRefused(base); return 'refused'; }
  try {
    const r = await f(String(base || '').replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { ...(headers || {}), 'content-type': 'application/json' },
      body: 'akron-token-probe',
      signal: AbortSignal.timeout(1500),
    });
    const text = await r.text().catch(() => '');
    return probeVerdict(r.status, text);
  } catch (_) {
    return 'unreachable';
  }
}

/**
 * The upstream this copy's own router may forward to: the first external router that does not refuse
 * this copy's token (the other copy's routers, on 3001 and its 31415 listener, do). false = none, so
 * the own router serves only this copy's own keys and says plainly when there are none.
 */
async function pickOwnUpstream(candidates, headers, fetchImpl) {
  for (const base of candidates || []) {
    if (!base) continue;
    if (!isLoopbackBase(base)) { logRefused(base); continue; } // never register a remote upstream
    const v = await probeRouter(base, headers, fetchImpl);
    if (v === 'share' || v === 'unknown') return base;
  }
  return false;
}

module.exports = {
  DEFAULT_PORT, isLoopbackBase, isLocalRouterBase, localRouterPort, setLocalRouterBase, localRouterBase, routeLocal, hasMoved,
  belongsToAnotherCopy, probeVerdict, probeRouter, pickOwnUpstream,
};
