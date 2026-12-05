require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 89 (owner, 4 Dec 12:14, screenshot of the Environment panel's Agent Workers: four Claude Code
// helpers, each "GENERAL-PURPOSE · 1t" and no model): "why agent workers not showing models".
// A card had a model only when the Agent call named one, which Claude Code's calls seldom do, and its
// "1t" was made up. Claude Code names the model on each helper's own messages (parent_tool_use_id)
// and puts the helper's totals on the Agent call's result (tool_use_result: agentType, totalTokens,
// totalDurationMs, totalToolUseCount), as in a real `claude -p … --output-format stream-json
// --verbose` run of 4 Dec 08:18. No CLI is started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cliRunner = require('../electron/cli-runner');

const AGENT_ID = 'toolu_01EJBZ7uvPagent89';
const READ_ID = 'toolu_01Rnmwc5pSread89';
const EVENTS = [
  { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id: AGENT_ID, name: 'Agent', input: { description: 'Count lines in tip.test.js', prompt: 'Read tip.test.js and report how many lines it has.' } }] } },
  { type: 'assistant', parent_tool_use_id: AGENT_ID, message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: READ_ID, name: 'Read', input: { file_path: '/w/tip.test.js' } }] } },
  { type: 'user', parent_tool_use_id: AGENT_ID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: READ_ID, content: '1\tconst test = 1;' }] } },
  { type: 'assistant', parent_tool_use_id: AGENT_ID, message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'It has 5 lines.' }] } },
  { type: 'user', parent_tool_use_id: null, tool_use_result: { status: 'completed', agentId: 'aa58', agentType: 'general-purpose', content: [], totalDurationMs: 2185, totalTokens: 15361, totalToolUseCount: 1, usage: {} }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: AGENT_ID, content: [{ type: 'text', text: 'It has 5 lines.' }] }] } },
];

function run() {
  const state = { streamedText: '', finalText: '', usage: {}, seenToolIds: new Set(), seenAssistantIds: new Set(), cliError: '' };
  const evts = [];
  for (const ev of EVENTS) cliRunner.parseNdjsonEvent(ev, state, (e) => evts.push(e), () => {}, () => {});
  return { evts, state };
}

test('the helper\'s model is said once, on its Agent call; the turn keeps the chat agent\'s model', () => {
  const { evts, state } = run();
  const said = evts.filter((e) => e.type === 'subagent_model');
  assert.deepEqual(said, [{ type: 'subagent_model', id: AGENT_ID, model: 'claude-haiku-5-5' }]);
  assert.equal(state.model, 'claude-sonnet-5-5', 'a helper on another model no longer stands in for the turn\'s');
  const result = evts.find((e) => e.type === 'toolResult' && e.id === AGENT_ID);
  assert.deepEqual(result.agent, { type: 'general-purpose', tokens: 15361, ms: 2185, tools: 1 });
  const readResult = evts.find((e) => e.type === 'toolResult' && e.id === READ_ID);
  assert.equal(readResult.agent, undefined, 'only an Agent call\'s result carries totals');
});

test('the card shows the model, tokens, time and the helper\'s own calls; never a made-up "1t"', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const live = { tools: [
    { id: AGENT_ID, name: 'Agent', status: 'done', args: { description: 'Count lines in tip.test.js' }, subModel: 'claude-haiku-5-5', agent: { type: 'general-purpose', tokens: 15361, ms: 2185, tools: 1 } },
    { id: READ_ID, name: 'Read', status: 'done', args: { file_path: '/w/tip.test.js' }, parentId: AGENT_ID },
  ] };
  const [card] = rh.deriveSubAgents([], null, [], live);
  assert.equal(card.model, 'claude-haiku-5-5');
  assert.equal(card.tokens, 15361);
  assert.equal(card.ms, 2185);
  assert.equal(card.progress.tools, 1);
  assert.equal(card.jobRole, 'general-purpose');

  // While it still runs (no totals yet): its own calls so far are counted.
  const running = { tools: [
    { id: AGENT_ID, name: 'Agent', status: 'running', args: { description: 'Count lines' }, subModel: 'claude-haiku-5-5' },
    { id: READ_ID, name: 'Read', status: 'done', args: {}, parentId: AGENT_ID },
    { id: 'toolu_x', name: 'Grep', status: 'running', args: {}, parentId: AGENT_ID },
  ] };
  const [busy] = rh.deriveSubAgents([], null, [], running);
  assert.equal(busy.model, 'claude-haiku-5-5');
  assert.equal(busy.progress.tools, 2);

  // A call that names a model (Claude Code's "sonnet") shows it until the real one is known.
  const [asked] = rh.deriveSubAgents([], null, [], { tools: [{ id: 'a2', name: 'Agent', status: 'running', args: { description: 'x', model: 'sonnet' } }] });
  assert.equal(asked.model, 'sonnet');

  // A chat saved before this knew nothing of it: no model, and no invented call count.
  const [old] = rh.deriveSubAgents([], null, [{ tools: [{ id: 'old1', name: 'Agent', status: 'done', args: { description: 'Report first line of tip.js' } }] }]);
  assert.equal(old.model, null);
  assert.equal(old.progress.tools, 0);
});

