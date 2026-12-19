'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The end-to-end robot moves the real mouse and keyboard. It must never start
// from the unit-test suite, and must refuse to start unless asked explicitly.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');

const RUN = path.join(__dirname, '..', 'e2e', 'robot', 'run.mjs');

test('robot refuses to run under node --test (no screen takeover from unit tests)', () => {
  const r = spawnSync(process.execPath, [RUN, '--yes'], { encoding: 'utf8', env: { ...process.env, AKRON_E2E: '1' } });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /never runs under node --test/);
});

test('robot refuses to start without an explicit opt-in', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.AKRON_E2E;
  const r = spawnSync(process.execPath, [RUN], { encoding: 'utf8', env });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /takes over the mouse and keyboard/);
});

test('robot lists its scenarios without touching the screen', () => {
  const r = spawnSync(process.execPath, [RUN, '--list'], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } });
  assert.strictEqual(r.status, 0, r.stderr);
  for (const name of ['launch', 'settings-panels', 'computer-use', 'git-clone']) assert.match(r.stdout, new RegExp(name));
});
