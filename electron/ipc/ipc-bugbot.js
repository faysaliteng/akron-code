'use strict';
// IPC for Settings › Git › BugBot (src/components/settings/BugBotRelayCard.jsx): GitHub pull request
// reviews through akroncode.dev's relay, with no port opened on this computer (electron/bugbot-relay.js).
//
//   bugbot:status              configured, connected, webhook URL, repository folders, last event
//   bugbot:serverStatus        what akroncode.dev holds: last delivery, events waiting, connected
//   bugbot:setup               create (or replace) the webhook: { url, secret }
//   bugbot:remove              delete it on akroncode.dev and here
//   bugbot:revealSecret        the webhook secret again (to paste into GitHub)
//   bugbot:setRepos  [paths]   the folders whose GitHub remote may be reviewed
//   bugbot:setEnabled bool     listen on the relay or not
// Every handler answers { ok, ... } and never throws to the renderer.

const wrap = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
};

module.exports = function registerBugbotIpc({ ipcMain, autostartAfterMs = 9000, relay = null }) {
  const bb = relay || require('../bugbot-relay').createBugbotRelay({ log: (...a) => console.warn('[bugbot-relay]', ...a) });
  const signedIn = () => { try { return require('../license').signedIn(); } catch (_) { return false; } };
  ipcMain.handle('bugbot:status', wrap(() => ({ ok: true, signedIn: signedIn(), ...bb.status() })));
  ipcMain.handle('bugbot:serverStatus', wrap(async () => ({ ok: true, hook: await bb.serverStatus() })));
  ipcMain.handle('bugbot:setup', wrap(async () => {
    if (!signedIn()) return { ok: false, error: 'Sign in to your Akron account first.' };
    return { ok: true, ...(await bb.setup()) };
  }));
  ipcMain.handle('bugbot:remove', wrap(() => bb.remove()));
  ipcMain.handle('bugbot:revealSecret', wrap(() => ({ ok: true, secret: bb.revealSecret() })));
  ipcMain.handle('bugbot:setRepos', wrap((_e, list) => ({ ok: true, repos: bb.setRepos(Array.isArray(list) ? list.slice(0, 50).map(String) : []) })));
  ipcMain.handle('bugbot:setEnabled', wrap((_e, on) => ({ ok: true, ...bb.setEnabled(Boolean(on)) })));
  if (autostartAfterMs != null) {
    const t = setTimeout(() => { try { bb.autostart(); } catch (_) {} }, autostartAfterMs);
    if (t.unref) t.unref();
  }
  return bb;
};
