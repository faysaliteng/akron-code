'use strict';
require('./helpers/seal-home');
// Stop must cancel an in-flight MCP call (not wait out the 300 s / 60 s timeout), and a spill write
// failure must not lose a tool result that already ran.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { MCPClient } = require('../electron/mcp');
const spill = require('../electron/spill');

const STUB = `
const fs = require('fs');
const log = process.argv[2];
let buf = '';
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === 'notifications/cancelled') fs.appendFileSync(log, JSON.stringify(m.params) + '\\n');
    if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26' } }) + '\\n');
    else if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'slow' }, { name: 'fast' }] } }) + '\\n');
    else if (m.method === 'tools/call' && m.params.name === 'fast') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'done' }] } }) + '\\n');
    // 'slow' never answers
  }
});
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('stdio: aborting a tool call clears pending, sends notifications/cancelled, rejects promptly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stop-'));
  const script = path.join(dir, 'stub.js');
  const log = path.join(dir, 'cancelled.log');
  fs.writeFileSync(script, STUB);
  const mcp = new MCPClient();
  const { serverId } = await mcp.connect({ name: 'stub', command: process.execPath, args: [script, log] });
  try {
    const ac = new AbortController();
    const entry = mcp.servers.get(serverId);
    const p = mcp.callTool(serverId, 'slow', {}, { signal: ac.signal });
    const settled = p.then(() => 'resolved', (e) => e);
    await sleep(100);
    assert.equal(entry.pending.size, 1);
    const t0 = Date.now();
    ac.abort();
    const err = await settled;
    assert.ok(Date.now() - t0 < 500, 'rejected promptly');
    assert.equal(err.name, 'AbortError');
    assert.equal(entry.pending.size, 0, 'pending entry removed');
    await sleep(200);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].reason, 'user stopped');
    assert.equal(typeof lines[0].requestId, 'number');
    // the server stays usable and calls without opts still work
    assert.equal(await mcp.callTool(serverId, 'fast', {}), 'done');
    // an already-aborted signal never sends the request
    const pre = new AbortController(); pre.abort();
    await assert.rejects(mcp.callTool(serverId, 'fast', {}, { signal: pre.signal }), { name: 'AbortError' });
  } finally { mcp.disconnect(serverId); }
});

test('http: aborting a tool call aborts the fetch and posts notifications/cancelled', async () => {
  const seen = [];
  let slowClosed = false;
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const m = JSON.parse(b);
      seen.push(m);
      const send = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); };
      if (m.method === 'initialize') return send({ protocolVersion: '2025-03-26' });
      if (m.method === 'tools/list') return send({ tools: [{ name: 'slow' }] });
      if (m.method === 'tools/call') { res.on('close', () => { slowClosed = true; }); return; } // never answers
      res.statusCode = 202; res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const mcp = new MCPClient();
  try {
    const { serverId } = await mcp.connect({ name: 'h', transport: 'http', url: `http://127.0.0.1:${srv.address().port}/mcp` });
    const ac = new AbortController();
    const settled = mcp.callTool(serverId, 'slow', {}, { signal: ac.signal }).then(() => 'resolved', (e) => e);
    await sleep(150);
    const t0 = Date.now();
    ac.abort();
    const err = await settled;
    assert.ok(Date.now() - t0 < 500);
    assert.equal(err.name, 'AbortError');
    await sleep(300);
    assert.ok(slowClosed, 'the HTTP request was aborted');
    const c = seen.find((m) => m.method === 'notifications/cancelled');
    assert.ok(c, 'cancelled notification posted');
    assert.equal(c.params.reason, 'user stopped');
    const call = seen.find((m) => m.method === 'tools/call');
    assert.equal(c.params.requestId, call.id);
    mcp.disconnect(serverId);
  } finally { srv.closeAllConnections && srv.closeAllConnections(); srv.close(); }
});

test('spill: an unwritable spill root returns head+tail with a note instead of throwing', () => {
  const big = Array.from({ length: 3000 }, (_, i) => 'line ' + i).join('\n');
  const r = spill.maybeSpillOutput(big, { convId: 'c', callId: 'k', toolName: 'Bash', spillRoot: '/dev/null/x' });
  assert.equal(r.spilled, true);
  assert.equal(r.filePath, null);
  assert.match(r.text, /^line 0\n/);
  assert.match(r.text, /line 2999$/);
  assert.match(r.text, new RegExp(`\\(output truncated: ${big.length} chars; the full output could not be saved: ENOTDIR\\)`));
  assert.ok(r.text.length < big.length / 4);
});
