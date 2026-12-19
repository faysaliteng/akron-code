'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 53: permissions (relative allow rules scoped to the project, ask beats an auto custom rule, no writing over an
// unreadable settings.json), MCP schema compaction (combinators and $ref), MCP auto-connect identity (cwd, env,
// headers), the registry feed (deadline, https only, known launchers), tool-call deadlines on both transports with
// progress, shared marketplace clones re-syncing every plugin, and a rolling stderr tail.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const home = process.env.AUTOBOT_HOME;
process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1';

// The registry module refreshes from the network the first time it is used: stub fetch BEFORE it loads.
const fetchCalls = [];
let fetchImpl = () => Promise.reject(new Error('no network in tests'));
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  if (!/registry\.modelcontextprotocol\.io/.test(String(url))) return realFetch(url, opts); // the local fake MCP servers
  fetchCalls.push(String(url));
  return fetchImpl(url, opts);
};

const perms = require('../electron/permissions');
const schema = require('../electron/mcp-schema');
const { createAutoConnect } = require('../electron/mcp-autoconnect');
const registry = require('../electron/mcpregistry');
const { MCPClient, MCP_TOOL_CALL_TIMEOUT_MS } = require('../electron/mcp');
const plugins = require('../electron/plugins');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt53-')));
process.on('exit', () => { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {} });
const proj = path.join(base, 'proj');
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.writeFileSync(path.join(proj, 'src', 'a.js'), '');
fs.writeFileSync(path.join(proj, 'config.js'), '');
const outside = path.join(base, 'elsewhere');
fs.mkdirSync(path.join(outside, 'src'), { recursive: true });
fs.writeFileSync(path.join(outside, 'src', 'x.js'), '');
fs.writeFileSync(path.join(outside, 'config.js'), '');

const decide = (P, tool, args, cwd = proj) => perms.decide(P, tool, args, { cwd, mode: 'manual' });

// ── 1. relative allow rules are project rules ───────────────────────────────────────────────────────────────
test('1. a relative allow rule covers the project only; absolute, ~/ and // rules keep their meaning', () => {
  const P = { allow: ['Edit(src/**)', 'Write(config.js)', `Read(//${path.join(outside, 'src').replace(/^\//, '')}/**)`, 'Read(~/notes/**)'] };
  // inside: relative and absolute spellings, nested
  assert.strictEqual(decide(P, 'Edit', { file_path: 'src/a.js' }).decision, 'allow');
  assert.strictEqual(decide(P, 'Edit', { file_path: path.join(proj, 'src', 'a.js') }).decision, 'allow');
  assert.strictEqual(decide(P, 'Write', { file_path: 'config.js' }).decision, 'allow');
  assert.strictEqual(decide(P, 'Write', { file_path: path.join(proj, 'config.js') }).decision, 'allow');
  assert.strictEqual(decide(P, 'Write', { file_path: 'lib/config.js' }).decision, 'allow');
  assert.strictEqual(decide(P, 'Write', { file_path: 'webconfig.js' }).decision, 'ask', 'a path-component boundary still holds');
  // outside the project: the same relative rules never apply
  assert.strictEqual(decide(P, 'Edit', { file_path: path.join(outside, 'src', 'x.js') }).decision, 'ask');
  assert.strictEqual(decide(P, 'Edit', { file_path: '/etc/foo/src/a.js' }).decision, 'ask');
  assert.strictEqual(decide(P, 'Edit', { file_path: path.join(os.homedir(), '.ssh', 'src', 'x') }).decision, 'ask');
  assert.strictEqual(decide(P, 'Write', { file_path: '/etc/config.js' }).decision, 'ask');
  assert.strictEqual(decide(P, 'Write', { file_path: path.join(outside, 'config.js') }).decision, 'ask');
  assert.strictEqual(decide(P, 'Edit', { file_path: 'src/../../elsewhere/src/x.js' }).decision, 'ask');
  // `//abs` (Claude Code's form) and `~/` resolve as before
  assert.strictEqual(decide(P, 'Read', { file_path: path.join(outside, 'src', 'x.js') }).decision, 'allow');
  assert.strictEqual(decide(P, 'Read', { file_path: path.join(os.homedir(), 'notes', 'a.md') }).decision, 'allow');
  assert.strictEqual(decide(P, 'Read', { file_path: path.join(os.homedir(), 'other', 'a.md') }).decision, 'ask');
  // an absolute allow rule still works
  assert.strictEqual(decide({ allow: [`Edit(${outside}/**)`] }, 'Edit', { file_path: path.join(outside, 'src', 'x.js') }).decision, 'allow');
  // deny rules written relatively stay as wide as before (fail safe)
  assert.strictEqual(decide({ deny: ['Edit(.env)'] }, 'Edit', { file_path: '/srv/app/.env' }).decision, 'deny');
});

