'use strict';
require('./helpers/seal-home');
// Re-hunt 19: unattended MCP output is wrapped as untrusted, transport aliases go to HTTP, list calls follow nextCursor.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { MCPClient, wrapMcpResult, normalizeMcpTransport } = require('../electron/mcp');

function stub(pages) {
  return new Promise((resolve) => {
    const calls = [];
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => {
        let m; try { m = JSON.parse(b); } catch (_) { m = {}; }
        const send = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); };
        if (m.id === undefined) { res.statusCode = 202; return res.end(); }
        calls.push([m.method, m.params]);
        if (m.method === 'initialize') return send({ protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 's', version: '1' } });
        if (m.method === 'tools/list') {
          const c = (m.params && m.params.cursor) || '';
          return send(pages[c] || { tools: [] });
        }
        if (m.method === 'prompts/list') return send({ prompts: [] });
        return send({});
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, calls, url: `http://127.0.0.1:${srv.address().port}/mcp` }));
  });
}
const T = (n) => ({ name: n, description: n, inputSchema: { type: 'object' } });

test('wrapMcpResult wraps third-party output but not rea', () => {
  const w = wrapMcpResult('foo', 'hello');
  assert.notEqual(w, 'hello');
  assert.ok(String(w).includes('hello'));
  assert.equal(wrapMcpResult('rea', 'hello'), 'hello');
  const o = wrapMcpResult('foo', { content: 'x', image: 1 });
  assert.notEqual(o.content, 'x');
  assert.equal(o.image, 1);
  assert.equal(wrapMcpResult('foo', '  '), '  ');
});

test('transport aliases normalise to http', () => {
  for (const a of ['streamable-http', 'streamable_http', 'streamableHttp', 'url', 'remote', 'http', 'HTTP']) assert.equal(normalizeMcpTransport(a, true), 'http');
  assert.equal(normalizeMcpTransport('sse', true), 'sse');
  assert.equal(normalizeMcpTransport('', true), 'http');
  assert.equal(normalizeMcpTransport('', false), 'stdio');
});

test('streamable-http / url-only config connects over HTTP, tools paginate and dedupe', async () => {
  const s = await stub({
    '': { tools: [T('a'), T('b')], nextCursor: 'c1' },
    c1: { tools: [T('b'), T('c')], nextCursor: 'c2' },
    c2: { tools: [T('d')] },
  });
  try {
    for (const cfg of [{ name: 'p1', transport: 'streamable-http', url: s.url }, { name: 'p2', url: s.url }, { name: 'p3', transport: 'remote', url: s.url }]) {
      const c = new MCPClient();
      const info = await c.connect(cfg);
      assert.deepEqual(info.tools.map((t) => t.name), ['a', 'b', 'c', 'd']);
      c.disconnect(info.serverId);
    }
  } finally { s.srv.close(); }
});

test('a server that loops the same cursor is capped', async () => {
  const s = await stub({ '': { tools: [T('a')], nextCursor: 'x' }, x: { tools: [T('b')], nextCursor: 'x' } });
  try {
    const c = new MCPClient();
    const info = await c.connect({ name: 'loop', url: s.url });
    assert.deepEqual(info.tools.map((t) => t.name), ['a', 'b']);
    c.disconnect(info.serverId);
  } finally { s.srv.close(); }
});
