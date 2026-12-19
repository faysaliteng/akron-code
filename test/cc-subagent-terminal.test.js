require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 round 10 (4 Dec 08:13): Claude Code split a job with its own Agent tool. Its two
// sub-agents got cards in the chat's Terminal panel, but their reads landed in the chat agent's
// terminal and their own terminals stayed empty. Claude Code marks a sub-agent's calls with
// parent_tool_use_id (the id of the Agent call, which is the card's key). The events below have the
// shape a real `claude -p … --output-format stream-json --verbose --include-partial-messages` run sent
// on 4 Dec 08:25 (paths shortened). No CLI is started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cliRunner = require('../electron/cli-runner');

const AGENT_ID = 'toolu_01EJBZ7uvPagent';
const READ_ID = 'toolu_01Rnmwc5pSread';
const CC_EVENTS = [
  { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: AGENT_ID, name: 'Agent', input: { description: 'read a.txt and report the word', prompt: 'Use the Read tool to read a.txt and report the word in it.', subagent_type: 'general-purpose' } }] } },
  { type: 'user', parent_tool_use_id: AGENT_ID, message: { role: 'user', content: [{ type: 'text', text: 'Use the Read tool to read a.txt and report the word in it.' }] } },
  { type: 'assistant', parent_tool_use_id: AGENT_ID, message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: READ_ID, name: 'Read', input: { file_path: '/w/a.txt' } }] } },
  { type: 'user', parent_tool_use_id: AGENT_ID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: READ_ID, content: '1\tthe word is pear' }] } },
  { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: AGENT_ID, content: 'The word is pear.' }] } },
  { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'The word is **pear**.' } } },
];

function runCc() {
  const state = { streamedText: '', finalText: '', usage: {}, seenToolIds: new Set(), seenAssistantIds: new Set(), cliError: '' };
  const evts = [];
  const deltas = [];
  for (const ev of CC_EVENTS) cliRunner.parseNdjsonEvent(ev, state, (e) => evts.push(e), (d) => deltas.push(d), () => {});
  return { evts, deltas, state };
}

test('a Claude Code sub-agent\'s calls carry the id of the Agent call that started it', () => {
  const { evts, deltas, state } = runCc();
  const agent = evts.find((e) => e.type === 'tool' && e.name === 'Agent');
  assert.ok(agent && !agent.parentToolUseId, 'the chat agent\'s own call has no parent');
  const read = evts.find((e) => e.type === 'tool' && e.name === 'Read');
  assert.equal(read.parentToolUseId, AGENT_ID);
  const readResult = evts.find((e) => e.type === 'toolResult' && e.id === READ_ID);
  assert.equal(readResult.parentToolUseId, AGENT_ID);
  const agentResult = evts.find((e) => e.type === 'toolResult' && e.id === AGENT_ID);
  assert.ok(agentResult && !agentResult.parentToolUseId);
  // The answer is the chat agent's own words only.
  assert.equal(deltas.join(''), 'The word is **pear**.');
  assert.equal(state.streamedText, 'The word is **pear**.');
});

test('the sub-agent\'s terminal shows its own read; the chat agent\'s shows its Agent call and report', async () => {
  const at = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  at._resetAgentTerminals();
  for (const e of runCc().evts) at.feedAgentTerminal('c1', e);
  const plain = (k) => at.agentTerminalText('c1', k).replace(/\x1b\[[0-9;]*m/g, '');
  const sub = plain(AGENT_ID);
  assert.match(sub, /Read/);
  assert.match(sub, /a\.txt/);
  const main = plain('main');
  assert.match(main, /Agent/);
  assert.doesNotMatch(main, /› Read/, 'the sub-agent\'s read is not shown as the chat agent\'s');
  // The card made from the Agent call (its key is the call's id) finds that terminal.
  assert.equal(at.terminalKeyForAgent('c1', { key: AGENT_ID, name: 'read a.txt and report the word' }), AGENT_ID);
});

// Item 81 F19 (4 Dec 09:03): while Claude Code's two helpers worked, the Terminal panel showed only
// the chat's agent; their cards came only when the turn ended. The panel now also takes this run's
// own Agent calls while it streams (never the saved turns').
test('F19: a running Agent call gets its card in the Terminal panel while the turn streams', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const at = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  at._resetAgentTerminals();
  const live = { tools: [{ id: AGENT_ID, name: 'Agent', status: 'running', args: { description: 'Read README first line', subagent_type: 'general-purpose' } }] };
  const subs = rh.deriveSubAgents([], null, [], live);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].key, AGENT_ID);
  assert.equal(subs[0].status, 'running');
  const { list } = at.agentCards('c1', { subAgents: subs, swarmInfo: null, turns: null, mainLabel: 'Akron' });
  assert.deepEqual(list.map((a) => a.key), ['main', AGENT_ID]);
  const fs = require('node:fs');
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /termSubAgents = useMemo\(\s*\(\) => \(liveForActive \? deriveSubAgents\(\(activeRun && activeRun\.subAgents\) \|\| \[\], null, \[\], liveForActive\)/);
  assert.match(app, /<ConversationTerminals[\s\S]{0,400}subAgents=\{termSubAgents\}/);
});

