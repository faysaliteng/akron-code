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
  const trusted = (e) => { try { return require('../window-security').isTrustedRendererEvent(e); } catch (_) { return false; } };

  ipcMain.handle('autobot:sshValidateHost', (_e, input) => {
    const v = sshHosts.validateHostConfig(input || {});
    return { ok: v.ok, errors: v.errors, warnings: v.warnings, profile: v.profile };
  });
  // Only after the user compared and confirmed the fingerprint in the dialog. Hunt 57: this writes to the
  // real ~/.ssh/known_hosts, so only the app's own window may ask, every field is validated (a host with a
  // newline used to inject a whole line), and the owner confirms in a native box page script cannot click.
  ipcMain.handle('autobot:sshTrustHostKey', async (e, hostKey) => {
    try {
      if (!trusted(e)) return { ok: false, error: 'Untrusted renderer origin' };
      const v = sshHosts.validateHostKeyEntry(hostKey);
      if (!v.ok) return { ok: false, error: v.error };
      const k = v.entry;
      const existing = sshHosts.checkHostKey(k, sshHosts.readKnownHosts());
      if (existing.status === 'match') return environments.trustHostKey(k);
      const ok = await require('../ipc-confirm').confirm(e, {
        lines: [
          `Trust the ${k.keyType} host key of ${sshHosts.hostPatternFor(k.host, k.port)} and add it to known_hosts`,
          `Fingerprint: ${k.fingerprint || sshHosts.fingerprintSha256(k.keyB64)}`,
        ],
      });
      if (!ok) return { ok: false, needsConfirm: true, declined: true, error: 'Cancelled: the host key was not trusted.' };
      return environments.trustHostKey(k);
    } catch (e2) { return err(e2); }
  });
  ipcMain.handle('autobot:sshListDir', async (_e, payload = {}) => {
    try {
      let target = payload.id;
      if (payload.profile && typeof payload.profile === 'object') {
        // Hunt 57: an invalid profile (bad host, user or port) is an error, not a connection attempt.
        const v = sshHosts.validateHostConfig(payload.profile);
        if (!v.ok) return { ok: false, error: v.errors.join(' ') || 'Invalid SSH host profile.' };
        target = v.profile;
      }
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
