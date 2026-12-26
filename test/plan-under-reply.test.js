'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 25 Dec 2026: "not showing annoying 2/2 steps or 1/1 steps. but show steps and plans same like claude app do".
// Every engine's list becomes one plan (src/utils/planSteps.js), drawn as a quiet list with no counts (PlanList.jsx).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const load = (rel) => {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom'], logLevel: 'silent' });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { planOf } = load('src/utils/planSteps.js');
const { PlanList } = load('src/components/chat/PlanList.jsx');
const Icon = ({ name }) => React.createElement('svg', { 'data-icon': name });
const draw = (props) => renderToStaticMarkup(React.createElement(PlanList, { Icon, ...props }));
const call = (name, args, more = {}) => ({ id: name + Math.random(), name, status: 'done', args, ...more });
const short = (tools) => planOf(tools).map((s) => `${s.state}:${s.text}`);
const WANT = ['done:Read the store', 'now:Write the search', 'open:Run the tests'];
const TODOS = [{ content: 'Read the store', status: 'completed' }, { content: 'Write the search', activeForm: 'Writing the search', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }];

test('every engine\'s own way of keeping a list gives the same plan', () => {
  assert.deepStrictEqual(short([call('TodoWrite', { todos: TODOS })]), WANT, 'Akron, OpenCode, Cursor');
  assert.deepStrictEqual(short([call('mcp__akron__TodoWrite', { todos: TODOS })]), WANT, 'Claude Code through the bridge');
  assert.deepStrictEqual(short([call('update_plan', { plan: [{ step: 'Read the store', status: 'completed' }, { step: 'Write the search', status: 'inProgress' }, { step: 'Run the tests', status: 'pending' }] })]), WANT, 'Codex');
  assert.deepStrictEqual(short([call('SetTodoList', { todos: [{ title: 'Read the store', status: 'done' }, { title: 'Write the search', status: 'in_progress' }, { title: 'Run the tests', status: 'pending' }] })]), WANT, 'Kimi');
  assert.deepStrictEqual(short([call('write_todos', { todos: [{ description: 'Read the store', status: 'completed' }, { description: 'Write the search', status: 'in_progress' }, { description: 'Run the tests', status: 'pending' }] })]), WANT, 'Gemini');
  assert.deepStrictEqual(short([call('update_todo', { todos: '- [x] Read the store\n- [>] Write the search\n- [ ] Run the tests' })]), WANT, 'Copilot');
  assert.deepStrictEqual(short([call('TodoWrite', { todos: JSON.stringify(TODOS) })]), WANT, 'a model that sends the list as text');
  assert.deepStrictEqual(short([call('TodoWrite', { todos: [{ id: '1', content: 'Read the store', status: 'TODO_STATUS_COMPLETED' }, { id: '2', content: 'Write the search', status: 'TODO_STATUS_IN_PROGRESS' }, { id: '3', content: 'Run the tests', status: 'TODO_STATUS_PENDING' }] })]), WANT, 'Cursor\'s names of the states');
});

test('Grok changes single steps, a board makes and changes them one by one', () => {
  const first = call('todo_write', { merge: false, todos: [{ id: 'a', content: 'Read the store', status: 'in_progress' }, { id: 'b', content: 'Write the search', status: 'pending' }, { id: 'c', content: 'Run the tests', status: 'pending' }] });
  assert.deepStrictEqual(short([first, call('todo_write', { merge: true, todos: [{ id: 'a', status: 'completed' }, { id: 'b', status: 'in_progress' }] })]), WANT);
  const make = (subject, n) => call('TaskCreate', { subject, description: 'more words' }, { result: `Task #${n} created successfully` });
  const board = [make('Read the store', 1), make('Write the search', 2), make('Something else', 3), make('Run the tests', 4), call('TaskUpdate', { taskId: '1', status: 'completed' }), call('TaskUpdate', { taskId: '2', status: 'in_progress', activeForm: 'Writing the search' }), call('TaskUpdate', { taskId: '3', status: 'deleted' })];
  assert.deepStrictEqual(short(board), WANT);
  assert.deepStrictEqual(short([...board, call('TaskList', {}), call('TaskGet', { taskId: '2' })]), WANT, 'reading the board changes nothing');
});

