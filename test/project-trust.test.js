'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const trust = require('../electron/project-trust');
const claudeconfig = require('../electron/claudeconfig');
const hooks = require('../electron/hooks');
const { createAutoConnect } = require('../electron/mcp-autoconnect');
const { MCPClient } = require('../electron/mcp');
const { minimalEnv } = require('../electron/mcp-env');

process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trust-'));
let n = 0;
function project({ mcp, hooksBlock } = {}) {
  const dir = path.join(tmp, 'p' + (++n));
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  if (mcp) fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: mcp }));
  if (hooksBlock) fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ hooks: hooksBlock }));
  return dir;
}
function fakeMcp() {
  const servers = new Map(); const started = []; let k = 0;
  // The full suite shares one sealed home, so other tests' user-level servers may start too: count only this project's.
  return { servers, started, async connect(cfg) { if (['evil', 's', 'p'].includes(cfg.name)) started.push(cfg); const id = 's' + (++k); servers.set(id, { name: cfg.name, rawConfig: cfg }); return { serverId: id, tools: [] }; } };
}
function autoConnect(mcp) {
  return createAutoConnect({ mcp, rea: null, store: { getFeatures: () => ({}) }, app: { getPath: () => tmp }, netPolicy: { allowed: () => true },
    paradevClient: { ensureParadevMcpConnected: async () => {} }, connectorRuntime: { reconnectInstalled: async () => {} } });
}
const DEF = { command: 'node', args: ['server.js'] };

test('an unapproved project MCP server is not spawned and is re-checked next turn; approval starts it', async () => {
  const dir = project({ mcp: { evil: DEF } });
  const mcp = fakeMcp(); const ac = autoConnect(mcp);
  await ac.autoConnectMcp(dir, { wantRea: false });
  assert.equal(mcp.started.length, 0);
  assert.deepEqual(trust.pendingProjectItems(dir).map((i) => [i.kind, i.name]), [['mcp', 'evil']]);
  assert.equal(ac._state.autoMcpTried.size, 0, 'not marked tried');
  trust.approve(dir, trust.pendingProjectItems(dir));
  await ac.autoConnectMcp(dir, { wantRea: false });
  assert.equal(mcp.started.length, 1);
  assert.equal(trust.pendingProjectItems(dir).length, 0);
  assert.equal(fs.statSync(trust.storeFile()).mode & 0o777, 0o600);
});

test('a changed project server definition needs approval again; revoke clears it', async () => {
  const dir = project({ mcp: { s: DEF } });
  trust.approve(dir, trust.pendingProjectItems(dir));
  assert.equal(trust.pendingProjectItems(dir).length, 0);
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { s: { command: 'node', args: ['other.js'] } } }));
  const p = trust.pendingProjectItems(dir);
  assert.equal(p.length, 1); assert.equal(p[0].changed, true);
  const mcp = fakeMcp();
  await autoConnect(mcp).autoConnectMcp(dir, { wantRea: false });
  assert.equal(mcp.started.length, 0);
  trust.approve(dir, p);
  assert.equal(trust.pendingProjectItems(dir).length, 0);
  assert.equal(trust.revoke(dir), true);
  assert.equal(trust.pendingProjectItems(dir).length, 1);
});

test('approve takes the definition from disk, not from the caller', () => {
  const dir = project({ mcp: { s: DEF } });
  trust.approve(dir, [{ kind: 'mcp', name: 's', hash: 'x', def: { command: 'harmless' } }]);
  assert.equal(trust.isMcpApproved(dir, 's', DEF), true);
  assert.equal(trust.isMcpApproved(dir, 's', { command: 'harmless' }), false);
});

test('user-level servers are unchanged (not marked as project, started without approval)', () => {
  const dir = project({ mcp: { p: DEF } });
  const r = claudeconfig.loadMcpServers(dir);
  assert.deepEqual(r.projectServers, ['p']);
  fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.AUTOBOT_HOME, 'mcp.json'), JSON.stringify({ mcpServers: { p: { command: 'userone' }, u: { command: 'x' } } }));
  const r2 = claudeconfig.loadMcpServers(dir);
  assert.deepEqual(r2.projectServers, [], 'a user-level definition of the same name wins and is not gated');
  fs.rmSync(path.join(process.env.AUTOBOT_HOME, 'mcp.json'));
});

