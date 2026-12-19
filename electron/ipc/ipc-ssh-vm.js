'use strict';
/**
 * IPC for SSH / VPS hosts (electron/ssh-hosts.js + environments.js) and the
 * Akron Desktop VM live view (electron/vm-view.js). Registered from
 * ipc-features.js so main.js stays under its line cap.
 */
module.exports = function registerSshVmIpc(ctx) {
  const { app, ipcMain, oneLine } = ctx;
  const environments = ctx.environments || require('../environments');
  const sshHosts = require('../ssh-hosts');
  const vmView = require('../vm-view');
  const err = (e) => ({ ok: false, error: typeof oneLine === 'function' ? oneLine(e) : String((e && e.message) || e) });

  ipcMain.handle('autobot:sshValidateHost', (_e, input) => {
    const v = sshHosts.validateHostConfig(input || {});
    return { ok: v.ok, errors: v.errors, warnings: v.warnings, profile: v.profile };
  });
  // Only after the user compared and confirmed the fingerprint in the dialog.
  ipcMain.handle('autobot:sshTrustHostKey', (_e, hostKey) => {
    try { return environments.trustHostKey(hostKey); } catch (e) { return err(e); }
  });
  ipcMain.handle('autobot:sshListDir', async (_e, payload = {}) => {
    try {
      const target = payload.profile && typeof payload.profile === 'object'
        ? sshHosts.validateHostConfig(payload.profile).profile
        : payload.id;
      return await environments.sshListDir(target, payload.path || '~', { includeFiles: payload.includeFiles !== false, showHidden: !!payload.showHidden });
    } catch (e) { return err(e); }
  });

  ipcMain.handle('autobot:vmDiscover', () => {
    try { return { ok: true, vms: vmView.discoverEndpoints(), defaultPort: vmView.DEFAULT_PORT }; } catch (e) { return err(e); }
  });
  ipcMain.handle('autobot:vmProbe', async (_e, opts = {}) => {
    try { return await vmView.probe(opts.port || vmView.DEFAULT_PORT, { vmID: opts.vmID || '', fresh: !!opts.fresh }); } catch (e) { return err(e); }
  });
  ipcMain.handle('autobot:vmFrame', async (_e, opts = {}) => {
    try { return await vmView.captureFrame(opts.port || vmView.DEFAULT_PORT, { vmID: opts.vmID || '', maxWidth: opts.maxWidth }); } catch (e) { return err(e); }
  });
  ipcMain.handle('autobot:vmSnapshotBeforeRisky', async (_e, opts = {}) => {
    try { return await vmView.snapshotBeforeRisky(opts); } catch (e) { return err(e); }
  });

  if (app && typeof app.on === 'function') {
    app.on('will-quit', () => {
      try { vmView.stopAll(); } catch (_) {}
      try { environments.closeSshPool(); } catch (_) {}
    });
  }
};