test('one step, an empty list, a refused call, a helper\'s list and odd input are no plan; the newest list counts', () => {
  assert.deepStrictEqual(planOf([call('TodoWrite', { todos: TODOS.slice(0, 1) })]), [], 'no "1/1"');
  assert.deepStrictEqual(planOf([call('TodoWrite', { todos: TODOS }), call('TodoWrite', { todos: [] })]), [], 'taken back');
  assert.deepStrictEqual(planOf([call('TodoWrite', { todos: TODOS }, { status: 'error' })]), []);
  assert.deepStrictEqual(planOf([call('TodoWrite', { todos: TODOS }, { parentId: 'x' })]), []);
  for (const odd of [undefined, null, [], [null], [call('TodoWrite', null)], [call('TodoWrite', { todos: 'later' })], [call('TodoWrite', { todos: '{"todos":"later"}' })], [call('TodoWrite', { todos: '{"plan":{"a":1}}' })], [call('TodoWrite', { todos: '7' })], [call('TodoWrite', { todos: [null, 4, {}] })], [call('Bash', { command: 'ls' })], [call('task_boundary', { TaskName: 'x' })]]) assert.deepStrictEqual(planOf(odd), [], JSON.stringify(odd));
  assert.deepStrictEqual(short([call('TodoWrite', { todos: [{ content: 'Old', status: 'pending' }, { content: 'Older', status: 'pending' }] }), call('TodoWrite', { todos: TODOS })]), WANT);
  assert.deepStrictEqual(short([call('TodoWrite', { todos: [{ content: '1. Read the store', status: 'completed' }, { content: 'Step 2: Write the search', status: 'in_progress' }, { content: '3) Run the tests', status: 'pending' }] })]), WANT, 'numbers in front are left out');
  assert.deepStrictEqual(short([call('TodoWrite', { todos: [{ content: 'Upgrade to 2.0 of the kit', status: 'pending' }, { content: '3 tests for the store', status: 'pending' }] })]), ['open:Upgrade to 2.0 of the kit', 'open:3 tests for the store'], 'a number that belongs to the step stays');
});

test('a step whose file was written later is ticked, though the model forgot', () => {
  const todos = [{ content: 'Write src/store.js', status: 'pending' }, { content: 'Run the tests', status: 'pending' }];
  assert.deepStrictEqual(short([call('TodoWrite', { todos }), call('Write', { file_path: '/p/src/store.js', content: 'x' })]), ['done:Write src/store.js', 'now:Run the tests']);
});

test('drawn while the turn runs: a list with a tick, the step in progress in its own words, and no counts', () => {
  const html = draw({ tools: [call('TodoWrite', { todos: TODOS })], live: true });
  assert.match(html, /<ol class="plan-steps-list" aria-label="Plan">/);
  assert.match(html, /plan-step done[^]*data-icon="Check"[^]*Read the store/);
  assert.match(html, /plan-step now" aria-current="step"[^]*Writing the search[^]*In progress/);
  assert.match(html, /plan-step open[^]*Run the tests[^]*Not started/);
  assert.ok(!/<button/.test(html), 'nothing to open: it stands there');
  assert.ok(!/\d\s*\/\s*\d|\bsteps?\b(?!-)[^"<]*\d|\d+ of \d+|%/.test(html.replace(/class="[^"]*"/g, '')), html);
});

test('under a finished reply it is one line that opens with a click; what was left undone stands open', () => {
  const all = TODOS.map((t) => ({ ...t, status: 'completed' }));
  const html = draw({ tools: [call('TodoWrite', { todos: all })] });
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*><span>Plan<\/span>/);
  assert.ok(!/Read the store/.test(html) && !/\d/.test(html.replace(/class="[^"]*"/g, '')), html);
  const left = draw({ tools: [call('TodoWrite', { todos: TODOS })] });
  assert.match(left, /aria-expanded="true"/); assert.match(left, /Run the tests/); assert.ok(!/aria-current/.test(left), 'nothing runs any more');
  assert.strictEqual(draw({ tools: [call('Bash', { command: 'ls' })], live: true }), '');
});

test('a long plan folds what was done long ago, and keeps the current and every open step in sight', () => {
  const todos = Array.from({ length: 24 }, (_, i) => ({ content: `Part ${String.fromCharCode(65 + i)}`, status: i < 15 ? 'completed' : i === 15 ? 'in_progress' : 'pending' }));
  const html = draw({ tools: [call('TodoWrite', { todos })], live: true });
  assert.match(html, /Earlier steps/); assert.ok(!/Part A</.test(html)); assert.match(html, /Part P</);
  for (let i = 15; i < 24; i++) assert.ok(html.includes(`Part ${String.fromCharCode(65 + i)}<`));
});

test('the chat and the finished reply both draw it, and no place in the chat counts steps', () => {
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /<PlanList tools=\{live\.tools\} live Icon=\{Icon\} \/>/);
  assert.match(read('src', 'App.jsx'), /m\.role === 'assistant' && \(<><PlanList tools=\{m\.tools\} Icon=\{Icon\} \/>/);
  const words = read('src', 'utils', 'appHelpers.jsx');
  assert.ok(!/todos\.length\} done/.test(words), 'no "2/3 done" in the words for the call');
});

test('Claude Code gets the plan tool on a person\'s own turn, at once and without asking; nobody else gets it', async () => {
  const b = require('../electron/tool-bridge');
  const names = (groups) => b.bridgeTools([], groups).map((t) => t.name);
  assert.deepStrictEqual(names(['approve', 'plan']), ['approve_tool_use', 'TodoWrite']);
  assert.ok(!names(['approve']).includes('TodoWrite')); assert.ok(!names(null).includes('TodoWrite'));
  const def = b.bridgeTools([], ['plan'])[0];
  assert.strictEqual(def._meta['anthropic/alwaysLoad'], true); assert.match(def.description, /same message as the next real tool call, never alone/);
  const ask = (groups, args) => b.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'TodoWrite', arguments: args } }, { groups, toolDefinitions: [], approve: () => { throw new Error('asked'); } });
  assert.strictEqual((await ask(['approve', 'plan'], { todos: TODOS })).result.isError, undefined);
  assert.strictEqual((await ask(['plan'], { todos: 'x' })).result.isError, true);
  assert.ok((await ask(['approve'], { todos: TODOS })).error, 'without the group it does not exist');
});

