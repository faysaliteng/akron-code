require('./helpers/seal-home');
// 1.8.0 test round (docs/test-rounds/privacy-org-1.8.0.md), real MCPClient against slow HTTP MCP servers: a
// project server that took longer than MCPClient's 1.5 s default to answer `initialize` failed, was marked
// tried, and never joined a later turn, although the turn only waits its budget and "a slow server keeps
// starting". Project servers now get a real start-up time (30 s HTTP, 2 min stdio).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { MCPClient } = require('../electron/mcp');
const ac = require('../electron/mcp-autoconnect');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slowMcpServer(initMs) {
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', async () => {
      let msg = {}; try { msg = JSON.parse(b); } catch (_) {}
      if (msg.method === 'initialize') await sleep(initMs);
      if (msg.id == null) { res.writeHead(202); return res.end(); }
      const result = msg.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'slow', version: '1' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'ping', description: 'p', inputSchema: { type: 'object' } }] } : { prompts: [] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${srv.address().port}/mcp` })));
}

test('a project server slower than 1.5 s still comes up after the turn moved on', async () => {
  const { srv, url } = await slowMcpServer(2500);
  const mcp = new MCPClient();
  const a = ac.createAutoConnect({
    mcp, rea: null, store: { getFeatures: () => ({}) }, netPolicy: { allowed: () => true },
    claudeconfig: { loadMcpServers: () => ({ servers: { slow: { type: 'http', url } } }) },
    paradevClient: {}, connectorRuntime: {},
  });
  try {
    const t0 = Date.now();
    await a.autoConnectMcp('/p', { wantRea: false, budgetMs: 500 });
    assert.ok(Date.now() - t0 < 1200, 'the turn waited only its budget');
    await sleep(3000);
    const up = [...mcp.servers.values()].find((e) => e.name === 'slow');
    assert.ok(up && up.fullTools && up.fullTools.length === 1, 'tools ready for the next turn');
    assert.strictEqual(a._state.autoMcpTried.size, 0, 'not marked as failed');
  } finally { srv.close(); for (const id of [...mcp.servers.keys()]) mcp.disconnect(id); }
});

test('project servers get a real start-up time; other callers have a budget', () => {
  assert.ok(ac.PROJECT_HTTP_INIT_MS >= 30000 && ac.PROJECT_STDIO_INIT_MS >= 120000);
  const fs = require('fs'); const path = require('path');
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8');
  assert.match(src('mcp-autoconnect.js'), /initTimeoutMs: useUrl \? PROJECT_HTTP_INIT_MS : PROJECT_STDIO_INIT_MS/);
  assert.match(src('ipc/ipc-features-2.js'), /autoConnectMcp\(dir, \{ budgetMs: 8000, wantRea: false \}\)/);
  assert.match(src('ipc/ipc-runtimes.js'), /autoConnectMcp\(taskCwd, \{ budgetMs: 30000 \}\)/);
});
