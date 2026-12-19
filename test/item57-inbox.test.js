'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 57e: the activity inbox (needs you, finished, mark read, "You're all caught up").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'components', 'inbox', 'inboxModel.js')).href);
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const chat = (id, messages, extra = {}) => ({ id, title: `Chat ${id}`, messages, ...extra });
const S = (...ids) => new Set(ids);

test('a turn that ends gives Finished, an error gives Last turn failed, a stop by the user gives nothing', async () => {
  const { eventsFrom } = await load();
  const convs = [
    chat('a', [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'All **done**.' }]),
    chat('b', [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'x', error: 'Rate limited' }]),
    chat('c', [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'x', interrupted: true }]),
  ];
  const ev = eventsFrom({ running: S('a', 'b', 'c') }, { running: S() }, convs, 1000);
  assert.deepEqual(ev.map((e) => [e.convId, e.kind]), [['a', 'done'], ['b', 'failed']]);
  assert.equal(ev[0].detail, 'All done.');
  assert.equal(ev[1].detail, 'Rate limited');
  assert.equal(ev[0].at, 1000);
});

test('starting to wait for an approval or an answer gives Needs you, once', async () => {
  const { eventsFrom } = await load();
  const convs = [chat('a', []), chat('b', [])];
  const ev = eventsFrom({ waiting: S(), questions: S() }, { waiting: S('a'), questions: S('b') }, convs, 5);
  assert.deepEqual(ev.map((e) => [e.convId, e.kind, e.detail]), [['a', 'needs-you', 'Waiting for your approval'], ['b', 'needs-you', 'Has a question for you']]);
  assert.deepEqual(eventsFrom({ waiting: S('a') }, { waiting: S('a') }, convs), [], 'still waiting is not new');
});

test('one entry per chat and kind; finishing closes the open Needs you; the chat on screen lands read', async () => {
  const { addEvents, inboxView } = await load();
  let list = addEvents([], [{ kind: 'needs-you', convId: 'a', title: 'A', at: 1 }]);
  list = addEvents(list, [{ kind: 'done', convId: 'a', title: 'A', at: 2 }]);
  const needs = list.find((x) => x.kind === 'needs-you');
  assert.equal(needs.read, true, 'answered: the needs-you entry is closed');
  list = addEvents(list, [{ kind: 'done', convId: 'a', title: 'A', at: 3 }]);
  assert.equal(list.filter((x) => x.kind === 'done').length, 1, 'a newer finish replaces the older one');
  assert.equal(list[0].at, 3, 'newest first');
  list = addEvents(list, [{ kind: 'done', convId: 'b', title: 'B', at: 4 }], { activeId: 'b' });
  assert.equal(list.find((x) => x.convId === 'b').read, true);
  const v = inboxView(list);
  assert.equal(v.unread, 1);
  assert.deepEqual(v.finished.map((x) => x.convId), ['a']);
  assert.equal(addEvents([], [{ kind: 'bogus', convId: 'x', at: 1 }]).length, 0, 'unknown kinds are ignored');
});

test('mark read, mark all read, opening a chat, clear read; caught up when nothing is unread', async () => {
  const { addEvents, markRead, markAllRead, markConvRead, clearRead, inboxView, dropMissing } = await load();
  let list = addEvents([], [
    { kind: 'needs-you', convId: 'a', title: 'A', at: 1 },
    { kind: 'done', convId: 'b', title: 'B', at: 2 },
    { kind: 'failed', convId: 'c', title: 'C', at: 3 },
  ]);
  let v = inboxView(list);
  assert.equal(v.caughtUp, false);
  assert.deepEqual(v.needsYou.map((x) => x.convId), ['a'], 'Needs you is its own section');
  assert.deepEqual(v.finished.map((x) => x.convId), ['c', 'b']);
  list = markRead(list, list.find((x) => x.convId === 'c').id);
  assert.equal(inboxView(list).unread, 2);
  list = markConvRead(list, 'a');
  assert.equal(inboxView(list).needsYou.length, 0);
  const same = markConvRead(list, 'a');
  assert.equal(same, list, 'nothing to change: the same list (no re-render)');
  list = markAllRead(list);
  v = inboxView(list);
  assert.equal(v.caughtUp, true);
  assert.equal(v.earlier.length, 3);
  assert.equal(clearRead(list).length, 0);
  assert.deepEqual(dropMissing(list, [{ id: 'a' }]).map((x) => x.convId), ['a'], 'deleted chats leave');
});

test('the inbox is kept in localStorage, capped, and bad data is ignored', async () => {
  const { saveInbox, loadInbox, addEvents, MAX_ITEMS, INBOX_KEY } = await load();
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  const many = addEvents([], Array.from({ length: MAX_ITEMS + 30 }, (_, i) => ({ kind: 'done', convId: 'c' + i, title: 't', at: i })));
  assert.equal(many.length, MAX_ITEMS);
  saveInbox(many, storage);
  assert.equal(loadInbox(storage).length, MAX_ITEMS);
  store.set(INBOX_KEY, '{oops');
  assert.deepEqual(loadInbox(storage), []);
  store.set(INBOX_KEY, JSON.stringify([{ id: 'x' }, { id: 'y', convId: 'c', kind: 'done' }]));
  assert.equal(loadInbox(storage).length, 1);
});

test('wired: App renders the hub beside the bell; the panel says when you are all caught up', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /<AgentHub [^\n]*\/><NotificationCenter/);
  assert.ok(app.split('\n').length < 3500, 'App.jsx stays under 3500 lines');
  const ui = read('src', 'components', 'inbox', 'ActivityInbox.jsx');
  assert.match(ui, /You&rsquo;re all caught up/);
  assert.match(ui, /Mark all read/);
  assert.match(ui, />Needs you</);
  assert.match(ui, />Finished</);
  const hub = read('src', 'components', 'inbox', 'AgentHub.jsx');
  assert.match(hub, /eventsFrom\(prev, next/);
  assert.match(hub, /markConvRead\(list, activeId\)/);
});
