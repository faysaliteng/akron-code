'use strict';
// Test builds only, as drive.js: writes down what really ran in this app, once each, for docs/RUST-PARITY.md
// (scripts/tauri/seen.js reads it). AKRON_RAN is the file, AKRON_RAN_KEYS the list of Electron's calls and events in use.
//   channel <name>          a page asked and got an answer that is no error
//   refused <name> <words>  it got an error, or an answer that says it did not work
//   api <Class.member>      the call came back, and what it promised came true
//   event <Class#name>      the event was given to somebody who waits for it
const fs = require('fs');
const { EventEmitter } = require('events');

const said = new Set();
function note(line) {
  const l = line.replace(/\s+/g, ' ').slice(0, 300);
  if (said.has(l)) return; said.add(l);
  try { fs.appendFileSync(process.env.AKRON_RAN, `${l}\n`); } catch (_) { /* the folder is gone: the test is over */ }
}

/** Does an answer say that it did not work? The app's own channels answer { ok: false } or { error } for that. */
function refusal(v) {
  if (!v || typeof v !== 'object') return null;
  if (v.ok === false || v.success === false) return String(v.error || v.message || v.reason || v.hint || 'not ok');
  return typeof v.error === 'string' && v.error ? v.error : null;
}

function channels(ipc) {
  const seen = (channel, fn) => async (...a) => {
    let v; try { v = await fn(...a); } catch (e) { note(`refused ${channel} ${e && e.message}`); throw e; }
    const no = refusal(v); note(no === null ? `channel ${channel}` : `refused ${channel} ${no}`); return v;
  };
  // What a page only tells, and what the back end tells a page: neither has an answer.
  const { emit } = ipc; ipc.emit = function (channel, ...a) { const heard = emit.call(this, channel, ...a); if (heard && typeof channel === 'string') note(`channel ${channel}`); return heard; };
  const { set } = Map.prototype;
  ipc._handlers.set = function (channel, fn) { return set.call(this, channel, seen(channel, fn)); };
}

function calls(electron, keys) {
  const done = new Set();
  const wrap = (o, cls) => {
    if (!o) return;
    for (const k of keys) {
      const [c, m] = k.split('.'); if (c !== cls || !m) continue;
      let h = o; while (h && !Object.prototype.hasOwnProperty.call(h, m)) h = Object.getPrototypeOf(h);
      const d = h && h !== Object.prototype && Object.getOwnPropertyDescriptor(h, m); if (!d || !d.configurable || (d.value && d.value.akronRan)) continue;
      done.add(k);
      if (d.get || d.set) { Object.defineProperty(h, m, { ...d, get: d.get && function () { const v = d.get.call(this); note(`api ${k}`); return v; }, set: d.set && function (v) { d.set.call(this, v); note(`api ${k}`); } }); continue; }
      if (typeof d.value !== 'function') { let v = d.value; Object.defineProperty(h, m, { configurable: true, enumerable: d.enumerable, get() { note(`api ${k}`); if (m === 'webRequest') wrap(v, 'WebRequest'); return v; }, set(x) { v = x; } }); continue; }
      if (/^class\b/.test(Function.prototype.toString.call(d.value))) continue;
      const mine = function (...a) {
        const v = Reflect.apply(d.value, this, a); if (m === 'fromPartition') wrap(v, 'Session');
        if (v && typeof v.then === 'function') v.then(() => note(`api ${k}`), () => {}); else note(`api ${k}`);
        return v;
      };
      Object.assign(mine, d.value); mine.akronRan = true; Object.defineProperty(h, m, { ...d, value: mine });
    }
  };
  const { app, session } = electron;
  const one = { App: app, IpcMain: electron.ipcMain, Shell: electron.shell, Dialog: electron.dialog, Clipboard: electron.clipboard, GlobalShortcut: electron.globalShortcut, NativeTheme: electron.nativeTheme, Screen: electron.screen, SystemPreferences: electron.systemPreferences, SafeStorage: electron.safeStorage, PowerMonitor: electron.powerMonitor, PowerSaveBlocker: electron.powerSaveBlocker, UtilityProcess: electron.utilityProcess, DesktopCapturer: electron.desktopCapturer, ContentTracing: electron.contentTracing, WebFrameMain: electron.webFrameMain, CrashReporter: electron.crashReporter };
  // The shell's areas put their own functions in later (electron-shim/areas), over those that were wrapped first: so again when the app is ready and with each page.
  const all = () => {
    for (const [c, o] of Object.entries(one)) { try { wrap(o, c); } catch (e) { note(`trouble ${c} ${e.message}`); } }
    for (const [c, name] of [['BrowserWindow', 'BrowserWindow'], ['WebContents', 'webContents'], ['Menu', 'Menu'], ['Notification', 'Notification'], ['NativeImage', 'nativeImage'], ['Session', 'session'], ['Tray', 'Tray']]) { try { wrap(electron[name], c); if (electron[name].prototype) wrap(electron[name].prototype, c); } catch (e) { note(`trouble ${c} ${e.message}`); } }
    try { wrap(electron.nativeImage.createEmpty(), 'NativeImage'); wrap(app.commandLine, 'CommandLine'); wrap(app.dock, 'Dock'); } catch (e) { note(`trouble ${e.message}`); }
  };
  all(); app.whenReady().then(() => setTimeout(all, 0));
  // What only a window has. Its class is known once the first one is made.
  app.on('web-contents-created', (_e, wc) => { all(); try {
    if (wc.send && !wc.send.akronTold) { const { send } = wc; const told = function (channel, ...a) { note(`channel ${channel}`); return send.call(this, channel, ...a); }; told.akronTold = true; wc.send = told; }
    wrap(wc, 'WebContents'); if (wc._win) wrap(wc._win, 'BrowserWindow'); wrap(wc.debugger, 'Debugger'); wrap(wc.navigationHistory, 'NavigationHistory');
    const s = wc.session; if (s) { wrap(s, 'Session'); wrap(s.cookies, 'Cookies'); wrap(s.webRequest, 'WebRequest'); wrap(s.protocol, 'Protocol'); }
  } catch (e) { note(`trouble ${e.message}`); } });
  void session;
}

function events(keys) {
  const wanted = new Map(); for (const k of keys) { const [c, e] = k.split('#'); if (e) wanted.set(e, [...(wanted.get(e) || []), c]); }
  const { emit } = EventEmitter.prototype;
  const is = (o, cls) => { for (let p = o; p; p = Object.getPrototypeOf(p)) if (p.constructor && (p.constructor.name === cls || (cls === 'WebContents' && p.constructor.name === 'GuestContents'))) return true; return false; };
  EventEmitter.prototype.emit = function (name, ...a) {
    const cls = typeof name === 'string' && wanted.get(name);
    if (cls && this.listenerCount(name) > 0) { const c = cls.find((x) => is(this, x)); if (c) { const r = emit.call(this, name, ...a); note(`event ${c}#${name}`); return r; } }
    return emit.call(this, name, ...a);
  };
}

function start(electron) {
  let keys = []; try { keys = JSON.parse(fs.readFileSync(process.env.AKRON_RAN_KEYS, 'utf8')); } catch (_) { /* only channels */ }
  channels(electron.ipcMain); events(keys); calls(electron, keys);
}
module.exports = { start, refusal };
