'use strict';
// Settings sync between machines (electron/settings-sync.js): the IPC for Settings › System ›
// Settings sync, the automatic sync (at start and every 30 min, only when the user turned it on),
// and the notice to every window when a sync changed settings or keybindings on this computer.
module.exports = function registerSettingsSyncIpc({ ipcMain, BrowserWindow }) {
  const sync = require('../settings-sync');
  const tell = (channel, payload) => {
    for (const w of BrowserWindow.getAllWindows()) {
      try { if (!w.isDestroyed()) w.webContents.send(channel, payload); } catch (_) {}
    }
  };
  sync.configure({
    onApplied: (sections) => {
      tell('autobot:settingsSynced', { sections });
      if (sections.includes('keybindings')) tell('autobot:keybindingsChanged', { source: 'sync' });
    },
    // Sync stopped and needs the user (a passphrase changed on another computer, or the synced copy
    // was deleted there): a notice in every window, and Settings › Settings sync asks for what it needs.
    onProblem: (p) => {
      tell('autobot:settingsSyncProblem', { code: (p && p.code) || '' });
      if (p && p.error) tell('autobot:event', { type: 'notice', text: `Settings sync: ${p.error}` });
    },
  });
  const pw = (o) => String((o && o.passphrase) || '').slice(0, 600);
  ipcMain.handle('settingsSync:status', () => sync.status());
  ipcMain.handle('settingsSync:enable', (_e, o) => sync.enable({ passphrase: pw(o), auto: !(o && o.auto === false) }));
  ipcMain.handle('settingsSync:disable', () => sync.disable());
  ipcMain.handle('settingsSync:syncNow', () => sync.syncNow());
  ipcMain.handle('settingsSync:updatePassphrase', (_e, o) => sync.updatePassphrase({ passphrase: pw(o) }));
  ipcMain.handle('settingsSync:changePassphrase', (_e, o) => sync.changePassphrase({ passphrase: pw(o) }));
  ipcMain.handle('settingsSync:setAuto', (_e, on) => sync.setAuto(on !== false));
  ipcMain.handle('settingsSync:wipeRemote', () => sync.wipeRemote());
  // Round 16: changes from another device that would loosen safety wait here. Accepting asks in the same native box
  // as changing the setting by hand (ipc-confirm), so a pulled blob never loosens anything silently.
  ipcMain.handle('settingsSync:acceptPending', async (e, o) => {
    const id = String((o && o.id) || '');
    const st = sync.status() || {};
    const take = (st.pendingLoosenings || []).filter((p) => !id || id === p.key || id === `${p.key}.${p.sub}`);
    const lines = take.flatMap((p) => (Array.isArray(p.lines) && p.lines.length ? p.lines : [`${p.sub ? p.key + '.' + p.sub : p.key} from ${p.from || 'another device'}`]));
    if (lines.length && !(await require('../ipc-confirm').confirm(e, { lines }))) return { ok: false, declined: true, status: sync.status() };
    // Only what the box showed is applied; an entry added or replaced while it was open stays held.
    return sync.acceptPending({ id, entries: take.map((p) => ({ key: p.key, sub: p.sub || '', at: p.at, h: p.h })) });
  });
  ipcMain.handle('settingsSync:dismissPending', (_e, o) => sync.dismissPending({ id: String((o && o.id) || '') }));
  sync.startAuto();
};
