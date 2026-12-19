'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('tool-surface-core (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// 1.7.38: the main agent on an API-key model sends a small core of tools and
// names the rest in <deferred_tools>; ToolSearch loads any of them for the next
// step. Measured on one coding request: 129 definitions / 61,894 chars before,
// 16 / 10,882 after (docs/teardown, cost work).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const surface = require('../electron/tool-surface');

test('pickProfile: core is the default for the main agent; old rules keep their order', () => {
  const env = {};
  assert.strictEqual(surface.pickProfile({ env }), 'core');
  assert.strictEqual(surface.pickProfile({ env, depth: 1 }), 'core');
  assert.strictEqual(surface.pickProfile({ env, opts: { toolProfile: 'full' } }), 'full');
  assert.strictEqual(surface.pickProfile({ env, opts: { workerTurn: true } }), 'lean');
  assert.strictEqual(surface.pickProfile({ env, opts: { workerTurn: 'planner' } }), 'lean');
  assert.strictEqual(surface.pickProfile({ env, isSmallContext: true }), 'lean');
  assert.strictEqual(surface.pickProfile({ env, isMediumContext: true }), 'standard');
  assert.strictEqual(surface.pickProfile({ env, poolMode: true, depth: 1 }), 'lean');
  assert.strictEqual(surface.pickProfile({ env: { AKRON_FULL_TOOLS: '1' } }), 'full');
  assert.strictEqual(surface.pickProfile({ env, settings: { toolSurface: 'full' } }), 'full');
});

test('keepOnCore: core, run-local, allowed and user MCP tools only', () => {
  const userMcp = new Set(['mcp__github__create_issue']);
  assert.ok(surface.keepOnCore('Read', {}));
  assert.ok(surface.keepOnCore('Task', {}));
  assert.ok(surface.keepOnCore('ToolSearch', {}));
  assert.ok(!surface.keepOnCore('GenerateImage', {}));
  assert.ok(!surface.keepOnCore('mcp__computer__click', { userMcp }), 'Akron built-ins named mcp__ are deferred');
  assert.ok(surface.keepOnCore('mcp__github__create_issue', { userMcp }));
  assert.ok(surface.keepOnCore('GenerateImage', { toolAllow: new Set(['GenerateImage']) }));
  assert.ok(surface.keepOnCore('my_local', { isLocal: (n) => n === 'my_local' }));
  assert.ok(surface.keepOnCore('Swarm', { swarmOn: true }), 'Swarm on: the prompt asks for it, so it is sent');
  assert.ok(!surface.keepOnCore('Swarm', {}));
  assert.ok(!surface.keepOnCore('Swarm', { toolAllow: new Set(['Swarm']) }), 'toolAllow cannot re-enable Swarm');
});

test('deferredBlock: lists what was not sent, grouped by prefix, never the user MCP tools', () => {
  const b = surface.deferredBlock(
    ['Read', 'GenerateImage', 'browser_click', 'browser_open', 'mcp__computer__click', 'mcp__computer__drag', 'mcp__github__x', 'rea'],
    ['Read'], new Set(['mcp__github__x']));
  assert.match(b, /^<deferred_tools>\n/);
  assert.match(b, /select:Name1,Name2/);
  assert.match(b, /browser_\{click, open\}/);
  assert.match(b, /mcp__computer__\{click, drag\}/);
  assert.match(b, /GenerateImage/);
  assert.doesNotMatch(b, /mcp__github__x/);
  assert.doesNotMatch(b, /\bRead\b/);
  assert.strictEqual(surface.deferredBlock(['Read'], ['Read']), '');
});

test('searchTools: select:, several words, and the whole phrase first', () => {
  const defs = [
    { name: 'GenerateDocument', description: 'Create a Word, PDF or spreadsheet document' },
    { name: 'ReadDocument', description: 'Read a document' },
    { name: 'GenerateImage', description: 'Make a picture' },
    { name: 'CronCreate', description: 'Schedule a prompt' },
  ];
  assert.deepStrictEqual(surface.searchTools(defs, 'select:GenerateImage, croncreate').map((d) => d.name), ['GenerateImage', 'CronCreate']);
  assert.strictEqual(surface.searchTools(defs, 'word document')[0].name, 'GenerateDocument');
  assert.strictEqual(surface.searchTools(defs, 'GenerateImage')[0].name, 'GenerateImage');
  assert.deepStrictEqual(surface.searchTools(defs, 'schedule').map((d) => d.name), ['CronCreate']);
  assert.deepStrictEqual(surface.searchTools(defs, 'zzz'), []);
});

function startMockServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { handler(JSON.parse(body || '{}'), res); });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ baseURL: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(r)) }));
  });
}
function sendSSE(res, { content = '', toolCalls = null }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const delta = {};
  if (content) delta.content = content;
  if (toolCalls) delta.tool_calls = toolCalls;
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: toolCalls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

test('runAgent on an API key: core tools on step 1, a ToolSearch hit is callable on step 2', async () => {
  const llm = require('../electron/llm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-core-'));
  const seen = [];
  const srv = await startMockServer((body, res) => {
    seen.push(body);
    if (seen.length === 1) {
      sendSSE(res, { toolCalls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'ToolSearch', arguments: JSON.stringify({ query: 'word document' }) } }] });
    } else sendSSE(res, { content: 'done' });
  });
  const prev = process.env.AKRON_FULL_TOOLS;
  delete process.env.AKRON_FULL_TOOLS;
  try {
    await llm.runAgent({
      provider: { baseURL: srv.baseURL, model: 'mock-big', apiKey: 'test', transport: 'openai', contextWindow: 200000 },
      messages: [{ role: 'user', content: 'Write a short report as a Word document.' }],
      cwd: dir, emit: () => {}, approveTool: async () => true, useMemory: false,
    });
    assert.strictEqual(seen.length, 2);
    const step1 = (seen[0].tools || []).map((t) => t.function.name);
    const step2 = (seen[1].tools || []).map((t) => t.function.name);
    assert.ok(step1.length <= 24, `core surface stays small: ${step1.length} tools`);
    for (const n of ['Read', 'Edit', 'Bash', 'Grep', 'ToolSearch', 'Task']) assert.ok(step1.includes(n), `${n} is always sent`);
    assert.ok(!step1.includes('GenerateDocument'), 'GenerateDocument is deferred on step 1');
    assert.ok(step2.includes('GenerateDocument'), 'ToolSearch made GenerateDocument callable on step 2');
    assert.match(String(seen[0].messages[0].content), /<deferred_tools>[\s\S]*GenerateDocument[\s\S]*<\/deferred_tools>/);
    const toolMsg = seen[1].messages.find((m) => m.role === 'tool');
    assert.match(String(toolMsg && toolMsg.content), /GenerateDocument/);
    assert.ok(JSON.stringify(seen[0].tools).length < 20000, `tool definitions ${JSON.stringify(seen[0].tools).length} chars`);
  } finally {
    if (prev !== undefined) process.env.AKRON_FULL_TOOLS = prev;
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('core profile: connected MCP tools are found on demand, not sent in full', async () => {
  const llm = require('../electron/llm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-core-mcp-'));
  const seen = [];
  const srv = await startMockServer((body, res) => { seen.push(body); sendSSE(res, { content: 'done' }); });
  const extraTools = Array.from({ length: 30 }, (_, i) => ({
    name: `mcp__github__tool_${i}`,
    description: `GitHub action number ${i}. `.repeat(10),
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'query' } } },
  }));
  try {
    await llm.runAgent({
      provider: { baseURL: srv.baseURL, model: 'mock-big', apiKey: 'test', transport: 'openai', contextWindow: 200000 },
      messages: [{ role: 'user', content: 'List my open issues.' }],
      cwd: dir, emit: () => {}, approveTool: async () => true, useMemory: false, extraTools,
    });
    const names = (seen[0].tools || []).map((t) => t.function.name);
    assert.ok(!names.some((n) => n.startsWith('mcp__github__')), 'no GitHub MCP schema on the first request');
    assert.ok(names.includes('find_mcp_tools'), 'find_mcp_tools is sent');
    const finder = seen[0].tools.find((t) => t.function.name === 'find_mcp_tools');
    assert.match(finder.function.description, /30 tools published by connected MCP servers \(github\)/);
    // The full profile still sends them (compacted) when the user asked for everything.
    seen.length = 0;
    await llm.runAgent({
      provider: { baseURL: srv.baseURL, model: 'mock-big', apiKey: 'test', transport: 'openai', contextWindow: 200000 },
      messages: [{ role: 'user', content: 'List my open issues.' }],
      cwd: dir, emit: () => {}, approveTool: async () => true, useMemory: false, extraTools, toolProfile: 'full',
    });
    assert.ok((seen[0].tools || []).some((t) => t.function.name === 'mcp__github__tool_0'), 'full profile keeps them');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