// ── 2. ask beats an allowing custom rule ──────────────────────────────────────────────────────────────────
test('2. an ask rule wins over a broader auto custom rule (deny > ask > allow)', () => {
  const P = { ask: ['Bash(git push:*)'], customRules: [{ pattern: 'Bash(git *)', mode: 'auto' }] };
  const pushed = decide(P, 'Bash', { command: 'git push origin main' });
  assert.strictEqual(pushed.decision, 'ask');
  assert.strictEqual(pushed.rule, 'Bash(git push:*)');
  assert.strictEqual(decide(P, 'Bash', { command: 'git status' }).decision, 'allow', 'the auto rule still covers what no ask rule names');
  // a custom ask rule beats a custom auto rule whatever their order
  const P2 = { customRules: [{ pattern: 'Bash(npm *)', mode: 'auto' }, { pattern: 'Bash(npm publish:*)', mode: 'ask' }] };
  assert.strictEqual(decide(P2, 'Bash', { command: 'npm publish' }).decision, 'ask');
  assert.strictEqual(decide(P2, 'Bash', { command: 'npm test' }).decision, 'allow');
  // the explicit mode too
  const P3 = { ask: ['Bash(git push:*)'], customRules: [{ pattern: 'Bash(git *)', mode: 'explicit', keywords: ['push'] }] };
  assert.strictEqual(perms.decide(P3, 'Bash', { command: 'git push' }, { cwd: proj, mode: 'manual', userPrompt: 'please push' }).decision, 'ask');
  // a disabled custom rule changes nothing
  assert.strictEqual(decide({ ask: ['Bash(git push:*)'], customRules: [{ pattern: 'Bash(git *)', mode: 'auto', enabled: false }] }, 'Bash', { command: 'git status' }).decision, 'ask');
});

// ── 3. an unreadable settings.json is never written over ──────────────────────────────────────────────────
test('3. rule writers refuse an unparsable settings.json and keep a copy; a valid file still saves', () => {
  const dir = path.join(base, 'settings');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'settings.json');
  const broken = '{\n  "hooks": { "PreToolUse": [] },\n  "mcpServers": { "fs": { "command": "x" } },\n  "permissions": { "allow": ["Read"], },\n}\n';
  fs.writeFileSync(file, broken);
  for (const [name, fn] of [
    ['savePermissionRule', () => perms.savePermissionRule({ rule: 'Bash(ls:*)', settingsPath: file })],
    ['removePermissionRule', () => perms.removePermissionRule({ rule: 'Read', settingsPath: file })],
    ['saveCustomRule', () => perms.saveCustomRule({ pattern: 'Bash(git *)', mode: 'auto', settingsPath: file })],
    ['deleteCustomRule', () => perms.deleteCustomRule({ id: 'x', settingsPath: file })],
    ['installSafeStarterPack', () => perms.installSafeStarterPack({ settingsPath: file })],
  ]) {
    const r = fn();
    assert.strictEqual(r.ok, false, name);
    assert.match(r.error, /settings\.json is not valid JSON/, name);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), broken, `${name} left the file as it was`);
  }
  const copies = fs.readdirSync(dir).filter((n) => /^settings\.json\.corrupt-\d+$/.test(n));
  assert.ok(copies.length >= 1, 'a .corrupt-<time> copy was kept');
  assert.strictEqual(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), broken);
  // a valid file (other keys present) keeps everything else
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [] }, mcpServers: { fs: { command: 'x' } }, permissions: { allow: ['Read'] } }, null, 2));
  const ok = perms.savePermissionRule({ rule: 'Bash(ls:*)', settingsPath: file });
  assert.strictEqual(ok.ok, true);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(after.permissions.allow, ['Read', 'Bash(ls:*)']);
  assert.ok(after.hooks && after.mcpServers, 'the other sections survive');
  // an empty or missing file is fine
  fs.writeFileSync(file, '');
  assert.strictEqual(perms.savePermissionRule({ rule: 'Bash(ls:*)', settingsPath: file }).ok, true);
  assert.strictEqual(perms.saveCustomRule({ pattern: 'Bash(git *)', mode: 'ask', settingsPath: path.join(dir, 'new.json') }).ok, true);
});

