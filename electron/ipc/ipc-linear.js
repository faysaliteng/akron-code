'use strict';
/**
 * IPC for Settings → Git → Linear (src/components/settings/LinearAgentCard.jsx) and the start of the
 * "assign to Akron" agent (electron/linear-agent.js). Registered from ipc-features-2.js so main.js stays
 * under its line cap.
 *
 *   linear:getConfig            the settings, with the API key and webhook secret masked
 *   linear:saveConfig  patch    merge; a masked secret means unchanged, an empty one clears it
 *   linear:test        {apiKey} check a key (a new one typed in, else the saved one): viewer, teams, users
 *   linear:status               polling / webhook state, the webhook address, recent runs
 *   linear:pollNow              check Linear for new assignments now
 */

module.exports = function registerLinearIpc(ctx) {
  const { ipcMain, app, oneLine } = ctx;
  const la = require('../linear-agent');
  const err = (e) => (typeof oneLine === 'function' ? oneLine(e) : String((e && e.message) || e));

  let agent = null;
  if (app && typeof app.getPath === 'function') {
    const lock = require('../scheduler-lock');
    const dataDir = app.getPath('userData');
    agent = la.startDefault({
      shouldSkip: () => !lock.canOwnerRunScheduler({ dataDir, owner: 'desktop', pid: process.pid }),
      log: (...a) => console.warn('[linear-agent]', ...a),
    });
  } else {
    agent = la.getDefault();
  }

  ipcMain.handle('linear:getConfig', () => {
    try { return { ok: true, config: la.publicConfig(la.loadConfig()) }; } catch (e) { return { ok: false, error: err(e) }; }
  });

  ipcMain.handle('linear:saveConfig', (_e, patch) => {
    try { return { ok: true, config: la.saveConfig(patch && typeof patch === 'object' ? patch : {}) }; } catch (e) { return { ok: false, error: err(e) }; }
  });

  ipcMain.handle('linear:test', async (_e, payload) => {
    const sf = require('../secret-fields');
    const typed = payload && typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKey = typed && !sf.isMasked(typed) ? typed : la.loadConfig().apiKey;
    if (!apiKey) return { ok: false, error: 'Add a Linear API key first.' };
    try {
      const client = require('../linear-api').createLinearClient({ apiKey });
      const [viewer, teams, users] = await Promise.all([client.viewer(), client.teams(), client.users()]);
      return {
        ok: true,
        viewer: viewer ? { id: viewer.id, name: viewer.name } : null,
        teams: teams.map((t) => ({ id: t.id, key: t.key, name: t.name })),
        users: users.map((u) => ({ id: u.id, name: u.displayName || u.name })),
      };
    } catch (e) { return { ok: false, error: err(e) }; }
  });

  ipcMain.handle('linear:status', () => {
    try {
      let port = 0;
      try { port = require('../event-triggers').defaultInfo().port; } catch (_) {}
      return { ok: true, ...agent.status(), webhookPath: '/hooks/linear', webhookUrl: port ? `http://127.0.0.1:${port}/hooks/linear` : '' };
    } catch (e) { return { ok: false, error: err(e) }; }
  });

  ipcMain.handle('linear:pollNow', async () => {
    try { return { ok: true, ...(await agent.pollOnce({ force: true })) }; } catch (e) { return { ok: false, error: err(e) }; }
  });
};
