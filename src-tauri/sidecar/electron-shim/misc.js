'use strict';
// The rest of Electron's main-process modules the back end touches. What has a Tauri or Node equivalent works;
// what is Chromium itself (sessions, custom protocols for <webview>, the debugger) answers like an empty
// Chromium would, so callers carry on. docs/RUST-PORT.md lists each with its plan.
const native = require('../../../electron/native/os');
const fs = require('fs');
const os = require('os');
const { EventEmitter } = require('events');
const { spawn, fork } = require('child_process');
const path = require('path');
const channel = require('../channel');

// ---- nativeTheme
class NativeTheme extends EventEmitter {
  constructor() { super(); this._source = 'system'; this._system = 'dark'; }
  _setSystem(t) { const before = this.shouldUseDarkColors; this._system = t === 'light' ? 'light' : 'dark'; if (before !== this.shouldUseDarkColors) this.emit('updated'); }
  get themeSource() { return this._source; }
  set themeSource(v) {
    const before = this.shouldUseDarkColors;
    this._source = ['light', 'dark', 'system'].includes(v) ? v : 'system';
    channel.host('theme.set', { source: this._source }).then((r) => { if (r && r.theme) this._system = r.theme; }, () => {});
    if (before !== this.shouldUseDarkColors) this.emit('updated');
  }
  get shouldUseDarkColors() { return this._source === 'system' ? this._system === 'dark' : this._source === 'dark'; }
  get shouldUseHighContrastColors() { return false; }
  get shouldUseInvertedColorScheme() { return false; }
  get inForcedColorsMode() { return false; }
  get prefersReducedTransparency() { return false; }
}
const nativeTheme = new NativeTheme();

// ---- screen (displays come with the shell's hello; the cursor is asked for when needed)
class Screen extends EventEmitter {
  constructor() { super(); this._displays = []; this._cursor = { x: 0, y: 0 }; }
  _set(list) {
    this._displays = (Array.isArray(list) && list.length ? list : [{ id: 1, primary: true, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 } }])
      .map((d) => ({ rotation: 0, touchSupport: 'unknown', monochrome: false, accelerometerSupport: 'unknown', colorSpace: '', colorDepth: 24, depthPerComponent: 8, displayFrequency: 60, internal: false, detected: true, ...d, size: { width: d.bounds.width, height: d.bounds.height }, workAreaSize: { width: d.workArea.width, height: d.workArea.height } }));
  }
  getAllDisplays() { return this._displays.slice(); }
  getPrimaryDisplay() { return this._displays.find((d) => d.primary) || this._displays[0]; }
  getCursorScreenPoint() {
    channel.host('screen.cursor').then((p) => { if (p) this._cursor = p; }, () => {}); // the next call sees the fresh point
    return { ...this._cursor };
  }
  getDisplayNearestPoint(p) {
    let best = this.getPrimaryDisplay(); let bestD = Infinity;
    for (const d of this._displays) {
      const b = d.bounds; const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width)); const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height));
      const dist = dx * dx + dy * dy; if (dist < bestD) { bestD = dist; best = d; }
    }
    return best;
  }
  getDisplayMatching(r) { return this.getDisplayNearestPoint({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); }
  screenToDipPoint(p) { return p; } dipToScreenPoint(p) { return p; } screenToDipRect(_w, r) { return r; } dipToScreenRect(_w, r) { return r; }
}
const screen = new Screen();

