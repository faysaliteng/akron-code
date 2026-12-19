'use strict';
// Live Preview network watcher: attaches the Chrome DevTools protocol to the
// IDE's Live Preview <webview> guest and reports failed requests (HTTP >= 400
// and transport failures) back to the renderer that owns that webview.
// Only a webview guest hosted by the requesting renderer can be watched.

const MAX_TRACKED = 800;
const watched = new Map(); // guest webContents id -> { wc, onMessage, onDetach, requests }

function classifyNetworkEvent(method, params, req) {
  const p = params || {};
  const r = req || {};
  if (method === 'Network.responseReceived') {
    const res = p.response || {};
    const status = Number(res.status) || 0;
    if (status < 400) return null;
    return {
      kind: 'network',
      level: status >= 500 ? 'error' : 'warning',
      method: r.method || 'GET',
      status,
      statusText: String(res.statusText || ''),
      url: String(res.url || r.url || ''),
      resourceType: String(p.type || r.type || ''),
      message: `${r.method || 'GET'} ${res.url || r.url || ''} → ${status}${res.statusText ? ' ' + res.statusText : ''}`,
    };
  }
  if (method === 'Network.loadingFailed') {
    const errorText = String(p.errorText || 'failed');
    // Navigations away, aborted fetches and HMR reconnect churn are not bugs.
    if (p.canceled || /ERR_ABORTED|ERR_CANCELED/i.test(errorText)) return null;
    return {
      kind: 'network',
      level: 'error',
      method: r.method || 'GET',
      status: 0,
      errorText,
      url: String(r.url || ''),
      resourceType: String(p.type || r.type || ''),
      message: `${r.method || 'GET'} ${r.url || ''} failed: ${errorText}${p.blockedReason ? ' (' + p.blockedReason + ')' : ''}`,
    };
  }
  return null;
}

// Same rule as the renderer's classifyPreviewUrl(): loopback and private-LAN
// hosts are "local"; permissions (camera, notifications, …) go only to them.
function isLocalOrLanUrl(url) {
  let host = '';
  try { host = new URL(String(url || '')).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch (_) { return false; }
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0') return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(':')) return /^fe[89ab]|^f[cd]/i.test(host);
  return !host.includes('.') || /\.(local|lan|internal|home\.arpa|test)$/.test(host);
}

const guardedSessions = new WeakSet();
function guardGuest(wc, openExternal) {
  try {
    const ses = wc.session;
    if (ses && !guardedSessions.has(ses)) {
      guardedSessions.add(ses);
      // Local pages still get nothing beyond the harmless set (no camera, microphone, location, clipboard read, devices).
      const ok = (perm) => perm === 'clipboard-sanitized-write' || perm === 'fullscreen';
      ses.setPermissionRequestHandler((w, perm, cb, details) => cb(ok(perm) && isLocalOrLanUrl((details && details.requestingUrl) || (w && w.getURL && w.getURL()))));
      ses.setPermissionCheckHandler((_w, perm, origin) => ok(perm) && isLocalOrLanUrl(origin));
    }
  } catch (_) {}
  try {
    // window.open / target=_blank: http(s) goes to the system browser, never a new Electron window.
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(String(url || '')) && typeof openExternal === 'function') {
        try { openExternal(url); } catch (_) {}
      }
      return { action: 'deny' };
    });
  } catch (_) {}
}

function unwatch(id) {
  const entry = watched.get(Number(id));
  if (!entry) return { ok: true, watching: false };
  watched.delete(Number(id));
  try { entry.wc.debugger.removeListener('message', entry.onMessage); } catch (_) {}
  try { entry.wc.debugger.removeListener('detach', entry.onDetach); } catch (_) {}
  try { if (entry.onDestroyed) entry.wc.removeListener('destroyed', entry.onDestroyed); } catch (_) {}
  try { if (!entry.wc.isDestroyed() && entry.wc.debugger.isAttached()) entry.wc.debugger.detach(); } catch (_) {}
  return { ok: true, watching: false };
}

async function watch({ webContents, sender, webContentsId, enable, onEvent, openExternal }) {
  const id = Number(webContentsId);
  if (!Number.isFinite(id)) return { ok: false, error: 'webContentsId required' };
  if (enable === false) return unwatch(id);
  if (watched.has(id)) return { ok: true, watching: true, already: true };
  const wc = webContents && typeof webContents.fromId === 'function' ? webContents.fromId(id) : null;
  if (!wc || wc.isDestroyed()) return { ok: false, error: 'Preview page is not available' };
  let type = '';
  try { type = typeof wc.getType === 'function' ? wc.getType() : ''; } catch (_) {}
  const host = wc.hostWebContents || null;
  if (type !== 'webview' || !host || !sender || host.id !== sender.id) {
    return { ok: false, error: 'Only the Live Preview webview of this window can be watched' };
  }
  guardGuest(wc, openExternal);
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  } catch (e) {
    return { ok: false, error: 'Could not attach the network watcher: ' + (e && e.message ? e.message : String(e)) };
  }
  const requests = new Map();
  const emit = (payload) => { try { if (typeof onEvent === 'function') onEvent({ webContentsId: id, ...payload, at: Date.now() }); } catch (_) {} };
  const onMessage = (_event, method, params) => {
    if (method === 'Network.requestWillBeSent') {
      const rq = (params && params.request) || {};
      requests.set(params.requestId, { url: rq.url, method: rq.method, type: params.type });
      if (requests.size > MAX_TRACKED) requests.delete(requests.keys().next().value);
      return;
    }
    if (method !== 'Network.responseReceived' && method !== 'Network.loadingFailed' && method !== 'Network.loadingFinished') return;
    const req = requests.get(params && params.requestId) || {};
    const evt = classifyNetworkEvent(method, params, req);
    if (method !== 'Network.responseReceived') requests.delete(params && params.requestId);
    if (evt) emit(evt);
  };
  // Hunt 58: a detach from outside (DevTools opened, the page crashed) only forgot the entry and left the 'message'
  // and 'detach' listeners on, and every watch added one more 'destroyed' listener that was never taken off; a
  // re-watch then sent each network event twice. Both paths now go through unwatch, which removes all three.
  const own = () => { const e = watched.get(id); return Boolean(e && e.onMessage === onMessage); };
  const onDetach = () => { if (own()) unwatch(id); };
  const onDestroyed = () => { if (own()) unwatch(id); };
  wc.debugger.on('message', onMessage);
  wc.debugger.on('detach', onDetach);
  watched.set(id, { wc, onMessage, onDetach, onDestroyed, requests });
  wc.once('destroyed', onDestroyed);
  try {
    await wc.debugger.sendCommand('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
  } catch (e) {
    unwatch(id);
    return { ok: false, error: 'Network.enable failed: ' + (e && e.message ? e.message : String(e)) };
  }
  return { ok: true, watching: true };
}

function unwatchAll() {
  for (const id of [...watched.keys()]) unwatch(id);
}

module.exports = { watch, unwatch, unwatchAll, classifyNetworkEvent, isLocalOrLanUrl };
