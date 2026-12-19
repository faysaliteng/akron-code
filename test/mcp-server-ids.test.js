'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// electron/mcp.js: a server connected without an id gets one from its name. Hand round 46g (5 Dec,
// 1.7.53): "fs-demo" failed the id check and became "srv3", so its tools read mcp__srv3__… and
// find_mcp_tools {server:"fs-demo"} found nothing; the Usage page's By MCP server would say "srv3".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { MCPClient } = require('../electron/mcp');

test('the id comes from the name; taken or reserved ids get a suffix; no name falls back to srvN', () => {
  const c = new MCPClient();
  assert.equal(c._idFromName('fs-demo'), 'fs_demo');
  assert.equal(c._idFromName('My Notes (beta)'), 'My_Notes_beta');
  c.servers.set('fs_demo', {});
  assert.equal(c._idFromName('fs-demo'), 'fs_demo_2');
  assert.equal(c._idFromName('rea'), 'rea_2');
  assert.equal(c._idFromName('AKRON'), 'AKRON_2');
  assert.match(c._idFromName(''), /^srv\d+$/);
  assert.match(c._idFromName('---'), /^srv\d+$/);
});

test('a real stdio server named "fs-demo" is connected as fs_demo and its tools read mcp__fs_demo__', async () => {
  const c = new MCPClient();
  const stub = path.join(__dirname, 'fixtures', 'mcp-ping-stub.js');
  const info = await c.connect({ name: 'fs-demo', command: process.execPath, args: [stub] });
  try {
    assert.equal(info.serverId, 'fs_demo');
    assert.deepEqual((info.tools || []).map((t) => t.name), ['ping']);
  } finally {
    c.disconnect(info.serverId);
  }
});

test('ToolSearch with no match points to find_mcp_tools (46g round 8: an MCP search there hit a dead end)', async () => {
  const { runTool } = require('../electron/tools');
  const r = await runTool('ToolSearch', { query: 'mcp__fs_demo__zzqqxx' }, { cwd: require('node:os').tmpdir() });
  const text = typeof r === 'string' ? r : r.content;
  assert.match(text, /no matching tools/);
  assert.match(text, /find_mcp_tools/);
});

test('an HTTP server that cannot be reached is not left in the list (46g: unreachable SSE servers showed green, twice)', async () => {
  const c = new MCPClient();
  // Port 9 (discard) on loopback refuses the connection at once.
  await assert.rejects(c.connect({ name: 'ws-demo', transport: 'http', url: 'http://127.0.0.1:9/mcp', initTimeoutMs: 3000 }));
  await assert.rejects(c.connect({ name: 'ws-demo', transport: 'http', url: 'http://127.0.0.1:9/mcp', initTimeoutMs: 3000 }));
  assert.equal(c.servers.size, 0);
});
