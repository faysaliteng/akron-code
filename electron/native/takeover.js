'use strict';
// What the Electron version left in Chromium's own files (src-tauri/native/src/areas/takeover.rs).
const path = require('path');

/** The page's localStorage as [[key, value], …], small ones first; null where the library cannot read it. */
function localStorage(userData, origin = 'file://') {
  const a = require('./index').area('takeover');
  return a ? a.callSync('localStorage', { dir: path.join(userData, 'Local Storage', 'leveldb'), origin }).items : null;
}

module.exports = { localStorage };
