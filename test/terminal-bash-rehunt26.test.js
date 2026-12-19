'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ShellManager } = require('../electron/shell');

const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => fs.existsSync(p));

test('bash shell: a command returns its real output, not the echoed command line (Linux default shell)', { skip: process.platform === 'win32' || !BASH }, async () => {
  const mgr = new ShellManager();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bash26-'));
  const { id } = mgr.start({ cwd, shell: BASH });
  const entry = mgr.shells.get(id);
  try {
    const out = await mgr.run(id, 'sleep 0.3; echo RESULT_$((40+2))', { timeoutMs: 10000 });
    assert.match(out, /RESULT_42/, out);
    assert.doesNotMatch(out, /echo RESULT_/, 'the typed command is not echoed back');
    const t = await mgr.run(id, 'sleep 20', { timeoutMs: 300 });
    assert.match(t, /timed out/, t);
    await new Promise((r) => setTimeout(r, 400));
    const next = await mgr.run(id, 'echo still-ok', { timeoutMs: 5000 });
    assert.match(next, /still-ok/);
  } finally {
    try { process.kill(-entry.proc.pid, 'SIGKILL'); } catch (_) { try { entry.proc.kill('SIGKILL'); } catch (__) {} }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
