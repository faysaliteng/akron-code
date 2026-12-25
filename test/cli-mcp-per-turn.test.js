'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand tests 4-5 Dec: with two Akron copies on one Mac (the owner's app and a demo / test copy), each
// Codex / Antigravity turn re-pointed the ONE global "akron" MCP entry (~/.codex/config.toml,
// ~/.gemini/config/mcp_config.json) at its own bridge, so the other copy's turns reached the wrong
// Akron (wrong tools, wrong token). Now a Codex turn names its own copy's bridge with `-c` overrides,
// and only the primary copy ever writes the global entries; a demo copy's agy turns block the akron
// tools instead of reaching the owner's copy (agy has no per-run MCP option).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bridge = require('../electron/tool-bridge');
const cliRunner = require('../electron/cli-runner');

const CWD = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mcp-turn-'));

function captureLogs() {
  const out = [];
  const saved = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    saved[k] = console[k];
    console[k] = (...a) => { out.push(a.map(String).join(' ')); };
  }
  return { out, restore: () => Object.assign(console, saved) };
}

function settingsOf(args) {
  const i = args.indexOf('--settings');
  return i >= 0 ? JSON.parse(args[i + 1]) : null;
}

test('isPrimaryCopy: default folders yes; own AUTOBOT_HOME, own user-data-dir or AKRON_BRIDGE_PORT no', () => {
  const home = '/Users/x';
  assert.strictEqual(bridge.isPrimaryCopy({ env: { HOME: home }, homeDir: home }), true);
  assert.strictEqual(bridge.isPrimaryCopy({ env: { HOME: home, AUTOBOT_HOME: '/Users/x/.autobot' }, homeDir: home }), true);
  assert.strictEqual(bridge.isPrimaryCopy({ env: { HOME: home, AUTOBOT_HOME: '/Users/x/akron-demo/.autobot' }, homeDir: home }), false);
  assert.strictEqual(bridge.isPrimaryCopy({ env: { HOME: home, AKRON_BRIDGE_PORT: '8866' }, homeDir: home }), false);
  const def = '/Users/x/Library/Application Support/Akron Code';
  assert.strictEqual(bridge.isPrimaryCopy({ env: { HOME: home }, homeDir: home, userData: def, defaultUserData: def }), true);
  assert.strictEqual(bridge.isPrimaryCopy({ env: { HOME: home }, homeDir: home, userData: '/tmp/akron-demo-ud', defaultUserData: def }), false);
});

test('each Codex turn names this copy\'s bridge with -c overrides; the token is never in args or logs', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mcp-turn-home-'));
  const logs = captureLogs();
  try {
    bridge.setPrimaryCopy(null);
    const st = await bridge.start({ home, runTool: async () => '', toolDefinitions: [] });
    assert.ok(st && st.url && st.token);
    const expect = [
      '-c', `mcp_servers.akron.url="${st.url}"`,
      '-c', 'mcp_servers.akron.bearer_token_env_var="AKRON_BRIDGE_TOKEN"',
      '-c', 'mcp_servers.akron.default_tools_approval_mode="approve"',
      '-c', 'mcp_servers.akron.tool_timeout_sec=600',
    ];
    // no ~/.codex/config.toml at all: the override alone is a complete server entry
    assert.ok(!fs.existsSync(bridge.cliConfigFiles().codex));
    assert.deepStrictEqual(bridge.codexMcpArgs(), expect);
    const exec = cliRunner.buildCliInvocation('codex', { model: 'gpt-5.5' }, 'open example.com in the browser', '', { cwd: CWD, bin: '/usr/local/bin/codex', permissions: 'auto' });
    const i = exec.indexOf('-c');
    const own = expect.map((x) => x.replace(st.url, `${st.url}?groups=core,plan`)); // a person's own turn: the core tools and the plan list
    assert.deepStrictEqual(exec.slice(i, i + expect.length), own, 'codex exec carries the overrides');
    const warm = cliRunner.warmSpecForKind('codex', '/usr/local/bin/codex', { model: 'gpt-5.5' }, { cwd: CWD, permissions: 'auto' });
    assert.ok(warm && warm.protocol === 'codex-stdin');
    assert.ok(warm.args.join('\n').includes(expect.join('\n')), 'the stdin form too');
    for (const args of [exec, warm.args]) assert.ok(!args.join(' ').includes(st.token), 'no token on the command line');
    // the token reaches Codex through the env var the override names
    assert.deepStrictEqual(bridge.bridgeEnv(), { AKRON_BRIDGE_TOKEN: st.token });
    // A demo copy gets ITS OWN address too, whatever the global entry says.
    fs.mkdirSync(path.dirname(bridge.cliConfigFiles().codex), { recursive: true });
    fs.writeFileSync(bridge.cliConfigFiles().codex, '[mcp_servers.akron]\nurl = "http://127.0.0.1:65000/mcp"\nbearer_token_env_var = "AKRON_BRIDGE_TOKEN"\n');
    bridge.setPrimaryCopy(false);
    assert.deepStrictEqual(bridge.codexMcpArgs(), expect);
    // the app-server form uses the same helper
    assert.ok(fs.readFileSync(path.join(__dirname, '..', 'electron', 'codex-app-server.js'), 'utf8').includes("['app-server', ...require('./tool-bridge').codexMcpArgs(undefined, undefined, ['plan'], convId)]"));
  } finally {
    logs.restore();
    bridge.stop();
    bridge.setPrimaryCopy(null);
    try { fs.rmSync(bridge.cliConfigFiles().codex, { force: true }); } catch (_) {}
    fs.rmSync(home, { recursive: true, force: true });
  }
  const st = bridge._state();
  assert.strictEqual(st, null);
  assert.ok(!logs.out.some((l) => /[0-9a-f]{64}/.test(l)), 'nothing that looks like the token was logged');
});

