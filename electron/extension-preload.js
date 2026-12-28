'use strict';
// Preload for hosted Chrome extension pages — Akron Bot's equivalent of
// Chromium's extension bindings (Desktop's `extensionWindow.js`).
//
// Two modes, both fed by the same 11 `extension-host:*` channels:
//
//   hosted  the page came from `helio-extension://<id>/…` because Electron
//           refused to load the unpacked extension. Nothing native exists, so
//           this file builds the whole `chrome.*` surface.
//   native  `session.loadExtension` worked, so the page has a real
//           `chrome-extension://` origin and Chromium's own API bindings. We
//           only fill the holes Chromium leaves in Electron (notably
//           `chrome.storage.sync`, unavailable without a signed-in profile) and
//           host the event/port plumbing the rest of the app shares.
//
// The extension id arrives as `--helio-extension-id=<id>`; native mode adds
// `--helio-native=1`.

const { ipcRenderer, contextBridge, webFrame } = require('electron');

const CH = {
  invoke: 'extension-host:invoke',
  listen: 'extension-host:listen',
  event: 'extension-host:event',
  eventAck: 'extension-host:event-ack',
  installed: 'extension-host:installed',
  reportAgain: 'extension-host:report-again',
  portToHost: 'extension-host:port-to-host',
  portToContext: 'extension-host:port-to-context',
  agenticCall: 'extension-host:agentic-call',
  agenticReply: 'extension-host:agentic-reply',
};

const EXT_ID_RE = /^[a-p]{32}$/;

function argValue(prefix) {
  for (const a of process.argv) {
    const s = String(a);
    if (s.startsWith(prefix)) return s.slice(prefix.length);
  }
  return '';
}

const extensionId = argValue('--helio-extension-id=').trim().toLowerCase();
if (!EXT_ID_RE.test(extensionId)) return;
const nativeMode = argValue('--helio-native=') === '1';

// Serve URLs on whatever scheme this page actually came from, so relative
// resources and `runtime.getURL()` assets resolve.
function pageOrigin() {
  try {
    if (typeof location !== 'undefined' && /^(helio|autobot)-extension:$/.test(location.protocol) && location.hostname) {
      return `${location.protocol}//${location.hostname}`;
    }
    // The Rust version on Windows: WebView2 knows own schemes only in this form (src-tauri/sidecar/electron-shim/links.js).
    if (typeof location !== 'undefined' && location.origin === `http://helio-extension-${extensionId}.localhost`) return location.origin;
  } catch (_) {}
  return `chrome-extension://${extensionId}`;
}
const ORIGIN = pageOrigin();
const PAGE_ID = `page-${Math.random().toString(36).slice(2)}`; // so that a page does not hear its own ports

// ---------------------------------------------------------------------------
// Event hub. Handlers live in the page's main world; contextBridge hands the
// preload callable proxies, so dispatch happens locally and only the ack
// travels back to the host.
// ---------------------------------------------------------------------------
const listeners = new Map(); // `${namespace}.${eventName}` -> Set<fn>

function listenerSet(key) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  return listeners.get(key);
}

function emitLocal(key, args) {
  const set = listeners.get(key);
  if (!set || !set.size) return null;
  let failed = false;
  for (const fn of [...set]) {
    try { fn(...args); } catch (_) { failed = true; }
  }
  return failed ? 'listener-error' : null;
}

