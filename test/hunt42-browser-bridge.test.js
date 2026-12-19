'use strict';
require('./helpers/seal-home');
// Hunt 42, bugs 2-4 (electron/extbridge.js):
//  2. a WebSocket peer with no Origin and no token became the active Browser Bot (it got the agent's tool calls and
//     could answer them with forged page text). Now a per-install secret (0600 file) is required; the only other way
//     in is the pinned chrome-extension origin (compatibility for the shipped extension).
//  3. /v1/ext/tool and /v1/vault/autofill took ANY chrome-extension:// (and autofill any extension) Origin, and the
//     CORS echo answered every extension. Now only the pinned Browser Bot.
//  4. extensionOriginAllowed failed OPEN when the pinned id could not be computed. Now it fails closed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const bridge = require('../electron/extbridge');

const { state, attachSocket, extensionOriginAllowed, pinnedChromeExtensionOrigin, corsOriginFor, bridgeSecretMatches } = bridge._internal;
const idA = 'a'.repeat(32), idB = 'b'.repeat(32);
const realId = () => [...bridge._internal.shippedExtensionIds()][0];
const otherId = () => { const r = realId(); return (r[0] === 'a' ? 'b' : 'a') + r.slice(1); };

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1; ws.sent = []; ws.closedWith = null;
  ws.send = (m) => { ws.sent.push(JSON.parse(m)); };
  ws.close = (code) => { ws.closedWith = code; ws.readyState = 3; ws.emit('close'); };
  return ws;
}
const reset = () => { state.clients.clear(); state.activeSocket = null; state.pending.clear(); };
const msg = (ws, o) => ws.emit('message', JSON.stringify(o));

test('bug 4: the chrome-extension pin fails closed when no id can be computed', () => {
  assert.equal(extensionOriginAllowed('chrome-extension://' + idA, new Set()), false);
  assert.equal(extensionOriginAllowed('chrome-extension://' + idA, new Set([idA])), true);
  assert.equal(extensionOriginAllowed('chrome-extension://' + idB, new Set([idA])), false);
  assert.equal(pinnedChromeExtensionOrigin('chrome-extension://' + idA, new Set()), false);
  assert.equal(pinnedChromeExtensionOrigin('moz-extension://x', new Set([idA])), false);
  assert.equal(corsOriginFor('chrome-extension://' + idB, new Set([idA])), '');
  assert.equal(corsOriginFor('chrome-extension://' + idA, new Set([idA])), 'chrome-extension://' + idA);
});

test('bug 2: the bridge secret is a 0600 per-install file, stable across calls', () => {
  const s = bridge.bridgeSecret();
  assert.match(s, /^[a-f0-9]{64}$/);
  assert.equal(bridge.bridgeSecret(), s);
  const f = bridge.bridgeSecretFile();
  assert.equal(fs.readFileSync(f, 'utf8').trim(), s);
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(bridgeSecretMatches(s), true);
  assert.equal(bridgeSecretMatches(s.slice(0, 63) + (s[63] === '0' ? '1' : '0')), false);
  assert.equal(bridgeSecretMatches(''), false);
});

test('bug 2: a peer with no Origin and no secret is never made active, and is closed on hello', () => {
  reset();
  const evil = fakeSocket();
  attachSocket(evil, { headers: {}, url: '/' });
  assert.equal(state.activeSocket, null, 'not active on connect');
  msg(evil, { type: 'ext_hello', version: '9.9.9' });
  assert.equal(state.activeSocket, null, 'not active after hello');
  assert.equal(evil.closedWith, 1008);
  // A forged secret does not help either.
  const evil2 = fakeSocket();
  attachSocket(evil2, { headers: {}, url: '/?token=' + 'f'.repeat(64) });
  msg(evil2, { type: 'ext_hello', token: 'f'.repeat(64) });
  assert.equal(state.activeSocket, null);
});

test('bug 2: the secret in ext_hello, the URL or a header makes a peer active', () => {
  const s = bridge.bridgeSecret();
  reset();
  const a = fakeSocket();
  attachSocket(a, { headers: {}, url: '/' });
  msg(a, { type: 'ext_hello', version: '1.0.0', token: s });
  assert.equal(state.activeSocket, a);
  reset();
  const b = fakeSocket();
  attachSocket(b, { headers: {}, url: '/?token=' + s });
  assert.equal(state.activeSocket, b);
  reset();
  const c = fakeSocket();
  attachSocket(c, { headers: { 'x-akron-bridge-token': s }, url: '/' });
  assert.equal(state.activeSocket, c);
});

