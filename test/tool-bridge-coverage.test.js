'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 4: the bridge set is generated from toolDefinitions minus an explicit deny list.
// This test FAILS when a tool is added to Akron without deciding whether a CLI may use it:
// put it in tool-bridge.js DENY (with the reason) or give it a group in GROUP_OF / GROUP_PATTERNS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bridge = require('../electron/tool-bridge');
const { toolDefinitions } = require('../electron/tools');

const call = (name, args = {}, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

test('every Akron tool is either bridged with a group or explicitly denied', () => {
  const unclassified = toolDefinitions.map((d) => d.name).filter((n) => !bridge.isDenied(n) && !bridge.explicitGroupsOf(n));
  assert.deepEqual(unclassified, [], `New tool(s) not classified for the CLI bridge: ${unclassified.join(', ')}. `
    + 'Add each to DENY in electron/tool-bridge.js (with the reason) or give it a group in GROUP_OF.');
  const both = toolDefinitions.map((d) => d.name).filter((n) => bridge.isDenied(n) && bridge.explicitGroupsOf(n));
  assert.deepEqual(both, [], 'a tool is both denied and grouped');
});

test('the deny list names only tools that exist (no stale entries)', () => {
  const names = new Set(toolDefinitions.map((d) => d.name));
  const stale = Object.values(bridge.DENY).flat().filter((n) => !names.has(n));
  assert.deepEqual(stale, []);
  for (const re of bridge.DENY_PATTERNS) assert.ok(toolDefinitions.some((d) => re.test(d.name)), `pattern ${re} matches no tool`);
});

test('bridged = defined minus denied; shell and file tools never are', () => {
  for (const d of toolDefinitions) {
    if (d.name === 'Swarm') continue; // turn-gated, below
    if (/^mcp__computer__swoopdive/.test(d.name)) continue; // only where SwoopDive can run (test/swoopdive-chat-tool.test.js)
    assert.equal(bridge.ALLOW(d.name), !bridge.isDenied(d.name), d.name);
  }
  for (const n of ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'NotebookEdit', 'Glob', 'Grep', 'Task', 'mcp__workspace__bash', 'mcp__chrome__evaluate', 'CronCreate']) {
    assert.equal(bridge.ALLOW(n), false, n);
  }
  for (const n of ['Artifact', 'mcp__visualize__visualize', 'mcp__terminal__run_in_terminal', 'Jira', 'Linear', 'ParadevTasks', 'ParadevWorkspaces',
    'plugins__install', 'mcp-registry__search_mcp_registry', 'rea', 'mcp__secrets__request_secret', 'ShadowCheck', 'SetGoal', 'NotebookRead', 'delete_skill', 'ReadDocument']) {
    assert.equal(bridge.ALLOW(n), true, n);
  }
});

test('Swarm (paid frontier models) is bridged only for a turn where the user switched it on', () => {
  assert.equal(bridge.ALLOW('Swarm'), false, 'no bound turn');
  let unbind = bridge.bindApprover('t-off', async () => true, '/tmp', { swarm: false });
  assert.equal(bridge.ALLOW('Swarm'), false);
  unbind();
  unbind = bridge.bindApprover('t-on', async () => true, '/tmp', { swarm: true });
  try {
    assert.equal(bridge.ALLOW('Swarm'), true);
    assert.ok(bridge.bridgeTools(toolDefinitions, ['swarm']).some((t) => t.name === 'Swarm'));
  } finally { unbind(); }
  assert.equal(bridge.needsApproval('Swarm'), true);
});

