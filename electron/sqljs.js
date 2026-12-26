'use strict';
// One SQLite for the whole main process, for the session database, the session index and the codebase index: the Rust
// library when this build has it (electron/native/db.js, with the calls of sql.js), otherwise sql.js (WASM).
const path = require('path');

let logged = false;
function note(engine) {
  if (logged) return;
  logged = true;
  try { require('./debug-logger').record('info', 'db', 'engine', { engine }); } catch (_) {}
}

let _sqlInitPromise = null;
async function getSqlJs() {
  const rust = require('./native/db').engine();
  if (rust) { note('rust'); return rust; }
  note('sql.js (the Rust library is not in this build, or switched off)');
  if (!_sqlInitPromise) {
    const initSqlJs = require('sql.js');
    const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm')).replace(/app\.asar([\\/])/g, 'app.asar.unpacked$1');
    _sqlInitPromise = initSqlJs({
      locateFile: (file) => path.join(wasmDir, file),
    });
  }
  return _sqlInitPromise;
}

module.exports = { getSqlJs };
