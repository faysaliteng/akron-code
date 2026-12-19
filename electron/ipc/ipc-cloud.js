'use strict';
// IPC for "Your server" (roadmap Phase 7, electron/cloud-client.js): pairing, keys, Run on server,
// pushed automations and encrypted session sync, plus the background pass that brings results home.
// Registered from ipc-features-2.js. No handler returns a key or the server token.
const BG_EVERY_MS = 45_000;

module.exports = function registerCloudIpc({ ipcMain, app = null, broadcast = null, client = null } = {}) {
  const cloud = client || require('../cloud-client').createCloudClient({ broadcast });
  const safe = (fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  };
  const handle = (name, fn) => ipcMain.handle(name, safe((_e, ...a) => fn(...a)));
  const invitationQr = async (text) => {
    try { return await require('qrcode').toDataURL(String(text), { margin: 1, width: 280, errorCorrectionLevel: 'M' }); } catch (_) { return ''; }
  };

  handle('cloud:status', () => cloud.status());
  handle('cloud:pair', (o) => cloud.pair(o || {}));
  handle('cloud:unpair', (o) => cloud.unpair(o || {}));
  handle('cloud:listSendable', () => cloud.listSendable());
  handle('cloud:sendKeys', (o) => cloud.sendKeys(o || {}));
  handle('cloud:revokeKey', (id) => cloud.revokeKey(String(id || '')));
  handle('cloud:submitTask', (o) => cloud.submitTask(o || {}));
  handle('cloud:listTasks', () => cloud.listTasks());
  handle('cloud:cancelTask', (id) => cloud.cancelTask(String(id || '')));
  handle('cloud:collect', async () => ({ results: await cloud.collectResults(), runs: await cloud.pullScheduleRuns() }));
  handle('cloud:pushSchedules', (o) => cloud.pushSchedules(o || {}));
  handle('cloud:unpushSchedule', (id) => cloud.unpushSchedule(String(id || '')));
  handle('cloud:enableSync', (o) => cloud.enableSync(o || {}));
  handle('cloud:disableSync', (o) => cloud.disableSync(o || {}));
  handle('cloud:syncNow', () => cloud.syncNow());
  // The invitation also comes as a QR code (the same generator as phone pairing, ipc-phone.js), so a
  // phone can scan it in Akron Remote (Synced chats › Scan the invitation) instead of copying it.
  handle('cloud:addSyncDevice', async (o) => {
    const r = await cloud.addSyncDevice(o || {});
    if (!r || !r.ok || !r.invitation) return r;
    return { ...r, qr: await invitationQr(r.invitation) };
  });
  handle('cloud:prepareJoin', () => cloud.prepareJoin());
  handle('cloud:joinSync', (o) => cloud.joinSync(o || {}));
  handle('cloud:listSyncDevices', () => cloud.listSyncDevices());
  handle('cloud:revokeSyncDevice', (id) => cloud.revokeSyncDevice(String(id || '')));

  // Pushed automations claim their slots on the server from the first tick on.
  try { if (Object.keys(cloud.load().pushed || {}).length) cloud.installRunGate(); } catch (_) {}

  // Hunt 47: Local-only mode (Settings › Network & Privacy) and an organisation's "local models only"
  // policy turn every optional connection off; the background pass to your server is one of them.
  const cloudAllowed = () => {
    try {
      const np = require('../net-policy');
      if (np.list().localOnly) return false;
      return np.allowed('cloudServer') !== false; // a switch of its own, should Network & Privacy list one
    } catch (_) { return false; }
  };
  let busy = false;
  const pass = async () => {
    if (busy) return;
    if (!cloudAllowed()) return;
    busy = true;
    try {
      const r = await cloud.backgroundTick();
      if (r && r.paired !== false && ((r.results && r.results.collected) || (r.runs && r.runs.imported) || (r.sync && r.sync.pulled))) {
        if (typeof broadcast === 'function') broadcast({ type: 'cloud-server', event: 'synced' });
      }
    } catch (_) {} finally { busy = false; }
  };
  const first = setTimeout(pass, 8000);
  const timer = setInterval(pass, BG_EVERY_MS);
  if (first.unref) first.unref();
  if (timer.unref) timer.unref();
  if (app && typeof app.on === 'function') {
    // Closing the app hands the slots to the server at once instead of after the 90 s lease.
    app.on('before-quit', () => { clearInterval(timer); cloud.releaseLease().catch(() => {}); });
  }
  return { cloud, pass, stop: () => { clearTimeout(first); clearInterval(timer); } };
};