test('risky new tools ask first; reads do not', () => {
  for (const n of ['mcp__terminal__run_in_terminal', 'mcp__terminal__open_terminal_tab', 'plugins__install', 'plugins__uninstall', 'delete_skill', 'mcp__secrets__request_secret']) {
    assert.equal(bridge.needsApproval(n), true, n);
  }
  for (const n of ['mcp__terminal__read_terminal', 'Artifact', 'ShadowCheck', 'NotebookRead', 'plugins__search_plugins', 'ReadDocument']) {
    assert.equal(bridge.needsApproval(n), false, n);
  }
  assert.equal(bridge.needsApproval('Jira', { action: 'search' }), false);
  assert.equal(bridge.needsApproval('Jira', { action: 'create' }), true);
  assert.equal(bridge.needsApproval('ParadevWorkspaces', { action: 'delete' }), true);
  assert.equal(bridge.needsApproval('ParadevTasks', { action: 'list' }), false);
  assert.equal(bridge.needsApproval('rea', { query: 'apk' }), false);
  assert.equal(bridge.needsApproval('rea', { tool: 'open_binary' }), true);
});

test('a CLI that names no groups gets the core set; opt-in groups only when the request names them', () => {
  const core = bridge.bridgeTools(toolDefinitions).map((t) => t.name);
  assert.ok(core.includes('ext_browser') && core.includes('CodebaseSearch'));
  for (const n of ['Artifact', 'Jira', 'rea', 'ReadDocument', 'plugins__install']) assert.ok(!core.includes(n), n + ' is opt-in');
  assert.ok(bridge.bridgeTools(toolDefinitions, ['artifact']).some((t) => t.name === 'Artifact'));
  const both = bridge.bridgeTools(toolDefinitions, ['core', 'docs']).map((t) => t.name);
  assert.ok(both.includes('ReadDocument') && both.includes('ext_browser'));
  assert.ok(bridge.bridgeGroupsFor('read the quarterly report PDF').includes('docs'));
  assert.ok(bridge.bridgeGroupsFor('open the JIRA ticket ABC-1').includes('tracker'));
  assert.ok(bridge.bridgeGroupsFor('draw a mermaid diagram of the flow').includes('artifact'));
  assert.ok(bridge.bridgeGroupsFor('decompile this apk').includes('rea'));
  assert.ok(!bridge.bridgeGroupsFor('use a linear search over the array').includes('tracker'), 'linear the word is not Linear');
  assert.ok(!bridge.bridgeGroupsFor('implement binary search').includes('rea'));
  assert.equal(bridge.promptWantsBridge('summarize this pdf for me'), true);
  assert.deepEqual(bridge.optInGroupsFor('build a responsive landing page'), []);
});

