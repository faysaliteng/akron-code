'use strict';
// BrowserWindow and webContents over Tauri windows. Every window is a Tauri WebviewWindow labelled `w<id>`.
// Requests to the shell for one window run strictly in order (a per-window queue), and everything Electron
// answers synchronously (bounds, focus, visibility, URL) is served from a state mirror that the shell keeps
// current with its window and page events.
const path = require('path');
const { EventEmitter } = require('events');
const channel = require('../channel');
const codec = require('../../bridge/codec');
const urls = require('./urls');
const { IpcMain } = require('./ipc-main');
const unsupported = require('./unsupported');

const windows = new Map(); // id -> BrowserWindow
const byLabel = new Map(); // label -> BrowserWindow
const contents = new Map(); // webContents id -> WebContents
let nextWinId = 1;
let nextWcId = 1;
let focusedId = null;
let evalSeq = 1;
const evals = new Map(); // id -> { resolve, reject, wcId }
let appRef = null; // set by index.js (for browser-window-* events)

function setApp(app) { appRef = app; }

function preventable() {
  const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; } };
  return ev;
}

class WebContents extends EventEmitter {
  constructor(win) {
    super();
    this.setMaxListeners(0);
    this.id = nextWcId++;
    this._win = win;
    this._url = '';
    this._loading = false;
    this._destroyed = false;
    this._openHandler = null;
    this._zoom = 1;
    this._devtools = false;
    this.ipc = new IpcMain();
    this.mainFrame = { url: '', origin: '', name: '', top: null, parent: null, frames: [], framesInSubtree: [], routingId: 1, processId: this.id, frameTreeNodeId: 1, osProcessId: process.pid, isDestroyed: () => this._destroyed, executeJavaScript: (c) => this.executeJavaScript(c), send: (c, ...a) => this.send(c, ...a) };
    this.mainFrame.top = this.mainFrame;
    this.session = require('./misc').session.defaultSession;
    this.debugger = { attach() { throw new Error('The Chrome debugger protocol is not available in the Tauri build'); }, detach() {}, isAttached: () => false, sendCommand: () => Promise.reject(new Error('The Chrome debugger protocol is not available in the Tauri build')), on() {}, once() {}, removeListener() {} };
    this.navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {}, clear() {} };
  }
  _setUrl(u) { this._url = urls.toElectronUrl(u); this.mainFrame.url = this._url; try { this.mainFrame.origin = new URL(this._url).origin; } catch (_) { this.mainFrame.origin = ''; } }
  send(channelName, ...args) {
    if (this._destroyed) return;
    let a;
    try { a = codec.encode(args); } catch (e) { console.warn(`[tauri-bridge] could not send '${channelName}':`, e.message); return; }
    channel.write({ t: 'emit', w: this._win._label, p: JSON.stringify({ c: String(channelName), a }) });
  }
  postMessage(channelName, message) { this.send(channelName, message); }
  sendToFrame(_frame, channelName, ...args) { this.send(channelName, ...args); }
  executeJavaScript(code) {
    if (this._destroyed) return Promise.reject(new Error('Object has been destroyed'));
    const id = evalSeq++;
    return new Promise((resolve, reject) => {
      evals.set(id, { resolve, reject, wcId: this.id });
      const send = () => { if (!this._destroyed) channel.write({ t: 'emit', w: this._win._label, p: JSON.stringify({ k: 'eval', id, code: String(code) }) }); };
      // While a page loads there is nobody to run the script and it would be lost without an answer: it waits, as in Electron.
      if (this._url && !this._loading) send(); else this.once('did-stop-loading', send);
    });
  }
  executeJavaScriptInIsolatedWorld(_world, scripts) { return this.executeJavaScript((scripts || []).map((s) => s.code).join(';\n')); }
  insertCSS(css) {
    const key = 'akron-css-' + (evalSeq++);
    this.executeJavaScript(`(()=>{const s=document.createElement('style');s.id=${JSON.stringify(key)};s.textContent=${JSON.stringify(String(css))};(document.head||document.documentElement).appendChild(s)})()`).catch(() => {});
    return Promise.resolve(key);
  }
  removeInsertedCSS(key) { return this.executeJavaScript(`document.getElementById(${JSON.stringify(String(key))})?.remove()`).then(() => {}); }
  getURL() { return this._url; }
  getTitle() { return this._win._state.title || ''; }
  isLoading() { return this._loading; }
  isLoadingMainFrame() { return this._loading; }
  isWaitingForResponse() { return false; }
  isDestroyed() { return this._destroyed; }
  isCrashed() { return false; }
  isFocused() { return this._win.isFocused(); }
  focus() { this._win.focus(); }
  loadURL(u, o) { return this._win.loadURL(u, o); }
  loadFile(f, o) { return this._win.loadFile(f, o); }
  reload() {
    const w = this._win; const may = require('./leaving').ask(w, { reload: true });
    if (may === true) w._call('reload'); else may.then((yes) => { if (yes) w._call('reload'); });
  }
  reloadIgnoringCache() { this.reload(); }
  forcefullyCrashRenderer() { this.reload(); }
  stop() {}
  canGoBack() { return false; } canGoForward() { return false; } goBack() {} goForward() {}
  setWindowOpenHandler(fn) { this._openHandler = typeof fn === 'function' ? fn : null; }
  openDevTools() { this._devtools = true; this._win._call('openDevTools'); }
  closeDevTools() { this._devtools = false; this._win._call('closeDevTools'); }
  toggleDevTools() { if (this._devtools) this.closeDevTools(); else this.openDevTools(); }
  isDevToolsOpened() { return this._devtools; }
  isDevToolsFocused() { return false; }
  setZoomFactor(f) { this._zoom = Number(f) || 1; this._win._call('setZoom', this._zoom); }
  getZoomFactor() { return this._zoom; }
  setZoomLevel(l) { this.setZoomFactor(Math.pow(1.2, Number(l) || 0)); }
  getZoomLevel() { return Math.log(this._zoom) / Math.log(1.2); }
  setVisualZoomLevelLimits() { return Promise.resolve(); }
  getOSProcessId() { return process.pid; }
  getProcessId() { return this.id; }
  setAudioMuted() {} isAudioMuted() { return false; } isCurrentlyAudible() { return false; }
  setBackgroundThrottling() {} getBackgroundThrottling() { return true; }
  setIgnoreMenuShortcuts() {}
  setUserAgent() {} getUserAgent() { return 'AkronCode-Tauri'; }
  setFrameRate() {} getFrameRate() { return 60; } invalidate() {}
  capturePage() { return Promise.reject(new Error('capturePage is not yet in the Tauri build')); }
  print(_o, cb) { this.executeJavaScript('window.print()').catch(() => {}); if (typeof cb === 'function') cb(true, ''); }
  printToPDF() { return Promise.reject(new Error('printToPDF is not yet in the Tauri build')); }
  findInPage(text) { this.executeJavaScript(`window.find(${JSON.stringify(String(text))})`).catch(() => {}); return 1; }
  stopFindInPage() {}
  _edit(cmd) { this.executeJavaScript(`document.execCommand(${JSON.stringify(cmd)})`).catch(() => {}); }
  copy() { this._edit('copy'); } cut() { this._edit('cut'); } paste() { this._edit('paste'); } selectAll() { this._edit('selectAll'); } undo() { this._edit('undo'); } redo() { this._edit('redo'); } delete() { this._edit('delete'); }
  replaceMisspelling() {} insertText(t) { return this.executeJavaScript(`document.execCommand('insertText',false,${JSON.stringify(String(t))})`).then(() => {}); }
  sendInputEvent() {}
  beginFrameSubscription() {} endFrameSubscription() {}
  setDevToolsWebContents() {}
  getType() { return 'window'; }
  getOwnerBrowserWindow() { return this._win; }
  getMediaSourceId() { return ''; }
  getAllSharedWorkers() { return []; }
  getBackgroundColor() { return null; }
  setSpellCheckerLanguages() {}
  close() { this._win.close(); }
  destroy() { this._win.destroy(); }
  _destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    for (const [id, e] of evals) if (e.wcId === this.id) { evals.delete(id); e.reject(new Error('Render frame was disposed before WebFrameMain could be accessed')); }
    contents.delete(this.id);
    this.emit('destroyed');
  }
}

