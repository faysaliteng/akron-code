'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 46a: one board of every chat, team and background agent with its state and cost.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'sessionBoard.js')).href);
const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
// A flat price: $1 per million prompt tokens, $2 per million completion tokens.
const estimate = (model, prompt, completion) => ((Number(prompt) || 0) + 2 * (Number(completion) || 0)) / 1e6;

const chat = (id, messages, extra = {}) => ({ id, title: `Chat ${id}`, cwd: '/Users/x/projects/shop', updatedAt: NOW - 60000, messages, ...extra });
const user = (t) => ({ role: 'user', content: t });
const reply = (t, extra = {}) => ({ role: 'assistant', content: t, model: 'claude-sonnet-5-5', ...extra });

test('lanes follow the sidebar status rule: needs you, working, ready for review, done', async () => {
  const { buildBoard } = await load();
  const convs = [
    chat('a', [user('add a test'), reply('Added it.', { tools: [{ name: 'Edit', args: { file_path: 'a.js' } }] })]),
    chat('b', [user('what is 2+2?'), reply('4')]),
    chat('c', [user('build the shop')]),
    chat('d', [user('deploy'), reply('Deploying…')]),
    chat('e', [user('fix it'), reply('This reply failed', { error: true })]),
    chat('f', [user('ask me first')], { updatedAt: NOW - 5000 }),
    chat('g', [user('never answered')]),
    chat('h', [user('x'), reply('y')], { archived: true }),
    chat('i', [user('x'), reply('y')], { parentId: 'b' }),
  ];
  const b = buildBoard(convs, { running: new Set(['c']), waiting: new Set(['d']), questions: new Set(['f']), estimate, now: NOW });
  const ids = (lane) => b.lanes[lane].map((c) => c.id);
  assert.deepEqual(ids('working'), ['c']);
  assert.deepEqual(ids('blocked').sort(), ['d', 'e', 'f']);
  assert.deepEqual(ids('review'), ['a']);
  assert.deepEqual(ids('done'), ['b']);
  assert.equal(b.notStarted, 1, 'a chat with no reply is counted, not shown');
  const states = Object.fromEntries(b.lanes.blocked.map((c) => [c.id, c.state]));
  assert.deepEqual(states, { d: 'Needs approval', e: 'Last turn failed', f: 'Has a question' });
  assert.equal(b.lanes.working[0].asked, 'build the shop', 'a running chat shows what was asked');
  assert.equal(b.lanes.done[0].folder, 'shop');
  assert.equal(b.lanes.done[0].when, '1 min ago');
});

test('cost is the list price of the tokens each turn recorded; subscriptions are marked', async () => {
  const { convCost } = await load();
  const c = chat('a', [
    user('one'),
    reply('ok', { turnUsage: { total: 1500, prompt: 1000, completion: 500 }, provider: 'deepseek' }),
    user('two'),
    reply('ok', { turnUsage: { total: 3000, prompt: 2000, completion: 1000, byModel: { x: { model: 'm1', prompt: 1000, completion: 0, provider: 'deepseek' }, y: { model: 'm2', prompt: 1000, completion: 1000, provider: 'claude' } } } }),
    reply('no usage recorded'),
  ]);
  const cost = convCost(c, estimate);
  assert.equal(cost.tokens, 4500);
  assert.ok(Math.abs(cost.usd - (0.002 + 0.001 + 0.003)) < 1e-9, String(cost.usd));
  assert.equal(cost.subscription, true, 'the last turn ran on the Claude subscription');
  assert.deepEqual(convCost(chat('z', [user('hi')]), estimate), { usd: 0, tokens: 0, subscription: false });
});

test('team workers and background agents are counted from the live run, else from the last reply', async () => {
  const { agentsOf, cardFor } = await load();
  const run = { startedAt: NOW - 30000, swarmInfo: { phase: 'running' }, subAgents: [{ key: '1', handle: 'api', status: 'running' }, { key: '2', handle: 'ui', status: 'done' }, { key: '3', handle: 'db', status: 'error' }], live: { content: 'Wiring the **API** routes now', model: 'claude-opus-5-5' } };
  assert.deepEqual(agentsOf(chat('a', []), run), { total: 3, running: 1, done: 1, failed: 1, background: 0, team: true });
  const bg = chat('b', [user('x'), reply('started', { subAgents: [{ name: 'audit', status: 'running', background: true }] })]);
  assert.deepEqual(agentsOf(bg, null), { total: 1, running: 1, done: 0, failed: 0, background: 1, team: false });
  const card = cardFor(chat('a', [user('build it')]), { running: new Set(['a']), runs: { a: run }, estimate, now: NOW });
  assert.equal(card.state, 'Working');
  assert.equal(card.preview, 'Wiring the API routes now', 'the live text, without Markdown marks');
  assert.equal(card.model, 'claude-opus-5-5');
  assert.equal(card.when, 'running under a minute');
  assert.equal(cardFor(chat('a', [user('x')]), { running: new Set(['a']), runs: { a: { ...run, startedAt: NOW - 5 * 60000 } }, now: NOW }).when, 'running 5 min');
});

