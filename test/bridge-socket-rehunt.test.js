'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const bridge = require('../electron/extbridge');
const freellm = require('../electron/freellm');
const { state, attachSocket, extensionOriginAllowed, sendExtensionRequest } = bridge._internal;

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1; ws.sent = [];
  ws.send = (m) => { ws.sent.push(JSON.parse(m)); };
  ws.close = () => { ws.readyState = 3; ws.emit('close'); };
  return ws;
}
const idA = 'a'.repeat(32), idB = 'b'.repeat(32);
const reset = () => { state.clients.clear(); state.activeSocket = null; state.pending.clear(); };
const msg = (ws, o) => ws.emit('message', JSON.stringify(o));

test('a reply from another socket does not resolve a pending request', async () => {
  reset();
  const a = fakeSocket(), b = fakeSocket();
  attachSocket(a, { headers: {} });
  attachSocket(b, { headers: {} });
  state.activeSocket = a;
  const p = sendExtensionRequest({ type: 'x' }, 2000);
  const id = a.sent[0].request_id;
  msg(b, { request_id: id, ok: true, forged: true });
  assert.ok(state.pending.has(id), 'forged reply ignored');
  msg(a, { request_id: id, ok: true, real: true });
  assert.equal((await p).real, true);
});

test('a second extension origin cannot steal the active socket', () => {
  reset();
  const ids = new Set([idA]);
  const a = fakeSocket(), b = fakeSocket();
  attachSocket(a, { headers: { origin: 'moz-extension://one' } });
  msg(a, { type: 'ext_hello', version: '1.0.0', token: bridge.bridgeSecret() });
  attachSocket(b, { headers: { origin: 'moz-extension://two' } });
  assert.equal(state.activeSocket, a);
  msg(b, { type: 'ext_hello', version: '1.0.0', token: bridge.bridgeSecret() });
  assert.equal(state.activeSocket, a, 'kept the healthy one');
  a.close();
  assert.equal(state.activeSocket, b, 'replaced once the old one is closed');
  assert.ok(ids.size);
});

test('same-origin reconnect takes over after hello', () => {
  reset();
  const a = fakeSocket(), b = fakeSocket();
  attachSocket(a, { headers: { origin: 'moz-extension://one' } });
  msg(a, { type: 'ext_hello', token: bridge.bridgeSecret() });
  attachSocket(b, { headers: { origin: 'moz-extension://one' } });
  assert.equal(state.activeSocket, a);
  msg(b, { type: 'ext_hello', token: bridge.bridgeSecret() });
  assert.equal(state.activeSocket, b);
});

test('chrome-extension ids are pinned to the shipped id', () => {
  const ids = new Set([idA]);
  assert.equal(extensionOriginAllowed('chrome-extension://' + idA, ids), true);
  assert.equal(extensionOriginAllowed('chrome-extension://' + idB, ids), false);
  assert.equal(extensionOriginAllowed('chrome-extension://short', ids), false);
  assert.equal(extensionOriginAllowed('moz-extension://anything', ids), true);
  assert.equal(extensionOriginAllowed('', ids), true);
  const shipped = bridge._internal.shippedExtensionIds();
  assert.ok(shipped.size === 1);
  const [real] = [...shipped];
  assert.equal(extensionOriginAllowed('chrome-extension://' + real), true);
  assert.equal(extensionOriginAllowed('chrome-extension://' + (real[0] === 'a' ? 'b' : 'a') + real.slice(1)), false);
});

test('an unknown chrome-extension id is closed and never attached', () => {
  reset();
  const real = [...bridge._internal.shippedExtensionIds()][0];
  const bad = fakeSocket();
  attachSocket(bad, { headers: { origin: 'chrome-extension://' + (real[0] === 'a' ? 'b' : 'a') + real.slice(1) } });
  assert.equal(state.clients.size, 0);
  assert.equal(bad.readyState, 3);
  const good = fakeSocket();
  attachSocket(good, { headers: { origin: 'chrome-extension://' + real } });
  // Hunt 53: the pinned origin may connect, but it is active only once it proves the bridge secret.
  assert.equal(state.activeSocket, null);
  msg(good, { type: 'ext_hello', version: '1.0.0', token: bridge.bridgeSecret() });
  assert.equal(state.activeSocket, good);
});

test('freellm refuses a non-loopback host without a token', async () => {
  await assert.rejects(() => freellm.start({ config: { port: 0, token: '' }, host: '0.0.0.0' }), /without a router token/);
  const h = await freellm.start({ config: { port: 0, token: '' }, host: '127.0.0.1' });
  await h.stop();
});
