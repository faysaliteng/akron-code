'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MCPClient } = require('../electron/mcp');
const oauth = require('../electron/mcpoauth');

function jres(status, body, headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => (h.has(String(k).toLowerCase()) ? h.get(String(k).toLowerCase()) : null) },
    text: async () => text, json: async () => JSON.parse(text),
  };
}
const rpc = (id, result) => ({ jsonrpc: '2.0', id, result });

function installFetch(handler) {
  const real = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    const call = { url, headers: { ...(init && init.headers) }, body };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { calls, restore: () => { global.fetch = real; } };
}

function mcpHandler(extra) {
  return (call, n) => {
    const b = call.body || {};
    if (extra) { const r = extra(call, n); if (r) return r; }
    if (b.method === 'initialize') return jres(200, rpc(b.id, { protocolVersion: '2025-03-26' }), { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
    if (b.method === 'tools/list') return jres(200, rpc(b.id, { tools: [{ name: 't1' }] }), { 'content-type': 'application/json' });
    if (b.method === 'tools/call') return jres(200, rpc(b.id, { content: [{ type: 'text', text: 'ok' }] }), { 'content-type': 'application/json' });
    return jres(200, rpc(b.id, {}), { 'content-type': 'application/json' });
  };
}

test('oauth bearer and session id never reach rawConfig / healthy servers map', async () => {
  const f = installFetch(mcpHandler());
  try {
    const c = new MCPClient({ authProvider: async () => 'live-secret-token' });
    await c.connect({ name: 'srv', url: 'https://mcp.example.test/mcp', transport: 'http', headers: { 'x-team': 'a' } });
    const map = c.getHealthyMcpServersMap();
    const json = JSON.stringify(map);
    assert.ok(!json.includes('live-secret-token'));
    assert.ok(!/authorization/i.test(json));
    assert.ok(!/mcp-session-id/i.test(json));
    assert.equal(map.srv.headers['x-team'], 'a');
    // the live requests still carried the bearer
    assert.ok(f.calls.some((x) => x.headers.authorization === 'Bearer live-secret-token'));
    c.disconnectAll();
  } finally { f.restore(); }
});

test('user-configured authorization header is kept in rawConfig', async () => {
  const f = installFetch(mcpHandler());
  try {
    const c = new MCPClient({ authProvider: async () => 'provider-token' });
    await c.connect({ name: 'mine', url: 'https://mcp.example.test/mcp', transport: 'http', headers: { authorization: 'Bearer user-own' } });
    const map = c.getHealthyMcpServersMap();
    assert.equal(map.mine.headers.authorization, 'Bearer user-own');
    assert.ok(f.calls.every((x) => x.headers.authorization === 'Bearer user-own'));
    c.disconnectAll();
  } finally { f.restore(); }
});

test('authProvider is consulted on every request, so a refreshed token is used', async () => {
  const f = installFetch(mcpHandler());
  try {
    let n = 0;
    const c = new MCPClient({ authProvider: async () => 'tok-' + (++n) });
    const { serverId } = await c.connect({ name: 'r', url: 'https://mcp.example.test/mcp', transport: 'http' });
    await c.callTool(serverId, 't1', {});
    const used = f.calls.map((x) => x.headers.authorization);
    assert.equal(new Set(used).size, used.length, 'a fresh token per request');
    assert.equal(used[used.length - 1], 'Bearer tok-' + n);
    c.disconnectAll();
  } finally { f.restore(); }
});

test('a 401 refreshes once and retries once', async () => {
  let rejected = false;
  const f = installFetch(mcpHandler((call) => {
    if (call.body.method === 'tools/call' && call.headers.authorization === 'Bearer old' && !rejected) {
      rejected = true; return jres(401, 'expired');
    }
    return null;
  }));
  try {
    let forced = 0;
    const c = new MCPClient({ authProvider: async (_u, o) => { if (o && o.forceRefresh) { forced++; return 'new'; } return 'old'; } });
    const { serverId } = await c.connect({ name: 'x', url: 'https://mcp.example.test/mcp', transport: 'http' });
    const out = await c.callTool(serverId, 't1', {});
    assert.equal(out, 'ok');
    assert.equal(forced, 1);
    const callReqs = f.calls.filter((x) => x.body.method === 'tools/call');
    assert.equal(callReqs.length, 2);
    assert.equal(callReqs[1].headers.authorization, 'Bearer new');
    c.disconnectAll();
  } finally { f.restore(); }
});

test('a persistent 401 retries only once then fails', async () => {
  const f = installFetch(mcpHandler((call) => (call.body.method === 'tools/call' ? jres(401, 'no') : null)));
  try {
    const c = new MCPClient({ authProvider: async () => 'tok' });
    const { serverId } = await c.connect({ name: 'y', url: 'https://mcp.example.test/mcp', transport: 'http' });
    await assert.rejects(() => c.callTool(serverId, 't1', {}), /401/);
    assert.equal(f.calls.filter((x) => x.body.method === 'tools/call').length, 2);
    c.disconnectAll();
  } finally { f.restore(); }
});

test('stdio: a server-sent ping with the same id is not taken as the reply', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-hunt-'));
  const script = path.join(dir, 'server.js');
  fs.writeFileSync(script, `
const rl = require('readline').createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26' } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo' }] } });
  if (m.method === 'prompts/list') return send({ jsonrpc: '2.0', id: m.id, result: { prompts: [] } });
  if (m.method === 'tools/call') {
    // server-initiated requests reusing the client's id, before the real reply
    send({ jsonrpc: '2.0', id: m.id, method: 'ping' });
    send({ jsonrpc: '2.0', id: 99, method: 'roots/list' });
    return setTimeout(() => send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'real' }] } }), 150);
  }
  if (m.id === undefined) return;
  if (m.result !== undefined || m.error) { process.stderr.write('REPLY ' + line + '\\n'); }
});
`);
  const c = new MCPClient();
  try {
    const { serverId } = await c.connect({ name: 'stdio-hunt', command: process.execPath, args: [script] });
    const entry = c.servers.get(serverId);
    const replies = [];
    const origWrite = entry.proc.stdin.write.bind(entry.proc.stdin);
    entry.proc.stdin.write = (d, ...r) => { replies.push(String(d)); return origWrite(d, ...r); };
    const out = await c.callTool(serverId, 'echo', {});
    assert.equal(out, 'real');
    const parsed = replies.map((l) => JSON.parse(l));
    const pong = parsed.find((m) => m.result && m.id !== undefined && !m.method && Object.keys(m.result).length === 0);
    assert.ok(pong, 'ping answered with an empty result');
    const nf = parsed.find((m) => m.id === 99);
    assert.ok(nf && nf.error && nf.error.code === -32601, 'unknown server request gets method-not-found');
  } finally {
    c.disconnectAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- oauth ----
function memStore(rec) {
  const m = new Map();
  if (rec) m.set(oauth.storeKey('https://mcp.example.test/mcp'), JSON.stringify(rec));
  return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), m };
}
const baseRec = (extra) => ({
  access_token: 'old-at', refresh_token: 'rt-1', token_endpoint: 'https://auth.example.test/token',
  client_id: 'cid', expires_at: Date.now() - 1000, ...extra,
});

test('concurrent ensureAccessToken calls share one refresh request', async () => {
  const store = memStore(baseRec());
  let posts = 0;
  const fetchImpl = async (url, init) => {
    posts++;
    await new Promise((r) => setTimeout(r, 30));
    return jres(200, { access_token: 'new-at', refresh_token: 'rt-2', expires_in: 3600 });
  };
  const strat = { endpointUrl: 'https://mcp.example.test/mcp', store, fetchImpl };
  const out = await Promise.all([1, 2, 3, 4].map(() => oauth.ensureAccessToken(strat)));
  assert.deepEqual(out, ['new-at', 'new-at', 'new-at', 'new-at']);
  assert.equal(posts, 1);
});

test('a failed refresh falls back to a record another caller saved', async () => {
  const key = oauth.storeKey('https://mcp.example.test/mcp');
  const store = memStore(baseRec());
  const fetchImpl = async () => {
    store.set(key, JSON.stringify(baseRec({ access_token: 'rotated-at', refresh_token: 'rt-9', expires_at: Date.now() + 3600000 })));
    return jres(400, { error: 'invalid_grant' });
  };
  const got = await oauth.ensureAccessToken({ endpointUrl: 'https://mcp.example.test/mcp', store, fetchImpl });
  assert.equal(got, 'rotated-at');
});

test('a failed refresh with nothing new stored returns null and clears the in-flight entry', async () => {
  const store = memStore(baseRec());
  let posts = 0;
  const fetchImpl = async () => { posts++; return jres(400, { error: 'invalid_grant' }); };
  const strat = { endpointUrl: 'https://mcp.example.test/mcp', store, fetchImpl };
  assert.equal(await oauth.ensureAccessToken(strat), null);
  assert.equal(await oauth.ensureAccessToken(strat), null);
  assert.equal(posts, 2);
});

test('refresh response without expires_in drops the stale expires_at', async () => {
  const store = memStore(baseRec());
  const fetchImpl = async () => jres(200, { access_token: 'at-2' });
  const strat = { endpointUrl: 'https://mcp.example.test/mcp', store, fetchImpl };
  assert.equal(await oauth.ensureAccessToken(strat), 'at-2');
  const saved = oauth.readRecord(strat.endpointUrl, store);
  assert.equal(saved.expires_at, undefined);
  assert.equal(saved.refresh_token, 'rt-1');
  let posts = 0;
  strat.fetchImpl = async () => { posts++; return jres(500, {}); };
  assert.equal(await oauth.ensureAccessToken(strat), 'at-2');
  assert.equal(posts, 0, 'no refresh on the next call');
});

test('force refreshes a token that still looks fresh (the server said 401)', async () => {
  const store = memStore(baseRec({ expires_at: Date.now() + 3600e3 }));
  let posts = 0;
  const fetchImpl = async () => { posts++; return jres(200, { access_token: 'forced-at', expires_in: 3600 }); };
  const strat = { endpointUrl: 'https://mcp.example.test/mcp', store, fetchImpl };
  assert.equal(await oauth.ensureAccessToken(strat), 'old-at');
  assert.equal(await oauth.ensureAccessToken({ ...strat, force: true }), 'forced-at');
  assert.equal(posts, 1);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /force: !!\(o && o\.forceRefresh\)/);
});
