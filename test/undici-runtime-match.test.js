'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The keep-alive Agent from npm `undici` must only be handed to the built-in
// fetch when both share a major version; otherwise every provider call fails
// with "fetch failed" (invalid onError method) on newer Node / Electron.
const test = require('node:test');
const assert = require('node:assert');
const { undiciMatchesRuntime } = require('../electron/providertransport');

test('same major → use the keep-alive Agent', () => {
  assert.equal(undiciMatchesRuntime('6.21.1', '6.29.1'), true);
});
test('different major (Node 24+/26 bundles undici 7/8) → built-in pool only', () => {
  assert.equal(undiciMatchesRuntime('8.0.2', '6.29.1'), false);
  assert.equal(undiciMatchesRuntime('7.10.0', '6.29.1'), false);
});
test('unknown runtime version → built-in pool only', () => {
  assert.equal(undiciMatchesRuntime(null, '6.29.1'), false);
  assert.equal(undiciMatchesRuntime('', '6.29.1'), false);
});
test('a real request works on this runtime through the transport fetch path', async () => {
  const http = require('node:http');
  const srv = http.createServer((q, r) => r.end('ok')).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/`, undiciMatchesRuntime() ? { dispatcher: new (require('undici').Agent)() } : {});
    assert.equal(await res.text(), 'ok');
  } finally { srv.close(); }
});
