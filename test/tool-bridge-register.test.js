require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 4 Dec hand test: a second Akron copy (a test copy with its own data folder) took the "akron" entry in
// the Antigravity and Codex CLIs' global settings, so the first copy's CLI turns reached the wrong
// bridge. The entry is now checked before each CLI turn and pointed back only when it points elsewhere.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bridge = require('../electron/tool-bridge');

test('entry check, re-pointing only when needed, one CLI call at a time', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tb-'));
  try {
    const st = await bridge.start({ home, runTool: async () => '', toolDefinitions: [] });
    assert.ok(st && st.url);
    const files = { agy: path.join(home, 'gem', 'mcp_config.json'), codex: path.join(home, 'codex', 'config.toml') };
    fs.mkdirSync(path.dirname(files.agy), { recursive: true });
    fs.mkdirSync(path.dirname(files.codex), { recursive: true });
    // another copy's bridge is registered
    fs.writeFileSync(files.agy, JSON.stringify({ mcpServers: { akron: { serverUrl: 'http://127.0.0.1:65000/mcp', headers: { Authorization: 'Bearer other' } }, rea: { command: 'x' } } }));
    fs.writeFileSync(files.codex, '[mcp_servers.rea]\ncommand = "x"\n\n[mcp_servers.akron]\nurl = "http://127.0.0.1:65000/mcp"\nbearer_token_env_var = "AKRON_BRIDGE_TOKEN"\n');
    const calls = [];
    // a fake CLI that writes its config the way `mcp add` does
    const execFile = (bin, args, _o, cb) => {
      calls.push([path.basename(bin), ...args.map((a) => (a.startsWith('Authorization: Bearer ') ? 'Authorization: Bearer <token>' : a))]);
      if (bin.endsWith('agy') && args[1] === 'add') {
        const j = JSON.parse(fs.readFileSync(files.agy, 'utf8'));
        j.mcpServers.akron = { serverUrl: args[5], headers: { Authorization: args[3].replace(/^Authorization: /, '') } };
        fs.writeFileSync(files.agy, JSON.stringify(j));
      }
      if (bin.endsWith('codex') && args[1] === 'remove') fs.writeFileSync(files.codex, fs.readFileSync(files.codex, 'utf8').replace(/\[mcp_servers\.akron\][\s\S]*$/, ''));
      if (bin.endsWith('codex') && args[1] === 'add') fs.appendFileSync(files.codex, `[mcp_servers.akron]\nurl = "${args[4]}"\nbearer_token_env_var = "AKRON_BRIDGE_TOKEN"\n`);
      setImmediate(() => cb(null));
    };
    assert.strictEqual(bridge.entryPointsHere('agy', files.agy), false);
    const [a1, a2] = await Promise.all([bridge.ensureRegistered('agy', '/x/agy', { execFile, files }), bridge.ensureRegistered('agy', '/x/agy', { execFile, files })]);
    assert.ok(a1 && a2);
    // Hunt 42: the entry is written to the file (0600), never by `agy mcp add --header` (the token showed in `ps`).
    assert.strictEqual(calls.filter((c) => c[0] === 'agy').length, 0, 'no agy command line carries the token');
    assert.ok(bridge.entryPointsHere('agy', files.agy));
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(files.agy).mode & 0o777, 0o600);
    assert.ok(JSON.parse(fs.readFileSync(files.agy, 'utf8')).mcpServers.rea, 'other servers are kept');
    assert.ok(await bridge.ensureRegistered('agy', '/x/agy', { execFile, files }));
    assert.strictEqual(calls.length, 0, 'already pointing here: no CLI call');
    assert.ok(await bridge.ensureRegistered('codex', '/x/codex', { execFile, files }));
    assert.deepStrictEqual(calls.map((c) => c.slice(0, 3)), [['codex', 'mcp', 'remove'], ['codex', 'mcp', 'add']]);
    assert.ok(bridge.entryPointsHere('codex', files.codex));
    assert.match(fs.readFileSync(files.codex, 'utf8'), /\[mcp_servers\.rea\]/);
    assert.strictEqual(await bridge.ensureRegistered('agy', '', { execFile, files }), false, 'no CLI, nothing to do');
    const reg = await bridge.registerPersistent({ execFile, agyBin: '/x/agy', codexBin: '/x/codex', files });
    // Owner's Windows 11 report (9 Dec 2026): start-up no longer keeps a global Codex entry; it removes
    // the one an older Akron wrote (Codex turns name the bridge per run with -c overrides).
    assert.deepStrictEqual(reg, ['antigravity']);
    assert.deepStrictEqual(calls[2], ['codex', 'mcp', 'remove', 'akron']);
    assert.strictEqual(bridge.entryUrl('codex', files.codex), '', 'the global Codex entry is gone');
    assert.strictEqual(calls.length, 3, 'start-up registration also checks first');
    // At start-up a copy leaves an entry that names another RUNNING copy's bridge alone…
    fs.writeFileSync(files.agy, JSON.stringify({ mcpServers: { akron: { serverUrl: 'http://127.0.0.1:65001/mcp', headers: { Authorization: 'Bearer other' } } } }));
    assert.strictEqual(bridge.entryUrl('agy', files.agy), 'http://127.0.0.1:65001/mcp');
    assert.deepStrictEqual(await bridge.registerPersistent({ execFile, agyBin: '/x/agy', files, alive: async () => true }), []);
    assert.strictEqual(calls.length, 3, 'another running copy keeps it');
    assert.strictEqual(bridge.entryUrl('agy', files.agy), 'http://127.0.0.1:65001/mcp');
    // …but takes one whose bridge is gone (that copy quit).
    assert.deepStrictEqual(await bridge.registerPersistent({ execFile, agyBin: '/x/agy', files, alive: async () => false }), ['antigravity']);
    assert.strictEqual(calls.length, 3, 'written to the file, no CLI call');
    assert.ok(bridge.entryPointsHere('agy', files.agy));
    assert.strictEqual(await bridge.bridgeAlive(st.url), true, 'this copy\'s own bridge answers');
    assert.strictEqual(await bridge.bridgeAlive('http://127.0.0.1:1/mcp'), false);
    assert.strictEqual(await bridge.bridgeAlive('https://example.com/mcp'), false, 'only local bridges');
    const cli = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
    assert.match(cli, /require\('\.\/tool-bridge'\)\.ensureRegistered\('agy', binToRun\)/, 'checked before every Antigravity turn (Codex turns carry their own address)');
  } finally {
    bridge.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
