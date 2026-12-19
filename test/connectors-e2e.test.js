'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Connectors end to end:
//   1. every curated connector is runnable (endpoint / stdio command / built-in)
//      or explicitly `available: false` with a reason — the UI never pretends;
//   2. the "Docker" connector starts through Akron's own MCP client code path
//      (catalog -> connector-runtime -> MCPClient), answers initialize +
//      tools/list, and a read-only `list_containers` call returns the real
//      running containers;
//   3. "Docker MCP Toolkit" (docker mcp gateway run) comes up the same way;
//   4. the tools reach agents: Akron's own loop (mcp__<server>__<tool>) and the
//      MCP config written for subscription CLI turns.
// Docker parts skip when docker / uvx / a running daemon are missing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-conn-e2e-'));
process.env.AUTOBOT_PLUGINS_FILE = path.join(tmpRoot, 'plugins.json');

const catalog = require('../electron/connector-catalog');
const plugins = require('../electron/plugins');
const runtime = require('../electron/connector-runtime');
const { MCPClient, isValidMcpConnectorConfig } = require('../electron/mcp');

function has(cmd, args) {
  try { execFileSync(cmd, args, { stdio: 'ignore', timeout: 20000 }); return true; } catch (_) { return false; }
}
function runningContainers() {
  try {
    return execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8', timeout: 20000 }).split('\n').map((s) => s.trim()).filter(Boolean);
  } catch (_) { return null; }
}

// ---------------------------------------------------------------- unit ----
test('every curated connector is runnable or explicitly available:false', () => {
  const connectors = catalog.CATALOG.filter((e) => e.type === 'connector');
  assert.ok(connectors.length >= 470);
  const bad = [];
  for (const e of connectors) {
    const runnable = !!(e.builtIn || (e.endpoint && e.endpoint.url) || (e.command && e.command.command));
    if (runnable && e.available === false) bad.push(e.id + ': runnable but marked unavailable');
    if (!runnable && !(e.available === false && /not available yet/i.test(e.unavailableReason || ''))) bad.push(e.id + ': neither runnable nor marked');
  }
  assert.deepStrictEqual(bad, []);
  const runnable = connectors.filter((e) => e.available !== false).length;
  assert.ok(runnable >= 150, `expected >= 150 runnable connectors, got ${runnable}`);
});

test('resolved servers are well formed and pass the MCP config validator', () => {
  for (const [id, res] of Object.entries(catalog.RESOLVED)) {
    const e = catalog.BY_ID.get(id);
    assert.ok(e, `RESOLVED.${id} has no catalog row`);
    if (res.url) {
      assert.match(res.url, /^https:\/\//, id);
      assert.ok(e.endpoint || e.command, id);
    } else {
      assert.ok(e.command && typeof e.command.command === 'string' && Array.isArray(e.command.args), `${id}: command must be { command, args }`);
      const built = runtime.buildConnectConfig(e, { secret: runtime.needsSecret(e) ? '/tmp/x' : '' });
      assert.ok(built.ok, `${id}: ${built.reason}`);
      assert.ok(isValidMcpConnectorConfig(built.cfg), `${id}: rejected by isValidMcpConnectorConfig`);
      assert.ok(!built.cfg.args.some((a) => a.includes('{{')), `${id}: unfilled placeholder`);
    }
  }
});

test('connector-runtime fills secrets, env and stable server ids', () => {
  const pg = runtime.buildConnectConfig(catalog.BY_ID.get('postgres'));
  assert.strictEqual(pg.ok, false);
  assert.match(pg.needsValue, /PostgreSQL/);
  const pg2 = runtime.buildConnectConfig(catalog.BY_ID.get('postgres'), { secret: 'postgresql://u:p@localhost/db' });
  assert.deepStrictEqual(pg2.cfg.args.slice(-1), ['postgresql://u:p@localhost/db']);
  const pc = runtime.buildConnectConfig(catalog.BY_ID.get('pinecone'), { secret: 'k1' });
  assert.strictEqual(pc.cfg.env.PINECONE_API_KEY, 'k1');
  const maps = runtime.buildConnectConfig(catalog.BY_ID.get('google-maps'), { secret: 'g1' });
  assert.deepStrictEqual(maps.cfg.headers, { 'x-goog-api-key': 'g1' });
  assert.strictEqual(runtime.serverIdFor('docker-mcp-toolkit'), 'docker_mcp_toolkit');
  assert.strictEqual(runtime.buildConnectConfig(catalog.BY_ID.get('gkeep')).ok, false);
});

test('catalog-only rows cannot be installed; runnable ones can', () => {
  const r = plugins.install('gkeep');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Not available yet/);
  assert.strictEqual(plugins.getEntry('gkeep').available, false);
  assert.strictEqual(plugins.install('docker').ok, true);
  plugins.uninstall('docker');
});

