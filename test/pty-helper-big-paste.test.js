'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: a big paste froze a macOS/Linux terminal for good (blocking write to the pty
// while nobody read the program's output). The helper now queues input and writes it as the pty takes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');

let py = null;
try { execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }); py = 'python3'; } catch (_) {}

test('a 300 KB paste into cat comes back through the pty helper', { skip: process.platform === 'win32' || !py, timeout: 30000 }, async () => {
  const { PY_PTY_HELPER } = require('../electron/ide/pty-python-helper');
  const child = spawn(py, ['-u', '-c', PY_PTY_HELPER, '/bin/cat', '100', '30', '-u'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  const done = new Promise((resolve, reject) => {
    child.stdout.on('data', (b) => { out += b.toString('latin1'); if (out.includes('END-OF-PASTE-MARK')) resolve(); if (out.length > 4e6) out = out.slice(-1e5); });
    child.on('exit', () => reject(new Error('helper exited')));
    setTimeout(() => reject(new Error('no output after 20 s: the terminal froze')), 20000);
  });
  const line = 'x'.repeat(99) + '\n';
  child.stdin.write(line.repeat(3000) + 'END-OF-PASTE-MARK\n');
  try { await done; } finally { child.kill('SIGKILL'); }
  assert.ok(out.includes('END-OF-PASTE-MARK'));
});
