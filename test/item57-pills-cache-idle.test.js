'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 57d (branch card pills), 57l (prompt-cache timer) and 57a (the Idle lane on Mission Control).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const imp = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const S = (...ids) => new Set(ids);

// ---------- 57d ----------
test('pill state: waiting beats failed beats unread; a running chat has none', async () => {
  const { pillStateOf } = await imp('src', 'components', 'sidebar', 'branchPills.js');
  const failed = { id: 'f', messages: [{ role: 'assistant', content: 'x', error: 'boom' }], unread: true };
  assert.equal(pillStateOf({ id: 'w', messages: [] }, { waiting: S('w') }), 'waiting');
  assert.equal(pillStateOf({ id: 'q', messages: [] }, { questions: S('q') }), 'waiting');
  assert.equal(pillStateOf(failed, {}), 'failed');
  assert.equal(pillStateOf({ ...failed, id: 'w2' }, { waiting: S('w2') }), 'waiting');
  assert.equal(pillStateOf({ id: 'u', unread: true, messages: [{ role: 'assistant', content: 'ok' }] }, {}), 'unread');
  assert.equal(pillStateOf(failed, { running: S('f') }), '', 'running: the ring shows instead');
  assert.equal(pillStateOf({ id: 's', messages: [{ role: 'assistant', error: 'stopped', interrupted: true }] }, {}), '', 'a stop by the user is not a failure');
  assert.equal(pillStateOf({ id: 'n', messages: [{ role: 'assistant', content: 'ok' }] }, {}), '');
  assert.equal(pillStateOf({ id: 'n', messages: [{ role: 'assistant', content: 'ok' }] }, { unread: S('n') }), 'unread', 'an unread inbox result counts');
});

test('inbox unread results are shared with the sidebar: finished and failed, not needs-you', async () => {
  const { unreadResultIds, publishInboxUnread, getInboxUnread } = await imp('src', 'components', 'inbox', 'inboxUnread.js');
  const ids = unreadResultIds([
    { convId: 'a', kind: 'done', read: false },
    { convId: 'b', kind: 'failed', read: false },
    { convId: 'c', kind: 'needs-you', read: false },
    { convId: 'd', kind: 'done', read: true },
  ]);
  assert.deepEqual([...ids].sort(), ['a', 'b']);
  publishInboxUnread(ids);
  assert.deepEqual([...getInboxUnread()].sort(), ['a', 'b']);
  assert.match(read('src', 'components', 'inbox', 'AgentHub.jsx'), /publishInboxUnread\(unreadResultIds\(inbox\)\)/);
});

test('branch pills: counted per kind, in a fixed order, archived chats left out', async () => {
  const { branchPills } = await imp('src', 'components', 'sidebar', 'branchPills.js');
  const convs = [
    { id: 'a', unread: true, messages: [] },
    { id: 'b', unread: true, messages: [] },
    { id: 'c', messages: [{ role: 'assistant', error: 'x' }] },
    { id: 'd', messages: [] },
    { id: 'e', unread: true, archived: true, messages: [] },
  ];
  const pills = branchPills(convs, { waiting: S('d') });
  assert.deepEqual(pills.map((p) => [p.label, p.count]), [['Waiting on you', 1], ['Last turn failed', 1], ['Unread result', 2]]);
  assert.deepEqual(branchPills([{ id: 'x', messages: [] }], {}), []);
  const side = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(side, /branchPills\(card\.convs, \{ running: runningSet, waiting: waitingPermissionConvIds, unread: inboxUnread \}\)/);
  assert.match(side, /className=\{'wt-pill wt-pill-' \+ p\.id\}/);
});

// ---------- 57l ----------
test('cache rule: Claude and OpenAI keep a 5-minute prompt cache; others show no timer', async () => {
  const { cacheRuleFor } = await imp('src', 'components', 'chat', 'cacheTimer.js');
  assert.deepEqual(cacheRuleFor('claude-opus-5-5'), { ttl: 300000, name: 'Claude' });
  assert.equal(cacheRuleFor('sonnet-5.5').name, 'Claude');
  assert.equal(cacheRuleFor('', 'anthropic').name, 'Claude');
  assert.equal(cacheRuleFor('gpt-5.5-codex').name, 'OpenAI');
  assert.equal(cacheRuleFor('o3').name, 'OpenAI');
  assert.equal(cacheRuleFor('deepseek-v4-flash'), null);
  assert.equal(cacheRuleFor('gemini-3-pro'), null);
});