test('CLI MCP config server names are sanitized ("Docker MCP Toolkit" -> "Docker-MCP-Toolkit")', () => {
  const c = new MCPClient();
  c.servers.set('docker_mcp_toolkit', { type: 'stdio', exited: false, name: 'Docker MCP Toolkit', rawConfig: { command: 'docker', args: ['mcp', 'gateway', 'run'] } });
  const map = c.getHealthyMcpServersMap();
  assert.deepStrictEqual(Object.keys(map), ['Docker-MCP-Toolkit']);
});

// ----------------------------------------------------------------- e2e ----
const dockerOk = has('docker', ['info', '--format', '{{.ServerVersion}}']);
const uvxOk = has('uvx', ['--version']);
const dockerMcpOk = dockerOk && has('docker', ['mcp', 'version']);

test('Docker connector: initialize + tools/list + read-only list_containers return the real containers', { skip: !(dockerOk && uvxOk) && 'docker daemon or uvx not available', timeout: 240000 }, async () => {
  const expected = runningContainers();
  const mcp = new MCPClient();
  try {
    // Same path the app takes after a restart: installed connector -> live server.
    assert.strictEqual(plugins.install('docker').ok, true);
    const results = await runtime.reconnectInstalled(mcp, plugins, null, { waitMs: 200000 });
    const mine = results.find((x) => x.id === 'docker');
    assert.ok(mine && mine.ok, 'docker connector failed to start: ' + JSON.stringify(results));
    const srv = mcp.servers.get('docker');
    assert.ok(srv && !srv.exited, 'docker server is live under id "docker"');
    const names = srv.fullTools.map((t) => t.name);
    for (const t of ['list_containers', 'list_images', 'fetch_container_logs']) assert.ok(names.includes(t), `tools/list lacks ${t}: ${names.join(', ')}`);

    // (a) Akron's own agent loop: main.js exposes mcp__<serverId>__<tool> and
    // dispatches through this exact regex + callTool.
    const toolName = `mcp__docker__list_containers`;
    const m = /^mcp__(\w+?)__(.+)$/.exec(toolName);
    assert.deepStrictEqual([m[1], m[2]], ['docker', 'list_containers']);
    const out = await mcp.callTool(m[1], m[2], { all: false });
    const text = typeof out === 'string' ? out : out.content;
    for (const name of expected) assert.ok(text.includes(name), `list_containers output lacks running container ${name}`);
    const imgs = await mcp.callTool('docker', 'list_images', {});
    assert.ok(String(typeof imgs === 'string' ? imgs : imgs.content).length > 2, 'list_images returned something');

    // (b) Subscription CLI turns: the MCP config Akron writes for the CLI.
    const map = mcp.getHealthyMcpServersMap();
    assert.ok(map.Docker, 'Docker in CLI MCP config: ' + Object.keys(map).join(','));
    assert.strictEqual(map.Docker.command, 'uvx');
    assert.deepStrictEqual(map.Docker.args, ['mcp-server-docker']);
    assert.strictEqual(map.Docker.env, undefined, 'no inherited process env leaks into the config file');
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const autoSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'mcp-autoconnect.js'), 'utf8');
    assert.ok(src.includes("createAutoConnect({ mcp, rea, store, app, pluginsDir, secretstore })") && autoSrc.includes('cr.reconnectInstalled(mcp, pluginsDir, secretstore)'), 'autoConnectMcp brings installed connectors up');
    assert.ok(/for \(const t of entry\.fullTools \|\| \[\]\)[\s\S]{0,80}mcp__\$\{sid\}__\$\{t\.name\}/.test(src), 'main.js still turns fullTools into mcp__ tools');
  } finally {
    mcp.disconnectAll();
    plugins.uninstall('docker');
  }
});

test('Docker MCP Toolkit connector: gateway answers initialize + tools/list', { skip: !dockerMcpOk && '`docker mcp` not available', timeout: 120000 }, async (t) => {
  const mcp = new MCPClient();
  try {
    let info;
    try { info = await runtime.connectEntry(mcp, plugins.getEntry('docker-mcp-toolkit')); }
    catch (e) {
      // The MCP Toolkit gateway lives in Docker Desktop; another engine (colima, OrbStack) has the CLI but not the gateway.
      if (/Docker Desktop is not running/i.test(String(e && e.message))) { t.skip('Docker Desktop is not running'); return; }
      throw e;
    }
    assert.strictEqual(info.serverId, 'docker_mcp_toolkit');
    assert.ok(Array.isArray(info.tools));
    // With Docker's `dynamic-tools` feature on (the default) the gateway serves
    // mcp-find / mcp-add; servers enabled in Docker Desktop add their own tools.
    let dynamic = true;
    try { dynamic = /dynamic-tools\s+enabled/.test(execFileSync('docker', ['mcp', 'feature', 'ls'], { encoding: 'utf8', timeout: 20000 })); } catch (_) {}
    if (dynamic) assert.ok(info.tools.some((t) => t.name === 'mcp-find'), 'gateway tools: ' + info.tools.map((t) => t.name).join(', '));
  } finally {
    mcp.disconnectAll();
  }
});
