'use strict';
// Item 69: the bottom corners. The status bar's Ports segment (dev servers by project, stop one)
// and the sidebar Help menu's "Restart Akron". Everything else the corners show comes from IPC
// that already existed (plan usage, memory, keep awake, runtimes, updates, terminals).
module.exports = function registerStatusBarIpc({ ipcMain, app }) {
  const ports = require('../status-ports');
  const projectsOf = (p) => (Array.isArray(p && p.projects) ? p.projects.slice(0, 200) : []);
  ipcMain.handle('autobot:statusPorts', async (_e, payload) => {
    try { return await ports.list(projectsOf(payload)); } catch (e) { return { ok: false, groups: [], error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('autobot:statusPortStop', async (_e, payload) => {
    try { return await ports.stop({ pid: payload && payload.pid, port: payload && payload.port, projects: projectsOf(payload) }); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  // Quit runs the normal shutdown (agents, terminals and dev servers Akron started are ended), then opens again.
  ipcMain.handle('autobot:relaunchApp', () => {
    try { app.relaunch(require('../app-system').relaunchOptions()); setTimeout(() => app.quit(), 150); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
};