ipcRenderer.on(CH.event, (_e, frame) => {
  if (!frame || typeof frame !== 'object') return;
  if (frame.messageId) { hearMessage(frame); return; }
  const errorClass = emitLocal(String(frame.eventName || ''), Array.isArray(frame.args) ? frame.args : []);
  try { ipcRenderer.send(CH.eventAck, frame.ackId, errorClass); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Ports: `chrome.runtime.connect()` opens a host port; host -> page messages
// land on the port's `onMessage` listeners.
// ---------------------------------------------------------------------------
const ports = new Map(); // portId -> handlers[]

ipcRenderer.on(CH.portToContext, (_e, frame) => {
  if (!frame || typeof frame !== 'object') return;
  const handlers = ports.get(String(frame.portId));
  if (!handlers) return;
  if (frame.by && frame.by === handlers.end) return; // what this end wrote itself
  if (frame.closed) { ports.delete(String(frame.portId)); if (handlers.over) handlers.over(); return; }
  for (const fn of handlers.slice()) {
    try { fn(frame.message); } catch (_) {}
  }
});

// chrome.runtime.connect() of another page of this extension: here it is onConnect with the port's other end.
ipcRenderer.on(CH.portToHost, (_e, frame) => {
  if (!frame || typeof frame !== 'object' || frame.extensionId !== extensionId || frame.contextId === PAGE_ID) return;
  const heard = listeners.get('runtime.onConnect'); if (!heard || !heard.size) return;
  const port = connect({ name: frame.portName }, String(frame.portId));
  port.sender = { id: extensionId, origin: ORIGIN };
  emitLocal('runtime.onConnect', [port]);
});

// A message of another page of this extension. A listener answers with sendResponse (at once, or later when it returned
// true) or with a promise; the first answer goes back, and "nobody will answer" is told as well.
function hearMessage(frame) {
  let told = false; let later = false;
  const tell = (answered, value) => { if (told) return; told = true; call('runtime.answered', [frame.messageId, answered, value === undefined ? null : value]).catch(() => {}); };
  const [message, sender] = Array.isArray(frame.args) ? frame.args : [];
  for (const fn of [...(listeners.get('runtime.onMessage') || [])]) {
    try {
      const r = fn(message, sender, (value) => tell(true, value));
      if (r === true) later = true;
      else if (r && typeof r.then === 'function') { later = true; r.then((v) => tell(true, v), () => tell(false)); }
    } catch (e) { console.error(e); }
  }
  if (!later) tell(false);
}

function makeEvent(namespace, eventName) {
  const key = `${namespace}.${eventName}`;
  return {
    addListener(fn) { if (typeof fn === 'function') listenerSet(key).add(fn); },
    removeListener(fn) { const s = listeners.get(key); if (s) s.delete(fn); },
    hasListener(fn) { const s = listeners.get(key); return !!(s && s.has(fn)); },
    hasListeners() { const s = listeners.get(key); return !!(s && s.size); },
  };
}

// ---------------------------------------------------------------------------
// invoke
// ---------------------------------------------------------------------------
async function call(api, args) {
  let res = null;
  try {
    res = await ipcRenderer.invoke(CH.invoke, api, args === undefined ? [] : args, { extensionId });
  } catch (_) {
    res = null;
  }
  if (res && res.ok) return res.value;
  const message = (res && (res.message || res.error)) || 'extension call failed';
  const err = new Error(String(message));
  err.__extensionHostError = true;
  throw err;
}

let lastErrorOf = null; // the page's `chrome.runtime`: a callback finds its error there, and only while it runs
function invokeFactory(api) {
  return (...args) => {
    const back = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const got = call(api, args); if (!back) return got;
    got.then((v) => back(v), (e) => {
      if (lastErrorOf) lastErrorOf.lastError = { message: e.message };
      try { back(); } finally { if (lastErrorOf) lastErrorOf.lastError = undefined; }
    });
    return undefined;
  };
}

function buildNamespace(ns) {
  const out = {};
  for (const method of ns.methods || []) if (method !== 'connect') out[method] = invokeFactory(`${ns.namespace}.${method}`);
  for (const evt of ns.events || []) out[evt] = makeEvent(ns.namespace, evt);
  if (ns.constants && typeof ns.constants === 'object') Object.assign(out, ns.constants);
  return out;
}

// Messages posted before the host hands out the port id (the usual "connect, then post at once") wait here.
const PORT_QUEUE_MAX = 100;

/** `opened`: the number of a port that another page has opened; without it this page opens one. */
function connect(info, opened) {
  const portName = typeof info === 'string' ? info : (info && info.name) || '';
  const handlers = [];
  const disconnectHandlers = []; // this port's own onDisconnect (it was the shared runtime.onDisconnect event)
  let portId = null;
  let closed = false;
  let pending = [];
  const fireDisconnect = () => {
    for (const fn of disconnectHandlers.slice()) { try { fn(port); } catch (_) {} }
  };
  const port = {
    name: portName || 'port',
    onMessage: {
      addListener(fn) { if (typeof fn === 'function') handlers.push(fn); },
      removeListener(fn) { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); },
      hasListener(fn) { return handlers.includes(fn); },
    },
    onDisconnect: {
      addListener(fn) { if (typeof fn === 'function') disconnectHandlers.push(fn); },
      removeListener(fn) { const i = disconnectHandlers.indexOf(fn); if (i >= 0) disconnectHandlers.splice(i, 1); },
      hasListener(fn) { return disconnectHandlers.includes(fn); },
      hasListeners() { return disconnectHandlers.length > 0; },
    },
    postMessage(message) {
      if (closed) throw new Error('Attempting to use a disconnected port object');
      if (!portId) { if (pending.length < PORT_QUEUE_MAX) pending.push(message); return; }
      try { ipcRenderer.send(CH.portToContext, portId, message); } catch (_) {}
    },
    disconnect() {
      // Chrome fires onDisconnect on the other end only, never on the port that called disconnect().
      if (closed) return;
      closed = true;
      pending = [];
      if (portId) { ports.delete(portId); call('runtime.closePort', [portId]).catch(() => {}); }
      portId = null;
    },
  };
  handlers.over = () => { if (closed) return; closed = true; portId = null; pending = []; fireDisconnect(); };
  handlers.end = opened ? 'guest' : 'owner';
  if (opened) { portId = opened; ports.set(portId, handlers); return port; }
  ipcRenderer.invoke(CH.portToHost, extensionId, port.name, PAGE_ID).then((res) => {
    if (closed) return;
    if (res && res.ok) {
      portId = String(res.portId);
      ports.set(portId, handlers);
      const queued = pending; pending = [];
      for (const m of queued) { try { ipcRenderer.send(CH.portToContext, portId, m); } catch (_) {} }
      return;
    }
    // No receiving end: the port is dead, as in Chrome ("Could not establish connection").
    closed = true; pending = []; fireDisconnect();
  }).catch(() => { if (closed) return; closed = true; pending = []; fireDisconnect(); });
  return port;
}

const bridge = {
  extensionId,
  origin: ORIGIN,
  native: nativeMode,
  call: (api, args) => call(api, args),
  on: (key, fn) => {
    if (typeof fn !== 'function') return;
    listenerSet(String(key)).add(fn);
  },
  off: (key, fn) => {
    const s = listeners.get(String(key));
    if (s) s.delete(fn);
  },
  agentic: (op, payload) => ipcRenderer.invoke(CH.agenticCall, op, payload, { extensionId }),
  reportAgain: (reason) => ipcRenderer.invoke(CH.reportAgain, extensionId, reason),
};

// ---------------------------------------------------------------------------
// Hosted mode: replace the whole surface.
// ---------------------------------------------------------------------------
/** An event whose listeners get something else than what the host sends; `turn` gives their arguments, or null for "not this one". */
function mapped(key, turn) {
  const ours = new Map();
  return {
    addListener(fn) { if (typeof fn !== 'function' || ours.has(fn)) return; const own = (...a) => { const to = turn(a); if (to) fn(...to); }; ours.set(fn, own); listenerSet(key).add(own); },
    removeListener(fn) { listenerSet(key).delete(ours.get(fn)); ours.delete(fn); },
    hasListener(fn) { return ours.has(fn); },
    hasListeners() { return ours.size > 0; },
  };
}

/** chrome.i18n.getMessage, as in extensionhost.js. */
function words(all, key, subs) {
  const entry = Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null; if (!entry) return '';
  const list = Array.isArray(subs) ? subs : subs != null ? [subs] : [];
  const named = new Map(Object.entries(entry.placeholders || {}).map(([k, v]) => [k.toLowerCase(), String((v && v.content) || '')]));
  return String(entry.message || '').replace(/\$([A-Za-z0-9_@]+)\$/g, (m, n) => (named.has(n.toLowerCase()) ? named.get(n.toLowerCase()) : m))
    .replace(/\$(\d+)/g, (m, n) => (list[Number(n) - 1] != null ? String(list[Number(n) - 1]) : m));
}

/** A background.service_worker runs in a page here: what it expects to find beyond a page's own things. */
function worker() {
  const g = globalThis;
  // The scripts share their names with each other, which a real script element gives and eval does not.
  g.importScripts = (...urls) => {
    for (const u of urls) {
      const at = new URL(String(u), location.href); if (at.origin !== location.origin) throw new Error(`importScripts: ${at.href} is not part of this extension`);
      const x = new XMLHttpRequest(); x.open('GET', at.href, false); x.send();
      if (x.status !== 200) throw new Error(`importScripts: ${at.pathname} could not be loaded`);
      const s = document.createElement('script'); s.textContent = `${x.responseText}\n//# sourceURL=${at.href}`; document.documentElement.appendChild(s); s.remove();
    }
  };
  const none = () => Promise.resolve(undefined);
  g.skipWaiting = none; g.clients = { claim: none, matchAll: () => Promise.resolve([]), get: none, openWindow: none };
  if (!g.registration) g.registration = { scope: `${ORIGIN}/`, active: null, unregister: () => Promise.resolve(false), update: none, showNotification: none };
  window.addEventListener('load', () => { for (const type of ['install', 'activate']) { const e = new Event(type); e.waitUntil = () => {}; g.dispatchEvent(e); } });
}

function installHosted(namespaces, manifest, descriptor) {
  const chrome = {};
  const runtimeNs = (namespaces || []).find((n) => n.namespace === 'runtime');
  const runtime = runtimeNs ? buildNamespace(runtimeNs) : buildNamespace({ namespace: 'runtime', methods: [], events: ['onMessage', 'onInstalled', 'onStartup', 'onConnect', 'onSuspend'] });

  // Synchronous Chrome semantics: these must never be promises.
  runtime.id = extensionId;
  runtime.getURL = (rel) => `${ORIGIN}/${String(rel == null ? '' : rel).replace(/^\/+/, '')}`;
  runtime.getManifest = () => manifest || {};
  runtime.lastError = undefined;
  runtime.connect = (...a) => connect(a.find((x) => x && typeof x === 'object'));
  // sendMessage([extension id,] message [, options] [, callback]): only the message goes on.
  const send = runtime.sendMessage;
  if (send) runtime.sendMessage = (...a) => { const back = typeof a[a.length - 1] === 'function' ? [a.pop()] : []; return send(typeof a[0] === 'string' && a[0] === extensionId && a.length > 1 ? a[1] : a[0], ...back); };
  chrome.runtime = runtime; lastErrorOf = runtime;

  for (const ns of namespaces || []) {
    if (ns.namespace === 'runtime') continue;
    chrome[ns.namespace] = buildNamespace(ns);
  }
  if (chrome.storage) {
    for (const name of ['local', 'sync', 'session', 'managed']) {
      const own = {}; for (const m of ['get', 'getKeys', 'getBytesInUse', 'set', 'remove', 'clear']) own[m] = invokeFactory(`storage.${name}.${m === 'getKeys' ? 'get' : m}`);
      own.QUOTA_BYTES = 5242880; own.onChanged = mapped('storage.onChanged', ([p]) => (p && p.areaName === name ? [p.changes] : null));
      chrome.storage[name] = own;
    }
    chrome.storage.onChanged = mapped('storage.onChanged', ([p]) => (p ? [p.changes, p.areaName] : null)); // Chrome's order
  }
  if (chrome.i18n && descriptor && descriptor.messages) chrome.i18n.getMessage = (key, subs) => words(descriptor.messages, key, subs); // Chrome answers at once
  if (chrome.i18n) chrome.i18n.getUILanguage = () => navigator.language || 'en-US';
  if (chrome.extension) { chrome.extension.getViews = () => [globalThis]; chrome.extension.getURL = runtime.getURL; }
  // The background page itself, not a copy: it has opened this window (ipc-windows-extensions.js). A service worker is none.
  const m = (descriptor && descriptor.manifest) || {};
  if (chrome.extension && m.background && !m.background.service_worker) {
    const backgroundPage = () => {
      try { const o = window.opener || (/\/_generated_background_page\.html$/.test(location.pathname) || location.pathname === `/${m.background.page}` ? window : null); return o && !o.closed && o.location.origin === location.origin && o.location.host === location.host ? o : null; } catch (_) { return null; }
    };
    chrome.extension.getBackgroundPage = backgroundPage; if (chrome.runtime) chrome.runtime.getBackgroundPage = (done) => { const b = backgroundPage(); if (typeof done === 'function') { done(b); return undefined; } return Promise.resolve(b); };
  }
  // WebView2 speaks to the shell through `chrome.webview`: without it this page could ask for nothing (Windows).
  const before = globalThis.chrome; if (before && before.webview) chrome.webview = before.webview;

  const fullBridge = Object.assign({}, bridge, { ready: true, descriptor: descriptor || null });
  try {
    contextBridge.exposeInMainWorld('chrome', chrome);
    contextBridge.exposeInMainWorld('__helioExtensionHost', fullBridge);
  } catch (_) {
    // contextIsolation disabled by the page — install directly.
    try { globalThis.chrome = chrome; globalThis.__helioExtensionHost = fullBridge; } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// Native mode: keep Chromium's bindings, patch only what Electron lacks.
//
// Chromium's `chrome` lives in the page's main world, which the isolated
// preload cannot touch. So the surface is exposed through contextBridge (which
// does cross into the main world) and the fill-in script is evaluated there.
// Everything it builds is main-world code calling only proxied primitives:
// `H.call(api, args)` and `H.on(key, fn)` / `H.off(key, fn)`.
// ---------------------------------------------------------------------------
const PATCH_SCRIPT = `
(() => {
  const H = window.__helioExtensionHost;
  if (!H) return 'no-bridge';
  const chrome = window.chrome;
  if (!chrome) return 'no-chrome';

  const report = { added: [], filled: [], areas: [] };

  function eventObject(key, filter) {
    const set = new Set();
    let bound = false;
    const fire = (payload) => {
      if (filter && !filter(payload)) return;
      for (const fn of [...set]) { try { fn(payload); } catch (_) {} }
    };
    return {
      addListener(fn) {
        if (typeof fn !== 'function') return;
        set.add(fn);
        if (!bound) { bound = true; H.on(key, fire); }
      },
      removeListener(fn) { set.delete(fn); },
      hasListener(fn) { return set.has(fn); },
      hasListeners() { return set.size > 0; },
    };
  }

  function ensureNs(name) {
    if (!chrome[name] || typeof chrome[name] !== 'object') {
      chrome[name] = {};
      report.added.push(name);
    }
    return chrome[name];
  }

  function area(areaName) {
    const base = 'storage.' + areaName;
    const onChanged = eventObject('storage.onChanged', (payload) => {
      if (!payload || payload.areaName !== areaName) return false;
      return true;
    });
    const fix = (args) => (args.length >= 0 ? args : []);
    return {
      get: (...a) => H.call(base + '.get', fix(a)),
      getKeys: (...a) => H.call(base + '.get', fix(a)),
      getBytesInUse: (...a) => H.call(base + '.getBytesInUse', fix(a)),
      set: (...a) => H.call(base + '.set', fix(a)),
      remove: (...a) => H.call(base + '.remove', fix(a)),
      clear: (...a) => H.call(base + '.clear', fix(a)),
      QUOTA_BYTES: 5242880,
      onChanged: onChanged,
    };
  }

  // Storage areas. Electron ships local/session, but "sync" exists only as a
  // stub whose methods throw ("sync is not available in this instance of
  // Chrome") because there is no signed-in profile. So sync and managed are
  // always re-pointed at the host, and local/session only when Electron did not
  // provide real methods.
  if (chrome.storage && typeof chrome.storage === 'object') {
    const FORCED = ['sync', 'managed'];
    for (const name of ['local', 'sync', 'session', 'managed']) {
      const existing = chrome.storage[name];
      const usable = existing && typeof existing.get === 'function';
      if (!usable || FORCED.includes(name)) {
        try {
          chrome.storage[name] = area(name);
          report.areas.push(name);
        } catch (_) {}
      }
    }
  }

  // runtime.sendMessage: in Chromium it reaches the background context. Electron
  // only runs page contexts, so when Chromium reports that nobody is listening
  // we fall back to the host, which fans the message out to the extension's
  // attached pages.
  if (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
    const nativeSend = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (...a) => {
      let res;
      try { res = nativeSend(...a); } catch (e) { res = Promise.reject(e); }
      return Promise.resolve(res).catch((e) => {
        const msg = (e && e.message) || '';
        if (/Receiving end does not exist|Could not establish connection/i.test(msg)) {
          return H.call('runtime.sendMessage', a);
        }
        throw e;
      });
    };
    report.filled.push('runtime.sendMessage(fallback)');
  }

  // The host delivers messages as extension-host events, which Chromium's own
  // onMessage never sees, so bridge that event in native mode as well.
  if (chrome.runtime) {
    chrome.runtime.onMessage = eventObject('runtime.onMessage', null);
    report.filled.push('runtime.onMessage(bridged)');
  }

  // Namespaces/methods Chromium either gates behind hardware or omits in
  // Electron. Only missing members are filled, so real bindings stay real.
  for (const ns of (H.namespaces || [])) {
    const name = ns.namespace;
    if (name === 'runtime' || name === 'storage') continue;
    const target = ensureNs(name);
    for (const m of (ns.methods || [])) {
      if (typeof target[m] !== 'function') target[m] = (...a) => H.call(name + '.' + m, a);
    }
    for (const evt of (ns.events || [])) {
      if (!target[evt] || typeof target[evt].addListener !== 'function') {
        target[evt] = eventObject(name + '.' + evt, null);
        report.filled.push(name + '.' + evt);
      }
    }
  }

  window.__helioExtensionPatch = report;
  return report;
})();
`;

async function installNative(descriptor) {
  const info = descriptor || {};
  const surface = Object.assign({}, bridge, {
    ready: true,
    namespaces: info.namespaces || [],
    manifest: info.manifest || {},
  });
  try {
    contextBridge.exposeInMainWorld('__helioExtensionHost', surface);
  } catch (_) {
    try { globalThis.__helioExtensionHost = surface; } catch (_) {}
  }
  try {
    await webFrame.executeJavaScript(PATCH_SCRIPT);
  } catch (e) {
    console.error('[helio] extension patch failed:', e && e.message);
  }
}

// Boot: ask the host for the descriptor (permission-filtered namespaces +
// manifest), then install the right surface.
// Where the page cannot wait for it (hosted pages run their scripts at once), the descriptor comes along with the script.
const along = argValue('--helio-descriptor=');
if (along && !nativeMode) {
  const info = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(along), (c) => c.charCodeAt(0))));
  if (argValue('--helio-background=') === '1') worker();
  installHosted(info.namespaces || [], info.manifest || {}, info);
} else (async () => {
  let info = null;
  try { info = await ipcRenderer.invoke(CH.installed, extensionId); } catch (_) { info = null; }
  if (!info || !info.ok) return;
  if (nativeMode) return installNative(info);
  return installHosted(info.namespaces || [], info.manifest || {}, info);
})();
