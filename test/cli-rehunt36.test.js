'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const cli = require('../electron/cli/index.js');

test('remote start blocks until shutdown, then stops the server and returns 0', async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const inst = { start: async () => { calls.push('start'); return { ok: true, port: 1 }; }, stop: async () => { calls.push('stop'); return { ok: true }; } };
  let done = false;
  const p = cli.main(['remote', 'start'], { createRemoteServer: () => inst, waitForShutdown: () => { calls.push('wait'); return gate; } }).then((c) => { done = true; return c; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(done, false);
  assert.deepEqual(calls, ['start', 'wait']);
  release();
  assert.equal(await p, 0);
  assert.deepEqual(calls, ['start', 'wait', 'stop']);
});

test('remote start returns 1 without waiting when start fails', async () => {
  const code = await cli.main(['remote', 'start'], { createRemoteServer: () => ({ start: async () => ({ ok: false }), stop: async () => ({}) }), waitForShutdown: () => { throw new Error('should not wait'); } });
  assert.equal(code, 1);
});
