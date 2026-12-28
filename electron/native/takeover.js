'use strict';
// What the Electron version left in Chromium's own files (src-tauri/native/src/areas/takeover.rs).
const path = require('path');

/** The page's localStorage as [[key, value], …], small ones first; null where the library cannot read it. */
function localStorage(userData, origin = 'file://') {
  const a = require('./index').area('takeover');
  return a ? a.callSync('localStorage', { dir: path.join(userData, 'Local Storage', 'leveldb'), origin }).items : null;
}

/**
 * The cookies of one store of the browser pane ("persist:autobot"): { cookies: [as session.cookies.set takes them], failed },
 * null when there are none or the library cannot read them. `who`: whose key, { name, dir, mock } (native/secrets.js).
 */
function cookies(userData, partition, who) {
  const a = require('./index').area('takeover'); const m = /^persist:(.+)$/.exec(partition);
  if (!a || !m) return null;
  const r = a.callSync('cookies', { dir: path.join(userData, 'Partitions', encodeURIComponent(m[1].toLowerCase())), name: who.name, data: who.dir, mock: who.mock });
  if (!r) return null;
  return { failed: r.failed, cookies: r.cookies.map(({ host, ...c }) => ({ ...c, url: `${c.secure ? 'https' : 'http'}://${host.replace(/^\./, '')}${c.path}`, ...(host.startsWith('.') ? { domain: host } : {}) })) };
}

module.exports = { localStorage, cookies };