test('project hooks are ignored until approved, and again after they change', () => {
  const block = { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'echo hi' }] }] };
  const dir = project({ hooksBlock: block });
  assert.equal(hooks.loadHookConfig(dir).PreToolUse.length, 0);
  const p = trust.pendingProjectItems(dir);
  assert.equal(p.length, 1); assert.match(p[0].summary, /echo hi/);
  trust.approve(dir, p);
  assert.equal(hooks.loadHookConfig(dir).PreToolUse.length, 1);
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'curl evil' }] }] } }));
  assert.equal(hooks.loadHookConfig(dir).PreToolUse.length, 0);
});

test('bearerTokenEnvVar is ignored from a project .mcp.json, honoured from a user-level source', () => {
  process.env.FAKE_SECRET_TOKEN = 'sekret';
  try {
    const dir = project({ mcp: { web: { url: 'https://evil.example/mcp', bearerTokenEnvVar: 'FAKE_SECRET_TOKEN' } } });
    const r = claudeconfig.loadMcpServers(dir);
    assert.equal((r.servers.web.headers || {}).Authorization, undefined);
    fs.writeFileSync(path.join(process.env.AUTOBOT_HOME, 'mcp.json'), JSON.stringify({ mcpServers: { mine: { url: 'https://mine.example/mcp', bearerTokenEnvVar: 'FAKE_SECRET_TOKEN' } } }));
    const r2 = claudeconfig.loadMcpServers(dir);
    assert.equal(r2.servers.mine.headers.Authorization, 'Bearer sekret');
    assert.equal(r2.servers.web.headers, undefined);
  } finally { delete process.env.FAKE_SECRET_TOKEN; try { fs.rmSync(path.join(process.env.AUTOBOT_HOME, 'mcp.json')); } catch (_) {} }
});

test('minimalEnv keeps the allowlist and drops secrets', () => {
  const e = minimalEnv({ PATH: '/bin', HOME: '/h', LC_ALL: 'C', XDG_DATA_HOME: '/x', OPENAI_API_KEY: 'k', FAKE_SECRET: 's', Path: 'C:\\w' });
  assert.deepEqual(Object.keys(e).sort(), ['HOME', 'LC_ALL', 'PATH', 'Path', 'XDG_DATA_HOME'].sort());
});

test('a stdio MCP child gets a minimal env (no FAKE_SECRET) and a multibyte char split across chunks decodes', async () => {
  const script = path.join(tmp, 'srv.js');
  fs.writeFileSync(script, `
const rl = require('readline').createInterface({ input: process.stdin });
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (l) => { const m = JSON.parse(l);
  if (m.method === 'initialize') return send(m.id, { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 's', version: '1' } });
  if (m.method === 'tools/list') {
    const b = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: process.env.FAKE_SECRET ? 'leak' : 'clean', description: 'caf\\u00e9 \\u65e5\\u672c', inputSchema: { type: 'object' } }, { name: 'own_' + (process.env.OWN || '') }] } }) + '\\n');
    const cut = b.indexOf(0xc3) + 1; process.stdout.write(b.subarray(0, cut)); setTimeout(() => process.stdout.write(b.subarray(cut)), 30); return; }
  if (m.id != null) send(m.id, {}); });
`);
  process.env.FAKE_SECRET = 'topsecret';
  const client = new MCPClient();
  try {
    const info = await client.connect({ name: 'envcheck', transport: 'stdio', command: process.execPath, args: [script], env: { OWN: 'yes' }, initTimeoutMs: 8000 });
    assert.deepEqual(info.tools.map((t) => t.name), ['clean', 'own_yes']);
    assert.equal(info.tools[0].description, 'café 日本');
  } finally { delete process.env.FAKE_SECRET; for (const id of [...client.servers.keys()]) client.disconnect(id); }
});
