'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The orchestrator-tax harness (evals/real/overhead.mjs + mcp-stub.mjs) must
// build the same Claude Code command for a profile every time and count a
// call's whole prompt (new input + cache writes + cache reads).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EVALS = path.join(__dirname, '..', 'evals', 'real');

test('profileArgs: bare profile matches the 30-task baseline flags', async () => {
  const { profileArgs } = await import(path.join(EVALS, 'overhead.mjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-'));
  try {
    const a = profileArgs({ settingSources: '' }, dir);
    assert.strictEqual(a[0], '-p');
    assert.strictEqual(a[a.indexOf('--setting-sources') + 1], '');
    assert.ok(a.includes('--strict-mcp-config'));
    assert.ok(a.includes('--no-session-persistence'));
    const cfg = JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8'));
    assert.deepStrictEqual(cfg, { mcpServers: {} });
    assert.ok(!a.includes('--append-system-prompt'));
    assert.ok(!a.includes('--settings'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('profileArgs: MCP stubs, settings, appended prompt and extra flags', async () => {
  const { profileArgs } = await import(path.join(EVALS, 'overhead.mjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-'));
  try {
    const p = {
      settingSources: 'project',
      appendSystemPrompt: 'You are inside a worktree.',
      settings: { hooks: { Stop: [] } },
      extraArgs: ['--effort', 'high'],
      mcpServers: { orch: { tools: [{ name: 't1', description: 'd' }] } },
    };
    const a = profileArgs(p, dir);
    assert.strictEqual(a[a.indexOf('--setting-sources') + 1], 'project');
    assert.strictEqual(a[a.indexOf('--append-system-prompt') + 1], 'You are inside a worktree.');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(a[a.indexOf('--settings') + 1], 'utf8')), { hooks: { Stop: [] } });
    assert.deepStrictEqual(a.slice(-2), ['--effort', 'high']);
    const cfg = JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8'));
    assert.ok(cfg.mcpServers.orch.args[0].endsWith('mcp-stub.mjs'));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg.mcpServers.orch.args[1], 'utf8')), [{ name: 't1', description: 'd' }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('promptTokens: counts new input, cache writes and cache reads', async () => {
  const { promptTokens } = await import(path.join(EVALS, 'overhead.mjs'));
  assert.deepStrictEqual(promptTokens({ usage: { input_tokens: 2, cache_creation_input_tokens: 8367, cache_read_input_tokens: 24745 } }),
    { input: 2, cacheWrite: 8367, cacheRead: 24745, prompt: 33114 });
  assert.deepStrictEqual(promptTokens({ modelUsage: { a: { inputTokens: 1, cacheCreationInputTokens: 2, cacheReadInputTokens: 3 } } }),
    { input: 1, cacheWrite: 2, cacheRead: 3, prompt: 6 });
});

test('mcp-stub: answers initialize, tools/list and calls; ignores notifications', async () => {
  const { answer, normalizeTools } = await import(path.join(EVALS, 'mcp-stub.mjs'));
  const tools = normalizeTools([{ name: 'x', description: 'y', input_schema: { type: 'object', properties: { a: { type: 'string' } } } }]);
  assert.deepStrictEqual(tools[0].inputSchema.properties.a, { type: 'string' });
  assert.strictEqual(answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools), null);
  assert.strictEqual(answer({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, tools).result.serverInfo.name, 'overhead-stub');
  assert.strictEqual(answer({ id: 2, method: 'tools/list' }, tools).result.tools[0].name, 'x');
  assert.strictEqual(answer({ id: 3, method: 'tools/call', params: { name: 'x' } }, tools).result.content[0].text, 'ok');
  assert.strictEqual(answer({ id: 4, method: 'nope' }, tools).error.code, -32601);
});

test('median: odd, even and failed rounds', async () => {
  const { median } = await import(path.join(EVALS, 'overhead.mjs'));
  assert.strictEqual(median([3, 1, 2]), 2);
  assert.strictEqual(median([4, 1, 2, 3]), 3);
  assert.strictEqual(median([null, 5, NaN]), 5);
  assert.strictEqual(median([]), null);
});
