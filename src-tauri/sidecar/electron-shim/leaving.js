'use strict';
// Before a window goes, its page is asked, and what it kept last is written down (the page's side and the reason:
// src-tauri/bridge/leaving.js). The file is used up by the next start.
const fs = require('fs');
const path = require('path');

const FILE = 'page-last.json';
const LIMIT_MS = 5000; // a page that says nothing for so long is let go, as one that hangs
const RECENT_MS = 120000;
const kept = new Map(); // key -> [value or null, when]
let given = false;

/** May this window go? `true` at once when there is nobody to ask, else a promise. `reload`: it is only loaded anew. */
function ask(w, { reload = false, limit = LIMIT_MS } = {}) {
  const wc = w.webContents;
  if (w._destroyed || !w._created || w._preload !== 'main' || !wc._url || wc._loading || w._silent || w._gone) return true;
  if (w._questions) return Promise.resolve(false); // the page is waiting for an answer of the person: that box comes first
  if (w._leaving) return w._leaving;
  let timer; const late = new Promise((r) => { timer = setTimeout(() => { console.warn(`[tauri-bridge] ${w._label}: the page did not say whether it may go`); r(null); }, limit); });
  const said = wc.executeJavaScript(`window.__akronLeaving ? window.__akronLeaving(${reload ? 'true' : ''}) : null`).catch(() => null);
  w._leaving = Promise.race([said, late]).then((r) => {
    clearTimeout(timer); w._leaving = null;
    if (r && r.stop) { const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; } }; wc.emit('will-prevent-unload', ev); return ev.defaultPrevented; }
    for (const [k, v, t] of (r && r.last) || []) if (!kept.has(k) || kept.get(k)[1] <= t) kept.set(k, [v, t]);
    return true;
  });
  return w._leaving;
}

const file = (app) => path.join(app.getPath('userData'), FILE);
function read(app) {
  try { const v = JSON.parse(fs.readFileSync(file(app), 'utf8')); return v && v.id && Array.isArray(v.items) ? v : null; } catch (_) { return null; }
}
/** When the app ends: what the pages have kept in the last minutes. */
function write(app, now = Date.now()) {
  const items = [...kept].filter(([, [, t]]) => now - t < RECENT_MS).map(([k, [v]]) => [k, v]);
  try {
    if (given !== 'taken') { // what an earlier end left and no page has taken yet
      const old = read(app); const has = new Set(items.map(([k]) => k)); if (old) items.push(...old.items.filter(([k]) => !has.has(k)));
    }
    if (!items.length) { if (given === 'taken') fs.rmSync(file(app), { force: true }); return 0; }
    fs.writeFileSync(`${file(app)}.new`, JSON.stringify({ id: `${now}-${process.pid}`, items }), { mode: 0o600 }); fs.renameSync(`${file(app)}.new`, file(app));
  } catch (e) { console.warn(`[tauri-bridge] ${FILE}: ${e.message}`); }
  return items.length;
}
/** For the first window of a start. */
function take({ app = require('./index').app, ipcMain = require('./index').ipcMain } = {}) {
  if (given) return undefined; given = true;
  const last = read(app); if (!last) return undefined;
  ipcMain.on('akron-shell:last-taken', (_e, m) => {
    if (!m || m.id !== last.id || given === 'taken') return; given = 'taken';
    const t = setTimeout(() => { const v = read(app); if (v && v.id === last.id) fs.rmSync(file(app), { force: true }); }, 15000); if (t.unref) t.unref(); // by then the page's own storage has it
  });
  return last;
}

module.exports = { ask, write, take, FILE };
