'use strict';
require('./helpers/seal-home');
// Re-hunt 13: stable ids for built-in-named connectors, OAuth token key migration and fallback,
// same-origin 307/308 following, URL-safe base64 images.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const oauth = require('../electron/mcpoauth');
const { MCPClient, finalServerId } = require('../electron/mcp');
const cr = require('../electron/connector-runtime');

function listen(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}
function memStore(seed) {
  const m = new Map(Object.entries(seed || {}));
  return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, v); return true; }, del: (k) => m.delete(k), list: () => [...m.keys()].map((name) => ({ name })), raw: m };
}
const REC = JSON.stringify({ access_token: 'tok', token_endpoint: 'https://a.example.com/token' });

test('built-in-named connector ids are deterministic and agree with every lookup', () => {
  const c = new MCPClient();
  for (const id of ['memory', 'browser', 'computer', 'skills', 'terminal', 'workspace', 'chrome', 'secrets']) {
    assert.equal(finalServerId(id), `${id}_mcp`);
    assert.equal(c._customId({ serverId: id }), `${id}_mcp`);
    c.servers.set(`${id}_mcp`, {}); // an old server under the final id must not change the mapping
    assert.equal(c._customId({ serverId: id }), `${id}_mcp`);
    assert.equal(cr.serverIdFor(id), `${id}_mcp`);
    assert.equal(finalServerId(cr.serverIdFor(id)), cr.serverIdFor(id)); // idempotent
  }
  assert.equal(cr.serverIdFor('mcp:memory'), 'reg_memory');
  assert.equal(finalServerId('rea'), 'rea');
  assert.equal(finalServerId('gdrive'), 'gdrive');
  assert.equal(finalServerId('mine'), 'mine');
});

test('legacy host+path token record is migrated to the new key and deleted', async () => {
  const legacy = oauth.legacyStoreKey('https://a.example.com/mcp');
  assert.notEqual(legacy, oauth.storeKey('https://a.example.com/mcp'));
  const st = memStore({ [legacy]: REC });
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'https://a.example.com/mcp', store: st }), 'tok');
  assert.equal(st.raw.has(legacy), false);
  assert.equal(st.raw.has(oauth.storeKey('https://a.example.com/mcp')), true);
});

test('signOut deletes the new and the legacy record', () => {
  const st = memStore({ [oauth.legacyStoreKey('https://a.example.com/mcp')]: REC, [oauth.storeKey('https://a.example.com/mcp')]: REC });
  assert.equal(oauth.signOut('https://a.example.com/mcp', st), true);
  assert.equal(st.raw.size, 0);
});

test('round 14: a second connector on the same host never reads, overwrites or signs out the first one\'s token', async () => {
  const st = memStore({ [oauth.storeKey('https://a.example.com/a/mcp')]: REC });
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'https://a.example.com/b/mcp', store: st }), null);
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'https://a.example.com:8443/a/mcp', store: st }), null);
  oauth.signOut('https://a.example.com/b/mcp', st);
  assert.equal(st.raw.size, 1, 'A\'s record survives B signing out');
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'https://a.example.com/a/mcp', store: st }), 'tok');
});

test('same-origin 307/308 on the MCP POST is followed with method, body and headers', async () => {
  const seen = [];
  const a = await listen((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      seen.push({ url: req.url, method: req.method, body: b, h: req.headers['x-custom'] });
      if (req.url === '/mcp') { res.writeHead(307, { location: '/mcp/' }); return res.end(); }
      const msg = JSON.parse(b);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'tools/list' ? { tools: [] } : { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 's', version: '1' } } }));
    });
  });
  const c = new MCPClient();
  try {
    const info = await c.connect({ name: 'slash', transport: 'http', url: `http://127.0.0.1:${a.port}/mcp`, headers: { 'x-custom': 'v' }, initTimeoutMs: 4000 });
    assert.ok(info.serverId);
    const redirected = seen.find((x) => x.url === '/mcp/');
    assert.ok(redirected);
    assert.equal(redirected.method, 'POST');
    assert.equal(redirected.h, 'v');
    assert.match(redirected.body, /initialize/);
  } finally { for (const id of [...c.servers.keys()]) c.disconnect(id); a.srv.close(); }
});

test('cross-origin redirect is refused with a message naming the Location, and Authorization never follows', async () => {
  let hitB = 0;
  const b = await listen((req, res) => { hitB++; req.resume(); res.end('{}'); });
  const a = await listen((req, res) => { req.resume(); res.writeHead(308, { location: `http://127.0.0.1:${b.port}/x` }); res.end(); });
  try {
    const c = new MCPClient();
    await assert.rejects(
      c.connect({ name: 'xo', transport: 'http', url: `http://127.0.0.1:${a.port}/mcp`, headers: { authorization: 'Bearer s' }, initTimeoutMs: 3000 }),
      (e) => e.message.includes(`127.0.0.1:${b.port}/x`),
    );
    assert.equal(hitB, 0);
  } finally { a.srv.close(); b.srv.close(); }
});

test('fetchFollow stops after 3 same-origin hops; fetchJson-style (non-strict) returns cross-origin 3xx as is', async () => {
  let n = 0;
  const a = await listen((req, res) => { n++; req.resume(); res.writeHead(307, { location: '/loop' + n }); res.end(); });
  try {
    await assert.rejects(oauth.fetchFollow(fetch, `http://127.0.0.1:${a.port}/x`, { method: 'POST', body: '{}' }, { maxHops: 3, strict: true }), /more than 3/);
    assert.equal(n, 4);
    const r = await oauth.fetchFollow(fetch, `http://127.0.0.1:${a.port}/x`, {}, { maxHops: 3, strict: false });
    assert.equal(r.status, 307);
  } finally { a.srv.close(); }
});

test('callTool accepts URL-safe base64 (normalised) and refuses svg images as text', async () => {
  const c = new MCPClient();
  c.servers.set('s', {});
  let result;
  c._request = async () => result;
  result = { content: [{ type: 'image', mimeType: 'image/png', data: 'a-_b' }] };
  const r = await c.callTool('s', 't', {});
  assert.equal(r.imageDataUrl, 'data:image/png;base64,a+/b');
  result = { content: [{ type: 'image', mimeType: 'image/svg+xml', data: 'QUJD' }] };
  const r2 = await c.callTool('s', 't', {});
  assert.equal(typeof r2, 'string');
  assert.match(r2, /svg/);
});