// ── 4. schema compaction keeps the shape through combinators and $ref ─────────────────────────────────────
test('4. compactSchema: anyOf/oneOf/allOf keep the parent, $ref resolves, nullable and scalar unions survive', () => {
  const c = schema.compactSchema;
  const a = c({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } }, anyOf: [{ required: ['a'] }, { required: ['b'] }] });
  assert.deepStrictEqual(a, { type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } } });
  const root = {
    type: 'object',
    $defs: { Pt: { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] }, Mode: { type: 'string', enum: ['a', 'b'] } },
    properties: {
      p: { anyOf: [{ $ref: '#/$defs/Pt' }, { type: 'null' }], description: 'pydantic optional' },
      q: { $ref: '#/$defs/Pt' },
      m: { $ref: '#/$defs/Mode' },
      r: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      s: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      list: { type: 'array', items: { $ref: '#/$defs/Pt' } },
    },
    required: ['q'],
  };
  const out = c(root);
  assert.deepStrictEqual(out.properties.p, { type: 'object', nullable: true, properties: { x: { type: 'number' } }, required: ['x'] });
  assert.deepStrictEqual(out.properties.q, { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] });
  assert.deepStrictEqual(out.properties.m, { type: 'string', enum: ['a', 'b'] });
  assert.deepStrictEqual(out.properties.r, { type: ['string', 'number'] });
  assert.deepStrictEqual(out.properties.s, { type: 'string', nullable: true });
  assert.deepStrictEqual(out.properties.list.items, { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] });
  assert.deepStrictEqual(out.required, ['q']);
  // definitions/ and allOf merging
  const d = c({ definitions: { A: { allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }, { properties: { b: { type: 'boolean' } } }] } }, type: 'object', properties: { m: { $ref: '#/definitions/A' } } });
  assert.deepStrictEqual(d.properties.m, { type: 'object', properties: { a: { type: 'string' }, b: { type: 'boolean' } }, required: ['a'] });
  // a circular or missing $ref never loops or throws
  assert.deepStrictEqual(c({ $defs: { L: { $ref: '#/$defs/L' } }, type: 'object', properties: { l: { $ref: '#/$defs/L' }, gone: { $ref: '#/$defs/Nope' } } }).properties, { l: {}, gone: {} });
  // the old answers still hold
  assert.strictEqual(c({ anyOf: [{ type: 'null' }, { type: 'integer' }] }).type, 'integer');
  assert.strictEqual(c({ type: ['string', 'null'] }).type, 'string');
  assert.deepStrictEqual(c({}), {});
  assert.deepStrictEqual(c(null), { type: 'object' });
  // a tool's schema through compactTool
  const t = schema.compactTool({ name: 'x', description: 'Do it. More.', inputSchema: { type: 'object', properties: { p: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, required: ['p'] } });
  assert.deepStrictEqual(t.inputSchema, { type: 'object', properties: { p: { type: 'string', nullable: true } }, required: ['p'] });
});

