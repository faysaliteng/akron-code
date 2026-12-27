'use strict';
// Looks in the running app for functions of Electron that the app uses and that do nothing there: an empty body, or a fixed
// answer. A list made from the code alone calls them "there" (cookies.get gave an empty list until 27 December 2026).
const { build } = require('./parity');
// Names that say too little for the list of parity.js, by their kind.
const MORE = { Cookies: ['get', 'set', 'remove'], WebContents: ['close', 'focus', 'print', 'reload', 'stop', 'findInPage', 'stopFindInPage', 'insertCSS', 'removeInsertedCSS', 'copy', 'cut', 'paste', 'undo', 'redo', 'setZoomFactor', 'getZoomFactor'], BrowserWindow: ['close', 'show', 'hide', 'focus', 'destroy', 'setTitle', 'center', 'setSize', 'setPosition'], Session: ['clearCache'], Clipboard: ['clear'], Tray: ['destroy'], App: ['relaunch', 'focus', 'getPath'], Dialog: ['showMessageBoxSync'] };

/** Runs in the back end of the app: what each function there is made of. */
const LOOK = (names, guest) => `
  const e = electron; const win = e.BrowserWindow.getAllWindows()[0]; const g = ${guest ? `e.webContents.fromId(${guest})` : 'null'}; const ses = e.session.fromPartition('persist:autobot');
  const hidden = new e.BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, partition: 'hollow' } }); // as a page is checked (verify-ui.js)
  const at = { App: [e.app], Dock: [e.app.dock], CommandLine: [e.app.commandLine], BrowserWindow: [win, e.BrowserWindow], WebContents: [win.webContents, g, e.webContents], Session: [ses, e.session], WebRequest: [hidden.webContents.session.webRequest], Cookies: [ses.cookies], Protocol: [ses.protocol, e.protocol], Clipboard: [e.clipboard], ContentTracing: [e.contentTracing], Debugger: [win.webContents.debugger], DesktopCapturer: [e.desktopCapturer], Dialog: [e.dialog], GlobalShortcut: [e.globalShortcut], IpcMain: [e.ipcMain], Menu: [e.Menu], NativeImage: [e.nativeImage, e.nativeImage.createEmpty()], NativeTheme: [e.nativeTheme], Notification: [e.Notification, e.Notification.prototype], PowerMonitor: [e.powerMonitor], PowerSaveBlocker: [e.powerSaveBlocker], SafeStorage: [e.safeStorage], Screen: [e.screen], Shell: [e.shell], SystemPreferences: [e.systemPreferences], Tray: [e.Tray.prototype], UtilityProcess: [e.utilityProcess] };
  const EMPTY = /^[^{=]*(?:=>)?\\s*(?:\\{\\s*(?:return\\s*(?:\\[\\]|0|''|null|false|true|this|undefined)?;?)?\\s*\\}|Promise\\.resolve\\((?:\\[\\]|0|''|null|false|true|\\{\\})?\\)|0|''|\\[\\]|false|true|null|undefined)$/;
  const out = [];
  for (const name of ${JSON.stringify(names)}) {
    const [kind, fn] = name.split('.'); const seen = (at[kind] || []).filter(Boolean).filter((o) => { try { return typeof o[fn] === 'function'; } catch (_) { return false; } });
    if (!seen.length) { if (!(at[kind] || []).some((o) => { try { return o && o[fn] !== undefined; } catch (_) { return false; } })) out.push(name + ' is not there'); continue; }
    const text = seen.map((o) => Function.prototype.toString.call(o[fn]));
    if (text.every((t) => /unsupportedNoop/.test(t))) out.push(name + ' is ignored'); else if (text.every((t) => EMPTY.test(t.trim()))) out.push(name + ' is empty: ' + text[0].slice(0, 60));
  }
  hidden.destroy(); return out;`;

function names() {
  const l = build(null, {}).api.map((a) => a.key).filter((k) => !k.includes('#'));
  for (const [kind, all] of Object.entries(MORE)) for (const f of all) l.push(`${kind}.${f}`);
  return [...new Set(l)];
}
/** The hollow ones that nothing explains: gaps.js says of the others why nothing is lost by them. */
function unexplained(found, system = process.platform) {
  const { api } = require('../../src-tauri/sidecar/electron-shim/gaps');
  return found.filter((l) => { if (system !== 'darwin' && /^(App\.dock|Dock\.)/.test(l)) return false; /* only macOS has a dock, under Electron too */ const g = api[l.split(' ')[0]]; const state = g && (typeof g.state === 'object' ? g.state[system] || 'works' : g.state); return state !== 'works'; });
}
module.exports = { names, LOOK, unexplained };
if (require.main === module) (async () => {
  const { launch } = require('./drive'); const app = await launch({ bin: require('path').resolve(process.argv[2]), unseen: true });
  try { await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 30000 }); const all = await app.node(LOOK(names(), 0)); const open = unexplained(all); console.log(all.map((l) => `${open.includes(l) ? 'OPEN ' : '     '}${l}`).join('\n')); } finally { await app.quit(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
