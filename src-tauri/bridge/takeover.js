'use strict';
// The settings of the interface live in the page's storage, and the WebView's storage is not Electron's. At the first start
// after an Electron version the shell hands them over as window.__AKRON_SEED (sidecar/electron-shim/seed.js), before
// anything of the page has run. What the page already has stays. The small ones come first: a WebView holds about 5 MB.
const MARK = 'akron.from-electron';

function run(win, tell) {
  const seed = win.__AKRON_SEED;
  if (seed === undefined) return;
  delete win.__AKRON_SEED;
  let store;
  try { store = win.localStorage; if (!Array.isArray(seed) || store.getItem(MARK)) return; } catch (_) { return; } // no storage (about:blank)
  let set = 0; const kept = []; const full = [];
  for (const [k, v] of seed) {
    try { if (store.getItem(k) !== null) kept.push(k); else { store.setItem(k, v); set++; } } catch (_) { full.push(k); }
  }
  try { store.setItem(MARK, new Date().toISOString()); } catch (_) { /* nothing fits any more: it is tried again */ return; }
  tell({ set, kept: kept.length, full });
}

module.exports = { run, MARK };
