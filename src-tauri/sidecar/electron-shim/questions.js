'use strict';
// The questions a page of the app asks with window.confirm and window.alert (src-tauri/bridge/questions.js). The page stands
// still until the answer is there, so the watch for pages that do not answer leaves it alone meanwhile (areas/window.js).
function install(electron, area) {
  area.on('question', async ({ id, label, url }) => {
    let body = '';
    try {
      const w = electron.BrowserWindow.getAllWindows().find((x) => x._label === label); const u = new URL(url); const kind = u.pathname.replace(/^\/+/, '');
      if (w && w._preload === 'main' && (kind === 'confirm' || kind === 'alert')) {
        const [message, ...more] = String(u.searchParams.get('t') || '').split(/\n\n/); const text = { message, detail: more.join('\n\n') };
        w._questions = (w._questions || 0) + 1;
        try {
          const r = await electron.dialog.showMessageBox(w, kind === 'confirm' ? { type: 'question', ...text, buttons: ['Cancel', 'OK'], defaultId: 1, cancelId: 0, noLink: true } : { type: 'info', ...text, buttons: ['OK'], defaultId: 0, cancelId: 0 });
          body = kind === 'confirm' && r && r.response === 1 ? 'yes' : 'no';
        } finally { w._questions -= 1; }
      }
    } catch (e) { console.warn('[tauri-bridge] a question of the page:', e.message); }
    area.quiet('answer', { id, status: 200, type: 'text/plain; charset=utf-8', body, open: true });
  });
}

module.exports = { install };
