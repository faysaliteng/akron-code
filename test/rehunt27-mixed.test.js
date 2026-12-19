'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 27 (mixed): MCP stale-session recovery + capped error bodies, SSRF allow-list for public names,
// SubagentStop re-run failure keeps the first result, usage totals of re-run sub-agents add up.
process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', ok));

test('MCP: a 404 on a stale session re-initializes and retries once', async () => {
  const { MCPClient } = require('../electron/mcp');
  let live = 'S1';
  const log = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const b = JSON.parse(raw);
      const sid = req.headers['mcp-session-id'] || '';
      log.push(`${b.method}:${sid}`);
      if (b.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': live });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { capabilities: {} } }));
      }
      if (b.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      if (sid !== live) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Session not found'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: b.method === 'tools/list' ? { tools: [] } : { ok: sid } }));
    });
  });
  await listen(srv);
  const c = new MCPClient();
  try {
    const { serverId } = await c.connect({ name: 'stale', type: 'http', url: `http://127.0.0.1:${srv.address().port}/mcp` });
    assert.equal(c.servers.get(serverId).sessionId, 'S1');
    live = 'S2'; // server restarted
    const r = await c._request(serverId, 'ping/x', {});
    assert.equal(r.ok, 'S2');
    assert.equal(c.servers.get(serverId).sessionId, 'S2');
    const tail = log.slice(-4);
    assert.deepEqual(tail, ['ping/x:S1', 'initialize:', 'notifications/initialized:S2', 'ping/x:S2']);
    // a persistent 404 retries only once and then errors
    live = 'S3-never'; srv.removeAllListeners('request');
    srv.on('request', (req, res) => { req.resume(); req.on('end', () => { res.writeHead(404); res.end('nope'); }); });
    await assert.rejects(c._request(serverId, 'ping/y', {}), /MCP HTTP 404/);
  } finally { c.disconnectAll && c.disconnectAll(); srv.close(); srv.closeAllConnections && srv.closeAllConnections(); }
});

test('MCP: error bodies are read at most ~4 KB', async () => {
  const { MCPClient } = require('../electron/mcp');
  let sent = 0;
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const b = 1;
      res.writeHead(500, { 'content-type': 'text/plain' });
      const t = setInterval(() => { if (res.destroyed || sent > 50e6) { clearInterval(t); return; } sent += 65536; res.write(Buffer.alloc(65536, 65)); }, 1);
      res.on('close', () => clearInterval(t));
    });
  });
  await listen(srv);
  const c = new MCPClient();
  try {
    await assert.rejects(c.connect({ name: 'big', type: 'http', url: `http://127.0.0.1:${srv.address().port}/mcp` }), /MCP HTTP 500: A+/);
    assert.ok(sent < 5e6, `server stopped being read early (${sent} bytes sent)`);
  } finally { srv.close(); srv.closeAllConnections && srv.closeAllConnections(); }
});

