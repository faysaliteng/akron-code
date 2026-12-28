'use strict';
// The system around the app: which WebView draws it, notifications, links from outside, files dropped on a window, the
// clipboard, the Dock, start at login, idle time. Rust side: src-tauri/src/ops/system.rs for what needs the app itself,
// src-tauri/native (areas `os` and `clipboard`) for the rest. `parity` overrides ../gaps.js for what this file really does.
const fs = require('fs');
const path = require('path');
const area = require('../../channel').area('system');
const native = require('../../../../electron/native/os');
const notifications = require('./system/notifications');
const links = require('./system/links');
const clipboard = require('./system/clipboard');

const SCHEMES = ['akron', 'helio'];
const exe = () => process.env.AKRON_EXEC_PATH || process.execPath;

/** `electron` is the finished stand-in (index.js), `hello` the shell's first message. */
function install(electron) {
  const { app } = electron;
  // What the shell knows from the start: links that began it, and whether this copy may enter itself in the system
  // (`enter`; a test build and a run nobody sees may not: login and links belong to the installed app).
  const started = area.call('start').then((v) => v || {}, () => ({}));
  const refused = (what) => console.warn(`[tauri-bridge] ${what}: not entered, this is a test build`);

  app.webviewVersion = null; // for "About" and problem reports, where Electron names its Chromium
  area.call('webview').then((v) => { app.webviewVersion = (v && v.version) || null; }, () => {});

  electron.Notification = notifications.make(area);
  area.on('notification', notifications.happened);
  clipboard.install(electron.clipboard, area);
  windowsIdentity(app, started);
  outsideLinks(electron, started, refused);
  droppedFiles(electron);
  login(app, started, refused);
  if (app.dock) dock(app.dock);
  if (process.platform === 'linux') idle(electron.powerMonitor);
}

/** The app user model id of Windows: the same as ever, so that pinned icons and the person's settings for toasts stay. */
function windowsIdentity(app, started) {
  if (process.platform !== 'win32') return;
  if (/\\WindowsApps\\/i.test(exe())) process.windowsStore = true; // as Electron says it; that copy has the id of its package
  app.setAppUserModelId = (id) => {
    area.quiet('appId', { id });
    started.then((v) => {
      const entries = native.entries();
      if (!entries || v.unseen) return;
      const icon = require('../../../../electron/notifications').resolveNotificationIconPath({ isPackaged: app.isPackaged });
      entries.nameApp(v.enter ? id : v.id, app.getName(), icon);
    }).catch((e) => console.warn(`[tauri-bridge] name for toasts: ${e.message}`));
  };
}

function outsideLinks(electron, started, refused) {
  const { app } = electron;
  const hand = links.make(app, () => electron.BrowserWindow.getAllWindows().length > 0);
  area.on('link', hand);
  // Windows and Linux: the link is an argument of the copy that was started.
  started.then((v) => { for (const l of [...(v.links || []), ...(v.argv || []).filter((a) => links.isLink(a, SCHEMES)).slice(0, 1)]) hand(l); });
  app.setAsDefaultProtocolClient = (scheme) => {
    started.then((v) => {
      if (!v.enter) return refused(`${scheme}://`);
      const entries = !process.windowsStore && native.entries();
      if (entries) entries.claimLink(scheme, exe()); else area.quiet('claimLink', { scheme });
      return null;
    }).catch((e) => console.warn(`[tauri-bridge] ${scheme}://: ${e.message}`));
    return true;
  };
}

/** Dropped files with what is in them, for a page that got none (Linux): as many as fit, the rest with their size alone. */
async function whole(list) {
  const out = []; let room = 96 * 1024 * 1024;
  for (const p of list) {
    try {
      const s = await fs.promises.stat(p); const dir = s.isDirectory(); const fits = s.isFile() && s.size <= room;
      const data = fits ? await fs.promises.readFile(p) : null; if (data) room -= data.length;
      out.push({ path: p, name: path.basename(p), size: dir ? 0 : s.size, at: Math.round(s.mtimeMs), dir, data });
    } catch (e) { console.warn(`[tauri-bridge] a dropped file could not be read: ${e.code || e.message}`); }
  }
  return out;
}
function droppedFiles(electron) {
  electron.ipcMain.handle('akron-shell:drop-paths', async (e, m) => {
    if (m && m.why) console.warn(`[tauri-bridge] dropped files: ${m.why}`);
    const list = await area.call('dropPaths', { w: (e.sender && e.sender._win && e.sender._win._label) || '', n: Number(m && m.n) || 0, paste: Boolean(m && m.paste) }).catch((err) => { console.warn(`[tauri-bridge] dropped files: ${err.message}`); throw err; });
    if (Array.isArray(list) && !list.filter(Boolean).length) console.warn('[tauri-bridge] dropped files: the system named no place');
    return m && m.whole ? whole(list) : list;
  });
  // Windows and Linux tell the paths only to someone who listens to that window from the start.
  if (process.platform !== 'darwin') electron.app.on('browser-window-created', (_e, w) => { w._enqueue(() => area.call('heedDrops', { w: w._label })); });
}

