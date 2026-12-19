require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test of plan item 82, 4 Dec 05:43: a Claude chat in Ask first (sent from the phone page, and the
// same from the computer) ran `claude -p --permission-mode default`, which cannot show a prompt, so
// Claude Code refused every command and told the user to "approve the write when prompted": no prompt
// ever came. Claude Code now asks Akron through the bridge (--permission-prompt-tool), and Akron answers
// with its permission rules and its own Allow card, as for its own models.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bridge = require('../electron/tool-bridge');
const { createBridgeApprove } = require('../electron/bridge-approval');

const call = (name, args, deps) => bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, deps);
const answerOf = (res) => JSON.parse(res.result.content[0].text);

test('the approval tool is listed only for the approve group, beside every tool with "all"', async () => {
  const defs = [{ name: 'verify_ui', description: 'v', parameters: { type: 'object', properties: {} } }, { name: 'memory_add', description: 'm', parameters: { type: 'object', properties: {} } }];
  const names = (groups) => bridge.bridgeTools(defs, groups).map((t) => t.name);
  assert.ok(!names(null).includes('approve_tool_use'), 'other CLIs (no groups) never see it');
  assert.deepStrictEqual(names(['approve']), ['approve_tool_use']);
  assert.deepStrictEqual(names(['ui', 'approve']), ['verify_ui', 'approve_tool_use']);
  assert.deepStrictEqual(names(['all', 'approve']), ['verify_ui', 'memory_add', 'approve_tool_use']);
});

test('approve_tool_use answers in the shape Claude Code reads: allow with the input, or deny with a reason', async () => {
  const seen = [];
  const yes = await call('approve_tool_use', { tool_name: 'Bash', input: { command: 'date > a.txt' }, tool_use_id: 't1' }, { approve: async (n, a) => { seen.push([n, a]); return true; } });
  assert.deepStrictEqual(answerOf(yes), { behavior: 'allow', updatedInput: { command: 'date > a.txt' } });
  assert.deepStrictEqual(seen, [['cli:Bash', { command: 'date > a.txt' }]], 'the approver gets Claude\'s own tool name, marked cli:');
  const no = answerOf(await call('approve_tool_use', { tool_name: 'Write', input: { file_path: 'x' } }, { approve: async () => false }));
  assert.strictEqual(no.behavior, 'deny');
  assert.match(no.message, /declined Write in Akron/);
  const fb = answerOf(await call('approve_tool_use', { tool_name: 'Bash', input: {} }, { approve: async () => ({ allow: false, feedback: 'use the tmp folder' }) }));
  assert.match(fb.message, /with guidance: use the tmp folder/);
  bridge.unbindApprover('x');
  const none = answerOf(await call('approve_tool_use', { tool_name: 'Bash', input: {} }, {}));
  assert.strictEqual(none.behavior, 'deny');
  assert.match(none.message, /no Akron chat is running this CLI/);
});

test('Akron decides a Claude tool the way it decides its own: rules, chat grant, mode, then the Allow card', async () => {
  const prompts = [];
  const notices = [];
  const make = (mode, { rules = {}, granted = false, auto = false } = {}) => createBridgeApprove({
    getMode: () => mode,
    cwd: '/tmp/proj',
    convId: 'c1',
    permGate: { checkConversationAllow: () => granted },
    promptPermission: async (t, a) => { prompts.push([mode, t, a]); return 'card'; },
    send: (e) => notices.push(e.text),
    loadPermissions: () => rules,
    autoApprove: () => auto,
  });
  assert.strictEqual(await make('ask')('cli:Bash', { command: 'date' }), 'card', 'Ask first shows the Allow card');
  assert.deepStrictEqual(prompts.pop(), ['ask', 'Bash', { command: 'date' }], 'the card names Bash, not mcp__akron__Bash');
  assert.strictEqual(await make('acceptEdits')('cli:Write', { file_path: '/tmp/proj/a' }), true, 'Edits only runs edits');
  assert.strictEqual(await make('acceptEdits')('cli:Bash', { command: 'ls' }), 'card', 'and asks for commands');
  assert.strictEqual(await make('plan')('cli:Bash', { command: 'ls' }), false);
  assert.match(notices.pop(), /Blocked in plan mode: Bash/);
  assert.strictEqual(await make('bypass')('cli:Bash', { command: 'ls' }), true);
  assert.strictEqual(await make('ask', { granted: true })('cli:Bash', { command: 'ls' }), true, '"Allow for this chat" holds');
  assert.strictEqual(await make('ask', { auto: true })('cli:Bash', { command: 'ls' }), true, 'the "always allow" setting holds');
  assert.strictEqual(await make('ask', { rules: { deny: ['Bash(rm:*)'] } })('cli:Bash', { command: 'rm -rf build' }), false, 'a deny rule wins');
  assert.match(notices.pop(), /^Blocked: Bash/);
  assert.strictEqual(await make('ask', { rules: { allow: ['Bash(git status:*)'] } })('cli:Bash', { command: 'git status' }), true, 'an allow rule skips the card');
  assert.strictEqual(prompts.length, 1, 'only Edits only + a command asked again');
});

