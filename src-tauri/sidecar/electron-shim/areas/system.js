'use strict';
// The system around the app: which WebView draws it, start at login, the app's links, what Electron left behind.
// Rust side: src-tauri/src/ops/system.rs. `parity` overrides ../gaps.js for what this file really does.
const area = require('../../channel').area('system');

let login = false; // the last thing the system said; Electron answers this one synchronously

/** `electron` is the finished stand-in (index.js), `hello` the shell's first message. */
function install(electron) {
  const { app } = electron;
  app.webviewVersion = null; // for "About" and problem reports, where Electron names its Chromium
  area.call('webview').then((v) => { app.webviewVersion = (v && v.version) || null; }, () => {});
  area.call('login').then((v) => { login = Boolean(v && v.on); }, () => {});
  app.setLoginItemSettings = (o) => {
    area.call('setLogin', { on: Boolean(o && o.openAtLogin) }).then((v) => { login = Boolean(v && v.on); }, (e) => console.warn(`[tauri-bridge] start at login: ${e.message}`));
  };
  const more = { openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false, launchItems: [] };
  app.getLoginItemSettings = () => ({ ...more, openAtLogin: login, executableWillLaunchAtLogin: login });
}

module.exports = {
  install,
  area,
  parity: {
    api: { 'App.setLoginItemSettings': { state: { darwin: 'worse', win32: 'missing' }, note: 'written for macOS 13 and newer, not tried yet (a test build must not enter itself); Windows is missing' } },
    channels: {},
    window: {},
    features: { 'Start at login, keep awake': { state: { darwin: 'worse', win32: 'missing' }, note: 'start at login: written for macOS, not tried; missing on Windows' } },
  },
};