test('workers a CLI agent started with its Agent tool count too (3 Dec: the side panel had them, the card did not)', async () => {
  const { agentsOf } = await load();
  const tools = [
    { id: 't1', name: 'Agent', args: { description: 'List files with sizes', subagent_type: 'general-purpose' }, status: 'done' },
    { id: 't2', name: 'Agent', args: { description: 'Read the page title', run_in_background: true }, status: 'done' },
    { id: 't3', name: 'Bash', args: { command: 'ls' } },
    { id: 't4', name: 'Task', args: { description: 'audit' }, isError: true },
  ];
  assert.deepEqual(agentsOf(chat('c', [user('team of two'), reply('Files: …', { tools })]), null), { total: 3, running: 0, done: 2, failed: 1, background: 1, team: false });
  const live = { streaming: true, live: { tools: [{ id: 'x', name: 'Agent', args: { description: 'scan' }, status: 'running' }] } };
  assert.deepEqual(agentsOf(chat('c', [user('go')]), live), { total: 1, running: 1, done: 0, failed: 0, background: 0, team: false });
  assert.equal(agentsOf(chat('d', [user('hi'), reply('hello', { tools: [{ name: 'Read', args: {} }] })]), null).total, 0, 'other tools are not agents');
});

test('previews drop code, Markdown and the tool-actions note, and cut at a word', async () => {
  const { previewText } = await load();
  assert.equal(previewText('## Done\n\nChanged `a.js`:\n```js\nx()\n```\nAll good.\n\n[Tool actions taken in your previous turn — this already happened, do not redo it]\n- Read(a) → b'), 'Done Changed a.js: [code] All good.');
  const long = previewText('word '.repeat(60), 30);
  assert.ok(long.endsWith('…') && long.length <= 31, long);
});

test('long Done and Review lanes keep the newest 24; totals cover every chat', async () => {
  const { buildBoard } = await load();
  const convs = Array.from({ length: 30 }, (_, i) => chat(`d${i}`, [user('q'), reply('a', { turnUsage: { total: 1000, prompt: 1000, completion: 0 } })], { updatedAt: NOW - i * 1000 }));
  const b = buildBoard(convs, { estimate, now: NOW });
  assert.equal(b.lanes.done.length, 24);
  assert.equal(b.lanes.done[0].id, 'd0', 'newest first');
  assert.equal(b.hidden.done, 6);
  assert.equal(b.total.tokens, 30000);
});

test('wired: Mission Control is the session board, with no made-up savings figure', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'MissionControlPane.jsx'), 'utf8');
  assert.match(src, /buildBoard\(/);
  assert.doesNotMatch(src, /Saved vs\. Single-Vendor|estimatedSavedUsd/);
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /<MissionControlPane[\s\S]{0,600}runsByConv=\{runsByConv\}/);
  assert.match(app, /<MissionControlPane[\s\S]{0,800}waitingQuestionConvIds=\{waitingQuestionConvIds\}/);
});

// 3 Dec 20:17 and 20:45: the board's refresh rebuilt the board, which made a new refresh, which ran again,
// without end; every pass sent 60 chats over IPC and swap grew to 89 GB until the Mac froze.
const loadPoller = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'healthPoller.js')).href);
const fakeTimers = () => {
  const list = [];
  return { list, setInterval: (fn, ms) => { list.push({ fn, ms }); return list.length; }, clearInterval: (id) => { if (list[id - 1]) list[id - 1].fn = null; } };
};

test('the health check runs once at start, then once per interval, never two at a time', async () => {
  const { createHealthPoller } = await loadPoller();
  const timers = fakeTimers();
  let release;
  const sent = [];
  const fetchHealth = (s) => { sent.push(s); return new Promise((r) => { release = () => r({ a: { status: 'ok' } }); }); };
  const results = [];
  const p = createHealthPoller({ fetchHealth, getSummary: () => ['chat-a'], onResult: (r) => results.push(r), intervalMs: 10000, timers });
  p.start();
  p.start(); // a second start changes nothing
  assert.equal(sent.length, 1);
  assert.equal(timers.list.length, 1);
  assert.equal(timers.list[0].ms, 10000);
  for (let i = 0; i < 50; i += 1) await p.tick(); // while one is in flight, more ticks send nothing
  assert.equal(sent.length, 1, 'one call in flight at most');
  release(); await new Promise((r) => setImmediate(r));
  assert.equal(results.length, 1);
  const next = timers.list[0].fn(); // the next interval
  assert.equal(sent.length, 2);
  release(); await next;
  p.stop();
  assert.equal(timers.list[0].fn, null, 'stopped: the interval is cleared');
  assert.equal(await p.tick(), false, 'and a late tick does nothing');
  assert.equal(results.length, 2);
});

test('the board makes its poller once: no clock or callback in the effect that polls', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'MissionControlPane.jsx'), 'utf8');
  assert.match(src, /const poller = createHealthPoller\(\{[\s\S]*?intervalMs: 10000,\s*\}\);[\s\S]*?poller\.start\(\);[\s\S]*?\}, \[\]\);/, 'created once, with an empty dependency list');
  assert.match(src, /getSummary: \(\) => summaryRef\.current/);
  assert.match(src, /if \(snapshotRef\.current\) snapshotRef\.current\(res\)/);
  assert.doesNotMatch(src, /useCallback/, 'no callback whose identity can restart the polling');
  assert.match(src, /setInterval\(\(\) => setNow\(Date\.now\(\)\), 30000\)/, 'the clock runs on its own');
});

test('the card time is the last message time, not a stale updatedAt', async () => {
  const { cardFor } = await load();
  const c = chat('a', [user('x'), { ...reply('pong'), ts: NOW - 30000 }], { updatedAt: NOW - 4 * 3600000 });
  assert.equal(cardFor(c, { now: NOW }).when, 'just now');
  assert.equal(cardFor(c, { now: NOW }).updatedAt, NOW - 30000);
});