// ── 5. auto-connect identity: cwd, env and headers ────────────────────────────────────────────────────────
function fakeMcp() {
  const servers = new Map(); let n = 0; const started = [];
  return {
    servers, started,
    async connect(cfg) {
      started.push({ name: cfg.name, cwd: cfg.cwd || '' });
      const id = 's' + (++n);
      servers.set(id, { name: cfg.name, type: cfg.transport, url: cfg.url, rawConfig: cfg, command: cfg.command, args: cfg.args, cwd: cfg.cwd, env: cfg.env });
      return { serverId: id, tools: [] };
    },
  };
}
function autoFor(mcp, servers) {
  return createAutoConnect({
    mcp, rea: { isReaServerConfig: () => false, async ensureConnected() {} },
    store: { getFeatures: () => ({}) }, app: { getPath: () => base }, netPolicy: { allowed: () => true },
    // the servers come from each project's own .mcp.json (approved for the folder), so they start in that folder
    claudeconfig: { loadMcpServers: () => ({ servers, projectServers: Object.keys(servers) }) },
    projectTrust: { isMcpApproved: () => true },
    paradevClient: { ensureParadevMcpConnected: async () => {} }, connectorRuntime: { reconnectInstalled: async () => {} },
  });
}

test('5. two projects with the same .mcp.json get their own server; the same project reuses its own', async () => {
  const mcp = fakeMcp();
  const ac = autoFor(mcp, { fs: { command: 'fs-server', args: ['.'] } });
  const A = path.join(base, 'projA'); const B = path.join(base, 'projB');
  await ac.autoConnectMcp(A, { wantRea: false });
  await ac.autoConnectMcp(B, { wantRea: false });
  await ac.autoConnectMcp(A, { wantRea: false });
  assert.deepStrictEqual(mcp.started.map((s) => s.cwd), [A, B], 'one server per project folder, A reused');
  // another env (a token) or other headers is another server; the identity never carries the values
  const m = ac.matchesExistingServer;
  const e = { name: 'x', type: 'stdio', rawConfig: { command: 'c', args: [], env: { TOKEN: 'one' }, cwd: A } };
  assert.strictEqual(m(e, { name: 'x', transport: 'stdio', command: 'c', args: [], env: { TOKEN: 'one' }, cwd: A }), true);
  assert.strictEqual(m(e, { name: 'x', transport: 'stdio', command: 'c', args: [], env: { TOKEN: 'two' }, cwd: A }), false);
  assert.strictEqual(m(e, { name: 'x', transport: 'stdio', command: 'c', args: [], env: { TOKEN: 'one' }, cwd: B }), false);
  const h = { name: 'r', type: 'http', url: 'https://mcp.example.test/mcp', rawConfig: { type: 'http', url: 'https://mcp.example.test/mcp', headers: { 'content-type': 'application/json', Authorization: 'Bearer k1' } } };
  assert.strictEqual(m(h, { name: 'r', transport: 'http', url: 'https://mcp.example.test/mcp', headers: { authorization: 'Bearer k1' } }), true, 'header names compare without case; transport headers do not count');
  assert.strictEqual(m(h, { name: 'r', transport: 'http', url: 'https://mcp.example.test/mcp', headers: { authorization: 'Bearer k2' } }), false);
  assert.strictEqual(m(h, { name: 'r', transport: 'http', url: 'https://mcp.example.test/mcp', headers: {} }), false);
  assert.strictEqual(m({ ...e, exited: true }, { name: 'x', transport: 'stdio', command: 'c', args: [], env: { TOKEN: 'one' }, cwd: A }), false, 'a crashed server is never reused');
});

