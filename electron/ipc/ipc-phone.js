'use strict';
// Phone link (item 9): one end-to-end encrypted connection to paired phones
// through akroncode.dev's relay (electron/phone-link.js). Requests that need the
// chat list or a chat go to the window and come back through autobot:phoneReply.
// Item 82: while it is on, a browser signed in to the same Akron account can ask to
// connect (electron/remote-signin.js); the owner answers here, checking the code.
const { dialog, app: electronApp } = require('electron');

module.exports = function registerPhoneIpc({ ipcMain, app, permGate, questionGate = null, getWindow }) {
  const phoneRequests = new Map(); // reqId -> { resolve, timer }
  const phone = require('../phone-link');
  const phoneLink = phone.createPhoneLink({
    siteUrl: process.env.AKRON_SITE_URL || 'https://akroncode.dev',
    permGate,
    questionGate,
    version: app.getVersion(),
    requestRenderer: (req) => new Promise((resolve, reject) => {
      const w = getWindow();
      if (!w || w.isDestroyed()) return reject(new Error('Akron is not showing a window'));
      const reqId = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const timer = setTimeout(() => { phoneRequests.delete(reqId); reject(new Error('the desktop did not answer')); }, 15000);
      phoneRequests.set(reqId, { resolve, timer });
      w.webContents.send('autobot:event', { type: 'phone-request', reqId, ...req });
    }),
  });

  // The owner's answer to a browser that signed in and asked to connect. A dialog of this app's
  // own (not a page), so a web page cannot draw a fake one; it closes itself when the request ends.
  const askOwner = async ({ label, code, signal }) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); }
    try { if (electronApp.dock) electronApp.dock.bounce('informational'); } catch (_) {}
    const opts = {
      type: 'question',
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Remote Control',
      message: `Let ${label} control Akron Code on this computer?`,
      detail: `It is signed in to your Akron account at ${String(process.env.AKRON_SITE_URL || 'https://akroncode.dev').replace(/^https?:\/\//, '').replace(/\/.*$/, '')} and asked to connect.\n\nAllow only if that browser shows this code:\n\n${code.slice(0, 3)} ${code.slice(3)}\n\nIt will see your chats, send messages and answer approvals here. If you did not ask for this, or the code is different, click Deny.`,
      // Closes by itself when the browser cancels, the request runs out, or Remote Control goes off.
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5 * 60 * 1000)]) : AbortSignal.timeout(5 * 60 * 1000),
    };
    const r = w && !w.isDestroyed() ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
    return r.response === 1;
  };
  // Item 87: the QR code and the copied link carry one-time invites, never the lasting pairing.
  let joinedAt = 0;
  const invites = require('../phone-invite').createInvites({
    siteUrl: process.env.AKRON_SITE_URL || 'https://akroncode.dev',
    readPairing: () => phone.readState(),
    onJoined: (info) => {
      joinedAt = info.at;
      const w = getWindow();
      if (w && !w.isDestroyed()) w.webContents.send('autobot:event', { type: 'phone-joined', kind: info.kind, at: info.at });
    },
  });
  const rs = require('../remote-server');
  const killed = () => { try { return rs.isKillSwitchActive(); } catch (_) { return false; } };
  const KILL_ERR = 'Remote access is switched off (kill switch)';
  // halt() in phone-link closes the relay but not the invites: close them here when the switch goes on.
  try { rs.onKillSwitch((active) => { if (active) invites.closeAll(); }); } catch (_) {}
  const qrOf = async (url) => { try { return await require('qrcode').toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' }); } catch (_) { return ''; } };
  const license = require('../license');
  const remoteSignin = require('../remote-signin').createRemoteSignin({
    call: (method, pathname, body) => license.authedCall(method, pathname, body),
    readPairing: () => phone.readState(),
    ask: askOwner,
  });

  ipcMain.handle('autobot:phoneReply', (e, reqId, result) => {
    const p = phoneRequests.get(reqId);
    if (!p) return { ok: false };
    clearTimeout(p.timer); phoneRequests.delete(reqId); p.resolve(result);
    return { ok: true };
  });
  // The window gets the state only: the lasting pairing link never leaves the main process (item 87).
  const withQr = async () => {
    const { pairingUrl: _lasting, ...rest } = phoneLink.status();
    return { ...rest, joinedAt, signin: remoteSignin.status(), siteUrl: process.env.AKRON_SITE_URL || 'https://akroncode.dev' };
  };
  // The code on screen (changes every minute) and a one-use link (10 minutes); only while it is on.
  ipcMain.handle('autobot:phoneInvite', async () => {
    if (killed()) return { ok: false, error: KILL_ERR };
    if (!phoneLink.status().enabled) return { ok: false, error: 'Remote Control is off' };
    const inv = invites.qr();
    return { ok: true, ...inv, qr: await qrOf(inv.url) };
  });
  ipcMain.handle('autobot:phoneInviteLink', () => {
    if (killed()) return { ok: false, error: KILL_ERR };
    if (!phoneLink.status().enabled) return { ok: false, error: 'Remote Control is off' };
    return { ok: true, ...invites.link() };
  });
  // A sign-in reaches Remote Control at once; the panel's status check is the backup (signed in
  // again while the last check still said signed out).
  try { license.onSignedIn(() => remoteSignin.poke()); } catch (_) {}
  ipcMain.handle('autobot:phoneStatus', () => {
    const rs = remoteSignin.status();
    if (rs.on && !rs.signedIn && license.signedIn()) remoteSignin.poke();
    return withQr();
  });
  ipcMain.handle('autobot:phoneStart', () => { phoneLink.start(); remoteSignin.start(); return withQr(); });
  ipcMain.handle('autobot:phoneStop', () => { invites.closeAll(); phoneLink.stop(); remoteSignin.stop(); return withQr(); });
  // Whether the phone may allow what the agent asks for; it may always say no.
  ipcMain.handle('autobot:phoneApprove', (e, on) => { phoneLink.setApprove(on === true); return withQr(); });
  ipcMain.handle('autobot:phoneReset', () => { invites.closeAll(); phoneLink.reset(); return withQr(); });
  // Reconnect at startup when the user had it on.
  app.whenReady().then(() => setTimeout(() => {
    try { phoneLink.autostart(); if (phoneLink.status().enabled) remoteSignin.start(); } catch (_) {}
  }, 3000));
  return phoneLink;
};
