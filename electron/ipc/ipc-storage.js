'use strict';
// Settings → Storage IPC (see ../storage-usage.js) and Settings → Usage history (item 46g). Also sweeps files left by
// interrupted runtime / VS Code engine installs (a day or older) a minute after
// launch; they used to pile up (4 GB seen on one Mac).
const fs = require('fs');

module.exports = function registerStorageIpc({ app, ipcMain, shell, session }) {
  const { createStorageUsage, DAY } = require('../storage-usage');
  let su = null;
  const get = () => su || (su = createStorageUsage({ userData: app.getPath('userData'), getSession: () => session.defaultSession }));
  ipcMain.handle('autobot:storage', async (_e, p = {}) => {
    try {
      if (p.action === 'scan') return await get().scan();
      if (p.action === 'clean') return await get().clean(String(p.what || ''));
      if (p.action === 'open') {
        const dir = await get().folderFor(String(p.target || ''));
        if (!dir || !fs.existsSync(dir)) return { ok: false, error: 'Folder not found' };
        const err = await shell.openPath(dir);
        return err ? { ok: false, error: err } : { ok: true };
      }
      return { ok: false, error: 'Unknown storage action' };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // Item 46g: Settings → Usage history reads the saved usage history (../usage-history.js).
  const usageHistory = require('../usage-history');
  ipcMain.handle('autobot:usageHistory', async (_e, q) => {
    try {
      const o = q && typeof q === 'object' ? q : {};
      return await usageHistory.query({ from: o.from, to: o.to, groupBy: o.groupBy });
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  try { app.on('will-quit', () => usageHistory.flushSync()); } catch (_) {} // an automation that ended just before quitting is kept
  app.whenReady().then(() => {
    const t = setTimeout(() => { get().sweepLeftovers(DAY).catch(() => {}); }, 60000);
    if (t && t.unref) t.unref();
  });
};
