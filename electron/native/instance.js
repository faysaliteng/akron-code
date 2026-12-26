'use strict';
// One Akron Code at a time on one data folder, also beside the Electron versions (src-tauri/native/src/areas/instance.rs).
// null where the library has no such area (Windows so far): then nobody was asked.
const area = () => require('./index').area('instance');

module.exports = {
  /** { held: true } or { held: false, pid, dir }. `others`: folders of older versions; `onSecond({ cwd, argv })`: a copy started later. */
  take(dir, { others = [], onSecond } = {}) {
    const a = area();
    if (!a) return null;
    if (onSecond) { a.removeAllListeners('second'); a.on('second', onSecond); }
    return a.callSync('take', { dir, others });
  },
  release() { const a = area(); if (a) try { a.callSync('release'); } catch (_) { /* the next start replaces what is left */ } },
};