// ---- session / protocol / net (Chromium's own: only what callers need to carry on)
function makeSession(partition) {
  const s = new EventEmitter();
  Object.assign(s, {
    partition,
    protocol: null,
    webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {}, onHeadersReceived() {}, onCompleted() {}, onErrorOccurred() {}, onResponseStarted() {}, onBeforeRedirect() {}, onSendHeaders() {} },
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {},
    setProxy: () => Promise.resolve(), resolveProxy: () => Promise.resolve('DIRECT'), closeAllConnections: () => Promise.resolve(),
    clearCache: () => Promise.resolve(), clearStorageData: () => Promise.resolve(), clearHostResolverCache: () => Promise.resolve(), clearAuthCache: () => Promise.resolve(),
    flushStorageData() {}, setUserAgent() {}, getUserAgent: () => 'AkronCode-Tauri', setSpellCheckerLanguages() {}, setSpellCheckerEnabled() {},
    loadExtension: () => Promise.reject(new Error('Browser extensions are not yet in the Tauri build')),
    getAllExtensions: () => [], getExtension: () => null, removeExtension() {},
    extensions: { loadExtension: () => Promise.reject(new Error('Browser extensions are not yet in the Tauri build')), getAllExtensions: () => [], getExtension: () => null, removeExtension() {} },
    setPreloads() {}, getPreloads: () => [], registerPreloadScript() {},
    getCacheSize: () => Promise.resolve(0), cookies: { get: () => Promise.resolve([]), set: () => Promise.resolve(), remove: () => Promise.resolve(), flushStore: () => Promise.resolve(), on() {} },
    fetch: (...a) => fetch(...a), setDownloadPath() {}, downloadURL() {}, isPersistent: () => true, getStoragePath: () => null,
    setCertificateVerifyProc() {}, allowNTLMCredentialsForDomains() {}, setSSLConfig() {}, enableNetworkEmulation() {}, disableNetworkEmulation() {},
  });
  s.protocol = makeProtocol();
  return s;
}
function makeProtocol() {
  const handlers = new Map();
  return {
    registerSchemesAsPrivileged() {},
    handle(scheme, fn) { handlers.set(scheme, fn); },
    unhandle(scheme) { handlers.delete(scheme); },
    isProtocolHandled: (scheme) => handlers.has(scheme),
    registerFileProtocol: () => true, registerStringProtocol: () => true, registerBufferProtocol: () => true, registerHttpProtocol: () => true, registerStreamProtocol: () => true,
    unregisterProtocol: () => true, isProtocolRegistered: () => false, interceptFileProtocol: () => true, uninterceptProtocol: () => true,
  };
}
const sessions = new Map();
const session = {
  defaultSession: makeSession(''),
  fromPartition(p = '') { if (!sessions.has(p)) sessions.set(p, makeSession(p)); return sessions.get(p); },
  fromPath(p) { return session.fromPartition('path:' + p); },
};
const protocol = session.defaultSession.protocol;
const net = {
  fetch: (...a) => fetch(...a),
  isOnline: () => true,
  get online() { return true; },
  request() { throw new Error('net.request is not available in the Tauri build; use fetch'); },
  resolveHost: () => Promise.reject(new Error('net.resolveHost is not available in the Tauri build')),
};

// ---- power
class PowerMonitor extends EventEmitter {
  getSystemIdleState(t) { return this.getSystemIdleTime() >= t ? 'idle' : 'active'; }
  getSystemIdleTime() { return native.idleSeconds() || 0; } // 0, "in use", where the system does not say
  getCurrentThermalState() { return 'nominal'; }
  isOnBatteryPower() { return false; }
  get onBatteryPower() { return false; }
}
const powerMonitor = new PowerMonitor();
const blockers = new Map(); let blockSeq = 1;
const powerSaveBlocker = {
  // macOS: `caffeinate -w <pid>` holds the system awake while it runs (and ends with this process).
  start(type) {
    const id = blockSeq++;
    let child = null;
    if (process.platform === 'darwin') {
      try { child = spawn('/usr/bin/caffeinate', [type === 'prevent-display-sleep' ? '-d' : '-i', '-w', String(process.pid)], { stdio: 'ignore' }); child.unref(); } catch (_) { child = null; }
    }
    blockers.set(id, child);
    return id;
  },
  stop(id) { const c = blockers.get(id); blockers.delete(id); if (c) { try { c.kill(); } catch (_) {} } return true; },
  isStarted(id) { return blockers.has(id); },
};

// ---- systemPreferences / safeStorage
const systemPreferences = Object.assign(new EventEmitter(), {
  // Without the library: "not yet granted"; Computer Use then explains how to grant it.
  isTrustedAccessibilityClient: (prompt) => Boolean(native.accessibility(prompt)),
  getMediaAccessStatus: (kind) => { const v = kind === 'screen' ? native.screen() : null; return v === null ? 'not-determined' : (v ? 'granted' : 'denied'); },
  askForMediaAccess: () => Promise.resolve(false),
  getAccentColor: () => '4a90e2ff', getColor: () => '#000000', getSystemColor: () => '#000000',
  isSwipeTrackingFromScrollEventsEnabled: () => false, getAnimationSettings: () => ({ shouldRenderRichAnimation: true, scrollAnimationsEnabledBySystem: true, prefersReducedMotion: false }),
  getUserDefault: () => undefined, setUserDefault() {}, removeUserDefault() {}, subscribeNotification: () => 0, unsubscribeNotification() {},
  subscribeLocalNotification: () => 0, unsubscribeLocalNotification() {}, subscribeWorkspaceNotification: () => 0, unsubscribeWorkspaceNotification() {},
  canPromptTouchID: () => false, promptTouchID: () => Promise.reject(new Error('not available')),
  getEffectiveAppearance: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
});
// The same keys and format as Electron's (electron/native/secrets.js): on Windows the app's own key is wrapped with it
// (electron/secretstore.js), and the journal of the computer use is written with it.
const whoSeals = () => {
  const { app } = require('./index');
  return { name: app.getName(), dir: app.getPath('userData'), mock: app.commandLine.hasSwitch('use-mock-keychain') };
};
const safeStorage = require('../../../electron/native/secrets').safeStorage(whoSeals);

