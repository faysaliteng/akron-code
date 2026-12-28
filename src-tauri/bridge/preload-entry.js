'use strict';
// Entry of the WebView bundle (built to src-tauri/gen/preload.js by scripts/tauri/prep.js, injected into every
// app window before the page's own scripts). `electron` resolves to ./renderer-electron.js in that bundle and
// `process` to window.__AKRON_PROCESS, which the shell writes (scripts/tauri/page-bundle.js).
require('./idle.js').install(window);
require('./takeover.js').run(window, (m) => require('./renderer-electron.js').ipcRenderer.send('akron-shell:taken-over', m)); // first: preload.js reads these settings
require('./questions.js').install(window, process.platform);
require('./leaving.js').install(window, require('./renderer-electron.js').ipcRenderer);
require('../../electron/preload.js');
document.documentElement && document.documentElement.classList.add('akron-tauri');
try { require('./drag-region.js').install(); } catch { /* dragging is optional */ }
try { require('./drops').install(window, (m) => require('./renderer-electron.js').ipcRenderer.invoke('akron-shell:drop-paths', m)); } catch { /* files then come without their paths */ }
try { require('./webview-tag.js').install(); } catch (e) { console.error(e); }
if (process.platform !== 'darwin') {
  const { ipcRenderer } = require('./renderer-electron.js'); const caption = require('./caption.js');
  try { caption.keys(ipcRenderer); if (process.platform === 'win32') caption.install(ipcRenderer); } catch (e) { console.warn('window buttons:', e); }
}