const KNOWN_STATE = ['x', 'y', 'width', 'height', 'maximized', 'minimized', 'fullscreen', 'visible', 'focused', 'contentWidth', 'contentHeight'];

class BrowserWindow extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.setMaxListeners(0);
    this.id = nextWinId++;
    this._label = 'w' + this.id;
    this._opts = { ...opts };
    this._destroyed = false;
    this._created = false;
    this._q = Promise.resolve();
    const show = opts.show !== false;
    this._state = {
      x: opts.x, y: opts.y, width: opts.width || 800, height: opts.height || 600,
      maximized: false, minimized: false, fullscreen: !!opts.fullscreen, visible: show, focused: false,
      title: opts.title || 'Akron Code', alwaysOnTop: !!opts.alwaysOnTop, resizable: opts.resizable !== false,
      minWidth: opts.minWidth || 0, minHeight: opts.minHeight || 0, focusable: opts.focusable !== false,
    };
    const wp = opts.webPreferences || {};
    const pre = String(wp.preload || '');
    this._preload = /(^|[\\/])preload\.js$/.test(pre) ? 'main' : 'none';
    if (pre && this._preload === 'none' && !/^(artifact|extension)-preload\.js$/.test(path.basename(pre))) console.warn( // those two: links.js
      `[tauri-bridge] preload ${path.basename(pre)} is not in the Tauri build yet; window ${this._label} opens without it`);
    const self = unsupported.wrapInstance(this, 'BrowserWindow');
    this.webContents = unsupported.wrapInstance(new WebContents(self), 'webContents');
    contents.set(this.webContents.id, this.webContents);
    windows.set(this.id, self);
    byLabel.set(this._label, self);
    // Electron shows the window at once; here it is created on the first load (or on the next tick without one).
    setImmediate(() => { if (!self._created && !self._destroyed) self._create('about:blank'); });
    if (appRef) setImmediate(() => { appRef.emit('browser-window-created', preventable(), self); appRef.emit('web-contents-created', preventable(), self.webContents); });
    return self;
  }
  _create(url) {
    if (this._created) return;
    this._created = true;
    const o = this._opts;
    const theme = require('./misc').nativeTheme;
    const opts = {
      title: this._state.title, width: o.width, height: o.height, x: o.x, y: o.y, minWidth: o.minWidth, minHeight: o.minHeight,
      resizable: o.resizable !== false, show: o.show !== false, frame: o.frame !== false, alwaysOnTop: !!o.alwaysOnTop,
      skipTaskbar: !!o.skipTaskbar, focusable: o.focusable !== false, fullscreen: !!o.fullscreen, center: o.center !== false,
      titleBarStyle: o.titleBarStyle, trafficLightPosition: o.trafficLightPosition, backgroundColor: o.backgroundColor,
      transparent: !!o.transparent, hasShadow: o.hasShadow !== false,
      theme: theme.shouldUseDarkColors ? 'dark' : 'light',
    };
    this._enqueue(() => channel.host('window.create', { label: this._label, url, preload: this._preload, seed: this._preload === 'main' ? require('./seed').take() : undefined, last: this._preload === 'main' ? require('./leaving').take() : undefined, opts }).then((st) => this._applyState(st)));
  }
  _enqueue(fn) {
    const p = this._q.then(fn);
    this._q = p.catch((e) => { if (!this._destroyed) console.warn(`[tauri-bridge] ${this._label}:`, e && e.message ? e.message : e); });
    return p;
  }
  _call(m, x) {
    if (this._destroyed) return Promise.resolve(null);
    if (!this._created) this._create('about:blank');
    return this._enqueue(() => channel.host('window.call', { label: this._label, m, x }).then((st) => { if (st) this._applyState(st); return st; }));
  }
  _applyState(st) {
    if (!st || typeof st !== 'object') return;
    if (st.no) { if (st.no < (this._stateNo || 0)) return; this._stateNo = st.no; } // older than what a window event told already
    const before = { ...this._state };
    for (const k of KNOWN_STATE) if (st[k] !== undefined) this._state[k] = st[k];
    const s = this._state;
    if (before.maximized !== s.maximized) this.emit(s.maximized ? 'maximize' : 'unmaximize');
    if (before.minimized !== s.minimized) this.emit(s.minimized ? 'minimize' : 'restore');
    if (before.fullscreen !== s.fullscreen) this.emit(s.fullscreen ? 'enter-full-screen' : 'leave-full-screen');
    if (before.visible !== s.visible) this.emit(s.visible ? 'show' : 'hide');
  }
  _onWinEvent(m) {
    if (m.s) this._applyState(m.s);
    switch (m.e) {
      case 'focus':
        focusedId = this.id; this._state.focused = true;
        this.emit('focus'); this.webContents.emit('focus');
        if (appRef) appRef.emit('browser-window-focus', preventable(), this);
        break;
      case 'blur':
        if (focusedId === this.id) focusedId = null;
        this._state.focused = false;
        this.emit('blur'); this.webContents.emit('blur');
        if (appRef) appRef.emit('browser-window-blur', preventable(), this);
        break;
      case 'move': this.emit('move'); this.emit('moved'); break;
      case 'resize': this.emit('resize'); this.emit('resized'); break;
      case 'close': this.close(); break;
      case 'closed': this._closed(); break;
      default: break;
    }
  }
  _onPage(m) {
    const wc = this.webContents;
    if (m.e === 'gone') { // the page's process has ended; only Windows gives a reason
      const why = { reason: m.reason || 'crashed', exitCode: m.code || 0 };
      wc._loading = false; this._gone = true;
      wc.emit('render-process-gone', preventable(), why);
      if (appRef) appRef.emit('render-process-gone', preventable(), wc, why);
      return;
    }
    // A window that was made empty tells of its empty page when another one is on its way already: that is not the end of the load.
    if (this._wants) { if (m.u === 'about:blank') return; if (m.e !== 'started') this._wants = ''; }
    if (m.e === 'started') {
      this._gone = false; wc._loading = true; wc._setUrl(m.u);
      wc.emit('did-start-loading');
      wc.emit('did-start-navigation', { url: wc._url, isMainFrame: true, isSameDocument: false }, wc._url, false, true);
    } else {
      wc._loading = false; wc._setUrl(m.u);
      wc.emit('did-navigate', preventable(), wc._url, 200, 'OK');
      wc.emit('dom-ready', preventable());
      wc.emit('did-frame-finish-load', preventable(), true, 1, 1);
      wc.emit('did-finish-load');
      wc.emit('did-stop-loading');
      this.emit('ready-to-show');
    }
  }
  _onNav(m) {
    const wc = this.webContents;
    const url = urls.toElectronUrl(m.u);
    if (m.k === 'new-window') {
      let res = { action: 'deny' };
      try { if (wc._openHandler) res = wc._openHandler({ url, frameName: '', features: '', disposition: 'new-window', referrer: { url: wc._url, policy: 'default' }, postBody: null }) || res; } catch (e) { console.warn('[tauri-bridge] window open handler failed:', e.message); }
      if (res.action === 'allow') {
        const child = new BrowserWindow({ width: 900, height: 700, ...(res.overrideBrowserWindowOptions || {}) });
        child.loadURL(url);
        wc.emit('did-create-window', child, { url, frameName: '', options: {}, disposition: 'new-window' });
      }
      return;
    }
    // The shell has already kept the WebView where it is; listeners act on the attempt as they would in Electron.
    const ev = preventable();
    ev.url = url; ev.isMainFrame = true; ev.isSameDocument = false;
    wc.emit('will-navigate', ev, url);
    wc.emit('will-frame-navigate', ev);
  }
  // A same-document navigation (hash change, back/forward within the page) the WebView reported.
  _onInPage(u) {
    const wc = this.webContents;
    wc._setUrl(u);
    wc.emit('did-navigate-in-page', preventable(), wc._url, true, 0, 0);
  }
  _closed() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (focusedId === this.id) focusedId = null;
    windows.delete(this.id);
    byLabel.delete(this._label);
    this.webContents._destroy();
    this.emit('closed');
  }
  // ---- loading
  loadURL(u, o = {}) {
    if (this._destroyed) return Promise.reject(new Error('Object has been destroyed'));
    let target;
    try { target = urls.toWebviewUrl(u); } catch (e) { return Promise.reject(e); }
    if (/^data:/i.test(target)) console.warn('[tauri-bridge] data: URLs load with limited support in the Tauri build');
    this.webContents._loading = true;
    if (!this._created) { this._create(target); return this._waitLoad(); }
    this._wants = target === 'about:blank' ? '' : target;
    this._call('navigate', target);
    return this._waitLoad();
  }
  loadFile(file, o = {}) {
    if (this._destroyed) return Promise.reject(new Error('Object has been destroyed'));
    let target;
    try {
      const qs = o && o.query ? '?' + new URLSearchParams(o.query).toString() : '';
      const hash = o && o.hash ? '#' + String(o.hash).replace(/^#/, '') : '';
      target = urls.fileToWebview(path.resolve(String(file)), qs + hash);
    } catch (e) { return Promise.reject(e); }
    this.webContents._loading = true;
    if (!this._created) { this._create(target); return this._waitLoad(); }
    this._wants = target === 'about:blank' ? '' : target;
    this._call('navigate', target);
    return this._waitLoad();
  }
  _waitLoad() {
    return new Promise((resolve) => {
      const done = () => { this.webContents.removeListener('did-finish-load', done); this.removeListener('closed', done); resolve(); };
      this.webContents.once('did-finish-load', done);
      this.once('closed', done);
    });
  }
  reload() { this._call('reload'); }
  // ---- state (synchronous, from the mirror)
  getBounds() { const s = this._state; return { x: s.x | 0, y: s.y | 0, width: s.width | 0, height: s.height | 0 }; }
  getNormalBounds() { return this.getBounds(); }
  getContentBounds() { const s = this._state; return { x: s.x | 0, y: s.y | 0, width: (s.contentWidth || s.width) | 0, height: (s.contentHeight || s.height) | 0 }; }
  getSize() { const b = this.getBounds(); return [b.width, b.height]; }
  getContentSize() { const b = this.getContentBounds(); return [b.width, b.height]; }
  getPosition() { const b = this.getBounds(); return [b.x, b.y]; }
  getMinimumSize() { return [this._state.minWidth, this._state.minHeight]; }
  getMaximumSize() { return [0, 0]; }
  getTitle() { return this._state.title; }
  isDestroyed() { return this._destroyed; }
  isFocused() { return !this._destroyed && focusedId === this.id; }
  isVisible() { return !this._destroyed && !!this._state.visible; }
  isMaximized() { return !!this._state.maximized; }
  isMinimized() { return !!this._state.minimized; }
  isFullScreen() { return !!this._state.fullscreen; }
  isSimpleFullScreen() { return this.isFullScreen(); }
  isNormal() { return !this.isMaximized() && !this.isMinimized() && !this.isFullScreen(); }
  isAlwaysOnTop() { return !!this._state.alwaysOnTop; }
  isResizable() { return !!this._state.resizable; }
  isFocusable() { return !!this._state.focusable; }
  isModal() { return false; } isKiosk() { return false; } isMenuBarVisible() { return false; } isMenuBarAutoHide() { return true; }
  isMovable() { return true; } isMinimizable() { return true; } isMaximizable() { return true; } isClosable() { return true; } isFullScreenable() { return true; }
  isEnabled() { return this._state.enabled !== false; } isDocumentEdited() { return false; } isVisibleOnAllWorkspaces() { return false; } isTabletMode() { return false; }
  getParentWindow() { return null; } getChildWindows() { return []; }
  getNativeWindowHandle() { return Buffer.alloc(8); }
  getMediaSourceId() { return ''; }
  getOpacity() { return 1; }
  getBackgroundColor() { return this._opts.backgroundColor || '#000000'; }
  // ---- changes (sent to the shell, mirrored at once)
  show() { this._state.visible = true; this._call('show'); }
  showInactive() { this._state.visible = true; this._call('showInactive'); }
  hide() { this._state.visible = false; this._call('hide'); }
  focus() { this._call('focus'); }
  blur() {}
  minimize() { this._call('minimize'); }
  maximize() { this._call('maximize'); }
  unmaximize() { this._call('unmaximize'); }
  restore() { this._call('restore'); }
  setFullScreen(v) { this._call('setFullScreen', !!v); }
  setSimpleFullScreen(v) { this.setFullScreen(v); }
  setKiosk(v) { this.setFullScreen(v); }
  setTitle(t) { this._state.title = String(t); this._call('setTitle', String(t)); }
  setBounds(b) { Object.assign(this._state, b || {}); this._call('setBounds', b || {}); }
  setContentBounds(b) { this.setBounds(b); }
  setSize(w, h) { this._state.width = w; this._state.height = h; this._call('setSize', { width: w, height: h }); }
  setContentSize(w, h) { this.setSize(w, h); }
  setPosition(x, y) { this._state.x = x; this._state.y = y; this._call('setPosition', { x, y }); }
  setMinimumSize(w, h) { this._state.minWidth = w; this._state.minHeight = h; this._call('setMinimumSize', { width: w, height: h }); }
  setMaximumSize() {}
  center() { this._call('center'); }
  setAlwaysOnTop(v) { this._state.alwaysOnTop = !!v; this._call('setAlwaysOnTop', !!v); }
  setResizable(v) { this._state.resizable = !!v; this._call('setResizable', !!v); }
  setFocusable(v) { this._state.focusable = !!v; this._call('setFocusable', !!v); }
  setSkipTaskbar(v) { this._call('setSkipTaskbar', !!v); }
  setContentProtection(v) { this._call('setContentProtection', !!v); }
  setIgnoreMouseEvents(v) { this._call('setIgnoreMouseEvents', !!v); }
  setVisibleOnAllWorkspaces(v) { this._call('setVisibleOnAllWorkspaces', !!v); }
  setClosable(v) { this._call('setClosable', !!v); }
  setMinimizable(v) { this._call('setMinimizable', !!v); }
  setMaximizable(v) { this._call('setMaximizable', !!v); }
  setEnabled(v) { this._state.enabled = !!v; this._call('setEnabled', !!v); }
  setHasShadow(v) { this._call('setShadow', !!v); }
  setBackgroundColor(c) { this._call('setBackgroundColor', String(c)); }
  flashFrame(v) { this._call('flashFrame', !!v); }
  setProgressBar(p) { this._call('setProgressBar', Number(p)); }
  moveTop() { this.focus(); }
  setMovable() {} setMenuBarVisibility() {} setAutoHideMenuBar() {} setMenu() {} removeMenu() {} setOpacity() {} setIcon() {}
  setWindowButtonVisibility() {} setTitleBarOverlay() {} setVibrancy() {} setBackgroundMaterial() {} setAspectRatio() {}
  setParentWindow() {} setRepresentedFilename() {} getRepresentedFilename() { return ''; } setDocumentEdited() {}
  setThumbarButtons() { return true; } setOverlayIcon() {} setAppDetails() {} setThumbnailClip() {} setThumbnailToolTip() {}
  setShape() {} setFullScreenable() {} setSheetOffset() {} setTouchBar() {} setBrowserView() {} addBrowserView() {} removeBrowserView() {}
  getBrowserViews() { return []; } setTopBrowserView() {}
  capturePage() { return this.webContents.capturePage(); }
  invalidateShadow() {} previewFile() {} closeFilePreview() {} toggleTabBar() {} selectPreviousTab() {} selectNextTab() {} mergeAllWindows() {} addTabbedWindow() {}
  close() {
    if (this._destroyed) return;
    const ev = preventable();
    this.emit('close', ev);
    if (ev.defaultPrevented) return;
    const may = require('./leaving').ask(this); // the page may hold it back: a file that is not saved
    if (may === true) this.destroy(); else may.then((yes) => { if (yes) this.destroy(); });
  }
  destroy() {
    if (this._destroyed) return;
    if (!this._created) { this._closed(); return; }
    const label = this._label;
    this._enqueue(() => channel.host('window.call', { label, m: 'destroy' })).catch(() => {});
    // 'closed' comes with the shell's Destroyed event; the window is gone for the back end from now on.
    this._closed();
  }
  // ---- statics
  static getAllWindows() { return Array.from(windows.values()); }
  static getFocusedWindow() { return focusedId != null ? windows.get(focusedId) || null : null; }
  static fromWebContents(wc) { return (wc && wc._win && !wc._win._destroyed) ? wc._win : null; }
  static fromId(id) { return windows.get(Number(id)) || null; }
  static fromBrowserView() { return null; }
}

function onEvalResult(payload) {
  const r = payload || {};
  const e = evals.get(r.id);
  if (!e) return;
  evals.delete(r.id);
  if (r.ok) e.resolve(r.value); else e.reject(new Error(String(r.value || 'Script failed to execute')));
}

const webContentsStatic = {
  getAllWebContents: () => Array.from(contents.values()),
  getFocusedWebContents: () => { const w = BrowserWindow.getFocusedWindow(); return w ? w.webContents : null; },
  fromId: (id) => contents.get(Number(id)) || null,
  fromFrame: () => null,
  fromDevToolsTargetId: () => null,
};

module.exports = {
  BrowserWindow,
  WebContents,
  webContents: webContentsStatic,
  byLabel,
  onEvalResult,
  setApp,
  preventable,
};