// ---- globalShortcut
const shortcuts = new Map(); // accelerator -> callback
const globalShortcut = {
  register(accel, cb) {
    const a = String(accel);
    shortcuts.set(a, cb);
    channel.host('shortcut.register', { accelerator: a }).catch((e) => { shortcuts.delete(a); console.warn(`[tauri-bridge] shortcut ${a}: ${e.message}`); });
    return true;
  },
  registerAll(list, cb) { for (const a of list || []) globalShortcut.register(a, cb); },
  isRegistered(accel) { return shortcuts.has(String(accel)); },
  unregister(accel) { shortcuts.delete(String(accel)); channel.hostQuiet('shortcut.unregister', { accelerator: String(accel) }); },
  unregisterAll() { shortcuts.clear(); channel.hostQuiet('shortcut.unregisterAll', {}); },
};
function onShortcut(m) { const cb = shortcuts.get(String(m.a)); if (cb) { try { cb(); } catch (e) { console.error(e); } } }

// ---- Notification: areas/system/notifications.js puts the real one here
class Notification extends EventEmitter {
  constructor(o = {}) { super(); this.title = o.title || ''; this.body = o.body || ''; this.silent = !!o.silent; this.subtitle = o.subtitle || ''; }
  static isSupported() { return false; }
  show() {
    this.emit('failed', { preventDefault() {} }, 'no notifications on this system');
  }
  close() { this.emit('close', { preventDefault() {} }); }
}

// ---- utilityProcess: a Node child with Electron's parentPort API (process.parentPort in the child)
const utilityProcess = {
  fork(modulePath, args = [], o = {}) {
    const shimPort = path.join(__dirname, 'parent-port.js');
    const child = fork(modulePath, args, {
      cwd: o.cwd, env: o.env || process.env, execArgv: ['--require', shimPort, ...(o.execArgv || [])],
      stdio: ['ignore', ...(o.stdio === 'pipe' || o.stdio === 'ignore' ? [o.stdio, o.stdio] : ['inherit', 'inherit']), 'ipc'], windowsHide: true,
      serialization: 'advanced', // as Electron: numbers of a sound, buffers, maps and dates arrive as what they are, not as JSON
    });
    const up = new EventEmitter();
    up.pid = child.pid; up.stdout = child.stdout; up.stderr = child.stderr;
    up.postMessage = (m) => { try { child.send(m); } catch (_) {} };
    up.kill = () => { try { return child.kill(); } catch (_) { return false; } };
    child.on('spawn', () => up.emit('spawn'));
    child.on('message', (m) => up.emit('message', m));
    child.on('exit', (code) => up.emit('exit', code == null ? 1 : code));
    child.on('error', (e) => up.emit('error', 'FatalError', '', e && e.message));
    return up;
  },
};

// ---- Chromium-only
/**
 * Pictures of the screens. On macOS asking for them is also how an app comes into the list "Screen & System Audio Recording",
 * so without the permission the system is asked, and the answer has screens without a picture, as Electron's has. The
 * pictures are made by macOS's own tool. Windows and Linux: by the shell (src-tauri/src/ops/system/screens.rs), as computer.js wants it when its own way gave none.
 */
