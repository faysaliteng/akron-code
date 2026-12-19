'use strict';
// Entry of the Node sidecar in the Tauri build (docs/RUST-PORT.md). The Rust shell starts this file with
// AKRON_BRIDGE=<port>:<token>; it connects back, makes `require('electron')` resolve to ./electron-shim for
// every module of the back end, and then runs electron/main.js unchanged.
const path = require('path');
const Module = require('module');

process.akronTauri = true; // the "app main process" marker that child processes do not inherit (electron/app-host.js)
delete process.env.AKRON_TAURI;
const appRoot = process.env.AKRON_APP_ROOT || path.resolve(__dirname, '..', '..');
process.env.AKRON_APP_ROOT = appRoot;

// Where Electron would have its resources: the bundle's Resources folder when packaged, Electron's own in a dev run.
if (process.env.AKRON_IS_PACKAGED === '1' && process.env.AKRON_RESOURCES) {
  process.resourcesPath = process.env.AKRON_RESOURCES;
} else {
  const devRes = process.platform === 'darwin'
    ? path.join(appRoot, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'Resources')
    : path.join(appRoot, 'node_modules', 'electron', 'dist', 'resources');
  process.resourcesPath = devRes;
}

const shimPath = path.join(__dirname, 'electron-shim', 'index.js');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolveElectron(request, parent, isMain, options) {
  if (request === 'electron' || request === 'electron/main' || request === 'electron/common') return shimPath;
  return origResolve.call(this, request, parent, isMain, options);
};

const channel = require('./channel');
const t0 = Date.now();
channel.connect().then((hello) => {
  const electron = require(shimPath);
  electron.init(hello);
  // Electron main-process extras that electron/lifecycle.js installs only when it sees Electron itself.
  try { const lc = require(path.join(appRoot, 'electron', 'lifecycle.js')); lc.installRejectionLogger(); lc.installQuitHooks(electron.app); } catch (_) {}
  require(path.join(appRoot, 'electron', 'main.js'));
  setImmediate(() => {
    electron.app._markReady();
    if (process.env.AKRON_TAURI_TRACE === '1') console.log(`[tauri-bridge] back end ready in ${Date.now() - t0} ms`);
  });
}, (err) => {
  console.error('[tauri-bridge] could not connect to the Akron Code shell:', err && err.message ? err.message : err);
  process.exit(1);
});
