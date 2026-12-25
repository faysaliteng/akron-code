'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The "akron" MCP bridge exposes to CLI subscription models the capabilities
// they lack of their own — browser, computer, and the creator tools that let
// the agent extend itself — but never the shell/file tools the CLI already has.
const test = require('node:test');
const assert = require('node:assert');
const bridge = require('../electron/tool-bridge');
const { toolDefinitions } = require('../electron/tools');
const swoopdive = require('../electron/swoopdive-tool');
swoopdive.setService({ ready: () => true, stepsUnavailable: () => '' }); // as in the app, where SwoopDive can run

test('creator tools are exposed so a CLI model can extend itself', () => {
  for (const n of ['CreateCustomTool', 'create_skill', 'ListCustomTools', 'DeleteCustomTool', 'ExtractSkill']) {
    assert.strictEqual(bridge.ALLOW(n), true, n + ' should be bridged');
  }
});

test('browser and computer stay bridged; shell/file tools never are', () => {
  for (const n of ['ext_browser', 'browser_click', swoopdive.NAME]) {
    assert.strictEqual(bridge.ALLOW(n), true, n);
  }
  for (const n of ['Bash', 'Write', 'Edit', 'Read', 'Glob', 'Grep', 'ApplyPatch', 'KillShell']) {
    assert.strictEqual(bridge.ALLOW(n), false, n + ' must stay off the bridge (the CLI has its own)');
  }
});

test('tools/list through the bridge includes the creator tools, excludes shell', () => {
  const names = bridge.bridgeTools(toolDefinitions).map((t) => t.name);
  assert.ok(names.includes('CreateCustomTool'), 'CreateCustomTool listed');
  assert.deepStrictEqual(names.filter((n) => /computer/.test(n)).sort(), ['mcp__computer__replay_desktop_skill', swoopdive.NAME], 'SwoopDive, and no other computer tool');
  assert.ok(bridge.bridgeTools(toolDefinitions, ['media']).some((t) => t.name === swoopdive.NAME), 'with any group, so the agent can start it by itself');
  assert.ok(!bridge.bridgeTools(toolDefinitions, ['approve']).some((t) => t.name === swoopdive.NAME));
  assert.ok(!names.includes('Bash'), 'Bash not listed');
});

test('a registered custom tool is callable through the bridge; an unknown name is not', () => {
  // isRegisteredCustomTool reads ~/.autobot/custom-tools; with none registered a
  // random name is refused, so the bridge never becomes an open passthrough.
  assert.strictEqual(bridge.ALLOW('definitely_not_a_registered_tool_xyz'), false);
});

test('the bridge attaches for creator requests, not for unrelated prompts', () => {
  for (const t of ['make a custom tool that sums numbers', 'create a skill for formatting', 'use CreateCustomTool to build akron_x', 'take a screenshot', 'open the browser']) {
    assert.strictEqual(bridge.promptWantsBridge(t), true, t);
  }
  for (const t of ['what is 6 times 7', 'summarize this repo', 'fix the login page', 'write a function in server.js']) {
    assert.strictEqual(bridge.promptWantsBridge(t), false, t);
  }
});

