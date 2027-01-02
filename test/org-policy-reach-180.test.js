'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.8.0 org test round (docs/test-rounds/privacy-org-1.8.0.md), with a signed policy and a local fake server:
//  1. A project's .mcp.json server (not a catalog connector) connected although the policy switched
//     connectors off, did not list it, or blocked its host: only catalog connectors were checked.
//  2. Auto mode's router read the prompt before the turn's provider filter ran, so a router or classifier on
//     a provider the organisation does not allow (DeepSeek, OpenRouter, a local box…) still got it.
//  3. Akron Tiny and the managed router (akroncode.dev) took prompt text although the policy did not allow
//     "Akron hosted models".
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-orgreach-'));
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const op = require('../electron/org-policy');

let pol = null;
op._setClaimsSource(() => (pol ? { pol } : null));
const setPol = (p) => { pol = p; op.invalidate(); };

function fakeServer() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      hits.push(req.url);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"role":"fast","complexity":1}' } }] }));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, hits, base: `http://127.0.0.1:${srv.address().port}` })));
}

test('mcpServerAllowed: connectors off, not listed, or on a blocked host', () => {
  setPol({ v: 1, disabled_tools: ['mcp'] });
  assert.strictEqual(op.mcpServerAllowed({ name: 'fs', command: 'x' }).ok, false);
  setPol({ v: 1, connectors: 'none' });
  assert.strictEqual(op.mcpServerAllowed({ name: 'fs', command: 'x' }).ok, false);
  setPol({ v: 1, connectors: 'list', connector_list: ['github', 'my-server'] });
  assert.strictEqual(op.mcpServerAllowed({ name: 'linear', url: 'https://mcp.linear.app/mcp' }).ok, false);
  assert.strictEqual(op.mcpServerAllowed({ name: 'my-server', command: 'x' }).ok, true, 'name matched in the id alphabet');
  assert.strictEqual(op.mcpServerAllowed({ serverId: 'github', url: 'https://api.githubcopilot.com/mcp/' }).ok, true);
  setPol({ v: 1, blocked_hosts: ['evil.test'] });
  const r = op.mcpServerAllowed({ name: 'x', url: 'https://mcp.evil.test/mcp' });
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /^Blocked by your organisation's policy: mcp\.evil\.test is a blocked host/);
  setPol(null);
  assert.strictEqual(op.mcpServerAllowed({ name: 'x', url: 'https://mcp.evil.test/mcp' }).ok, true, 'no policy: anything');
});

test('MCPClient.connect refuses a project server the policy does not allow, before any request', async () => {
  const { srv, hits, base } = await fakeServer();
  const { MCPClient } = require('../electron/mcp');
  try {
    for (const p of [{ v: 1, disabled_tools: ['mcp'] }, { v: 1, connectors: 'list', connector_list: ['github'] }, { v: 1, blocked_hosts: ['127.0.0.1'] }]) {
      setPol(p);
      const mcp = new MCPClient();
      await assert.rejects(mcp.connect({ name: 'proj', transport: 'http', url: base + '/mcp' }), /Blocked by your organisation's policy/);
    }
    assert.deepStrictEqual(hits, [], 'not one request reached the server');
  } finally { srv.close(); setPol(null); }
});

test('the Auto router and the small classifier never see the prompt on a provider the policy does not allow', async () => {
  const { srv, hits, base } = await fakeServer();
  const tr = require('../electron/task-router');
  try {
    setPol({ v: 1, providers: ['anthropic'] });
    const cfg = { source: 'deepseek_api', apiKey: 'k', baseURL: base + '/v1', model: 'deepseek-v4-flash' };
    await tr.classifyWithDeepSeek({ prompt: 'secret plan', autoRouterConfig: cfg, fetchImpl: (...a) => fetch(...a), timeoutMs: 2000 });
    assert.deepStrictEqual(hits, [], 'blocked router: no request');
    let asked = 0;
    const r = await tr.classifyWithSmallAI({ text: 'secret plan', classifierProvider: { baseURL: base + '/v1', model: 'small' }, callClassifier: async () => { asked++; return '{"role":"fast"}'; } });
    assert.strictEqual(r, null);
    assert.strictEqual(asked, 0, 'blocked classifier: never called');
    setPol({ v: 1, providers: ['anthropic', 'local'] });
    await tr.classifyWithDeepSeek({ prompt: 'secret plan', autoRouterConfig: cfg, fetchImpl: (...a) => fetch(...a), timeoutMs: 2000 });
    assert.strictEqual(hits.length, 1, 'allowed router: still used');
  } finally { srv.close(); setPol(null); }
});

test('Akron Tiny and the managed router follow "Akron hosted models"', async () => {
  const tr = require('../electron/task-router');
  let managed = 0;
  tr.setManagedRouter(async () => { managed++; return null; });
  try {
    setPol({ v: 1, providers: ['anthropic'] });
    assert.strictEqual(op.akronHostedAllowed(), false);
    await tr.classifyWithDeepSeek({ prompt: 'secret plan', words: 'secret plan', autoRouterConfig: null, fetchImpl: null });
    assert.strictEqual(managed, 0, 'managed router not asked');
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'akron-tiny.js'), 'utf8');
    assert.match(src, /require\('\.\/org-policy'\)\.akronHostedAllowed\(\)/, 'Tiny checks it before any request');
    setPol({ v: 1, providers: ['anthropic', 'akron'] });
    assert.strictEqual(op.akronHostedAllowed(), true);
    await tr.classifyWithDeepSeek({ prompt: 'secret plan', words: 'secret plan', autoRouterConfig: null, fetchImpl: null });
    assert.strictEqual(managed, 1, 'allowed: managed router asked');
    setPol(null);
    assert.strictEqual(op.akronHostedAllowed(), true, 'no policy: allowed');
  } finally { tr.setManagedRouter(null); setPol(null); }
});
