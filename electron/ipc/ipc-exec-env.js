'use strict';
// Dev containers and WSL environments (Cursor parity, 11 Dec 2026): Settings › Environments asks
// here whether the project has a devcontainer.json, reopens it in a container (build / start with
// the user's Docker or Podman, then the container becomes the active environment), stops it, and
// lists WSL distros. Progress lines go to the asking window as 'autobot:devcontainerLog'.
const path = require('path');

module.exports = function registerExecEnvIpc({ ipcMain, BrowserWindow }) {
  const dc = () => require('../devcontainer');
  const envs = () => require('../environments');
  const running = new Set(); // folders being brought up

  const broadcastEnv = () => {
    let s = null;
    try { s = envs().getState(); } catch (_) { return; }
    for (const w of BrowserWindow.getAllWindows()) {
      if (w && !w.isDestroyed()) { try { w.webContents.send('autobot:envChanged', s); } catch (_) {} }
    }
  };
  const folderOf = (p) => {
    const cwd = p && typeof p.cwd === 'string' ? p.cwd.trim() : '';
    return cwd && path.isAbsolute(cwd) ? path.resolve(cwd) : '';
  };

  ipcMain.handle('autobot:devcontainerDetect', (_e, payload) => {
    const folder = folderOf(payload);
    if (!folder) return { ok: true, found: false };
    const r = dc().loadConfig(folder);
    const id = 'dc_' + dc().folderHash(folder);
    const profile = envs().resolveProfile('container', id);
    if (!r.ok) return { ok: r.found ? false : true, found: Boolean(r.found), configPath: r.configPath || '', error: r.found ? r.error : '' };
    return { ok: true, found: true, id, summary: dc().summarize(r.config), profile: profile ? { id: profile.id, containerId: profile.containerId, cli: profile.cli } : null };
  });

  ipcMain.handle('autobot:devcontainerUp', async (e, payload) => {
    const folder = folderOf(payload);
    if (!folder) return { ok: false, error: 'Open a project folder first.' };
    if (running.has(folder)) return { ok: false, error: 'This dev container is already starting.' };
    running.add(folder);
    let logTail = '';
    const onLog = (s) => {
      logTail = (logTail + s).slice(-6000);
      try { if (!e.sender.isDestroyed()) e.sender.send('autobot:devcontainerLog', { folder, text: String(s) }); } catch (_) {}
    };
    try {
      const id = 'dc_' + dc().folderHash(folder);
      const previous = envs().resolveProfile('container', id);
      const { profile } = await dc().up(folder, { previous, onLog });
      envs().saveContainerProfile(profile);
      const act = envs().setActive({ kind: 'container', id: profile.id });
      broadcastEnv();
      return { ok: true, containerId: profile.containerId, cli: profile.cli, ports: profile.ports, label: profile.label, active: act && act.active, log: logTail.slice(-2000) };
    } catch (err) {
      // The folder's initializeCommand is not allowed yet: ask the chat to show the "Allow for this folder" card.
      if (err && err.code === 'DEVCONTAINER_NEEDS_TRUST') {
        let items = [];
        try { items = require('../project-trust').pendingProjectItems(folder).filter((i) => i.kind === 'devcontainer'); } catch (_) {}
        try { if (items.length && !e.sender.isDestroyed()) e.sender.send('autobot:event', { type: 'project-trust-needed', cwd: folder, items }); } catch (_) {}
        return { ok: false, code: err.code, needsTrust: true, command: err.command || '', error: String(err.message || err), log: '' };
      }
      return { ok: false, code: err && err.code, error: String((err && err.message) || err), log: ((err && err.log) || logTail).slice(-2000) };
    } finally {
      running.delete(folder);
    }
  });

  ipcMain.handle('autobot:devcontainerStop', async (_e, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const profile = id ? envs().resolveProfile('container', id) : null;
    if (!profile) return { ok: false, error: 'No dev container to stop.' };
    const a = envs().getActive();
    if (a && a.kind === 'container' && a.id === id) envs().setActive({ kind: 'local' });
    const r = await dc().stop(profile);
    broadcastEnv();
    return r;
  });

  ipcMain.handle('autobot:wslList', async () => {
    const w = require('../wsl-env');
    if (!w.isAvailable()) return { ok: true, available: false, distros: [] };
    return { ok: true, available: true, distros: await w.list({ fresh: true }) };
  });
};
