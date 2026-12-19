'use strict';
// Entry of the WebView bundle (built to src-tauri/gen/preload.js by scripts/tauri/prep.js, injected into every
// app window before the page's own scripts). `electron` resolves to ./renderer-electron.js in that bundle and
// `process.env` to the values the shell passes in window.__AKRON_ENV.
require('../../electron/preload.js');
document.documentElement && document.documentElement.classList.add('akron-tauri');
try { require('./drag-region.js').install(); } catch { /* dragging is optional */ }
