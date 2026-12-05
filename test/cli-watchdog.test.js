'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The CLI watchdog's silence clock per CLI (electron/cli-watchdog.js).
const test = require('node:test');
const assert = require('node:assert');


test('Antigravity gets 10 minutes of silence before it counts as stuck; others keep 4 (2 Dec 2026)', () => {
  const wd = require('../electron/cli-watchdog');
  assert.strictEqual(wd.limitsFor(0, {}, { kind: 'antigravity' }).idleMs, 600000);
  assert.strictEqual(wd.limitsFor(0, {}, { kind: 'claude' }).idleMs, 240000);
  assert.strictEqual(wd.limitsFor(0, {}).idleMs, 240000);
  assert.strictEqual(wd.limitsFor(0, { AKRON_CLI_IDLE_MS: '90000' }, { kind: 'antigravity' }).idleMs, 90000, 'the setting still wins');
  assert.strictEqual(wd.limitsFor(120000, {}, { kind: 'antigravity' }).idleMs, 120000, 'a caller cap still wins');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  // The kind reaches the limits (3 Dec: the Browser Bot bridge can also shorten them).
  assert.match(src, /const wdLimits = cliWatchdog\.limitsFor\(timeoutMs, process\.env, \{ kind: resolved\.kind \}\);/);
  assert.match(src, /createCliWatchdog\(\{\n      absoluteMs: timeoutMs,\n      limits: wdLimits,\n      kind: resolved\.kind,/);
});
