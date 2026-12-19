'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 10: a turn in a remote environment (SSH host / Akron remote server) must do
// its work THERE. Found on 2 Dec 2026: with an SSH host selected, a Claude Code turn
// wrote its project on the Mac, because a CLI brings its own local shell and file
// tools. Nothing here touches the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-turn-home-'));
process.env.AUTOBOT_HOME = HOME;
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(HOME, 'environments.json');

const environments = require('../electron/environments');
const remoteTurn = require('../electron/remote-turn');
const bridge = require('../electron/tool-bridge');
const cli = require('../electron/cli-runner');
const { createBridgeApprove } = require('../electron/bridge-approval');
const { createRemoteServer } = require('../electron/remote-server');
const tools = require('../electron/tools');

const rpc = (method, params, deps = {}) => bridge.handleRpc({ jsonrpc: '2.0', id: 1, method, params }, { toolDefinitions: [], ...deps });

test('Claude Code in a remote environment runs with none of its own tools', () => {
  const p = { model: 'claude-opus-5-5', cliMode: true };
  const toolsArg = (args) => { const i = args.indexOf('--tools'); return i < 0 ? null : args[i + 1]; };
  assert.equal(toolsArg(cli.buildCliInvocation('claude', p, 'build it', 'sys', { remote: true })), '');
  assert.equal(toolsArg(cli.buildCliInvocation('claude', p, 'build it', 'sys', { remote: true, workerTurn: 'solo' })), '', 'a solo turn too');
  assert.equal(toolsArg(cli.buildCliInvocation('claude', p, 'build it', 'sys', {})), null, 'on this computer its tools stay');
  assert.equal(cli.buildCliInvocation('claude', p, 'build it', 'sys', { remote: true }).filter((a) => a === '--tools').length, 1);
});

test('only CLIs that can be held to the remote host take a remote turn', () => {
  assert.equal(remoteTurn.providerWorksRemote({ model: 'claude-opus-5-5', cliMode: true }), true);
  assert.equal(remoteTurn.providerWorksRemote({ model: 'gpt-5.5', cliMode: true }), false, 'Codex runs its own shell here');
  assert.equal(remoteTurn.providerWorksRemote({ model: 'gemini-3-pro', cliMode: true }), false);
  assert.equal(remoteTurn.providerWorksRemote({ model: 'grok-4.7', apiKey: 'k', baseURL: 'https://api.x.ai/v1/' }), true, 'an API model uses Akron\'s routed tools');
});

test('the bridge approves remote tools by the run\'s mode', async () => {
  const asked = [];
  const mk = (mode, auto = false) => createBridgeApprove({ getMode: () => mode, cwd: HOME, convId: 'c', permGate: { checkConversationAllow: () => false }, promptPermission: async (n) => { asked.push(n); return 'asked'; }, send: () => {}, loadPermissions: () => ({}), autoApprove: () => auto });
  assert.equal(await mk('ask')('remote_read_file', { path: 'a' }), true, 'reading never asks');
  assert.equal(await mk('auto')('remote_bash', { command: 'ls' }), true);
  assert.equal(await mk('plan')('remote_write_file', { path: 'a', content: '' }), false);
  assert.equal(await mk('acceptEdits')('remote_edit_file', { path: 'a' }), true);
  assert.equal(await mk('acceptEdits')('remote_bash', { command: 'rm -rf x' }), 'asked');
  assert.equal(await mk('ask')('remote_write_file', { path: 'a' }), 'asked');
  assert.deepEqual(asked, ['mcp__akron__remote_bash', 'mcp__akron__remote_write_file']);
});