async function shotsOfShell(size) {
  const { nativeImage } = require('./native-image'); const want = size.width > 0 && size.height > 0; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-screens-'));
  try {
    const list = want ? await channel.host('system.screens', { dir }) : screen.getAllDisplays().map((d) => ({ id: d.id }));
    return list.map((s, i) => {
      let thumbnail = nativeImage.createEmpty();
      if (s.file) { const all = nativeImage.createFromBuffer(fs.readFileSync(s.file), { width: s.width, height: s.height }); const { width: w, height: h } = all.getSize(); const by = Math.min(size.width / w, size.height / h, 1); thumbnail = by < 1 ? all.resize({ width: Math.round(w * by), height: Math.round(h * by) }) : all; }
      return { id: `screen:${s.id}:0`, name: `Screen ${i + 1}`, display_id: String(s.id), thumbnail, appIcon: null };
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
}
const desktopCapturer = {
  async getSources(o = {}) {
    if (!(o.types || []).includes('screen')) return [];
    if (process.platform !== 'darwin') return shotsOfShell(o.thumbnailSize || { width: 150, height: 150 });
    const may = native.screen() || (!process.akronDriven && native.screen(true)); // a test run asks nobody
    const { nativeImage } = require('./native-image'); const size = o.thumbnailSize || { width: 150, height: 150 };
    const shots = screen.getAllDisplays().map(async (d, i) => {
      const file = path.join(os.tmpdir(), `akron-screen-${process.pid}-${i}-${Date.now()}.png`); let thumbnail = nativeImage.createEmpty();
      if (may && size.width > 0 && size.height > 0) {
        await new Promise((done) => { spawn('/usr/sbin/screencapture', ['-x', '-D', String(i + 1), '-t', 'png', file], { stdio: 'ignore' }).on('error', done).on('exit', done); });
        try { const all = nativeImage.createFromBuffer(fs.readFileSync(file)); const { width: w, height: h } = all.getSize(); const by = Math.min(size.width / w, size.height / h, 1); thumbnail = by < 1 ? all.resize({ width: Math.round(w * by), height: Math.round(h * by) }) : all; } catch (_) { /* no picture: the caller says so */ } finally { fs.rmSync(file, { force: true }); }
      }
      return { id: `screen:${d.id}:0`, name: `Screen ${i + 1}`, display_id: String(d.id), thumbnail, appIcon: null };
    });
    return Promise.all(shots);
  },
};
const crashReporter = { start() {}, getLastCrashReport: () => null, getUploadedReports: () => [], getUploadToServer: () => false, setUploadToServer() {}, addExtraParameter() {}, removeExtraParameter() {}, getParameters: () => ({}) };
const contentTracing = { getCategories: () => Promise.resolve([]), startRecording: () => Promise.resolve(), stopRecording: () => Promise.resolve(''), getTraceBufferUsage: () => Promise.resolve({ value: 0, percentage: 0 }) };
const autoUpdater = Object.assign(new EventEmitter(), { setFeedURL() {}, getFeedURL: () => '', checkForUpdates() {}, quitAndInstall() {} });
const inAppPurchase = Object.assign(new EventEmitter(), { canMakePayments: () => false, getProducts: () => Promise.resolve([]), purchaseProduct: () => Promise.resolve(false), getReceiptURL: () => '', restoreCompletedTransactions() {}, finishAllTransactions() {}, finishTransactionByDate() {} });
const webFrameMain = { fromId: () => null };
class MessageChannelMain { constructor() { this.port1 = new EventEmitter(); this.port2 = new EventEmitter(); for (const p of [this.port1, this.port2]) { p.start = () => {}; p.close = () => {}; } this.port1.postMessage = (d) => this.port2.emit('message', { data: d, ports: [] }); this.port2.postMessage = (d) => this.port1.emit('message', { data: d, ports: [] }); } }
class Unavailable { constructor() { throw new Error(`${this.constructor.name} is not yet in the Tauri build`); } }
class BrowserView extends Unavailable {}
class WebContentsView extends Unavailable {}
class View extends Unavailable {}
class TouchBar { constructor() {} static get TouchBarButton() { return class {}; } static get TouchBarLabel() { return class {}; } static get TouchBarSpacer() { return class {}; } }
class ShareMenu { popup() {} closePopup() {} }

module.exports = {
  nativeTheme, screen, session, protocol, net, powerMonitor, powerSaveBlocker, systemPreferences, safeStorage, whoSeals,
  globalShortcut, onShortcut, Notification, utilityProcess, desktopCapturer, crashReporter, contentTracing, autoUpdater,
  inAppPurchase, webFrameMain, MessageChannelMain, BrowserView, WebContentsView, View, TouchBar, ShareMenu,
};