test('a non-primary copy never writes the global Codex / Antigravity files, and its agy turns block akron tools', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mcp-turn-home-'));
  const files = bridge.cliConfigFiles(); // inside the sealed HOME
  const calls = [];
  // a fake CLI that writes its config the way `mcp add` does
  const execFile = (bin, args, _o, cb) => {
    calls.push([path.basename(bin), ...args.slice(0, 2)]);
    const f = bin.endsWith('agy') ? files.agy : files.codex;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'written');
    setImmediate(() => cb(null));
  };
  const logs = captureLogs();
  let token = '';
  try {
    const st = await bridge.start({ home, runTool: async () => '', toolDefinitions: [] });
    token = st.token;
    bridge.setPrimaryCopy(false);
    assert.strictEqual(bridge.isPrimary(), false);
    assert.deepStrictEqual(await bridge.registerPersistent({ execFile, agyBin: '/x/agy', codexBin: '/x/codex', files, alive: async () => false }), []);
    assert.strictEqual(await bridge.ensureRegistered('agy', '/x/agy', { execFile, files }), false);
    assert.strictEqual(await bridge.ensureRegistered('codex', '/x/codex', { execFile, files }), false);
    assert.deepStrictEqual(calls, [], 'no `mcp add` / `mcp remove` from a demo copy');
    assert.ok(!fs.existsSync(files.agy), 'no ~/.gemini/config/mcp_config.json written');
    assert.ok(!fs.existsSync(files.codex), 'no ~/.codex/config.toml written');
    // Its Antigravity turns cannot reach another copy's bridge through the global entry.
    assert.deepStrictEqual(settingsOf(bridge.agyBridgeSettingsArgs()), { permissions: { deny: ['mcp(akron/*)'] } });
    const agy = cliRunner.buildCliInvocation('antigravity', { model: 'gemini-4-neon-high' }, 'open the browser', '', { cwd: CWD, bin: '/usr/local/bin/agy', permissions: 'ask' });
    assert.deepStrictEqual(settingsOf(agy), { permissions: { deny: ['mcp(akron/*)'] } });
    // …unless the entry already names this copy's own bridge.
    fs.mkdirSync(path.dirname(files.agy), { recursive: true });
    fs.writeFileSync(files.agy, JSON.stringify({ mcpServers: { akron: { serverUrl: st.url, headers: { Authorization: 'Bearer ' + st.token } } } }));
    assert.deepStrictEqual(settingsOf(bridge.agyBridgeSettingsArgs()), { permissions: { allow: ['mcp(akron/*)'] } });
    fs.rmSync(files.agy, { force: true });
    // The primary copy keeps the Antigravity entry (agy has no per-run option); Codex gets no global
    // entry any more (owner's Windows 11 report, 9 Dec 2026), its turns name the bridge per run.
    bridge.setPrimaryCopy(true);
    assert.deepStrictEqual(settingsOf(bridge.agyBridgeSettingsArgs()), { permissions: { allow: ['mcp(akron/*)'] } });
    await bridge.registerPersistent({ execFile, agyBin: '/x/agy', codexBin: '/x/codex', files, alive: async () => false });
    // Hunt 42: the primary writes the Antigravity entry to the file itself (no `agy mcp add --header`, whose token showed in `ps`).
    assert.deepStrictEqual(calls, []);
    assert.ok(bridge.entryPointsHere('agy', files.agy), 'the primary copy wrote the Antigravity entry');
  } finally {
    logs.restore();
    bridge.stop();
    bridge.setPrimaryCopy(null);
    fs.rmSync(files.agy, { force: true });
    fs.rmSync(files.codex, { force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
  assert.ok(token && !logs.out.some((l) => l.includes(token)), 'the token was never logged');
});

test('no bridge here: a demo copy switches the global Codex entry off for the turn; the primary only approves it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mcp-turn-cfg-'));
  const file = path.join(dir, 'config.toml');
  try {
    assert.strictEqual(bridge._state(), null);
    bridge.setPrimaryCopy(false);
    assert.deepStrictEqual(bridge.codexMcpArgs(file), [], 'no entry, nothing');
    fs.writeFileSync(file, '[mcp_servers.akron]\nurl = "http://127.0.0.1:8767/mcp"\nbearer_token_env_var = "AKRON_BRIDGE_TOKEN"\n');
    assert.deepStrictEqual(bridge.codexMcpArgs(file), ['-c', 'mcp_servers.akron.enabled=false']);
    bridge.setPrimaryCopy(true);
    assert.deepStrictEqual(bridge.codexMcpArgs(file), ['-c', 'mcp_servers.akron.default_tools_approval_mode="approve"']);
  } finally {
    bridge.setPrimaryCopy(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('source: per-turn global re-pointing is for Antigravity of the primary copy only; start-up decides the copy', () => {
  const cli = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.ok(!/ensureRegistered\(bk,/.test(cli), 'Codex turns no longer rewrite ~/.codex/config.toml');
  assert.match(cli, /ensureRegistered\('agy', binToRun\)/);
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
  assert.match(ipc, /bridge\.setPrimaryCopy\(bridge\.isPrimaryCopy\(\{ userData: app\.getPath\('userData'\)/);
});
