'use strict';
// Item 79d: IPC for the light build's "Setting up Akron" screen (src/components/LightSetup.jsx).
// autobot:lightSetupStatus → { light, phase, complete, coreReady, packages, error, code }
// autobot:lightSetupStart  → starts or resumes (also Retry); progress arrives as 'autobot:lightSetupEvent'
// autobot:lightSetupPause  → stops the downloads; a later start resumes them (.part files)
// The full build answers { light: false } and nothing else runs.
module.exports = function registerLightSetupIpc({ app, ipcMain, getWindows }) {
  const { isLightBuild } = require('../light-build');
  if (!isLightBuild()) {
    const full = () => ({ light: false, complete: true, coreReady: true });
    for (const ch of ['autobot:lightSetupStatus', 'autobot:lightSetupStart', 'autobot:lightSetupPause']) ipcMain.handle(ch, full);
    return null;
  }
  const core = require('../protected-core');
  const keys = require('../device-keys');
  core.configure({ isPackaged: Boolean(app.isPackaged) });
  const send = (ev) => {
    for (const w of (typeof getWindows === 'function' ? getWindows() : []) || []) {
      try { if (w && !w.isDestroyed()) w.webContents.send('autobot:lightSetupEvent', ev); } catch (_) {}
    }
  };
  const setup = require('../light-setup').createLightSetup({ version: app.getVersion(), onEvent: send });
  const did = () => { try { return JSON.parse(require('fs').readFileSync(require('path').join(require('../light-build').home(), 'account.json'), 'utf8')).deviceId || ''; } catch (_) { return ''; } };
  const unlock = () => {
    const r = core.unlockInstalled({ installed: setup.installedCore(), did: did(), unwrap: keys.unwrap });
    try { require('../license-guard').invalidate(); } catch (_) {}
    return r;
  };
  const status = () => ({ light: true, coreReady: require('../light-gate').coreOk(), coreError: core.status().error, ...setup.status() });
  app.whenReady().then(() => { try { unlock(); } catch (_) {} });
  ipcMain.handle('autobot:lightSetupStatus', () => status());
  ipcMain.handle('autobot:lightSetupStart', async () => {
    await setup.start();
    if (setup.status().complete) unlock();
    const s = status();
    send({ type: 'status', status: s });
    return s;
  });
  ipcMain.handle('autobot:lightSetupPause', () => { setup.pause(); return status(); });
  return setup;
};
