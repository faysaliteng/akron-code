'use strict';
// `require('electron')` inside the Tauri build's Node sidecar (see ../boot.js). Same names as Electron's
// main-process API; the implementations talk to the Rust shell over ../channel.js.
const channel = require('../channel');
const { App } = require('./app');
const bw = require('./browser-window');
const { ipcMain, dispatchInvoke, dispatchSend } = require('./ipc-main');
const { nativeImage, NativeImage } = require('./native-image');
const { dialog, shell, clipboard } = require('./dialog-shell-clipboard');
const { Menu, MenuItem, Tray, onMenuClick, onTrayEvent } = require('./menu');
const misc = require('./misc');
const urls = require('./urls');
const unsupported = require('./unsupported');

const app = unsupported.wrapInstance(new App(), 'app');
bw.setApp(app);

function senderEvent(m) {
  const win = bw.byLabel.get(String(m.w));
  const wc = win ? win.webContents : null;
  const url = urls.toElectronUrl(String(m.u || ''));
  if (wc && url) { wc._url = url; wc.mainFrame.url = url; }
  const frame = wc ? wc.mainFrame : null;
  const ev = {
    type: 'frame', sender: wc, senderFrame: frame, frameId: 1, processId: wc ? wc.id : 0, ports: [],
    returnValue: undefined, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; },
    reply: (c, ...a) => { if (wc) wc.send(c, ...a); },
  };
  return ev;
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  const bus = channel.bus;
  bus.on('invoke', (m) => {
    const ev = senderEvent(m);
    dispatchInvoke(ev, String(m.c), m.a).then(
      (v) => channel.write({ t: 'result', id: m.id, ok: true, v }),
      (e) => channel.write({ t: 'result', id: m.id, ok: false, e: e && e.message !== undefined ? String(e.message) : String(e) }),
    );
  });
  bus.on('send', (m) => {
    if (m.c === '__akron:evalResult') {
      try { const [r] = require('../../bridge/codec').decode(m.a); bw.onEvalResult(r); } catch (_) {}
      return;
    }
    if (m.c === '__akron:inPage') {
      const w = bw.byLabel.get(String(m.w));
      try { const [href] = require('../../bridge/codec').decode(m.a); if (w) w._onInPage(String(href || m.u)); } catch (_) {}
      return;
    }
    try { dispatchSend(senderEvent(m), String(m.c), m.a); } catch (e) { console.error(`[tauri-bridge] '${m.c}' listener failed:`, e); }
  });
  bus.on('win', (m) => { const w = bw.byLabel.get(String(m.w)); if (w) w._onWinEvent(m); });
  bus.on('page', (m) => { const w = bw.byLabel.get(String(m.w)); if (w) w._onPage(m); });
  bus.on('nav', (m) => { const w = bw.byLabel.get(String(m.w)); if (w) w._onNav(m); });
  bus.on('app', (m) => app._onShellEvent(m));
  bus.on('menu', onMenuClick);
  bus.on('tray', onTrayEvent);
  bus.on('shortcut', misc.onShortcut);
  bus.on('closed', () => {
    // The shell is gone (quit or crash): run the quit events, then leave.
    try { if (!app._quitting) { app._quitting = true; app.emit('will-quit', bw.preventable()); app.emit('quit', bw.preventable(), 0); } } catch (_) {}
    setTimeout(() => process.exit(0), 300).unref();
  });
}

function init(hello) {
  misc.screen._set(hello && hello.displays);
  if (hello && hello.theme) misc.nativeTheme._setSystem(hello.theme);
  wire();
  for (const a of require('./areas')) require(`./areas/${a}`).install(module.exports, hello || {});
}

module.exports = {
  init,
  app,
  BrowserWindow: bw.BrowserWindow,
  webContents: bw.webContents,
  ipcMain,
  nativeImage,
  NativeImage,
  dialog,
  shell,
  clipboard,
  Menu,
  MenuItem,
  Tray,
  ...misc,
};
delete module.exports.onShortcut;