test('the first message after the start waits for Akron\'s own tools, not longer than needed, and not when none are coming', async () => {
  const b = require('../electron/tool-bridge');
  const took = async (p) => { const t = Date.now(); const r = await p; return [r, Date.now() - t]; };
  assert.ok((await took(b.whenUp(5000)))[1] < 200, 'nothing is coming: no wait');
  b.expect(); setTimeout(() => b.settled(), 120);
  const [up, ms] = await took(b.whenUp(5000)); assert.strictEqual(up, false); assert.ok(ms >= 100 && ms < 2000, String(ms));
  b.expect(); assert.ok((await took(b.whenUp(80)))[1] < 1500, 'not for ever');
  const stop = new AbortController(); setTimeout(() => stop.abort(), 50); assert.ok((await took(b.whenUp(8000, stop.signal)))[1] < 1500, 'Stop ends the wait');
  b.settled();
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'cli-runner.js'), 'utf8'), /if \(!leanTurn && !noTools\) await require\('\.\/tool-bridge'\)\.whenUp\(undefined, signal\)/);
  const boot = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8'); assert.strictEqual((boot.match(/require\('\.\.\/tool-bridge'\)\.settled\(\)/g) || []).length, 2); assert.match(boot, /async function startRuntimes\(\) \{\n\s*try \{ require\('\.\.\/tool-bridge'\)\.expect\(\)/);
});

test('the agent is told to keep the plan true and to speak in sentences, not in counts', () => {
  const llm = fs.readFileSync(path.join(ROOT, 'electron', 'llm.js'), 'utf8');
  assert.strictEqual((llm.match(/The app shows (?:it|that plan) to the user under your message/g) || []).length, 2, 'in the full and in the short instructions');
  assert.ok(!/The user does not see that list|is not shown to the user/.test(llm));
  assert.match(llm, /write one short plain sentence in the same message as those tool calls/);
  assert.match(llm, /Before a group of tool calls, one short sentence on what you found and what you do now/);
});

test('Codex\'s plan events reach the chat as a list call, from its server and from `codex exec`', () => {
  const cli = require('../electron/cli-runner');
  const seen = []; cli.planEvent((e) => seen.push(e), 'plan-1', [{ step: 'Read the store', status: 'completed' }, { step: 'Run the tests', status: 'pending' }]);
  assert.deepStrictEqual(seen.map((e) => `${e.type}:${e.name}`), ['tool:update_plan', 'toolResult:update_plan']);
  assert.deepStrictEqual(short([{ ...seen[0], status: 'done' }]), ['done:Read the store', 'open:Run the tests']);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'codex-app-server.js'), 'utf8'), /method === 'turn\/plan\/updated' && Array\.isArray\(p\.plan\)/);
});