test('tools that need the chat get it from the bound turn: an Artifact is written and shown, the terminal is the IDE one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bridge-turn-'));
  const events = [];
  const shell = { list: async () => [{ id: 't1', running: true, cwd: dir }] };
  const { runTool } = require('../electron/tools');
  const unbind = bridge.bindApprover('turn-art', async () => true, dir, { emit: (e) => events.push(e), shell });
  try {
    const out = await bridge.handleRpc(call('Artifact', { name: 'page', language: 'html', content: '<h1>hi</h1>' }), { runTool, toolDefinitions });
    assert.equal(out.result.isError, false);
    assert.equal(fs.readFileSync(path.join(dir, 'page.html'), 'utf8'), '<h1>hi</h1>');
    assert.ok(events.some((e) => e.type === 'artifact' && e.name === 'page.html'));
    assert.ok(events.some((e) => e.type === 'preview'));
    // An existing file is never overwritten: the second one goes under .autobot/artifacts.
    await bridge.handleRpc(call('Artifact', { name: 'page', language: 'html', content: 'v2' }, 2), { runTool, toolDefinitions });
    assert.equal(fs.readFileSync(path.join(dir, 'page.html'), 'utf8'), '<h1>hi</h1>');
    assert.equal(fs.readFileSync(path.join(dir, '.autobot', 'artifacts', 'page.html'), 'utf8'), 'v2');
    const tabs = await bridge.handleRpc(call('mcp__terminal__list_terminal_tabs', {}, 3), { runTool, toolDefinitions });
    assert.match(tabs.result.content[0].text, /t1 \[running\]/);
    const goal = await bridge.handleRpc(call('SetGoal', { goal: 'ship it' }, 4), { runTool, toolDefinitions });
    assert.match(goal.result.content[0].text, /Goal updated/);
    assert.ok(events.some((e) => e.type === 'goal' && e.goal === 'ship it'));
  } finally { unbind(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('artifactTarget never leaves the project folder', () => {
  const { artifactTarget } = require('../electron/bridge-turn');
  const t = artifactTarget({ name: '../../etc/x.txt' }, '/p/proj');
  assert.equal(t.filePath, path.join('/p/proj', '.autobot', 'artifacts', 'x.txt'));
  assert.equal(artifactTarget({ name: 'a.md' }, '/p/proj', { plan: true }).storedRelName, '.autobot/artifacts/a.md');
});

test('Codex carries the opt-in groups a request names; plain requests keep the core url', () => {
  const s = { url: 'http://127.0.0.1:8767/mcp', token: 'x'.repeat(40) };
  assert.ok(bridge.codexMcpArgs('/nope', s).includes('mcp_servers.akron.url="http://127.0.0.1:8767/mcp"'));
  assert.ok(bridge.codexMcpArgs('/nope', s, ['docs', 'tracker']).includes('mcp_servers.akron.url="http://127.0.0.1:8767/mcp?groups=core,docs,tracker"'));
  assert.ok(!bridge.codexMcpArgs('/nope', s, ['docs']).join(' ').includes(s.token), 'the token is never on the command line');
});

test('OpenCode gets the bridge per run through OPENCODE_CONFIG_CONTENT; the token stays in the env', () => {
  const s = { url: 'http://127.0.0.1:8767/mcp', token: 'y'.repeat(40) };
  assert.deepEqual(bridge.opencodeBridgeEnv('refactor the parser', {}, s), {}, 'no bridge for a request that needs none');
  assert.deepEqual(bridge.opencodeBridgeEnv('open https://example.com', {}, null), {}, 'no bridge running');
  const own = JSON.stringify({ model: 'a/b', mcp: { servers: { mine: { type: 'local', command: ['x'] } } }, permissions: [{ action: 'bash', resource: '*', effect: 'ask' }] });
  const env = bridge.opencodeBridgeEnv('summarize the attached pdf', { OPENCODE_CONFIG_CONTENT: own }, s);
  const cfg = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
  assert.equal(cfg.model, 'a/b', 'the user\'s own inline config is kept');
  assert.ok(cfg.mcp.servers.mine, 'their own server is kept');
  assert.equal(cfg.mcp.servers.akron.type, 'remote');
  assert.match(cfg.mcp.servers.akron.url, /\?groups=docs$/);
  assert.equal(cfg.mcp.servers.akron.headers.Authorization, 'Bearer {env:AKRON_BRIDGE_TOKEN}');
  assert.ok(!env.OPENCODE_CONFIG_CONTENT.includes(s.token));
  assert.deepEqual(cfg.permissions.at(-1), { action: 'akron_*', resource: '*', effect: 'allow' });
  assert.equal(cfg.permissions[0].action, 'bash');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /resolved\.kind === 'opencode'[^\n]*opencodeBridgeEnv\(bridgePrompt, env, undefined, conversationId\)/);
});

test('Cursor is excluded on purpose: its CLI has no per-run MCP config, and Akron never writes its mcp.json', () => {
  assert.equal(bridge.cursorBridge.supported, false);
  assert.match(bridge.cursorBridge.reason, /mcp\.json/);
  const args = require('../electron/cursor-cli').buildArgs({ prompt: 'open https://example.com', cwd: '/p', permissions: 'auto' });
  assert.ok(!args.some((a) => /mcp/i.test(a)), 'no MCP flag is passed to cursor-agent');
});

test('the bridge decodes request bodies as UTF-8 across chunks (hunt, 12 Dec 2026)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'tool-bridge.js'), 'utf8');
  require('node:assert').match(src, /req\.setEncoding\('utf8'\);[^\n]*\n\s*req\.on\('data'/);
});
