'use strict';
// Once for each store of the browser pane, before its first page: the cookies that the Electron version kept there, so that
// somebody who was signed in to a site stays so (electron/native/takeover.js reads them, session.cookies.set puts them in).
// Electron's own file stays as it is. sign-ins.json in the data folder says what was taken over; it is never done again.
const fs = require('fs');
const path = require('path');

const DONE = 'sign-ins.json';
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_) { return {}; } };
const running = new Map(); // partition -> the takeover that is under way

async function take(partition, set, { dir, who, cookies }) {
  const file = path.join(dir, DONE);
  if (read(file)[partition]) return null;
  let old; try { old = cookies(dir, partition, who); } catch (e) { console.warn(`[tauri-bridge] the sign-ins of ${partition} could not be read: ${e.message}`); return null; } // tried again at the next start
  if (!old) return null;
  let taken = 0; let refused = 0;
  for (const c of old.cookies) { try { await set(c); taken += 1; } catch (_) { refused += 1; } } // one that the new store does not take stops nothing
  const r = { at: new Date().toISOString(), set: taken, refused, failed: old.failed };
  if (old.cookies.length && !taken) { console.warn(`[tauri-bridge] no sign-in of ${partition} was taken: ${refused} refused`); return r; }
  fs.writeFileSync(`${file}.new`, JSON.stringify({ ...read(file), [partition]: r })); fs.renameSync(`${file}.new`, file);
  console.log(`[tauri-bridge] sign-ins of ${partition} taken over: ${taken}${refused + old.failed ? `, not possible: ${refused + old.failed}` : ''}`);
  return r;
}

/** For the guest pages: waits for the takeover of its store, however many tabs ask at once. Never throws. */
function before(partition, set, from = null) {
  if (!/^persist:/.test(partition)) return Promise.resolve(null);
  if (!running.has(partition)) {
    running.set(partition, Promise.resolve().then(() => {
      const { app } = require('./index');
      return take(partition, set, from || { dir: app.getPath('userData'), who: require('./misc').whoSeals(), cookies: require(path.join(process.env.AKRON_APP_ROOT, 'electron', 'native', 'takeover.js')).cookies });
    }).catch((e) => { console.warn(`[tauri-bridge] sign-ins: ${e.message}`); return null; }));
  }
  return running.get(partition);
}

module.exports = { before, take, DONE };