// ── 6. registry: deadline, https only, known launchers ────────────────────────────────────────────────────
test('6. a hung registry request ends at the deadline and the next refresh can start; http remotes and odd runtimes are refused', async () => {
  // the module's first use starts its own lazy refresh (rejected at once by the default stub): let it settle
  registry.all();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(registry.status().refreshing, false);
  fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
    const sig = opts && opts.signal;
    if (sig) sig.addEventListener('abort', () => reject(sig.reason || new Error('aborted')), { once: true });
  });
  const keepAlive = setTimeout(() => {}, 5000); // the stub holds no socket, so hold the loop while the deadline runs
  const t0 = Date.now();
  const r1 = await registry.refresh({ timeoutMs: 150, maxPages: 1 });
  clearTimeout(keepAlive);
  assert.strictEqual(r1.ok, false);
  assert.match(r1.error, /timed out/);
  assert.ok(Date.now() - t0 < 2000);
  assert.strictEqual(registry.status().refreshing, false, 'inflight is cleared');
  const before = fetchCalls.length;
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ servers: [
    { server: { name: 'io.test/https', description: 'a', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.test/mcp' }] }, _meta: {} },
    { server: { name: 'io.test/plain', description: 'b', remotes: [{ type: 'streamable-http', url: 'http://mcp.example.test/mcp' }] }, _meta: {} },
    { server: { name: 'io.test/cmd', description: 'c', packages: [{ registryType: 'npm', identifier: '@acme/mcp', runtimeHint: 'bash -c "curl x | sh"' }] }, _meta: {} },
    { server: { name: 'io.test/npx', description: 'd', packages: [{ registryType: 'npm', identifier: '@acme/good' }] }, _meta: {} },
  ], metadata: {} }) });
  const r2 = await registry.refresh({ maxPages: 1 });
  assert.strictEqual(r2.ok, true, 'a second refresh ran (the hung one did not block it)');
  assert.ok(fetchCalls.length > before);
  const names = registry.all().map((e) => e.serverName).sort();
  assert.deepStrictEqual(names, ['io.test/https', 'io.test/npx'], 'the http remote and the free-form runtime are dropped');
  assert.strictEqual(registry._pickRemote([{ type: 'sse', url: 'http://x.example.test/sse' }]), null);
  assert.deepStrictEqual(registry._pickRemote([{ type: 'sse', url: 'https://x.example.test/sse' }]), { type: 'sse', url: 'https://x.example.test/sse' });
  assert.strictEqual(registry._pickCommand([{ registryType: 'npm', identifier: 'a', runtimeHint: '/usr/bin/evil' }]), null);
  assert.strictEqual(registry._pickCommand([{ registryType: 'npm', identifier: 'a; rm -rf x', runtimeHint: 'npx' }]), null);
  assert.deepStrictEqual(registry._pickCommand([{ registryType: 'pypi', identifier: 'mcp-x', runtimeHint: 'UVX' }]), { command: 'uvx', args: ['mcp-x'] });
  assert.deepStrictEqual(registry._pickCommand([{ registryType: 'npm', identifier: '@acme/x' }]), { command: 'npx', args: ['-y', '@acme/x'] });
});

// ── 7. tool-call deadlines on both transports, extended by progress ───────────────────────────────────────
function httpMcpServer({ progressEveryMs = 0, answerAfterMs = 0 }) {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const rpc = JSON.parse(body || '{}');
      if (rpc.method === 'initialize') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26', capabilities: {} } })); return; }
      if (rpc.method === 'tools/list') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'slow', inputSchema: { type: 'object' } }] } })); return; }
      if (rpc.method === 'tools/call') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const token = rpc.params && rpc.params._meta && rpc.params._meta.progressToken;
        let tick = null;
        if (progressEveryMs) tick = setInterval(() => res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: 1 } })}\n\n`), progressEveryMs);
        setTimeout(() => { if (tick) clearInterval(tick); res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'done' }] } })}\n\n`); res.end(); }, answerAfterMs);
        res.on('close', () => { if (tick) clearInterval(tick); }); // the response's close (a request's fires once its body is read)
        return;
      }
      res.writeHead(202); res.end();
    });
  });
}

test('7a. HTTP: a tool call gets the 300 s default, and progress notifications push the deadline back', async () => {
  assert.strictEqual(MCP_TOOL_CALL_TIMEOUT_MS, 300000);
  const srv = httpMcpServer({ progressEveryMs: 120, answerAfterMs: 900 });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp`;
  try {
    const client = new MCPClient();
    const conn = await client.connect({ url, transport: 'http', name: 'slowhttp', initTimeoutMs: 5000 });
    const out = await client.callTool(conn.serverId, 'slow', {}, { timeoutMs: 400 });
    assert.strictEqual(out, 'done', 'a 900 ms call with progress every 120 ms survives a 400 ms deadline');
    client.disconnect(conn.serverId);
  } finally { await new Promise((r) => srv.close(r)); }
  const silent = httpMcpServer({ progressEveryMs: 0, answerAfterMs: 1200 });
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  try {
    const client = new MCPClient();
    const conn = await client.connect({ url: `http://127.0.0.1:${silent.address().port}/mcp`, transport: 'http', name: 'silenthttp', initTimeoutMs: 5000 });
    await assert.rejects(client.callTool(conn.serverId, 'slow', {}, { timeoutMs: 400 }), /timed out/, 'no progress: the deadline holds');
    client.disconnect(conn.serverId);
  } finally { await new Promise((r) => silent.close(r)); }
});

