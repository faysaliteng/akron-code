'use strict';
// The system around the app: which WebView draws it, permissions, idle time, login item, links, what Electron left behind.
// Rust side: src-tauri/src/ops/system.rs. `parity` overrides ../gaps.js for what this file really does.
const area = require('../../channel').area('system');

/** `electron` is the finished stand-in (index.js), `hello` the shell's first message. */
function install(electron) {
  // process.versions of Electron name its Chromium; here it is the system's WebView, for "About" and problem reports.
  electron.app.webviewVersion = null;
  area.call('webview').then((v) => { electron.app.webviewVersion = (v && v.version) || null; }, () => {});
}

module.exports = { install, area, parity: { api: {}, channels: {}, window: {}, features: {} } };
