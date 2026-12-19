'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: Cancel killed only the test command (cargo, or cmd.exe for npx); its child kept
// the pipes open, so the run never finished and the test program kept spinning.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

test('cancelling kills the whole tree, so the run closes even when a grandchild holds the pipes', { skip: process.platform === 'win32' }, async () => {
  const child = spawn('sh', ['-c', 'sleep 30 & sleep 30'], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  const closed = new Promise((r) => child.on('close', r));
  require('../electron/lifecycle').killTree(child, { graceMs: 500 });
  await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error('never closed')), 4000))]);
  assert.ok(Date.now() - t0 < 4000);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'ide', 'test-runner.js'), 'utf8');
  assert.match(src, /require\('\.\.\/lifecycle'\)\.killTree\(child, \{ graceMs: 1500 \}\)/);
  assert.match(src, /child\.on\('exit', \(code\) => \{/);
});
