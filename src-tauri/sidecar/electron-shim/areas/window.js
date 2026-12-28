'use strict';
// Windows, beyond the calls that ../browser-window.js sends itself: how solid a window is, its hole, level, desktops and
// parent, showing it without the keyboard, and who this app is to the system. Rust side: src-tauri/src/ops/window.rs.
const fs = require('fs');
const path = require('path');
const area = require('../../channel').area('window');

const STILL_MS = 400; // a window that is being zoomed passes through sizes that nobody chose

/** `electron` is the finished stand-in (index.js), `hello` the shell's first message. */
function install(electron, hello, platform = process.platform) {
  const mac = platform === 'darwin'; const win32 = platform === 'win32';
  const { app, screen } = electron; const B = electron.BrowserWindow.prototype;
  const was = {}; for (const k of ['_create', '_call', '_applyState', '_closed', 'setAlwaysOnTop', 'setContentProtection']) was[k] = B[k];

  // ---- who Akron is to the system: SwoopDive leaves this program's windows out of its picture and never works in them
  const own = { active: false, hidden: false };
  app.shellProcess = { pid: 0, bundle: '' };
  area.call('start').then((v) => { if (v) { Object.assign(own, { active: !!v.active, hidden: !!v.hidden }); app.shellProcess = { pid: Number(v.pid) || 0, bundle: v.bundle || '' }; } }, (e) => console.warn(`[tauri-bridge] window: ${e.message}`));
  area.on('app', (v) => {
    const before = { ...own }; Object.assign(own, v);
    if (own.active !== before.active) app.emit(own.active ? 'did-become-active' : 'did-resign-active', {});
  });
  if (mac) { app.isActive = () => own.active; app.isHidden = () => own.hidden; }

  // ---- what a window is told; Electron answers for all of it at once, so it is kept here
  /** What the options of a new window say, in the words of the shell's `look`. */
  function first(o) {
    const look = {}; const n = Number(o.opacity);
    if (o.opacity !== undefined && n < 1) look.opacity = n;
    if (mac && o.type === 'panel') look.panel = true;
    if (mac && o.fullscreenable === false) look.fullScreenable = false;
    if (mac && o.movable === false) look.movable = false;
    if (mac && o.hiddenInMissionControl) look.hiddenInMissionControl = true;
    if (!mac && !win32 && o.type) look.type = String(o.type);
    if (o.parent && !o.parent.isDestroyed()) look.parent = o.parent._label;
    return look;
  }
  function mind(w) {
    if (!w._look) {
      const o = w._opts;
      w._look = { opacity: o.opacity === undefined ? 1 : Math.min(1, Math.max(0, Number(o.opacity) || 0)), protected: false, movable: o.movable !== false, fullScreenable: o.fullscreenable !== false, allSpaces: false, parent: o.parent || null };
    }
    return w._look;
  }
  const look = (w, what) => { if (!w._destroyed) later(w, () => area.call('look', { label: w._label, ...what })); };
  /** For a window that is not there yet it waits until it is; a call must not make it (that would load an empty page first). */
  function later(w, fn) {
    if (w._created) return w._enqueue(fn);
    return new Promise((resolve, reject) => { (w._early = w._early || []).push(() => w._enqueue(fn).then(resolve, reject)); });
  }

  B._create = function create(url) {
    if (this._created) return;
    const o = this._opts; const plan = { ...this._plan };
    // Clicks on a window that never has the keyboard, or floats over other apps, count at once (SwoopDive's Stop).
    if (mac && (o.acceptFirstMouse || o.alwaysOnTop || o.focusable === false || o.type === 'panel')) plan.firstMouse = true;
    if (o.webPreferences && o.webPreferences.backgroundThrottling === false) plan.awake = true;
    if (o.focusable === false) plan.focusable = false;
    if (win32 && o.titleBarStyle === 'hidden') plan.frameless = true; // the app draws its own strip, with the window's buttons in it (bridge/caption.js)
    for (const k of ['minimizable', 'maximizable', 'closable']) if (o[k] === false) plan[k] = false;
    if (Object.keys(plan).length) this._enqueue(() => area.call('plan', { label: this._label, ...plan }));
    was._create.call(this, url);
    const l = first(o); if (Object.keys(l).length) look(this, l);
    const early = this._early || []; this._early = null; for (const go of early) go();
  };
  // Every window has a queue of its own, so a child could come up before its parent and then lie under it (Linux).
  const afterParent = (w) => { const p = mind(w).parent; if (p && !p._destroyed) { const q = p._q; w._enqueue(() => q); } };
  B._call = function call(m, x) {
    if (this._destroyed) return Promise.resolve(null);
    if (/^(?:show|showInactive|focus|restore)$/.test(m)) afterParent(this);
    const p = this._created ? was._call.call(this, m, x) : new Promise((resolve, reject) => { (this._early = this._early || []).push(() => was._call.call(this, m, x).then(resolve, reject)); });
    if (/^(?:setBounds|setSize|setPosition|center)$/.test(m)) this._chosen = true;
    // macOS lets go of a child when it is hidden, and shows one at once that is hung on.
    if (mac && /^(?:show|showInactive|focus|restore)$/.test(m) && mind(this).parent) look(this, { parent: parentLabel(this) });
    return p;
  };

  B.setOpacity = function setOpacity(v) {
    const n = Number(v); if (!Number.isFinite(n) || this._destroyed) return; // on Linux too, where Electron does nothing
    look(this, { opacity: (mind(this).opacity = Math.min(1, Math.max(0, n))) });
  };
  B.getOpacity = function getOpacity() { return mind(this).opacity; };
  B.setShape = function setShape(rects) { if (win32) look(this, { shape: (Array.isArray(rects) ? rects : []).map((r) => [r.x, r.y, r.width, r.height].map(Number)) }); };
  B.setContentProtection = function setContentProtection(v) { mind(this).protected = !!v; was.setContentProtection.call(this, v); };
  B.isContentProtected = function isContentProtected() { return mind(this).protected; };
  B.setAlwaysOnTop = function setAlwaysOnTop(v, level = 'floating', relative = 0) {
    if (!mac) { was.setAlwaysOnTop.call(this, v); return; }
    this._state.alwaysOnTop = !!v; look(this, { level: v ? String(level) : 'normal', relative: v ? Number(relative) || 0 : 0 });
  };
  B.setHiddenInMissionControl = function setHiddenInMissionControl(v) { mind(this).noMission = !!v; if (mac) look(this, { hiddenInMissionControl: !!v }); };
  B.isHiddenInMissionControl = function isHiddenInMissionControl() { return !!mind(this).noMission; };
  B.setVisibleOnAllWorkspaces = function setVisibleOnAllWorkspaces(v, o = {}) {
    mind(this).allSpaces = !!v;
    if (mac) look(this, { allSpaces: !!v, ...(o && o.visibleOnFullScreen !== undefined ? { besideFullScreen: !!v && !!o.visibleOnFullScreen } : {}) }); else this._call('setVisibleOnAllWorkspaces', !!v);
  };
  B.isVisibleOnAllWorkspaces = function isVisibleOnAllWorkspaces() { return mind(this).allSpaces; };
  B.setFullScreenable = function setFullScreenable(v) { mind(this).fullScreenable = !!v; if (mac) look(this, { fullScreenable: !!v }); };
  B.isFullScreenable = function isFullScreenable() { return mind(this).fullScreenable; };
  B.setMovable = function setMovable(v) { mind(this).movable = !!v; if (mac) look(this, { movable: !!v }); };
  B.isMovable = function isMovable() { return mind(this).movable; };
  B.moveTop = function moveTop() { look(this, { raise: true }); };
  if (!mac) B.showInactive = function showInactive() { // there `show` would take the keyboard; what the window is afterwards comes with the call after it
    this._state.visible = true; afterParent(this); later(this, () => area.call('showInactive', { label: this._label })); this._call('state');
  };

  // ---- parent and children
  const parentLabel = (w) => { const p = mind(w).parent; return p && !p._destroyed ? p._label : null; };
  B.setParentWindow = function setParentWindow(p) { mind(this).parent = p || null; look(this, { parent: parentLabel(this) }); };
  B.getParentWindow = function getParentWindow() { const p = mind(this).parent; return p && !p._destroyed ? p : null; };
  B.getChildWindows = function getChildWindows() { return electron.BrowserWindow.getAllWindows().filter((w) => w.getParentWindow() === electron.BrowserWindow.fromId(this.id)); };
  B._closed = function closed() {
    if (this._destroyed) return;
    const children = this.getChildWindows(); // they go with it, as in Electron
    was._closed.call(this);
    for (const c of children) c.destroy();
  };

  // ---- keys that the back end may take away (Electron's before-input-event with preventDefault). The shell keeps back the
  // ones that open developer tools until it has heard; the others are only told, by areas/page.js.
  area.on('key', ({ id, label, input }) => {
    const w = electron.BrowserWindow.getAllWindows().find((x) => x._label === label); const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; } };
    try { if (w) w.webContents.emit('before-input-event', ev, { isComposing: false, location: 0, modifiers: [], ...input }); } finally { area.quiet('key', { id, pass: !ev.defaultPrevented }); }
  });

  // ---- developer tools: in every build, but shut until somebody asks, and that counts only with "Developer mode" on
  // (electron/main.js says so; a build that is not a finished one always allows them)
  const P = require('../browser-window').WebContents.prototype;
  app.mayInspect = () => (app.isPackaged ? !!(app.developerToolsAllowed && app.developerToolsAllowed()) : true);
  const tools = (wc, on) => {
    const w = wc._win; if (!w || w._destroyed || (on !== false && !app.mayInspect())) return;
    later(w, () => area.call('tools', { label: w._label, ...(on === undefined ? {} : { on }) }).then((open) => { wc._devtools = !!open; }));
  };
  P.openDevTools = function openDevTools() { tools(this, true); };
  P.closeDevTools = function closeDevTools() { tools(this, false); };
  P.toggleDevTools = function toggleDevTools() { tools(this); };
  app.developerToolsChanged = () => { // from electron/main.js, when the settings were saved
    const may = app.mayInspect(); if (may === app._mayInspect) return; app._mayInspect = may;
    if (!may) for (const w of electron.BrowserWindow.getAllWindows()) if (w.webContents._devtools) tools(w.webContents, false);
    const menu = electron.Menu.getApplicationMenu(); if (menu) electron.Menu.setApplicationMenu(menu);
  };

  // ---- the size a window has when it is not zoomed (electron/windowstate.js keeps it for the next start)
  B._applyState = function applyState(st) {
    was._applyState.call(this, st);
    clearTimeout(this._still);
    if (!this.isNormal()) return;
    const b = this.getBounds();
    if (!this._normal || this._chosen) { this._normal = b; this._chosen = false; }
    this._still = setTimeout(() => { if (!this._destroyed && this.isNormal()) this._normal = b; }, STILL_MS); if (this._still.unref) this._still.unref();
  };
  B.getNormalBounds = function getNormalBounds() { return !this.isNormal() && this._normal ? { ...this._normal } : this.getBounds(); };

  // ---- pages and helpers that end. macOS and Linux tell of the page alone (host.rs, linux.rs); Windows tells of all of them,
  // once for every window, so the same helper counts once.
  const byLabel = (label) => electron.BrowserWindow.getAllWindows().find((w) => w._label === label);
  let last = { what: '', at: 0 };
  area.on('ended', ({ label, what, reason, code }) => {
    const w = byLabel(label);
    if (what === 'page') { if (w) w._onPage({ e: 'gone', reason, code }); return; }
    if (what === 'still') { if (w) w.emit('unresponsive'); return; }
    const now = Date.now(); if (last.what === what && now - last.at < 3000) return; last = { what, at: now };
    app.emit('child-process-gone', {}, { type: what, reason, exitCode: code, name: what });
    // Without WebView2's own process every window is dead: under Electron that was the end of the app. It starts again, but never in a loop.
    if (what === 'Browser') { if (process.uptime() > 60) app.relaunch(); app.exit(1); }
  });

  // ---- a page that does not answer (electron/renderer-recovery.js offers to load it again). Chromium said so by itself, and WebView2
  // does, but only once somebody clicks or types into it.
  // Only the window somebody works in is asked: the system slows down the others.
  {
    const WATCH_MS = 15000; const SILENT_MS = 30000;
    const timer = setInterval(() => {
      const w = electron.BrowserWindow.getFocusedWindow(); const wc = w && w.webContents;
      if (!w || w._destroyed || !w._created || w._preload !== 'main' || w._asked || wc.isLoading()) return;
      let asked = Date.now(); const id = setInterval(() => {
        if (w._questions) asked = Date.now(); // it waits for the person (../questions.js)
        const past = Date.now() - asked; if (past < SILENT_MS) return;
        clearInterval(id); if (past < SILENT_MS + 5000 && !w._destroyed) { w._silent = true; w.emit('unresponsive'); } else w._asked = false; // the computer slept
      }, 1000); if (id.unref) id.unref();
      w._asked = true;
      const over = () => { clearInterval(id); w._asked = false; if (w._silent) { w._silent = false; if (!w._destroyed) w.emit('responsive'); } };
      wc.executeJavaScript('1').then(over, over);
    }, WATCH_MS);
    if (timer.unref) timer.unref();
  }

  // ---- what the app's own pages keep. What Chromium left in the old version's folder is read by nobody any more.
  const LEFT = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache'];
  const own0 = electron.session.defaultSession;
  own0.clearCache = async () => {
    const dir = app.getPath('userData');
    await Promise.all(LEFT.map((n) => fs.promises.rm(path.join(dir, n), { recursive: true, force: true }).catch(() => {})));
    await area.call('clear', { what: 'cache' });
  };
  own0.clearCodeCaches = () => Promise.resolve(); // the system's web view keeps them with the others
  own0.clearStorageData = () => area.call('clear', { what: 'all' }).then(() => undefined);

  require('../links').install(electron, area, platform);
  require('../questions').install(electron, area);
  electron.ipcMain.on('akron-shell:close-window', (e) => { const w = electron.BrowserWindow.fromWebContents(e.sender); if (w) w.close(); }); // the page's own window.close()
  require('../menu-keys').install(electron, platform, require('../../channel'));

  // ---- Windows: the three buttons of a window without a title bar
  if (win32) {
    const looks = new WeakMap(); // window -> what its buttons look like
    const captioned = (w) => w && !w._destroyed && w._opts.titleBarStyle === 'hidden' && w._opts.titleBarOverlay;
    const tell = (w) => { if (captioned(w)) w.webContents.send('akron-shell:caption', { ...looks.get(w), maximized: w.isMaximized(), hidden: w.isFullScreen() }); };
    B.setTitleBarOverlay = function setTitleBarOverlay(o) { if (o && typeof o === 'object') { looks.set(this, { ...looks.get(this), ...o }); tell(this); } };
    electron.ipcMain.on('akron-shell:caption', (e, what) => {
      const w = electron.BrowserWindow.fromWebContents(e.sender); if (!captioned(w)) return;
      if (what === 'ready') {
        if (!looks.has(w)) { const o = w._opts.titleBarOverlay; looks.set(w, typeof o === 'object' ? { ...o } : {}); }
        if (!w._captionHeard) { w._captionHeard = true; for (const n of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) w.on(n, () => tell(w)); }
        tell(w);
      } else if (what === 'minimize') w.minimize(); else if (what === 'maximize') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); } else if (what === 'close') w.close();
    });
    // The session ends (log-off, shutdown, restart): Windows asks each window, then tells it. The shell holds the answer
    // to the second for a moment, until the listeners here have run (electron/last-window-guard.js, quit-guard.js).
    area.on('session', ({ label, end }) => {
      const w = electron.BrowserWindow.getAllWindows().find((x) => x._label === label);
      try { if (w) w.emit(end ? 'session-end' : 'query-session-end', { defaultPrevented: false, preventDefault() {}, reasons: ['shutdown'] }); } finally { if (end) area.quiet('ended'); }
    });
  }

  // ---- Windows: real pixels and scaled ones. A window's place counts by the scale of the display it is on.
  const scales = new Map(); area.on('scale', (v) => scales.set(v.label, Number(v.scale) || 1));
  if (win32) {
    const displayAt = (p, real) => screen.getAllDisplays().find((d) => { const k = real ? d.scaleFactor : 1; const b = d.bounds; return p.x >= b.x * k && p.x < (b.x + b.width) * k && p.y >= b.y * k && p.y < (b.y + b.height) * k; }) || screen.getPrimaryDisplay();
    const scaleOf = (w, p, real) => (w && scales.get(w._label)) || (displayAt(p, real) || {}).scaleFactor || 1;
    const times = (r, k) => { const o = {}; for (const n of ['x', 'y', 'width', 'height']) if (r[n] !== undefined) o[n] = Math.round(r[n] * k); return o; };
    screen.dipToScreenRect = (w, r) => times(r, scaleOf(w, r, false));
    screen.screenToDipRect = (w, r) => times(r, 1 / scaleOf(w, r, true));
    screen.dipToScreenPoint = (p) => times(p, scaleOf(null, p, false));
    screen.screenToDipPoint = (p) => times(p, 1 / scaleOf(null, p, true));
  }
}

// Seen in the running app on macOS, 26 December 2026 (scripts/tauri/window-proof.js); the other systems are still to be seen.
const SEEN = (note = 'macOS: seen in the running app; elsewhere written, not yet seen') => ({ state: { win32: 'worse', linux: 'worse' }, note });
module.exports = { install, area, parity: { api: {
  'BrowserWindow.getOpacity': { ...SEEN(), state: { win32: 'worse' } }, 'BrowserWindow.setOpacity': { ...SEEN(), state: { win32: 'worse' } }, 'BrowserWindow.isContentProtected': SEEN(),
  'BrowserWindow.setFullScreenable': null, 'BrowserWindow.setHiddenInMissionControl': null, 'App.isHidden': null, // only macOS has them
}, channels: {}, window: {}, features: {} } };
