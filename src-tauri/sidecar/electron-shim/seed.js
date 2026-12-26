'use strict';
// Once, at the first start after an Electron version: its page storage (the settings of the interface) for the first window
// (native/takeover.js reads it, src-tauri/bridge/takeover.js puts it in). Electron's own files stay as they are. When the
// page has it, page-storage.json in the data folder says so, and it is never done again.
const fs = require('fs');
const path = require('path');

const DONE = 'page-storage.json';
let listening = false;

function take({ app = require('./index').app, ipcMain = require('./index').ipcMain, read = null } = {}) {
  let dir;
  try {
    dir = app.getPath('userData');
    if (fs.existsSync(path.join(dir, DONE)) || !fs.existsSync(path.join(dir, 'Local Storage', 'leveldb', 'CURRENT'))) return undefined;
    const items = (read || require(path.join(process.env.AKRON_APP_ROOT, 'electron', 'native', 'takeover.js')).localStorage)(dir);
    if (!items) return undefined;
    if (!listening) {
      listening = true;
      ipcMain.once('akron-shell:taken-over', (_e, m) => {
        const r = { from: 'Electron', at: new Date().toISOString(), set: Number(m && m.set) || 0, kept: Number(m && m.kept) || 0, full: Array.isArray(m && m.full) ? m.full.map(String) : [] };
        try { fs.writeFileSync(path.join(dir, DONE), JSON.stringify(r)); } catch (e) { console.warn(`[tauri-bridge] ${DONE}: ${e.message}`); }
        console.log(`[tauri-bridge] settings of the Electron version taken over: ${r.set}${r.full.length ? `; no room for ${r.full.join(', ')}` : ''}`);
      });
    }
    return items;
  } catch (e) {
    console.warn(`[tauri-bridge] the settings of the Electron version could not be read: ${e.message}`); // tried again at the next start
    return undefined;
  }
}

module.exports = { take, DONE };