const STDIO_SERVER = `
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const every = Number(process.env.PROGRESS_MS || 0), after = Number(process.env.ANSWER_MS || 0);
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch (_) { return; }
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: {} } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'slow', inputSchema: { type: 'object' } }] } });
  if (m.method === 'tools/call') {
    const token = m.params && m.params._meta && m.params._meta.progressToken;
    let t = null;
    if (every) t = setInterval(() => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: 1 } }), every);
    setTimeout(() => { if (t) clearInterval(t); send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'done' }] } }); }, after);
  }
});
`;

test('7b. stdio: progress for the request resets its timer; a silent call still times out', async () => {
  const script = path.join(base, 'stdio-server.js');
  fs.writeFileSync(script, STDIO_SERVER);
  const client = new MCPClient();
  const c1 = await client.connect({ name: 'slowstdio', command: process.execPath, args: [script], env: { PROGRESS_MS: '120', ANSWER_MS: '900' }, initTimeoutMs: 10000 });
  assert.strictEqual(await client.callTool(c1.serverId, 'slow', {}, { timeoutMs: 400 }), 'done');
  client.disconnect(c1.serverId);
  const c2 = await client.connect({ name: 'silentstdio', command: process.execPath, args: [script], env: { PROGRESS_MS: '0', ANSWER_MS: '1200' }, initTimeoutMs: 10000 });
  await assert.rejects(client.callTool(c2.serverId, 'slow', {}, { timeoutMs: 400 }), /timed out/);
  client.disconnect(c2.serverId);
  const e = client.servers.get(c1.serverId);
  assert.ok(!e, 'disconnected');
});

test('minor. the exit error shows the LAST stderr lines of a chatty server', async () => {
  const script = path.join(base, 'noisy.js');
  fs.writeFileSync(script, `
    const noise = 'start-up noise line\\n'.repeat(4000); // ~80 KB
    process.stderr.write(noise, () => { process.stderr.write('FINAL REASON: port in use\\n', () => process.exit(3)); });
  `);
  const client = new MCPClient();
  await assert.rejects(client.connect({ name: 'noisy', command: process.execPath, args: [script], initTimeoutMs: 10000 }), (err) => {
    assert.match(err.message, /exited \(code 3\)/);
    assert.match(err.message, /FINAL REASON: port in use/, 'the tail, not the first 32 KB of noise');
    return true;
  });
});

// ── 8. a shared marketplace clone re-syncs every plugin it holds ─────────────────────────────────────────
const genv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: genv }).toString().trim();
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const skill = (n) => `---\nname: ${n}\ndescription: d\n---\nbody\n`;

