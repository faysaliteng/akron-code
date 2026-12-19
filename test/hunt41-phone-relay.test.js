'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 41: the outbound relay never leaks an unhandled rejection when the socket closes mid-command, and the
// remote sign-in poller answers a request again after a quick off and on.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const rs = require('../electron/remote-server');
const { createRemoteSignin, newKey, commitOf } = require('../electron/remote-signin');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => new Promise((r) => setImmediate(r));

test('relay: a socket that closes while a command runs does not throw out of onMessage', async () => {
  const unhandled = [];
  const onUn = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUn);
  try {
    for (const failing of [false, true]) {
      const h = {}; const sent = [];
      const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (ws.readyState !== 1) throw new Error('WebSocket is not open'); sent.push(m); }, close() { ws.readyState = 3; } };
      const relay = rs.createOutboundRelay({ relayUrl: 'wss://x.invalid/relay', wsFactory: () => ws, dataDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'h41-')),
        onCommand: async () => { ws.readyState = 3; if (failing) throw new Error('nope'); return { ok: 1 }; } });
      relay.connect();
      h.open();
      await h.message(JSON.stringify({ id: 'a1', op: 'x' }));
      await wait(20);
      assert.equal(sent.filter((m) => m.includes('"a1"')).length, 0, 'nothing sent on a closed socket');
    }
    // and an open socket still gets its answer
    const h = {}; const sent = [];
    const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => sent.push(m), close() {} };
    const relay = rs.createOutboundRelay({ relayUrl: 'wss://x.invalid/relay', wsFactory: () => ws, dataDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'h41-')), onCommand: async () => ({ ok: 1 }) });
    relay.connect(); h.open();
    await h.message(JSON.stringify({ id: 'b2', op: 'x' }));
    assert.ok(sent.some((m) => m.includes('"b2"') && m.includes('"ok":true')));
    await wait(20);
    assert.deepEqual(unhandled, []);
  } finally { process.off('unhandledRejection', onUn); }
});

test('remote sign-in: a request of the earlier run is answered after a quick off and on', async () => {
  const id = crypto.randomBytes(16).toString('base64url');
  const web = newKey();
  const calls = [];
  const call = async (method, url) => {
    calls.push(`${method} ${url}`);
    if (method === 'GET') return { requests: [{ id, status: 'pending', commit: commitOf(web.pub), label: 'Chrome' }] };
    return { ok: true };
  };
  const q = [];
  const timers = { setTimeout: (fn) => { const t = { fn }; q.push(t); return t; }, clearTimeout: (t) => { const i = q.indexOf(t); if (i >= 0) q.splice(i, 1); } };
  const r = createRemoteSignin({ call, readPairing: () => null, ask: async () => false, timers, netAllowed: () => true });
  const keyCalls = () => calls.filter((c) => c.endsWith('/key')).length;
  r.start(); await settle(); await settle();
  assert.equal(keyCalls(), 1, 'first run answers the request with its key');
  r.stop(); await settle();
  r.start(); await settle(); await settle();
  assert.equal(keyCalls(), 2, 'after off and on the same request is taken up again');
  r.stop();
});
