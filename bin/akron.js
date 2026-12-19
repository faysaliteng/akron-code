#!/usr/bin/env node
'use strict';

// Under plain Node, require('electron') is the npm package: it returns a path string, and when
// its binary is missing it downloads one and prints "Downloading Electron binary..." on stdout,
// which breaks `akron -p --json`. The CLI has no Electron API, so give the shared modules that
// try it an empty object instead (they already fall back when electron.app is missing).
if (!(process.versions && process.versions.electron)) {
  try {
    const Module = require('node:module');
    const file = require.resolve('electron');
    const stub = new Module(file, module);
    stub.filename = file;
    stub.loaded = true;
    stub.exports = {};
    require.cache[file] = stub;
  } catch (_) { /* electron not installed: nothing to stand in for */ }
}

// The CLI never writes the app's chat database: it saves chats to an inbox the app imports.
try { require('../electron/session-db').setReadOnlyProcess(true); } catch (_) {}

require('../electron/cli/index.js')
  .main(process.argv.slice(2))
  .then((code) => process.exit(Number(code) || 0))
  .catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
