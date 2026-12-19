'use strict';
// The WebView half of the bridge: what `require('electron')` gives electron/preload.js in the Tauri build.
// preload.js itself runs unchanged (bundled by scripts/tauri/prep.js), so `window.autobot` has exactly the
// same functions as under Electron. Calls go to the Rust shell (src-tauri/src/bridge.rs), which relays them
// to the Node back end; messages from the back end arrive through window.__akronDeliver.
const codec = require('./codec');

const listeners = new Map(); // channel -> Set<fn>
let lastDrop = { paths: [], at: 0 }; // paths of the files last dropped on the window (from the shell)

function tauriInvoke(cmd, args) {
  const t = window.__TAURI_INTERNALS__;
  if (!t || typeof t.invoke !== 'function') return Promise.reject(new Error('The Akron bridge is not ready'));
  return t.invoke(cmd, args);
}

function errText(e) {
  if (e == null) return 'Unknown error';
  if (typeof e === 'string') return e;
  return String(e.message || e);
}

const ipcRenderer = {
  invoke(channel, ...args) {
    let payload;
    try { payload = codec.encode(args); } catch (e) { return Promise.reject(new Error(`Error invoking remote method '${channel}': Error: ${errText(e)}`)); }
    return tauriInvoke('ipc_invoke', { channel: String(channel), args: payload }).then(
      (r) => codec.decode(r),
      (e) => { throw new Error(`Error invoking remote method '${channel}': Error: ${errText(e)}`); },
    );
  },
  send(channel, ...args) {
    let payload;
    try { payload = codec.encode(args); } catch (_) { return; }
    tauriInvoke('ipc_send', { channel: String(channel), args: payload }).catch(() => {});
  },
  sendSync(channel) {
    throw new Error(`ipcRenderer.sendSync('${channel}') is not available in the Tauri build`);
  },
  postMessage(channel, message) { ipcRenderer.send(channel, message); },
  on(channel, fn) {
    if (typeof fn !== 'function') return ipcRenderer;
    let set = listeners.get(channel);
    if (!set) { set = new Set(); listeners.set(channel, set); }
    set.add(fn);
    return ipcRenderer;
  },
  addListener(channel, fn) { return ipcRenderer.on(channel, fn); },
  once(channel, fn) {
    const w = (...a) => { ipcRenderer.removeListener(channel, w); fn(...a); };
    w._orig = fn;
    return ipcRenderer.on(channel, w);
  },
  removeListener(channel, fn) {
    const set = listeners.get(channel);
    if (!set) return ipcRenderer;
    if (!set.delete(fn)) for (const x of set) if (x._orig === fn) { set.delete(x); break; }
    if (!set.size) listeners.delete(channel);
    return ipcRenderer;
  },
  off(channel, fn) { return ipcRenderer.removeListener(channel, fn); },
  removeAllListeners(channel) { if (channel === undefined) listeners.clear(); else listeners.delete(channel); return ipcRenderer; },
  listenerCount(channel) { const s = listeners.get(channel); return s ? s.size : 0; },
};

// executeJavaScript from the back end: run in the page's global scope, answer with the (awaited) value.
async function runEval(id, code) {
  let ok = true;
  let value;
  try { value = await (0, eval)(String(code)); } catch (e) { ok = false; value = errText(e); }
  let payload;
  try { payload = codec.encode([{ id, ok, value }]); } catch (_) { payload = codec.encode([{ id, ok, value: null }]); }
  tauriInvoke('ipc_send', { channel: '__akron:evalResult', args: payload }).catch(() => {});
}

function deliver(raw) {
  let m;
  try { m = JSON.parse(raw); } catch (_) { return; }
  if (!m || typeof m !== 'object') return;
  if (m.k === 'eval') { runEval(m.id, m.code); return; }
  if (m.k === 'drop') { lastDrop = { paths: Array.isArray(m.paths) ? m.paths.map(String) : [], at: Date.now() }; return; }
  let args;
  try { args = codec.decode(m.a); } catch (_) { args = []; }
  if (!Array.isArray(args)) args = [args];
  const set = listeners.get(m.c);
  if (!set) return;
  const event = { sender: ipcRenderer, senderId: 0, ports: [] };
  for (const fn of Array.from(set)) {
    try { fn(event, ...args); } catch (e) { try { console.error(e); } catch (_) {} }
  }
}
Object.defineProperty(window, '__akronDeliver', { value: deliver, writable: false, configurable: false, enumerable: false });

const contextBridge = {
  exposeInMainWorld(key, api) {
    Object.defineProperty(window, key, { value: api, writable: false, configurable: false, enumerable: true });
  },
};

const webUtils = {
  // A dropped file's real path: the shell reports the paths of every drop, matched here by file name.
  getPathForFile(file) {
    if (!file || !file.name) return '';
    if (Date.now() - lastDrop.at > 60000) return '';
    const name = String(file.name);
    const hit = lastDrop.paths.find((p) => p.split(/[\\/]/).pop() === name);
    return hit || '';
  },
};

const webFrame = {
  setZoomFactor() {}, getZoomFactor() { return 1; }, setVisualZoomLevelLimits() {},
  insertCSS(css) { const s = document.createElement('style'); s.textContent = String(css || ''); (document.head || document.documentElement).appendChild(s); return ''; },
};

module.exports = { ipcRenderer, contextBridge, webUtils, webFrame, _deliver: deliver };