test('cache window counts down from the last call; nothing while a turn runs or after it closes', async () => {
  const { cacheWindow, fmtRemaining } = await imp('src', 'components', 'chat', 'cacheTimer.js');
  const at = 1_000_000;
  const w = cacheWindow({ model: 'claude-sonnet-5-5', at, cache_read_input_tokens: 12000 }, { now: at + 28_000 });
  assert.deepEqual(w, { active: true, remainingMs: 272_000, ttl: 300_000, name: 'Claude', warm: true });
  assert.equal(fmtRemaining(w.remainingMs), '4:32');
  assert.equal(fmtRemaining(999), '0:01');
  assert.equal(cacheWindow({ model: 'claude-sonnet-5-5', at }, { now: at + 300_000 }).active, false, 'closed at 5:00');
  assert.equal(cacheWindow({ model: 'claude-sonnet-5-5', at }, { now: at + 1000 }).warm, false, 'no cache figures: not marked warm');
  assert.equal(cacheWindow({ model: 'claude-sonnet-5-5', at }, { now: at, streaming: true }), null);
  assert.equal(cacheWindow({ model: 'claude-sonnet-5-5' }, { now: at }), null, 'no call yet');
  assert.equal(cacheWindow({ model: 'deepseek-chat', at }, { now: at }), null);
  assert.equal(cacheWindow(null), null);
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /<CacheTimerChip usage=\{lastUsage\} provider=\{provider\} streaming=\{streaming\} \/>/);
});

// ---------- 57a ----------
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const H = 3600000;
const chat = (id, messages, ageMs) => ({ id, title: id, cwd: '/w/x', updatedAt: NOW - ageMs, messages });
const user = (t) => ({ role: 'user', content: t });
const reply = (t, extra = {}) => ({ role: 'assistant', content: t, model: 'claude-sonnet-5-5', ...extra });

test('board lanes: Needs you, Working, Ready for review, Done and Idle (Done untouched for 12 h)', async () => {
  const { LANES, buildBoard, IDLE_AFTER_MS } = await imp('src', 'utils', 'sessionBoard.js');
  assert.deepEqual(LANES.map((l) => l.label), ['Needs you', 'Working', 'Ready for review', 'Done', 'Idle']);
  assert.equal(IDLE_AFTER_MS, 12 * H);
  const convs = [
    chat('fresh', [user('q'), reply('a')], 2 * H),
    chat('parked', [user('q'), reply('a')], 13 * H),
    chat('review-old', [user('q'), reply('a', { tools: [{ name: 'Edit' }] })], 72 * H),
    chat('failed-old', [user('q'), reply('a', { error: true })], 72 * H),
  ];
  const b = buildBoard(convs, { now: NOW });
  const ids = (l) => b.lanes[l].map((c) => c.id);
  assert.deepEqual(ids('done'), ['fresh']);
  assert.deepEqual(ids('idle'), ['parked']);
  assert.equal(b.lanes.idle[0].state, 'Idle');
  assert.deepEqual(ids('review'), ['review-old'], 'changed files still wait for review');
  assert.deepEqual(ids('blocked'), ['failed-old'], 'a failure still needs you');
  assert.deepEqual(buildBoard(convs, { now: NOW, idleAfterMs: 0 }).lanes.idle, [], 'idleAfterMs 0 turns the lane off');
  const many = Array.from({ length: 30 }, (_, i) => chat('i' + i, [user('q'), reply('a')], 20 * H + i));
  const bm = buildBoard(many, { now: NOW });
  assert.equal(bm.lanes.idle.length, 24);
  assert.equal(bm.hidden.idle, 6);
  assert.match(read('src', 'components', 'MissionControlPane.jsx'), /idle: 'Done, untouched for 12 h or more'/);
});