// A headless `claude -p` cannot show a permission prompt, so Akron asks instead:
// the CLI pre-allows the bridge, and the bridge sends gated tools to Akron's own
// approval card (Allow once / for this session / always on this PC).
const call = (name, args = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

test('a gated bridge tool runs only after the user approves it in Akron', async () => {
  const ran = [];
  const asked = [];
  const deps = { runTool: async (n) => { ran.push(n); return 'ok'; }, approve: async (n) => { asked.push(n); return { allow: true, scope: 'conversation' }; } };
  const out = await bridge.handleRpc(call('CreateCustomTool', { name: 'x' }), deps);
  assert.strictEqual(out.result.isError, false);
  assert.deepStrictEqual(asked, ['CreateCustomTool']);
  assert.deepStrictEqual(ran, ['CreateCustomTool']);
});

test('a declined bridge tool never runs and tells the model why', async () => {
  let ran = false;
  const out = await bridge.handleRpc(call('CreateCustomTool'), { runTool: async () => { ran = true; return 'ok'; }, approve: async () => ({ allow: false, feedback: 'not now' }) });
  assert.strictEqual(ran, false);
  assert.strictEqual(out.result.isError, true);
  assert.match(out.result.content[0].text, /not now/);
});

test('with no Akron chat bound, a gated tool is refused instead of run', async () => {
  let ran = false;
  const out = await bridge.handleRpc(call('DeleteCustomTool'), { runTool: async () => { ran = true; } });
  assert.strictEqual(ran, false);
  assert.match(out.result.content[0].text, /approval in Akron/);
});

test('read-only creator listing and browser tools are not gated', async () => {
  assert.strictEqual(bridge.needsApproval('ListCustomTools'), false);
  assert.strictEqual(bridge.needsApproval('browser_click'), false);
  assert.strictEqual(bridge.needsApproval('CreateCustomTool'), true);
  assert.strictEqual(bridge.needsApproval('create_skill'), true);
});

test('the chat a CLI names owns the approval; with one chat left, it owns calls that name none (re-hunt 42/43)', async () => {
  const seen = [];
  const u1 = bridge.bindApprover('run-a', async () => { seen.push('a'); return true; }, '', { convId: 'ca' });
  const u2 = bridge.bindApprover('run-b', async () => { seen.push('b'); return true; }, '', { convId: 'cb' });
  const deps = { runTool: async () => 'ok' };
  await bridge.handleRpc(call('CreateCustomTool'), { ...deps, conv: 'cb' });
  await bridge.handleRpc(call('CreateCustomTool'), deps); // two chats, none named: neither is asked
  u2();
  await bridge.handleRpc(call('CreateCustomTool'), deps);
  u1();
  assert.deepStrictEqual(seen, ['b', 'a']);
});

test('Claude CLI pre-allows the Akron bridge so the call reaches Akron\'s approval', () => {
  const cliRunner = require('../electron/cli-runner');
  const os = require('os');
  const args = cliRunner.buildCliInvocation('claude', { model: 'claude-sonnet-5' }, 'hi', 'sys', { cwd: os.tmpdir() });
  assert.ok(args.includes('--allowedTools=mcp__akron'), 'equals form, so the variadic flag cannot swallow the prompt');
});

test('bridge approval: bypass allows, plan blocks, a session grant skips the card, otherwise Akron asks', async () => {
  process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-bapprove-'));
  const { createBridgeApprove } = require('../electron/bridge-approval');
  const asked = [];
  const mk = (mode, allowSession = false) => createBridgeApprove({
    getMode: () => mode, cwd: require('os').tmpdir(), convId: 'c1',
    permGate: { checkConversationAllow: (_c, qn) => allowSession && qn === 'mcp__akron__CreateCustomTool' },
    promptPermission: async (qn) => { asked.push(qn); return { allow: true, scope: 'always' }; },
    loadPermissions: () => ({ allow: [], deny: [], ask: [], customRules: [] }), // never the user's real settings
  });
  assert.strictEqual(await mk('bypass')('CreateCustomTool', {}), true);
  assert.strictEqual(await mk('plan')('CreateCustomTool', {}), false);
  assert.strictEqual(await mk('auto', true)('CreateCustomTool', {}), true);
  assert.deepStrictEqual(asked, []);
  const v = await mk('auto')('CreateCustomTool', {});
  assert.strictEqual(v.allow, true);
  assert.deepStrictEqual(asked, ['mcp__akron__CreateCustomTool'], 'auto mode still asks: the agent is extending itself');
});

test('custom tools: runtime is read from the script, simple args arrive as env vars', () => {
  const ct = require('../electron/customtools');
  assert.strictEqual(ct.inferRuntime('echo $((a * b))'), 'bash');
  assert.strictEqual(ct.inferRuntime('#!/usr/bin/env python3\nprint(1)'), 'python3');
  assert.strictEqual(ct.inferRuntime('console.log(1)'), 'node');
  assert.deepStrictEqual(ct.argEnv({ a: 6, b: '7', PATH: '/evil', nested: { x: 1 } }), { a: '6', b: '7' });
});

test('a CLI model can create a tool and run it in the same turn (RunCustomTool)', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const ct = require('../electron/customtools');
  const prev = ct.getRoot();
  ct.setRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ct-')));
  try {
    const { runTool } = require('../electron/tools');
    const made = await runTool('CreateCustomTool', { name: 'akron_mul_test', description: 'multiply', script: 'echo $((a * b))' }, { cwd: os.tmpdir(), viaBridge: true });
    assert.match(String(made.content || made), /RunCustomTool/);
    assert.strictEqual(ct.listTools()[0].runtime, 'bash');
    const out = await runTool('RunCustomTool', { name: 'akron_mul_test', args: { a: 6, b: 7 } }, { cwd: os.tmpdir() });
    assert.strictEqual(String(out.content || out).trim(), '42');
    assert.strictEqual(bridge.needsApproval('RunCustomTool'), true, 'runs agent-written code, so it asks');
    await runTool('DeleteCustomTool', { name: 'akron_mul_test' }, { cwd: os.tmpdir() });
  } finally { ct.setRoot(prev); }
});

