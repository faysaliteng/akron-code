'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 95 (hand test 4 Dec, 19:46): asked to use its AskUserQuestion tool, Claude Code's question reached
// Akron as an Allow card, "Allow using AskUserQuestion?", showing the call's JSON
// (`AskUserQuestion {"questions":[{"question":"Which carbon weave do you prefer?","header":"Weave",…`), and
// allowing it could not carry an answer. Claude Code takes the answers in the call's input as `answers`
// ("User answers collected by the permission component": question text -> answer, multi-select joined by
// commas). Akron now shows its own question card and hands the picks back that way.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const bridge = require('../electron/tool-bridge');
const { createBridgeApprove } = require('../electron/bridge-approval');
const { createQuestionGate, normalizeAskPayload, answersForCli } = require('../electron/question-gate');

const call = (args, deps) => bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'approve_tool_use', arguments: args } }, deps);
const answerOf = (res) => JSON.parse(res.result.content[0].text);

const WEAVE = { questions: [{ question: 'Which carbon weave do you prefer?', header: 'Weave', options: [{ label: 'Plain', description: 'Plain weave carbon fabric' }, { label: 'Twill', description: 'Twill weave carbon fabric' }], multiSelect: false }] };

test('the card\'s answer becomes Claude Code\'s answers: question text -> label as the model wrote it', () => {
  const n = normalizeAskPayload(WEAVE);
  assert.deepStrictEqual(answersForCli(n, { answers: { q0: 'Twill' }, answer: 'Twill' }), { 'Which carbon weave do you prefer?': 'Twill' });
  const rec = normalizeAskPayload({ questions: [{ question: 'Pick a resin', options: [{ label: 'Epoxy (Recommended)' }, { label: 'Vinyl ester' }] }] });
  assert.deepStrictEqual(answersForCli(rec, { answers: { q0: 'Epoxy' } }), { 'Pick a resin': 'Epoxy (Recommended)' }, 'the card drops "(Recommended)"; the answer keeps the label');
  const multi = normalizeAskPayload({ questions: [{ question: 'Which tows?', options: ['1K', '3K', '12K'], multiSelect: true }, { question: 'Notes?', options: [] }] });
  assert.deepStrictEqual(answersForCli(multi, { answers: { q0: ['1K', '12K'], q1: 'keep it light' } }), { 'Which tows?': '1K, 12K', 'Notes?': 'keep it light' }, 'several picks joined, typed text as it is');
  assert.strictEqual(answersForCli(n, { skipped: true }), null);
  assert.strictEqual(answersForCli(n, '(cancelled)'), null);
  assert.strictEqual(answersForCli(n, { answers: {} }), null);
});

test('askStructured shows Akron\'s question card and resolves with the answers, a skip or a cancel', async () => {
  const events = [];
  const asks = () => events.filter((e) => e.type === 'question');
  const gate = createQuestionGate(new Map());
  const p = gate.askStructured({ raw: WEAVE, runId: 'r1', convId: 'c1', emit: (e) => events.push(e) });
  assert.strictEqual(events[0].type, 'question');
  assert.strictEqual(events[0].question, 'Which carbon weave do you prefer?');
  assert.deepStrictEqual(events[0].options.map((o) => o.label), ['Plain', 'Twill']);
  assert.strictEqual(events[0].convId, 'c1');
  assert.deepStrictEqual(gate.answer(events[0].id, { answers: { q0: 'Twill' }, answer: 'Twill' }), { ok: true });
  assert.deepStrictEqual(await p, { status: 'answered', answers: { 'Which carbon weave do you prefer?': 'Twill' } });
  assert.deepStrictEqual(events[1], { type: 'questionCleared', id: events[0].id, runId: 'r1', convId: 'c1', reason: 'answered' }, 'answered here: the phones drop the card');

  const s = gate.askStructured({ raw: WEAVE, runId: 'r1', emit: (e) => events.push(e) });
  gate.answer(asks()[1].id, { skipped: true });
  assert.deepStrictEqual(await s, { status: 'skipped', answers: null });

  const c = gate.askStructured({ raw: WEAVE, runId: 'r2', emit: (e) => events.push(e) });
  gate.clearRun('r2', () => {});
  assert.deepStrictEqual(await c, { status: 'cancelled', answers: null });

  const plain = gate.ask({ raw: WEAVE, runId: 'r3', emit: (e) => events.push(e) });
  gate.answer(asks()[asks().length - 1].id, { answers: { q0: 'Plain' }, answer: 'Plain' });
  assert.match(await plain, /^Weave: Plain/, 'Akron\'s own models still get the text answer');
});

