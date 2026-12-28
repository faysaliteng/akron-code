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

test('"works" stands only where every proof was seen, and every proof belongs to a feature that is there', () => {
  const { judge, need, NEED } = require('../scripts/tauri/proofs');
  const { lines, ran, add } = require('../scripts/tauri/seen');
  const names = require('../src-tauri/sidecar/electron-shim/gaps').features.map((f) => f.name);
  for (const f of Object.keys(NEED)) assert.ok(names.includes(f), `no such feature: ${f}`);
  for (const f of names) assert.ok(need(f).length, `nothing has to be seen for: ${f}`);
  const got = lines('ok   Terminals: a shell starts (12 ms) note\nFAIL Terminals: it ends (3 ms) why\nok   Worktrees: one is made\n     a note\n2 of 3\n');
  assert.deepEqual(got, { 'Terminals: a shell starts': true, 'Terminals: it ends': false, 'Worktrees: one is made': true });
  assert.deepEqual(ran('channel a:b\nrefused a:c no key\napi App.quit\nevent App#ready\n'), { channels: ['a:b'], api: ['App.quit', 'App#ready'] });
  const all = add({}, { system: 'darwin', commit: 'x', proofs: [['tour', 'ok   Terminals: a shell starts (12 ms)\nok   Worktrees: one is made (1 ms)\n']] });
  assert.equal(judge('Worktrees', 'darwin', all.darwin.lines).left.length, 0);
  assert.equal(judge('Terminals', 'darwin', all.darwin.lines).left.length, 1); // the one of smoke.js is not there yet
  assert.deepEqual(judge('Worktrees', 'win32', {}).seen, []);
  add(all, { system: 'darwin', commit: 'y', proofs: [['tour', 'FAIL Worktrees: one is made (1 ms)\n']] }); // run again, and now it fails
  assert.equal(judge('Worktrees', 'darwin', all.darwin.lines).left.length, 1);
  assert.deepEqual(all.darwin.runs.map((r) => r.commit), ['y']);
});