test('Computer Use from a CLI shows Akron\'s consent card instead of refusing', async () => {
  const ran = [];
  const asked = [];
  const deps = { allowComputer: () => false, runTool: async (n) => { ran.push(n); return 'ok'; }, approve: async (n) => { asked.push(n); return true; } };
  const out = await bridge.handleRpc(call(swoopdive.NAME, { task: 'x' }), deps);
  assert.strictEqual(out.result.isError, false);
  assert.deepStrictEqual(asked, [swoopdive.NAME]);
  assert.deepStrictEqual(ran, [swoopdive.NAME]);
  const denied = await bridge.handleRpc(call(swoopdive.NAME, { task: 'y' }), { ...deps, approve: async () => false });
  assert.strictEqual(denied.result.isError, true);
  assert.strictEqual(ran.length, 1, 'a denied job never runs');
  const old = await bridge.handleRpc(call('mcp__computer__click', { x: 1, y: 1 }), deps);
  assert.match(old.result.content[0].text, /SwoopDive only/);
  assert.deepStrictEqual([ran.length, asked.length], [1, 1], 'a tool that is gone neither asks nor runs');
});

test('ensureComputerGrant: an existing grant needs no card; otherwise the card decides', async () => {
  const BA = require('../electron/bridge-approval');
  assert.strictEqual(BA.computerTierFor('mcp__computer__open_app').tier, 'full_control');
  assert.strictEqual(BA.computerTierFor('mcp__computer__key', { keys: 'cmd+q' }).tier, 'full_control');
  assert.strictEqual(BA.computerTierFor('mcp__computer__screenshot').tier, 'access');
  let enabled = false;
  const sent = [];
  const pendingComputerUseRef = { waiters: new Map() };
  const mk = (grant) => ({
    computeruse: { status: () => ({ grant }), satisfies: (have, want) => have === 'full_control' || (have === 'access' && want === 'access') },
    computer: { setEnabled: (v) => { enabled = v; } },
    pendingComputerUseRef,
    send: (e) => sent.push(e),
  });
  assert.strictEqual(await BA.ensureComputerGrant(mk('full_control'), 'mcp__computer__open_app', {}), true);
  assert.strictEqual(enabled, true);
  assert.strictEqual(sent.length, 0, 'no card when already granted');
  const p = BA.ensureComputerGrant(mk(null), 'mcp__computer__screenshot', {});
  assert.strictEqual(sent[0].type, 'computerUseConsent');
  assert.strictEqual(sent[0].tier, 'access');
  [...pendingComputerUseRef.waiters.values()][0].resolve(true);
  assert.strictEqual(await p, true);
  const ac = new AbortController();
  const q = BA.ensureComputerGrant({ ...mk(null), signal: ac.signal }, 'mcp__computer__click', {});
  ac.abort();
  assert.strictEqual(await q, false, 'a stopped turn never leaves a dangling consent');
});

test('bridge approver routes Computer Use to the consent card, not the tool rule prompt', async () => {
  const { createBridgeApprove } = require('../electron/bridge-approval');
  const seen = [];
  const approve = createBridgeApprove({ getMode: () => 'auto', cwd: require('os').tmpdir(), convId: 'c', permGate: { checkConversationAllow: () => false },
    promptPermission: async (qn) => { seen.push('prompt:' + qn); return true; }, computerGrant: async (n) => { seen.push('cu:' + n); return true; } });
  assert.strictEqual(await approve('mcp__computer__screenshot', {}), true);
  assert.deepStrictEqual(seen, ['cu:mcp__computer__screenshot']);
  const plan = createBridgeApprove({ getMode: () => 'plan', computerGrant: async () => true });
  assert.strictEqual(await plan('mcp__computer__click', {}), false);
});

