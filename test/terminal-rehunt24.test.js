'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { ShellManager } = require('../electron/shell');

test('a shell marked exited is respawned on the next run', async () => {
  const m = new ShellManager();
  const { id, cwd } = m.start({ cwd: __dirname });
  try {
    m.shells.get(id).exited = true;
    const out = await m.run(id, 'echo alive', { timeoutMs: 15000 });
    assert.match(out, /\[shell restarted\]/);
    assert.match(out, /alive/);
    assert.equal(m.shells.get(id).cwd, cwd);
    assert.equal(m.shells.get(id).exited, false);
    const again = await m.run(id, 'echo second', { timeoutMs: 15000 });
    assert.doesNotMatch(again, /restarted/);
    assert.match(again, /second/);
  } finally { m.killAll(); }
});

test('write and startCommand on a dead shell restart it; unknown id still throws', () => {
  const m = new ShellManager();
  const { id } = m.start({ cwd: __dirname });
  try {
    m.shells.get(id).exited = true;
    assert.equal(m.write(id, 'echo hi\n'), true);
    assert.equal(m.shells.get(id).exited, false);
    m.shells.get(id).exited = true;
    assert.equal(m.startCommand(id, 'echo hi'), true);
    assert.throws(() => m.write('nope', 'x'), /shell not running/);
  } finally { m.killAll(); }
});

test('shellWrite IPC handler returns an error object instead of throwing', () => {
  const src = fs.readFileSync(require.resolve('../electron/ipc/ipc-features-2.js'), 'utf8');
  const m = /ipcMain\.handle\('autobot:shellWrite'[\s\S]*?\n\}\);/.exec(src)[0];
  assert.match(m, /try \{/);
  assert.match(m, /ok: false/);
});

test('leftover output of a timed-out run is not in the next run', { skip: process.platform === 'win32' }, async () => {
  const m = new ShellManager();
  const { id } = m.start({ cwd: __dirname });
  try {
    const first = await m.run(id, 'echo before; sleep 30; echo LEFTOVER_AFTER', { timeoutMs: 1200 });
    assert.match(first, /timed out/);
    const out = await m.run(id, 'sleep 1; echo next-output', { timeoutMs: 15000 });
    assert.match(out, /next-output/);
    assert.doesNotMatch(out, /AUTOBOT_DONE|LEFTOVER|before/);
  } finally { m.killAll(); }
});