test('SSRF: an allow-listed public name keeps the DNS checks; local names / private literals listed by the user are allowed', async () => {
  const ws = require('../electron/tools/web-search');
  const { isExplicitlyAllowedLocal } = ws._internal;
  const sb = { load: () => ({ network: { allowedDomains: ['api.example.com', 'dev.local', 'localhost', '10.1.2.3', '[::1]'] }, sandbox: { network: { allowedDomains: ['x.localhost'] } } }), isHostAllowed: () => true };
  assert.equal(isExplicitlyAllowedLocal('api.example.com', sb), false);
  assert.equal(isExplicitlyAllowedLocal('dev.local', sb), true);
  assert.equal(isExplicitlyAllowedLocal('localhost', sb), true);
  assert.equal(isExplicitlyAllowedLocal('x.localhost', sb), true);
  assert.equal(isExplicitlyAllowedLocal('10.1.2.3', sb), true);
  assert.equal(isExplicitlyAllowedLocal('10.9.9.9', sb), false, 'unlisted private IP');
  assert.equal(isExplicitlyAllowedLocal('::1', sb), true);
  const dns = require('dns').promises;
  const orig = dns.lookup;
  dns.lookup = async () => [{ address: '169.254.169.254', family: 4 }];
  try {
    await assert.rejects(ws.assertPublicFetchTarget('http://api.example.com/x', sb), /SSRF blocked hostname/);
    const u = await ws.assertPublicFetchTarget('http://10.1.2.3/x', sb);
    assert.equal(u.hostname, '10.1.2.3');
  } finally { dns.lookup = orig; }
});

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write('data: ' + JSON.stringify(c) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}
const textSse = (model, text) => [{ model, choices: [{ delta: { role: 'assistant', content: text } }] }, { model, choices: [{ delta: {}, finish_reason: 'stop' }] }];
const toolSse = (model, list) => [
  { model, choices: [{ delta: { tool_calls: list.map((it, i) => ({ index: i, id: `call_${i}`, type: 'function', function: { name: it.name, arguments: JSON.stringify(it.args || {}) } })) } }] },
  { model, choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
];

test('SubagentStop re-run that fails keeps the child\'s first result', async () => {
  const llm = require('../electron/llm');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh27-'));
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  const script = path.join(proj, 'hook.js');
  fs.writeFileSync(script, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stderr.write('MORE-WORK');process.exit(2);});");
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: `node ${script}` }] }] } }));
  require('../electron/project-trust').approve(proj);
  let step = 0; let parentSaw = ''; let childCalls = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const first = String((body.messages.find((m) => m.role === 'user') || {}).content || '');
      if (/^CHILD-/.test(first)) {
        childCalls++;
        if (body.messages.some((m) => /MORE-WORK/.test(String(m.content)))) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"bad request"}}'); }
        return sse(res, textSse(body.model, 'child final A'));
      }
      step++;
      if (step === 1) return sse(res, toolSse(body.model, [{ name: 'Task', args: { description: 'a', prompt: 'CHILD-x' } }]));
      parentSaw = String(body.messages.filter((m) => m.role === 'tool').pop().content);
      sse(res, textSse(body.model, 'parent done'));
    });
  });
  await listen(srv);
  const provider = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'k', model: 'mock-coder', supportsTools: true, maxTokens: 4096 };
  try {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  } finally { srv.close(); srv.closeAllConnections && srv.closeAllConnections(); }
  assert.ok(childCalls >= 2, 're-run was attempted');
  assert.match(parentSaw, /child final A/);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('usage tap: re-runs and resumed sub-agents of the same name add up', () => {
  const uh = require('../electron/usage-history');
  const u = (p, c) => ({ prompt_tokens: p, completion_tokens: c, total_tokens: p + c, model: 'gpt-4o' });
  // explicit run index
  let t = uh.tap({ convId: 'c1' });
  t.see({ type: 'usage', subagent: 'rev', subRun: 0, usage: u(100, 10) });
  t.see({ type: 'usage', subagent: 'rev', subRun: 0, usage: u(200, 20) });
  t.see({ type: 'usage', subagent: 'rev', subRun: 1, usage: u(50, 5) });
  let recs = t.finish({});
  let sub = recs.find((r) => r.kind === 'subagent');
  assert.equal(sub.total, 220 + 55);
  // no run index: a lower total means a new run
  t = uh.tap({ convId: 'c2' });
  t.see({ type: 'usage', subagent: 'rev', usage: u(300, 30) });
  t.see({ type: 'usage', subagent: 'rev', usage: u(40, 4) });
  t.see({ type: 'usage', subagent: 'rev', usage: u(80, 8) });
  recs = t.finish({});
  assert.equal(recs.find((r) => r.kind === 'subagent').total, 330 + 88);
  // a single run is unchanged
  t = uh.tap({ convId: 'c3' });
  t.see({ type: 'usage', subagent: 'one', usage: u(10, 1) });
  assert.equal(t.finish({}).find((r) => r.kind === 'subagent').total, 11);
});

test('round 28: parallel calls that all hit a stale-session 404 share ONE re-initialize and all succeed', async () => {
  const { MCPClient } = require('../electron/mcp');
  let live = 'S1'; let inits = 0; let n = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const b = JSON.parse(raw);
      const sid = req.headers['mcp-session-id'] || '';
      if (b.method === 'initialize') {
        inits++; const give = live;
        return setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': give }); res.end(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { capabilities: {} } })); }, 60);
      }
      if (b.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      if (sid !== live) { res.writeHead(404); return res.end('Session not found'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { ok: sid, n: ++n } }));
    });
  });
  await listen(srv);
  const c = new MCPClient();
  try {
    const { serverId } = await c.connect({ name: 'par', type: 'http', url: `http://127.0.0.1:${srv.address().port}/mcp` });
    const before = inits;
    live = 'S2';
    const rs = await Promise.all([1, 2, 3, 4].map((i) => c._request(serverId, 'ping/' + i, {})));
    assert.ok(rs.every((r) => r.ok === 'S2'), JSON.stringify(rs));
    assert.equal(inits - before, 1, 'one re-initialize for all four');
  } finally { c.disconnectAll && c.disconnectAll(); srv.close(); srv.closeAllConnections && srv.closeAllConnections(); }
});

test('round 28: two separate Task calls with the same name (both subRun 0) are both counted', () => {
  const uh = require('../electron/usage-history');
  const u = (p, c) => ({ prompt_tokens: p, completion_tokens: c, total_tokens: p + c, model: 'gpt-4o' });
  const t = uh.tap({ convId: 'c4' });
  t.see({ type: 'usage', subagent: 'reviewer', subRun: 0, usage: u(500, 50) });
  t.see({ type: 'usage', subagent: 'reviewer', subRun: 0, usage: u(100, 10) });
  assert.equal(t.finish({}).find((r) => r.kind === 'subagent').total, 550 + 110);
});