test('end to end against an Akron remote server: the work lands on the remote side', async (t) => {
  const remoteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-turn-srv-'));
  const localRun = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-turn-local-'));
  const srv = createRemoteServer({ port: 0, host: '127.0.0.1', token: 'remote-turn-test-token-1234567890', workspaceRoot: remoteRoot, dataDir: HOME });
  const started = await srv.start();
  assert.ok(started.ok);
  const prof = environments.saveRemoteProfile({ name: 'Test remote', url: started.url, token: 'remote-turn-test-token-1234567890', remoteCwd: remoteRoot }).profile;
  t.after(async () => {
    try { environments.setActive({ kind: 'local' }); } catch (_) {}
    try { environments.deleteRemoteProfile(prof.id); } catch (_) {}
    await srv.stop();
    fs.rmSync(remoteRoot, { recursive: true, force: true });
    fs.rmSync(localRun, { recursive: true, force: true });
  });

  // On this computer: no remote tools at all.
  assert.equal(remoteTurn.active(), null);
  assert.deepEqual((await rpc('tools/list', {}, { groups: ['remote'] })).result.tools, []);
  assert.match((await rpc('tools/call', { name: 'remote_bash', arguments: { command: 'pwd' } })).error.message, /not available/);

  environments.setActive({ kind: 'remote', id: prof.id, cwd: remoteRoot });
  const ctx = remoteTurn.active();
  assert.equal(ctx.kind, 'remote');
  assert.equal(ctx.cwd, remoteRoot);
  assert.match(remoteTurn.promptBlock(ctx), new RegExp(`project folder is ${remoteRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} on that host`));

  const listed = (await rpc('tools/list', {}, { groups: ['remote'] })).result.tools.map((x) => x.name).sort();
  assert.deepEqual(listed, ['remote_bash', 'remote_edit_file', 'remote_glob', 'remote_grep', 'remote_read_file', 'remote_write_file']);
  assert.equal(bridge.groupsOf('remote_bash')[0], 'remote');

  // A command or an edit needs the running Akron chat's approval.
  const refused = await rpc('tools/call', { name: 'remote_write_file', arguments: { path: 'x.txt', content: 'no' } }, { approve: null });
  assert.equal(refused.result.isError, true);
  assert.ok(!fs.existsSync(path.join(remoteRoot, 'x.txt')));

  const approve = async () => true;
  const w = await rpc('tools/call', { name: 'remote_write_file', arguments: { path: 'convert.js', content: 'module.exports = (c) => c * 9 / 5 + 32;\n', cwd: localRun } }, { approve });
  assert.equal(w.result.isError, false, JSON.stringify(w));
  assert.ok(fs.existsSync(path.join(remoteRoot, 'convert.js')), 'written on the remote side');
  assert.ok(!fs.existsSync(path.join(localRun, 'convert.js')), 'a cwd from this computer is ignored');
  const e = await rpc('tools/call', { name: 'remote_edit_file', arguments: { path: 'convert.js', old_string: '+ 32', new_string: '+ 32.0' } }, { approve });
  assert.equal(e.result.isError, false, JSON.stringify(e));
  const r = await rpc('tools/call', { name: 'remote_read_file', arguments: { path: 'convert.js' } });
  assert.match(r.result.content[0].text, /^\s*1\t.*\+ 32\.0;/);
  const b = await rpc('tools/call', { name: 'remote_bash', arguments: { command: 'node -e "console.log(require(\'./convert.js\')(100))"' } }, { approve });
  assert.match(b.result.content[0].text, /212/);

  // Akron's own model path: the run's local folder is not sent to the remote host.
  const pwd = await tools.runTool('bash', { command: 'pwd' }, { cwd: localRun });
  assert.equal(fs.realpathSync(String(pwd.content).trim()), fs.realpathSync(remoteRoot));
});

test('the MCP config of a remote Claude turn always carries the remote tools', async (t) => {
  const st = await bridge.start({ home: HOME, runTool: async () => '', toolDefinitions: [] });
  if (!st) return t.skip('no free tool-bridge port on this machine');
  t.after(() => bridge.stop());
  const cfg = JSON.parse(fs.readFileSync(cli.writeIsolatedMcpConfigFile({ mcpServers: {}, prompt: 'make a folder', remote: true }), 'utf8'));
  assert.match(cfg.mcpServers.akron.url, /\?groups=remote$/);
  const plain = JSON.parse(fs.readFileSync(cli.writeIsolatedMcpConfigFile({ mcpServers: {}, prompt: 'make a folder' }), 'utf8'));
  assert.equal(plain.mcpServers.akron, undefined, 'on this computer an ordinary prompt gets no bridge');
});