// Item 81 F20 (4 Dec 09:11): an Agent call with no subagent_type showed "coder" on its card; Claude Code runs it as general-purpose.
test('F20: an Agent call without a type reads general-purpose, with its type as given', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const subs = rh.deriveSubAgents([], null, [], { tools: [
    { id: 'toolu_a', name: 'Agent', status: 'running', args: { description: 'Report first line of tip.js' } },
    { id: 'toolu_b', name: 'Agent', status: 'running', args: { description: 'Count files', subagent_type: 'Explore' } },
  ] });
  assert.deepEqual(subs.map((s) => s.jobRole), ['general-purpose', 'Explore']);
});

// Item 81 F22 (4 Dec 09:43): before its call's words had streamed in, a helper's card read
// "subagent-1", a made-up name numbered by its place among all the chat's tool calls.
test('F22: a helper whose call has no words yet is numbered among the helpers, and keeps its card', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const read = (id) => ({ id, name: 'Read', status: 'done', args: { file_path: '/w/a.txt' } });
  const early = rh.deriveSubAgents([], null, [{ role: 'assistant', tools: [read('toolu_r1'), read('toolu_r2'), read('toolu_r3')] }], { tools: [
    { id: 'toolu_h1', name: 'Agent', status: 'running', args: {} },
    read('toolu_r4'),
    { id: 'toolu_h2', name: 'Task', status: 'running', args: {} },
  ] });
  assert.deepEqual(early.map((s) => s.name), ['Helper 1', 'Helper 2']);
  assert.ok(early.every((s) => !/subagent-/.test(s.name)));
  const later = rh.deriveSubAgents([], null, [], { tools: [{ id: 'toolu_h1', name: 'Agent', status: 'running', args: { description: 'Count lines in tip.test.js' } }] });
  assert.equal(later[0].name, 'Count lines in tip.test.js');
  assert.equal(later[0].key, early[0].key, 'the same card (its key is the call id), so it does not redraw');
});

// Item 81 F21 (4 Dec 09:12): a Claude Code helper's card offered "Note for … only…" and Tell, but only
// a Swarm team listens for notes, so the note could only fail ("This agent is not taking notes now").
test('F21: a helper a CLI started with its Agent tool shows no note box', async () => {
  const at = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  at._resetAgentTerminals();
  const subs = [
    { key: AGENT_ID, name: 'Count entries from ls -la', status: 'running', jobRole: 'general-purpose' },
    { key: 't1', name: 'Reply kiwi', status: 'running', tier: 'small' },
  ];
  const { list } = at.agentCards('c1', { subAgents: subs, swarmInfo: null, turns: null, mainLabel: 'Akron' });
  const helper = list.find((a) => a.key === AGENT_ID);
  const worker = list.find((a) => a.label === 'Reply kiwi');
  assert.equal(helper.noNotes, true);
  assert.ok(!worker.noNotes, 'a Swarm worker still takes notes');
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'AgentTerminals.jsx'), 'utf8');
  assert.match(src, /\{!agent\.earlier && !agent\.noNotes && <StepIn /);
});