test('a Claude chat in Ask first, Edits only, Auto or Full access starts with the approval tool and the bridge entry for it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cpp-'));
  try {
    const st = await bridge.start({ home, runTool: async () => '', toolDefinitions: [] });
    assert.ok(st && st.url);
    const cli = require('../electron/cli-runner');
    const cfgOf = (args) => JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers;
    // Item 95 F7 (hand test 4 Dec 20:59): in Auto, Claude Code had no AskUserQuestion ("No matching deferred
    // tools found"): a headless run without a prompt tool drops it. Auto and Full access get the tool too;
    // Akron's approver answers the rest as before (Full access allows, Auto reviews).
    // Item 95 F8 (hand test 4 Dec 21:51): Plan too; its question had come as the plan card.
    for (const permissions of ['ask', 'acceptEdits', 'auto', 'bypass', 'plan']) {
      const spec = cli.warmSpecForKind('claude', '/bin/claude', { model: 'claude-sonnet-5-5' }, { cwd: home, permissions });
      const i = spec.args.indexOf('--permission-prompt-tool');
      assert.ok(i > 0, permissions);
      assert.strictEqual(spec.args[i + 1], 'mcp__akron__approve_tool_use');
      assert.match(cfgOf(spec.args).akron.url, /\?groups=approve$/);
    }
    const planSpec = cli.warmSpecForKind('claude', '/bin/claude', { model: 'claude-sonnet-5-5' }, { cwd: home, permissions: 'plan' });
    assert.strictEqual(planSpec.args[planSpec.args.indexOf('--permission-mode') + 1], 'plan', 'Plan still runs Claude Code in its plan mode');
    assert.ok(cli.claudeAsksAkron('plan'));
    // A turn that already uses some bridge tools keeps them and gains the approval tool.
    const withUi = cli.writeIsolatedMcpConfigFile({ mcpServers: {}, prompt: 'check the website layout', askPermission: true });
    assert.match(JSON.parse(fs.readFileSync(withUi, 'utf8')).mcpServers.akron.url, /\?groups=ui,approve$/);
    const plain = cli.writeIsolatedMcpConfigFile({ mcpServers: {}, prompt: 'add a test', askPermission: true });
    assert.match(JSON.parse(fs.readFileSync(plain, 'utf8')).mcpServers.akron.url, /\?groups=approve$/);
    const none = cli.writeIsolatedMcpConfigFile({ mcpServers: {}, prompt: 'add a test' });
    assert.strictEqual(JSON.parse(fs.readFileSync(none, 'utf8')).mcpServers.akron, undefined, 'Auto turns stay as lean as before');
    // An existing config file gains the tool in a new file; the old one is not changed.
    const before = fs.readFileSync(withUi, 'utf8');
    assert.strictEqual(cli.withAkronApproval(withUi), withUi, 'already there');
    const uiOnly = cli.writeIsolatedMcpConfigFile({ mcpServers: {}, prompt: 'check the website layout' });
    const added = cli.withAkronApproval(uiOnly);
    assert.notStrictEqual(added, uiOnly);
    assert.match(JSON.parse(fs.readFileSync(added, 'utf8')).mcpServers.akron.url, /\?groups=ui,approve$/);
    assert.strictEqual(fs.readFileSync(withUi, 'utf8'), before);
  } finally {
    bridge.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('item 95 F8: in Plan, a Claude question reaches the question card, ExitPlanMode is told the reply is the plan, other tools stay blocked', async () => {
  const notices = [];
  const asked = [];
  const approve = createBridgeApprove({
    getMode: () => 'plan', cwd: '/tmp/proj', convId: 'c1',
    permGate: { checkConversationAllow: () => false },
    promptPermission: async () => { throw new Error('no Allow card in Plan'); },
    send: (e) => notices.push(e.text), loadPermissions: () => ({}),
    askQuestion: async (a) => { asked.push(a); return { status: 'answered', answers: { 'Which mould release agent do you use?': 'Wax' } }; },
  });
  const q = { questions: [{ question: 'Which mould release agent do you use?', header: 'Release', options: [{ label: 'Wax' }, { label: 'Semi-permanent' }], multiSelect: false }] };
  const r = await approve('cli:AskUserQuestion', q);
  assert.strictEqual(r.allow, true);
  assert.deepStrictEqual(r.updatedInput.answers, { 'Which mould release agent do you use?': 'Wax' });
  assert.strictEqual(asked.length, 1);
  const ep = await approve('cli:ExitPlanMode', { plan: '1. Sand. 2. Wax.' });
  assert.strictEqual(ep.allow, false);
  assert.match(ep.message, /final reply.*plan/);
  assert.strictEqual(notices.length, 0, 'no "Blocked" notice for ExitPlanMode');
  // Through the bridge: Claude Code reads a deny with Akron's words.
  const viaBridge = answerOf(await call('approve_tool_use', { tool_name: 'ExitPlanMode', input: { plan: 'x' } }, { approve }));
  assert.deepStrictEqual(viaBridge, { behavior: 'deny', message: require('../electron/bridge-approval').CLI_PLAN_REPLY });
  assert.strictEqual(await approve('cli:Write', { file_path: '/tmp/proj/a.txt', content: 'x' }), false);
  assert.match(notices.pop(), /Blocked in plan mode: Write/);
  assert.strictEqual(await approve('cli:Bash', { command: 'touch a' }), false);
  assert.match(notices.pop(), /Blocked in plan mode: Bash/);
  // Outside Plan, ExitPlanMode goes through the usual rules (Full access allows it).
  const bypass = createBridgeApprove({ getMode: () => 'bypass', cwd: '/tmp/proj', convId: 'c1', permGate: { checkConversationAllow: () => false }, promptPermission: async () => 'card', send: () => {}, loadPermissions: () => ({}) });
  assert.strictEqual(await bypass('cli:ExitPlanMode', { plan: 'x' }), true);
});