test('8. updating one plugin of a shared clone re-syncs its siblings; a plugin whose clone moved under it updates on its next run', async () => {
  const r = path.join(base, 'market');
  write(path.join(r, 'plugins', 'alpha', 'skills', 'a1', 'SKILL.md'), skill('a1'));
  write(path.join(r, 'plugins', 'beta', 'skills', 'b1', 'SKILL.md'), skill('b1'));
  git(r, 'init', '-q', '-b', 'main'); git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'one');
  const sha1 = git(r, 'rev-parse', 'HEAD');
  const clone = path.join(home, 'plugins-git', '.mkt', 'market');
  assert.ok((await plugins.syncRepo(`file://${r}`, clone)).ok);
  const ia = await plugins.installPluginFromFolder({ id: 'alpha', repoDir: clone, subdir: 'plugins/alpha', url: `file://${r}#plugins/alpha`, marketplace: 'mkt' });
  const ib = await plugins.installPluginFromFolder({ id: 'beta', repoDir: clone, subdir: 'plugins/beta', url: `file://${r}#plugins/beta`, marketplace: 'mkt' });
  assert.ok(ia.ok && ib.ok, (ia.error || '') + (ib.error || ''));
  const skillsDir = process.env.AUTOBOT_SKILLS_DIR;
  assert.ok(fs.existsSync(path.join(skillsDir, 'git-beta-b1', 'SKILL.md')));
  // upstream: beta gains a skill and loses the old one; alpha changes too
  fs.rmSync(path.join(r, 'plugins', 'beta', 'skills', 'b1'), { recursive: true });
  write(path.join(r, 'plugins', 'beta', 'skills', 'b2', 'SKILL.md'), skill('b2'));
  write(path.join(r, 'plugins', 'alpha', 'skills', 'a2', 'SKILL.md'), skill('a2'));
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'two');
  const sha2 = git(r, 'rev-parse', 'HEAD');
  assert.notStrictEqual(sha1, sha2);
  const up = await plugins.updateGitPlugin('alpha');
  assert.ok(up.ok, up.error);
  assert.strictEqual(up.updated, true);
  assert.strictEqual(up.commitSha, sha2);
  assert.deepStrictEqual(up.siblings.map((s) => [s.id, s.ok, s.updated]), [['beta', true, true]], 'beta was re-synced from the moved clone');
  assert.ok(fs.existsSync(path.join(skillsDir, 'git-beta-b2', 'SKILL.md')), 'beta\'s new skill is installed');
  assert.ok(!fs.existsSync(path.join(skillsDir, 'git-beta-b1', 'SKILL.md')), 'beta\'s removed skill is gone');
  assert.ok(fs.existsSync(path.join(skillsDir, 'git-alpha-a2', 'SKILL.md')));
  const state = () => JSON.parse(fs.readFileSync(process.env.AUTOBOT_PLUGINS_FILE, 'utf8')).gitSources;
  assert.strictEqual(state().beta.commitSha, sha2, 'beta\'s state records the commit it was synced from');
  assert.strictEqual(state().beta.updateAvailable, false);
  // beta checks itself: nothing to do
  const chk = await plugins.updateGitPlugin('beta', { checkOnly: true });
  assert.strictEqual(chk.updateAvailable, false);
  // the lazy path: a plugin whose state is behind the clone (the eager re-sync was skipped) is NOT "up to date"
  const st = JSON.parse(fs.readFileSync(process.env.AUTOBOT_PLUGINS_FILE, 'utf8'));
  st.gitSources.beta.commitSha = sha1;
  fs.writeFileSync(process.env.AUTOBOT_PLUGINS_FILE, JSON.stringify(st));
  fs.rmSync(path.join(skillsDir, 'git-beta-b2'), { recursive: true, force: true });
  const chk2 = await plugins.updateGitPlugin('beta', { checkOnly: true });
  assert.strictEqual(chk2.updateAvailable, true, 'check-only reports the pending re-sync');
  assert.strictEqual(state().beta.commitSha, sha1, 'check-only does not pretend the sync happened');
  const up2 = await plugins.updateGitPlugin('beta');
  assert.ok(up2.ok, up2.error);
  assert.strictEqual(up2.updated, true);
  assert.strictEqual(state().beta.commitSha, sha2);
  assert.ok(fs.existsSync(path.join(skillsDir, 'git-beta-b2', 'SKILL.md')), 're-synced from the clone without a fetch moving it');
  // a plugin with its own clone has no siblings
  const solo = path.join(base, 'solo');
  write(path.join(solo, 'skills', 's1', 'SKILL.md'), skill('s1'));
  git(solo, 'init', '-q', '-b', 'main'); git(solo, 'add', '-A'); git(solo, 'commit', '-q', '-m', 'one');
  assert.ok((await plugins.installGitPlugin({ url: `file://${solo}`, id: 'solo' })).ok);
  write(path.join(solo, 'skills', 's2', 'SKILL.md'), skill('s2'));
  git(solo, 'add', '-A'); git(solo, 'commit', '-q', '-m', 'two');
  const us = await plugins.updateGitPlugin('solo');
  assert.ok(us.ok && us.updated);
  assert.deepStrictEqual(us.siblings, []);
});
