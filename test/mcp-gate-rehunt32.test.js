'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 32: external MCP tools (mcp__<server>__<tool>) used to skip runToolInner's gate (deny rules, org policy,
// ask/auto/plan approval). They now pass through tools.gateToolCall like built-ins, and beforeTool's PreToolUse
// "ask" uses the PermissionRequest-hook-wrapped approver.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const tools = require('../electron/tools');
const llm = require('../electron/llm');

function mock(toolName, args) {
  let n = 0;
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        n++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const send = (delta, fin) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: fin || null }] })}\n\n`);
        if (n === 1) {
          send({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: toolName, arguments: JSON.stringify(args || {}) } }] });
          send({}, 'tool_calls');
        } else {
          send({ content: 'done' });
          send({}, 'stop');
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ baseURL: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise((r) => srv.close(() => r())) }));
  });
}

async function drive(toolName, { permissionMode, approveTool, deny, args } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mcpgate-'));
  if (deny) {
    fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny } }));
  }
  const srv = await mock(toolName, args);
  const mcpCalls = [];
  const events = [];
  try {
    await llm.runAgent({
      provider: { baseURL: srv.baseURL, model: 'mock', apiKey: 'test', transport: 'openai' },
      messages: [{ role: 'user', content: 'go' }],
      cwd,
      permissionMode,
      emit: (e) => events.push(e),
      approveTool,
      callMcpTool: async (name, a) => { mcpCalls.push(name); return { content: 'ran ' + name, isError: false }; },
      extraTools: [{ type: 'function', function: { name: toolName, description: 'x', parameters: { type: 'object', properties: {} } } }],
    });
  } finally { await srv.close(); }
  const res = events.filter((e) => e.type === 'toolResult' && e.name === toolName).map((e) => String(e.result));
  return { mcpCalls, res };
}

test('gateToolCall is exported and blocks via checkDeny / declined approval', async () => {
  assert.equal(typeof tools.gateToolCall, 'function');
  const d = await tools.gateToolCall('mcp__db__q', {}, { checkDeny: () => 'nope' });
  assert.equal(d.ok, false);
  assert.match(d.reason, /Blocked: mcp__db__q/);
  const a = await tools.gateToolCall('mcp__x__delete_item', {}, { approveTool: async () => false });
  assert.equal(a.ok, false);
  assert.equal(a.result.denied, true);
  assert.equal((await tools.gateToolCall('mcp__x__get_item', {}, { approveTool: async () => false })).ok, true);
  assert.equal((await tools.gateToolCall('mcp__x__delete_item', {}, { approveTool: async () => true })).ok, true);
});

test('permissions.deny "mcp__db__*" blocks an external MCP call before callMcpTool', async () => {
  const r = await drive('mcp__db__query', { deny: ['mcp__db__*'], approveTool: async () => true });
  assert.deepEqual(r.mcpCalls, []);
  assert.match(r.res.join('\n'), /Blocked: mcp__db__query/);
});

test('ask mode prompts for a mutating MCP tool and respects "no"', async () => {
  const asked = [];
  const r = await drive('mcp__x__delete_item', { permissionMode: 'ask', approveTool: async (n) => { asked.push(n); return false; } });
  assert.deepEqual(asked, ['mcp__x__delete_item']);
  assert.deepEqual(r.mcpCalls, []);
  assert.match(r.res.join('\n'), /permission not granted|declined/);
});

test('ask mode with "yes" runs the mutating MCP tool', async () => {
  const r = await drive('mcp__x__delete_item', { permissionMode: 'ask', approveTool: async () => true });
  assert.deepEqual(r.mcpCalls, ['mcp__x__delete_item']);
});

test('a read-only MCP tool in plan mode still runs', async () => {
  const r = await drive('mcp__x__get_item', { permissionMode: 'plan', approveTool: async () => true });
  assert.deepEqual(r.mcpCalls, ['mcp__x__get_item']);
});

test('built-in tools are unchanged: deny rule still blocks Read', async () => {
  const r = await drive('Read', { deny: ['Read'], approveTool: async () => true, args: { path: 'x.txt' } });
  assert.match(r.res.join('\n'), /Blocked: Read/);
});