test('the window keeps what the stream says: the model on the Agent call, its totals, and each helper call\'s parent', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8');
  assert.match(src, /case 'subagent_model':[\s\S]{0,300}subModel: String\(evt\.model\)/);
  assert.match(src, /evt\.agent \? \{ agent: evt\.agent \} : null/);
  assert.match(src, /evt\.parentToolUseId \? \{ parentId: String\(evt\.parentToolUseId\) \} : null/);
});

// F1 (hand test 12:29): the card cut "claude-sonnet-5-5" to "claude-sonnet-5-": the chip was 18 characters
// wide with the logo inside, and its flex box turned the ellipsis off. It shows the short name now.
test('F1: a worker card shows the short model name, the full id in its tooltip, and ends a long one in "…"', async () => {
  const wt = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'workspaceTree.js')).href);
  assert.equal(wt.shortModel('claude-sonnet-5-5'), 'sonnet-5.5');
  assert.equal(wt.shortModel('claude-haiku-4-5-20251001'), 'haiku-4.5');
  const jsx = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(jsx, /title=\{a\.model \+[\s\S]{0,160}<span className="mc-model-name">\{shortModel\(a\.model\)\}<\/span>/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app-4-team-ide.css'), 'utf8');
  assert.match(css, /\.mc-model-name \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/);
});

// Item 89 F2 (hand test 4 Dec, 14:28): a second helper with the same task as an earlier one in the chat
// ("Read package.json name and version", once on haiku, later on sonnet) had no card of its own.
test('F2: two helpers with the same task each get a card; one call met twice is one card', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const call = (id, model, tokens) => ({ id, name: 'Agent', status: 'done', subModel: model, agent: { type: 'general-purpose', tokens, ms: 2000, tools: 1 }, args: { description: 'Read package.json name and version' } });
  const first = call('toolu_a1', 'claude-haiku-5-5', 14700);
  const second = call('toolu_b2', 'claude-sonnet-5-5', 14670);
  const messages = [{ tools: [first] }, { tools: [second] }];
  const cards = rh.deriveSubAgents([], null, messages, { tools: [second] }); // the live turn repeats the newest call
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => [c.key, c.handle, c.model, c.tokens]), [
    ['toolu_a1', 'read-package-json-name-and-versi', 'claude-haiku-5-5', 14700],
    ['toolu_b2', 'read-package-json-name-and-versi-2', 'claude-sonnet-5-5', 14670],
  ]);
  assert.equal(cards[1].name, 'Read package.json name and version', 'the card keeps the words; only its key is numbered');
  // A third with the same words is "-3"; a call without an id (old saved chats) stays merged as before.
  const third = call('toolu_c3', 'claude-haiku-5-5', 1);
  assert.equal(rh.deriveSubAgents([], null, [...messages, { tools: [third] }]).at(-1).handle, 'read-package-json-name-and-versi-3');
  const noId = { ...call('', 'x', 1), id: undefined };
  assert.equal(rh.deriveSubAgents([], null, [{ tools: [first] }, { tools: [noId] }]).length, 1);
});

// Item 89 F3 (hand test 4 Dec, 14:39): the numbered card showed its key: "Count lines in tip.js · @count-lines-in-tip-js-2".
test('F3: a card made from a helper call never shows its key as an @name', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const call = (id) => ({ id, name: 'Agent', status: 'done', args: { description: 'Count lines in tip.js' } });
  const cards = rh.deriveSubAgents([], null, [{ tools: [call('toolu_1')] }, { tools: [call('toolu_2')] }]);
  assert.deepEqual(cards.map((c) => [c.handle, c.fromCall]), [['count-lines-in-tip-js', true], ['count-lines-in-tip-js-2', true]]);
  // Cards from a team (Swarm members, sent as events) keep showing their @name when it differs.
  assert.equal(rh.deriveSubAgents([{ key: 'h1', handle: 'ui-dev', name: 'Builds the web page' }], null, [])[0].fromCall, undefined);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(src, /const showHandle = a\.handle && !a\.fromCall && normSlug\(a\.handle\) !== normSlug\(a\.name\);/);
});
