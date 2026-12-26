'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A gap of the Rust version cannot hide: every placeholder among the stand-ins for Electron is named in gaps.js or by its
// area, and the table in docs/RUST-PARITY.md is the one the code gives (scripts/tauri/parity.js --check).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('no placeholder is unlisted', { timeout: 120000 }, () => {
  const r = spawnSync(process.execPath, [path.join('scripts', 'tauri', 'parity.js'), '--check'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.slice(-2000));
});