test('Claude Code\'s AskUserQuestion goes to the question card, never the Allow card, and returns the answers', async () => {
  const prompted = [];
  const asked = [];
  const deps = (reply) => ({
    getMode: () => 'auto', cwd: '/tmp/proj', convId: 'c1', send: () => {},
    loadPermissions: () => ({}), permGate: { checkConversationAllow: () => false },
    promptPermission: async (t, a) => { prompted.push(t); return false; },
    askQuestion: async (q) => { asked.push(q); return reply; },
  });
  const approve = createBridgeApprove(deps({ status: 'answered', answers: { 'Which carbon weave do you prefer?': 'Twill' } }));
  const yes = answerOf(await call({ tool_name: 'AskUserQuestion', input: WEAVE, tool_use_id: 'toolu_1' }, { approve }));
  assert.deepStrictEqual(yes, { behavior: 'allow', updatedInput: { ...WEAVE, answers: { 'Which carbon weave do you prefer?': 'Twill' } } });
  assert.deepStrictEqual(asked, [WEAVE]);
  assert.deepStrictEqual(prompted, [], 'no Allow card');

  const skipped = answerOf(await call({ tool_name: 'AskUserQuestion', input: WEAVE }, { approve: createBridgeApprove(deps({ status: 'skipped', answers: null })) }));
  assert.strictEqual(skipped.behavior, 'deny');
  assert.match(skipped.message, /skipped the question/);
  const closed = answerOf(await call({ tool_name: 'AskUserQuestion', input: WEAVE }, { approve: createBridgeApprove(deps({ status: 'cancelled', answers: null })) }));
  assert.match(closed.message, /closed without an answer/);

  // Other tools keep the Allow card; without a question gate AskUserQuestion keeps the old path.
  prompted.length = 0;
  const askFirst = { ...deps(null), getMode: () => 'ask' };
  await createBridgeApprove(askFirst)('cli:Bash', { command: 'date' });
  await createBridgeApprove({ ...askFirst, askQuestion: null })('cli:AskUserQuestion', WEAVE);
  assert.deepStrictEqual(prompted, ['Bash', 'AskUserQuestion']);
});

test('a lean solo or reasoner turn can still ask; team workers and the planner cannot', () => {
  // Hand test 4 Dec 20:05: in a solo turn Claude Code answered "No such tool available: AskUserQuestion".
  const cli = require('../electron/cli-runner');
  assert.match(cli.CLAUDE_SOLO_TOOLS, /(^|,)AskUserQuestion(,|$)/);
  assert.match(cli.CLAUDE_REASONER_TOOLS, /(^|,)AskUserQuestion(,|$)/);
  assert.doesNotMatch(cli.CLAUDE_WORKER_TOOLS, /AskUserQuestion/);
  assert.doesNotMatch(cli.CLAUDE_PLANNER_TOOLS, /AskUserQuestion/);
  // The list sent as JSON text is read as the list.
  const n = normalizeAskPayload({ questions: JSON.stringify([{ question: 'Which carbon tows do you use?', header: 'Carbon tows', multiSelect: true, options: [{ label: '1K' }, { label: '3K' }, { label: '12K' }] }]) });
  assert.strictEqual(n.questions.length, 1);
  assert.strictEqual(n.questions[0].question, 'Which carbon tows do you use?');
  assert.strictEqual(n.questions[0].multiSelect, true);
  assert.deepStrictEqual(n.questions[0].options.map((o) => o.label), ['1K', '3K', '12K']);
  assert.strictEqual(normalizeAskPayload({ questions: 'not json', question: 'Fallback?' }).questions[0].question, 'Fallback?');
});

test('the chat run passes the question gate to the approver Claude Code asks', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /createBridgeApprove\(\{[^\n]*askQuestion: \(q\) => questionGate\.askStructured\(\{ raw: q, runId, convId, signal: ac\.signal, emit: send \}\)/);
});
