'use strict';
// Before the back end opens any data: is another Akron Code, an Electron version, at work in the same folders? Those know
// nothing of this version and write their copy of the chats over ours. It is never ended; the person closes it.
const path = require('path');

/** True when this copy may go on. `ask` and `instance` are given by the tests. */
async function alone(electron, appRoot, { instance = require(path.join(appRoot, 'electron', 'native', 'instance.js')), ask = (o) => electron.dialog.showMessageBox(o) } = {}) {
  if (process.env.AKRON_COLD_BOOT_CHECK === '1') return true; // a start for a test: its data folder is a new one (electron/main.js)
  const { app } = electron;
  const dir = app.getPath('userData');
  // The names of the app before "Akron Code"; the chats were in the same place then (electron/startup-guard.js).
  const others = ['Akron Bot', 'Helio Bot'].map((n) => path.join(app.getPath('appData'), n)).filter((d) => d !== dir);
  const onSecond = (m) => app.emit('second-instance', { preventDefault() {} }, (m && m.argv) || [], String((m && m.cwd) || ''), {});
  for (;;) {
    let r;
    try { r = instance.take(dir, { others, onSecond }); } catch (e) { console.warn(`[tauri-bridge] whether another Akron Code is open could not be found out: ${e.message}`); return true; }
    if (!r || r.held) { if (r) process.once('exit', () => instance.release()); return true; }
    console.warn(`[tauri-bridge] another Akron Code is open on the same data: process ${r.pid}`);
    const a = await ask({
      type: 'warning', title: 'Akron Code', buttons: ['Try again', 'Quit'], defaultId: 0, cancelId: 1,
      message: 'Another version of Akron Code is open',
      detail: 'Quit it, then click Try again: both would write to the same chats and settings.',
    });
    if (!a || a.response !== 0) return false;
    await new Promise((ok) => setTimeout(ok, 300)); // it may just be closing
  }
}

module.exports = { alone };