test('an "always allow on this PC" rule skips the card next time', async () => {
  const { createBridgeApprove } = require('../electron/bridge-approval');
  let prompted = false;
  const approve = createBridgeApprove({ getMode: () => 'auto', cwd: require('os').tmpdir(), convId: 'c', permGate: { checkConversationAllow: () => false },
    promptPermission: async () => { prompted = true; return true; },
    loadPermissions: () => ({ allow: ['mcp__akron__RunCustomTool'], deny: [], ask: [], customRules: [] }) });
  assert.strictEqual(await approve('RunCustomTool', { name: 'x' }), true);
  assert.strictEqual(prompted, false);
});

test('a picture reaches the CLI model as an image, not just a file path', async () => {
  const out = await bridge.handleRpc(call(swoopdive.NAME, { task: 'x' }), {
    allowComputer: () => true,
    runTool: async () => ({ content: 'Screenshot saved: /tmp/x.png', imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=' }),
  });
  const img = out.result.content.find((c) => c.type === 'image');
  assert.ok(img, 'image content present');
  assert.strictEqual(img.mimeType, 'image/png');
  assert.strictEqual(img.data, 'iVBORw0KGgo=');
});

test('"Always allow Computer Use and Akron\'s own tools" skips every card (except plan mode)', async () => {
  const BA = require('../electron/bridge-approval');
  let enabled = false;
  const sent = [];
  const ok = await BA.ensureComputerGrant({
    computeruse: { status: () => ({ grant: null }), satisfies: () => false },
    computer: { setEnabled: (v) => { enabled = v; } },
    pendingComputerUseRef: { waiters: new Map() }, send: (e) => sent.push(e), autoApprove: () => true,
  }, 'mcp__computer__open_app', {});
  assert.strictEqual(ok, true);
  assert.strictEqual(enabled, true);
  assert.strictEqual(sent.length, 0, 'no consent card');
  let prompted = false;
  const mk = (mode) => BA.createBridgeApprove({ getMode: () => mode, cwd: require('os').tmpdir(), convId: 'c', permGate: { checkConversationAllow: () => false },
    promptPermission: async () => { prompted = true; return true; }, loadPermissions: () => ({ allow: [], deny: [], ask: [], customRules: [] }), autoApprove: () => true });
  assert.strictEqual(await mk('ask')('RunCustomTool', {}), true);
  assert.strictEqual(prompted, false);
  assert.strictEqual(await mk('plan')('RunCustomTool', {}), false, 'plan mode still blocks');
});

test('after the consent card, the app the agent was driving comes back to the front', async () => {
  const BA = require('../electron/bridge-approval');
  const fronts = ['com.apple.TextEdit', 'com.akronbot.app'];
  const activated = [];
  const pendingComputerUseRef = { waiters: new Map() };
  const p = BA.ensureComputerGrant({
    computeruse: { status: () => ({ grant: 'access' }), satisfies: (have, want) => want === 'access' },
    computer: { setEnabled: () => {}, frontmostBundleId: async () => fronts.shift() || null, activateApp: async (b) => { activated.push(b); } },
    pendingComputerUseRef, send: () => {},
  }, 'mcp__computer__key', { keys: 'cmd+n' });
  await new Promise((r) => setImmediate(r));
  [...pendingComputerUseRef.waiters.values()][0].resolve(true);
  assert.strictEqual(await p, true);
  assert.deepStrictEqual(activated, ['com.apple.TextEdit'], 'Cmd+N goes to TextEdit, not to Akron');
});

test('"Always allow everything" runs CLI models with no prompts they could never show', () => {
  const cr = require('../electron/cli-runner');
  assert.strictEqual(cr.cliPermissionFor('auto', true), 'bypass');
  assert.strictEqual(cr.cliPermissionFor('ask', true), 'bypass');
  assert.strictEqual(cr.cliPermissionFor('plan', true), 'plan', 'plan mode stays read-only');
  assert.strictEqual(cr.cliPermissionFor('auto', false), 'auto');
  const args = cr.buildCliInvocation('claude', { model: 'm' }, 'hi', 'sys', { cwd: require('os').tmpdir(), permissions: cr.cliPermissionFor('auto', true) });
  assert.ok(args.includes('bypassPermissions'));
});

test('Computer Use instructions require looking at the screen before reporting a result', async () => {
  const init = await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, {});
  assert.match(init.result.instructions, /see → act → check/);
  assert.match(init.result.instructions, /never the result you expected/);
  const { macTypeScript } = require('../electron/computer');
  assert.match(macTypeScript('ab'), /delay\(0\.03\)/, 'human-like pace between keys');
});

test('CLI models reach Akron long-term memory through the bridge (not their own CLI memory folder)', async () => {
  for (const n of ['memory_add', 'memory_list', 'memory_delete']) assert.strictEqual(bridge.ALLOW(n), true, n);
  assert.strictEqual(bridge.needsApproval('memory_delete'), true);
  assert.strictEqual(bridge.needsApproval('memory_add'), false);
  assert.strictEqual(bridge.promptWantsBridge('Save this as a long-term memory: codeword X'), true);
  assert.strictEqual(bridge.promptWantsBridge('please forget the codeword'), true);
  const names = bridge.bridgeTools(toolDefinitions).map((t) => t.name);
  assert.ok(names.includes('memory_add') && names.includes('memory_delete'), names.join(','));
  const init = await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, {});
  assert.match(init.result.instructions, /memory_add/);
});