test('bug 2 (changed by hunt 53): the pinned chrome-extension origin alone is NOT trusted any more; it must authenticate', () => {
  reset();
  // A local process can forge the Origin header, so the pinned origin only decides who may connect; trust comes
  // from the secret (token) or the ext_hello / ext_hello_challenge / ext_auth handshake (test/hunt53-extbridge.test.js).
  const good = fakeSocket();
  attachSocket(good, { headers: { origin: 'chrome-extension://' + realId() }, url: '/' });
  assert.equal(state.activeSocket, null, 'connected but not active until it proves the secret');
  assert.ok(state.clients.has(good));
  msg(good, { type: 'ext_hello', version: '9.9.9', token: bridge.bridgeSecret() });
  assert.equal(state.activeSocket, good, 'the secret makes it active');
  reset();
  const moz = fakeSocket();
  attachSocket(moz, { headers: { origin: 'moz-extension://anything' }, url: '/' });
  assert.equal(state.activeSocket, null, 'moz/safari ids cannot be pinned: they need the secret');
});

test('bug 2: when the active socket closes, an untrusted peer is not promoted', () => {
  reset();
  const good = fakeSocket();
  attachSocket(good, { headers: {}, url: '/?token=' + bridge.bridgeSecret() });
  const evil = fakeSocket();
  attachSocket(evil, { headers: {}, url: '/' });
  assert.equal(state.activeSocket, good);
  good.close();
  assert.equal(state.activeSocket, null);
  assert.ok(state.clients.has(evil));
});

function request(port, { method = 'GET', path = '/', origin, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (origin) headers.Origin = origin;
    if (body) headers['Content-Type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('bugs 2+3 over the real listener: HTTP routes pin the extension id; a socket without the secret gets no tool calls', async () => {
  reset();
  const started = await bridge.start({ port: 0 });
  assert.ok(started && started.ok, JSON.stringify(started));
  const port = started.port;
  try {
    const other = 'chrome-extension://' + otherId();
    const pinned = 'chrome-extension://' + realId();
    const tool = { method: 'POST', path: '/v1/ext/tool', body: { action: 'get_page_text' } };
    const r1 = await request(port, { ...tool, origin: other });
    assert.equal(r1.status, 403, 'another extension cannot drive the Browser Bot');
    assert.equal(r1.headers['access-control-allow-origin'], undefined);
    const r2 = await request(port, { method: 'POST', path: '/v1/vault/autofill', origin: other, body: {} });
    assert.equal(r2.status, 403, 'another extension cannot trigger autofill');
    const r3 = await request(port, { method: 'POST', path: '/v1/vault/autofill', origin: 'moz-extension://x', body: {} });
    assert.equal(r3.status, 403, 'an unpinnable extension origin cannot trigger autofill');
    const r4 = await request(port, { method: 'OPTIONS', path: '/v1/models', origin: other });
    assert.equal(r4.headers['access-control-allow-origin'], undefined, 'no CORS echo for another extension');
    const r5 = await request(port, { path: '/v1/health', origin: pinned });
    assert.equal(r5.status, 200);
    assert.equal(r5.headers['access-control-allow-origin'], pinned, 'the pinned Browser Bot keeps CORS');

    // A local process with no Origin and no secret connects, says hello, and is shut out.
    const evil = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((r, j) => { evil.once('open', r); evil.once('error', j); });
    const closed = new Promise((r) => evil.once('close', (code) => r(code)));
    evil.send(JSON.stringify({ type: 'ext_hello', version: '9.9.9' }));
    assert.equal(await closed, 1008);
    assert.equal(state.activeSocket, null);
    const h = JSON.parse((await request(port, { path: '/v1/health' })).body);
    assert.equal(h.extensionConnected, false);

    // With the secret the same kind of client is the Browser Bot.
    const good = new WebSocket(`ws://127.0.0.1:${port}/?token=${bridge.bridgeSecret()}`);
    await new Promise((r, j) => { good.once('open', r); good.once('error', j); });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(JSON.parse((await request(port, { path: '/v1/health' })).body).extensionConnected, true);
    good.close();
  } finally {
    await bridge.stop();
  }
});