const NAME = 'com.akronbot.app'; // Electron's name for the entry (the app user model id), so an old one is replaced
function login(app, started, refused) {
  const more = { openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false, launchItems: [] };
  const warn = (e) => console.warn(`[tauri-bridge] start at login: ${e.message}`);
  const entries = native.entries();
  if (entries) {
    const command = () => `"${exe()}"`;
    app.setLoginItemSettings = (o) => { started.then((v) => (v.enter ? entries.setLogin(NAME, o && o.openAtLogin ? command() : null) : refused('start at login'))).catch(warn); };
    app.getLoginItemSettings = () => { const v = entries.login(NAME); const on = v.command === command(); return { ...more, openAtLogin: on, executableWillLaunchAtLogin: on && v.allowed }; };
    return;
  }
  let on = false; // the last thing the system said; Electron answers this one at once
  const said = (v) => { on = Boolean(v && v.on); };
  const ask = () => { if (process.platform === 'darwin') area.call('login').then(said, () => {}); }; ask();
  app.setLoginItemSettings = (o) => { area.call('setLogin', { on: Boolean(o && o.openAtLogin) }).then(said, warn); };
  // macOS may need a moment until it says yes, and the person can change it in the System Settings: it is asked anew each time.
  app.getLoginItemSettings = () => { ask(); return { ...more, openAtLogin: on, executableWillLaunchAtLogin: on }; };
}

function dock(d) {
  let id = 0;
  d.bounce = (kind = 'informational') => { id += 1; area.quiet('bounce', { id, critical: kind === 'critical' }); return id; };
  d.cancelBounce = (n) => { area.quiet('bounce', { id: Number(n) || 0, stop: true }); };
}

/** X11 answers at once (src-tauri/native). A Wayland desktop is asked by the shell; the next call has the answer. */
function idle(monitor) {
  let known = { at: 0, seconds: 0 }; let asking = false; let failed = 0;
  monitor.getSystemIdleTime = () => {
    const own = native.idleSeconds();
    if (own !== null) return own;
    if (!asking && failed < 3) {
      asking = true;
      area.call('idle').then((v) => { known = { at: Date.now(), seconds: Number(v && v.seconds) || 0 }; failed = 0; }, () => { failed += 1; }).then(() => { asking = false; });
    }
    return Date.now() - known.at < 5000 ? Math.floor(known.seconds) : 0; // 0, "in use", where the system does not say
  };
}

const untried = 'written, not tried in the app yet';
module.exports = {
  install,
  area,
  _idle: idle,
  parity: {
    api: {
      'App.setLoginItemSettings': { state: { darwin: 'worse', win32: 'worse' }, note: `macOS 13 and newer, and Windows: written, not tried (a test build must not enter itself)` },
      'App.setAppUserModelId': { state: { win32: 'worse' }, note: `toasts carry the app's own id: ${untried}` },
      'App.setAsDefaultProtocolClient': { state: { darwin: 'worse', win32: 'worse', linux: 'worse' }, note: `${untried}; the schemes must also stand in the packages` },
      'Dock.bounce': null,
      'PowerMonitor.getSystemIdleTime': { state: {}, note: 'Linux: X11, GNOME and KDE; other Wayland desktops do not say it ("in use"), as with Electron' },
    },
    channels: {},
    window: {},
    features: {
      'Clipboard with pictures': { state: { win32: 'worse', linux: 'worse' }, note: `text, HTML and pictures: ${untried}` },
      'Files dropped on the window': { state: { darwin: 'worse', win32: 'worse', linux: 'worse' }, note: 'the page sees drags again, and the real paths come along: written, its parts tested; not tried in the app yet' },
      'Notifications, with a click that opens the chat': { state: { darwin: 'worse', win32: 'worse', linux: 'worse' }, note: 'a click opens the chat: tested from the shell\'s message to the page; not yet seen with a real notification' },
      'Tray, menus, dock': null, // the menu of the Dock icon was always the system's own
      'Links akron:// and helio://': { state: { darwin: 'worse', win32: 'worse', linux: 'worse' }, note: 'a link opens in the running app and one that starts the app is not lost: tested in the back end; the entry in the system: written, not tried; the schemes must stand in the packages' },
      'Start at login, keep awake': { state: { darwin: 'worse', win32: 'worse' }, note: 'start at login: written for macOS 13 and Windows, not tried; Linux as before' },
    },
  },
};
