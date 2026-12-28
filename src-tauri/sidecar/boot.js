'use strict';
// Entry of the Node sidecar in the Tauri build (docs/RUST-PORT.md). The Rust shell starts this file with
// AKRON_BRIDGE=<port>:<token>; it connects back, makes `require('electron')` resolve to ./electron-shim for
// every module of the back end, and then runs electron/main.js unchanged.
const path = require('path');
const Module = require('module');

// Electron's call: macOS's own number ("13.3"), elsewhere the kernel's. Asked once, and only when somebody wants it.
let system = '';
process.getSystemVersion = () => {
  if (!system && process.platform === 'darwin') try { system = require('child_process').execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 }).trim(); } catch (_) { /* below */ }
  return system || (system = require('os').release());
};
process.akronTauri = true; // the "app main process" marker that child processes do not inherit (electron/app-host.js)
delete process.env.AKRON_TAURI;
// The shell kept these two away from this process (src-tauri/src/bridge.rs); terminals and tools get them as the user set them.
for (const k of ['NODE_OPTIONS', 'NODE_PATH']) {
  const own = process.env[`AKRON_USER_${k}`];
  if (own !== undefined) { process.env[k] = own; delete process.env[`AKRON_USER_${k}`]; }
}
const appRoot = process.env.AKRON_APP_ROOT || path.resolve(__dirname, '..', '..');
process.env.AKRON_APP_ROOT = appRoot;

// Where Electron would have its resources: the bundle's Resources folder when packaged, Electron's own in a dev run.
const drive = process.env.AKRON_DRIVE; // test builds only: the shell takes it out of every other one (drive.js)
delete process.env.AKRON_DRIVE;
if (drive) process.akronDriven = true;
if ((drive || process.env.AKRON_IS_PACKAGED === '1') && process.env.AKRON_RESOURCES) {
  process.resourcesPath = process.env.AKRON_RESOURCES;
} else {
  const devRes = process.platform === 'darwin'
    ? path.join(appRoot, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'Resources')
    : path.join(appRoot, 'node_modules', 'electron', 'dist', 'resources');
  process.resourcesPath = devRes;
}

// The updater of the Electron version deletes the old app while this one starts: what was added to it is read before all else.
if (process.env.AKRON_IS_PACKAGED === '1' && !drive) { try { require(path.join(appRoot, 'electron', 'own-before.js')).first(); } catch (e) { console.warn('[tauri-bridge] packages of the old version:', e.message); } }

const shimPath = path.join(__dirname, 'electron-shim', 'index.js');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolveElectron(request, parent, isMain, options) {
  if (request === 'electron' || request === 'electron/main' || request === 'electron/common') return shimPath;
  return origResolve.call(this, request, parent, isMain, options);
};

const channel = require('./channel');
const mark = (step) => { if (process.env.AKRON_START_TRACE) console.log(`AKRON_MARK ${Date.now()} ${step}`); }; // as in src/bridge.rs
const t0 = Date.now();
channel.connect().then(async (hello) => {
  const electron = require(shimPath);
  if (drive) { require('./drive').start(drive); if (process.env.AKRON_RAN) require('./ran').start(electron); }
  electron.init(hello);
  process.akronRelease = hello.release === true; // else a test build: it takes no updates and enters itself nowhere
  if (hello.store === true) process.windowsStore = true; // as Electron says it of a copy from the Microsoft Store
  process.argv.push(...(hello.links || [])); // where electron/main.js looks for the link that started the app
  if (!(await require('./alone').alone(electron, appRoot))) { electron.app.exit(0); return; }
  // Electron main-process extras that electron/lifecycle.js installs only when it sees Electron itself.
  try { const lc = require(path.join(appRoot, 'electron', 'lifecycle.js')); lc.installRejectionLogger(); lc.installQuitHooks(electron.app); } catch (_) {}
  mark('the shell has let the back end in');
  // The shell has checked the app's files by now (hello comes after that), this one too.
  const makes = process.env.AKRON_CODE_CACHE === 'make' && process.env.AKRON_IS_PACKAGED !== '1'; delete process.env.AKRON_CODE_CACHE;
  const kept = makes ? require('./code-cache').record(appRoot) : (require('./code-cache').use(appRoot), null);
  require(path.join(appRoot, 'electron', 'main.js'));
  mark('the back end is loaded');
  if (kept) electron.app.once('browser-window-created', () => setTimeout(() => console.log(`AKRON_CODE_CACHE ${JSON.stringify(kept())}`), 1500)); // scripts/tauri/code-cache.js
  setImmediate(() => {
    electron.app._markReady();
    // scripts/tauri/live-channels.js, never in an installed app: the channels that have a handler by now
    if (process.env.AKRON_TAURI_CHANNELS && process.env.AKRON_IS_PACKAGED !== '1') setTimeout(() => require('fs').writeFileSync(process.env.AKRON_TAURI_CHANNELS, JSON.stringify([...electron.ipcMain._handlers.keys(), ...electron.ipcMain.eventNames().map(String)].sort())), 1200);
    if (process.env.AKRON_TAURI_TRACE === '1') console.log(`[tauri-bridge] back end ready in ${Date.now() - t0} ms`);
  });
}, (err) => {
  console.error('[tauri-bridge] could not connect to the Akron Code shell:', err && err.message ? err.message : err);
  process.exit(1);
});
