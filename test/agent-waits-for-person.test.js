'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 F29 (hand test 4 Dec, 15:13): a Claude Code helper's Bash call waited two minutes on Akron's
// "Allow running this command?" card while, in the Agents tab, the helper's card and the chat's agent's
// card both said "working"; only the status bar said "1 needs you". Claude Code sends the call's
// tool_use_id with its approval request; it now reaches the Allow card's event, and the Agents tab marks
// the card whose call waits (by that id, else by the command) and the chat's agent: "needs your OK".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const bridge = require('../electron/tool-bridge');
const { createBridgeApprove } = require('../electron/bridge-approval');
const { createPermissionGate } = require('../electron/perm-gate');

const src = fs.readFileSync(path.join(ROOT, 'src/utils/agentTerminals.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(src, { format: 'cjs', target: 'node20' }).code)(mod, mod.exports);
const T = mod.exports;

test('the call id Claude Code sends with its approval request reaches the Allow card event', async () => {
  // tool-bridge → the approver gets it as meta
  const seen = [];
  await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'approve_tool_use', arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_abc' } } },
    { approve: async (n, a, meta) => { seen.push(meta); return true; } });
  assert.deepStrictEqual(seen, [{ toolUseId: 'toolu_abc' }]);
  // bridge-approval → the Allow card prompt gets it
  const prompts = [];
  const approve = createBridgeApprove({
    getMode: () => 'ask', cwd: '/tmp/p', convId: 'c1', permGate: { checkConversationAllow: () => false },
    promptPermission: async (t, a, why, meta) => { prompts.push([t, why, meta]); return 'card'; }, send: () => {}, loadPermissions: () => ({}), autoApprove: () => false,
  });
  assert.strictEqual(await approve('cli:Bash', { command: 'ls' }, { toolUseId: 'toolu_abc' }), 'card');
  assert.deepStrictEqual(prompts.pop(), ['Bash', '', { toolUseId: 'toolu_abc' }]);
  assert.strictEqual(await approve('cli:Bash', { command: 'ls' }), 'card', 'an approver called without it still asks');
  assert.deepStrictEqual(prompts.pop(), ['Bash', '', {}]);
  // perm-gate → the event the renderer queues carries it
  const gate = createPermissionGate();
  const events = [];
  const p = gate.prompt({ runId: 'r1', convId: 'c1', toolName: 'cli:Bash', args: { command: 'ls' }, toolUseId: 'toolu_abc', emit: (e) => events.push(e) });
  assert.strictEqual(events[0].type, 'permission');
  assert.strictEqual(events[0].toolUseId, 'toolu_abc');
  gate.answer(events[0].id, { allow: false });
  assert.strictEqual((await p).allow, false);
  const q = gate.prompt({ runId: 'r1', convId: 'c1', toolName: 'Bash', args: {}, emit: (e) => events.push(e) });
  const second = events.filter((e) => e.type === 'permission')[1];
  assert.strictEqual(second.toolUseId, null, 'Akron\'s own models send none');
  gate.answer(second.id, { allow: false });
  await q;
  const stream = fs.readFileSync(path.join(ROOT, 'src/hooks/useAutobotEventStream.js'), 'utf8');
  assert.match(stream, /toolUseId: evt\.toolUseId \|\| null,/, 'the queued Allow card keeps it');
});

test('the card whose call waits and the chat\'s agent need the person; a helper still running does not', () => {
  T._resetAgentTerminals();
  const conv = 'c-f29';
  T.feedAgentTerminal(conv, { type: 'tool', id: 'toolu_agent', name: 'Agent', args: { description: 'Slow count of tip.js' } });
  T.feedAgentTerminal(conv, { type: 'tool', id: 'toolu_bash', name: 'Bash', args: { command: 'for i in 1 2 3; do echo step $i; done; wc -l tip.js' }, parentToolUseId: 'toolu_agent' });
  T.feedAgentTerminal(conv, { type: 'tool', id: 'toolu_other', name: 'Agent', args: { description: 'Other helper' } });
  T.feedAgentTerminal(conv, { type: 'tool', id: 'toolu_ls', name: 'Bash', args: { command: 'ls -la' }, parentToolUseId: 'toolu_other' });

  const byId = T.waitingAgents(conv, { permissions: [{ toolUseId: 'toolu_bash', tool: 'cli:Bash', args: { command: 'for i in 1 2 3; do echo step $i; done; wc -l tip.js' } }] });
  assert.deepStrictEqual([...byId.entries()].sort(), [['main', 'ok'], ['toolu_agent', 'ok']]);

  // Without an id (other CLIs), the command finds it, even with the "cd <project> &&" Claude Code adds.
  const byCmd = T.waitingAgents(conv, { permissions: [{ tool: 'cli:Bash', args: { command: 'cd /home/x/projects/tip-calc && for i in 1 2 3; do echo step $i; done;  wc -l tip.js' } }] });
  assert.strictEqual(byCmd.get('toolu_agent'), 'ok');
  assert.strictEqual(byCmd.has('toolu_other'), false, 'the other helper is still working');

  // A call that has finished no longer waits; an unknown call marks only the chat's agent.
  T.feedAgentTerminal(conv, { type: 'toolResult', id: 'toolu_bash', name: 'Bash', result: 'step 1', parentToolUseId: 'toolu_agent' });
  const after = T.waitingAgents(conv, { permissions: [{ toolUseId: 'toolu_bash', tool: 'cli:Bash', args: { command: 'for i in 1 2 3; do echo step $i; done; wc -l tip.js' } }] });
  assert.deepStrictEqual([...after.keys()], ['main']);

  // A question waits for an answer; nothing pending, nothing waits.
  assert.deepStrictEqual([...T.waitingAgents(conv, { questions: [{ id: 'q1' }] }).entries()], [['main', 'answer']]);
  assert.strictEqual(T.waitingAgents(conv, {}).size, 0);
  assert.strictEqual(T.waitingAgents('no-such-chat', { permissions: [{ toolUseId: 'x' }] }).get('main'), 'ok');
});

test('the Agents tab is given this chat\'s pending cards and says "needs your OK"', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(app, /pendingPermissions=\{permissionQueue\.filter\(\(p\) => p\.convId === activeId\)\}/);
  assert.match(app, /pendingQuestions=\{questionQueue\.filter\(\(q\) => q\.convId === activeId\)\}/);
  const jsx = fs.readFileSync(path.join(ROOT, 'src/components/chat/AgentTerminals.jsx'), 'utf8');
  assert.match(jsx, /if \(st === 'asks'\) return 'needs your OK';/);
  assert.match(jsx, /waitingAgents\(convId, \{ permissions: pendingPermissions, questions: pendingQuestions \}\)/);
  const css = fs.readFileSync(path.join(ROOT, 'src/styles/agent-live-terminals.css'), 'utf8');
  assert.match(css, /\.agent-live-dot\.asks \{/);
  assert.match(css, /\[data-theme="light"\] \.agent-live-state\.asks \{ color: #b45309; \}/);
});