test('CLI models reach Akron Media Studio (image/video) instead of faking media locally', async () => {
  for (const n of ['GenerateImage', 'EditImage', 'GenerateVideo', 'EditVideo']) assert.strictEqual(bridge.ALLOW(n), true, n);
  assert.strictEqual(bridge.promptWantsBridge('Generate a short video of a red ball bouncing'), true);
  assert.strictEqual(bridge.promptWantsBridge('make an image of a cat'), true);
  assert.strictEqual(bridge.promptWantsBridge('explain this regex'), false);
  const names = bridge.bridgeTools(toolDefinitions).map((t) => t.name);
  assert.ok(names.includes('GenerateVideo') && names.includes('GenerateImage'), names.join(','));
  const init = await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, {});
  assert.match(init.result.instructions, /never fake media/);
});

test('file paths do not attach the tool bridge; words and URLs still do (2 Dec 2026: "~/akron-showcase/..." matched "akron")', () => {
  const b = require('../electron/tool-bridge');
  assert.equal(b.promptWantsBridge('In the folder ~/akron-showcase/panel-test, write squares.py, run it, tell me the sum.'), false);
  assert.equal(b.promptWantsBridge('fix /Users/x/akron/app.js and ./ui/layout.js'), false);
  assert.equal(b.promptWantsBridge('open https://example.com'), true);
  assert.equal(b.promptWantsBridge('open the akron browser bot'), true);
  assert.equal(b.promptWantsBridge('make the landing page responsive'), true);
  assert.equal(b.promptWantsBridge('check the layout in ~/site/index.html'), true, 'the word "layout" still counts');
});

test('a CLI asks for only the bridge tool groups its request needs', async () => {
  const b = require('../electron/tool-bridge');
  const defs = [{ name: 'verify_ui' }, { name: 'browser_open' }, { name: 'ext_browser' }, { name: 'mcp__computer__click' }, { name: 'GenerateImage' }, { name: 'memory_add' }, { name: 'Skill' }, { name: 'IdeState' }, { name: 'CreateCustomTool' }, { name: 'Bash' }];
  assert.deepEqual(b.bridgeGroupsFor('Build a responsive landing page in ~/akron-showcase/site'), ['ui']);
  assert.deepEqual(b.bridgeTools(defs, ['ui']).map((t) => t.name), ['verify_ui', 'browser_open']);
  assert.deepEqual(b.bridgeTools(defs, ['memory']).map((t) => t.name), ['memory_add']);
  assert.equal(b.bridgeTools(defs).length, 9, 'no groups: every allowlisted tool, never Bash');
  assert.deepEqual(b.bridgeGroupsFor('generate an image of a lighthouse'), ['media']);
  assert.deepEqual(b.bridgeGroupsFor('create a reusable tool for this'), ['creator', 'skills']);
  const out = await b.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolDefinitions: defs, groups: ['ui'] });
  assert.deepEqual(out.result.tools.map((t) => t.name), ['verify_ui', 'browser_open']);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /groups = bridge\.bridgeGroupsFor\(opts\.prompt, opts\.convId\)/, 'the chat goes along: a plain "yes" answers SwoopDive\'s question there');
  assert.match(src, /akron: bridge\.claudeMcpEntry\(groups, opts\.convId\) \|\| entry/);
});
