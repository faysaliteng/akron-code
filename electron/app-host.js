'use strict';
// Which host runs this process: Electron's main process, or the Node sidecar of the Tauri build
// (src-tauri/sidecar/boot.js, docs/RUST-PORT.md). In both, require('electron') gives the app's main-process API.
// `process.akronTauri` is set on the process object itself, so child processes (terminals, CLIs) never inherit it.
function inElectronMain() { return !!(process.versions && process.versions.electron && process.type === 'browser'); }
function inTauriSidecar() { return process.akronTauri === true; }
function inAppMain() { return inElectronMain() || inTauriSidecar(); }
module.exports = { inAppMain, inElectronMain, inTauriSidecar };
