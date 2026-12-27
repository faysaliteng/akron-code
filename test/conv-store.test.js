'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 3 Dec 00:12 (installed 1.7.40, ~300 chats): "Chats could not be saved: app storage is full."
// Every changed chat now goes to the database; when storage is full, older chats the database holds are
// kept as stubs and load in full when opened. A fake localStorage with a size cap; no real data.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const big = (n) => 'x'.repeat(n);
const conv = (id, ts, msgs = 4, size = 50) => ({ id, ts, title: 'chat ' + id, messages: Array.from({ length: msgs }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: big(size) + i, ts: ts + i })) });

test('stubs: only old chats the database has; the newest and the open chat stay whole', async () => {
  const cs = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'convStore.js')).href);
  const list = [conv('a', 100), conv('b', 300), conv('c', 200), conv('d', 50)];
  const out = cs.slimConvsForStorage(list, { keepFull: 1, confirmed: new Set(['a', 'c', 'b']), keepId: 'c' });
  const byId = Object.fromEntries(out.map((c) => [c.id, c]));
  assert.ok(!byId.b.slim, 'newest stays whole');
  assert.ok(!byId.c.slim, 'the open chat stays whole');
  assert.ok(!byId.d.slim, 'not in the database: never cut');
  assert.strictEqual(byId.a.slim, true);
  assert.strictEqual(byId.a.messageCount, 4);
  assert.strictEqual(byId.a.messages.length, 2);
  assert.strictEqual(byId.a.title, 'chat a');
});

test('opening a chat: the database copy wins when ours is a stub or behind; never a stub over a full chat', async () => {
  const cs = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'convStore.js')).href);
  const full = conv('a', 100, 6);
  const stub = cs.slimConvsForStorage([full], { keepFull: 0, confirmed: new Set(['a']) })[0];
  const back = cs.mergeFullConv(stub, full);
  assert.strictEqual(back.messages.length, 6);
  assert.strictEqual(back.slim, undefined);
  assert.strictEqual(back.messageCount, undefined);
  assert.strictEqual(cs.mergeFullConv(conv('a', 100, 4), conv('a', 100, 6)).messages.length, 6, 'database ahead');
  const local = conv('a', 100, 6);
  assert.strictEqual(cs.mergeFullConv(local, conv('a', 100, 4)), local, 'ours ahead: kept');
  assert.strictEqual(cs.mergeFullConv(local, { ...stub }), local, 'a stub never replaces a full chat');
});

test('changed chats: by signature, skipping stubs and streaming ones', async () => {
  const cs = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'convStore.js')).href);
  const a = conv('a', 1); const b = conv('b', 2); const c = conv('c', 3);
  const saved = new Map([[a.id, cs.convSignature(a)], [b.id, cs.convSignature(b)], [c.id, cs.convSignature(c)]]);
  const b2 = { ...b, messages: [...b.messages, { role: 'user', content: 'more' }] };
  const c2 = { ...c, title: 'renamed' };
  assert.deepStrictEqual(cs.changedConvs([a, b2, c2, { id: 's', slim: true, messages: [] }], saved, new Set(['c'])).map((x) => x.id), ['b']);
});

test('saving with full storage: trimmed, then stubs for chats the database holds, else the warning', async () => {
  const store = new Map();
  let cap = Infinity;
  global.localStorage = {
    setItem(k, v) { if (String(v).length > cap) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } store.set(k, String(v)); },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    removeItem(k) { store.delete(k); },
  };
  const code = require('esbuild').transformSync(fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8'), { loader: 'jsx', format: 'esm', jsx: 'automatic' });
  assert.ok(code.code.includes('slimmed: true'));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(src, /if \(opts\.confirmed && opts\.confirmed\.size\) \{\n\s+for \(const keepFull of \[30, 10, 3\]\)/);
  // The same steps, run on the pure helpers: a list too big even when trimmed fits once old chats are stubs.
  const cs = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'convStore.js')).href);
  const list = Array.from({ length: 40 }, (_, i) => conv('c' + i, i, 4, 2000));
  cap = JSON.stringify(list).length / 2;
  assert.throws(() => localStorage.setItem('autobot:convs', JSON.stringify(list)));
  const slim = cs.slimConvsForStorage(list, { keepFull: 10, confirmed: new Set(list.map((c) => c.id)) });
  assert.doesNotThrow(() => localStorage.setItem('autobot:convs', JSON.stringify(slim)));
  assert.strictEqual(slim.filter((c) => c.slim).length, 30);
  delete global.localStorage;
});

test('wired: every changed chat to the database, confirmed ids to the save, full copy on open', () => {
  const hook = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAppResilience.js'), 'utf8');
  assert.match(hook, /for \(const c of changedConvs\(convs, savedSigRef\.current, busy\)\)/);
  assert.match(hook, /api\.dbUpsertConv\(c\)\.then/);
  assert.match(hook, /saveConvsJSON\('autobot:convs', convs, \{ confirmed: confirmedRef\.current \}\)/);
  assert.match(hook, /your older chats are kept in Akron\\'s database and load in full when you open them/);
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /window\.autobot\.dbGetConv\(id\)\.then\(async \(db\) => \{/);
  // A link can name a chat that only the database holds: it is put into the list, but not a stub and not one in the trash.
  assert.match(app, /const add = db && !listed && !db\.slim && Array\.isArray\(db\.messages\) && !\(\(await window\.autobot\.dbListTrash\?\.\(\)\) \|\| \[\]\)\.some\(\(t\) => t\.id === id\);/);
  assert.match(app, /if \(i < 0\) return add \? \[db, \.\.\.cs\] : cs;/);
  assert.match(app, /const merged = mergeFullConv\(cs\[i\], db\);/);
  assert.ok(!/window\.autobot\.dbUpsertConv\(cur\)/.test(app), 'the open-chat-only save is gone (no double writes)');
});

test('a chat the app could not save before it ended is found at the next start; a deleted one stays deleted', async () => {
  const cs = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'convStore.js')).href);
  const c = (id, updatedAt, o = {}) => ({ ...conv(id, updatedAt), updatedAt, ...o }); const row = (id, updated_at, pinned = 0) => ({ id, updated_at, pinned });
  const ids = (...a) => cs.unsavedChats(...a).map((x) => x.id);
  const mine = [c('new', 500), c('same', 300), c('grown', 400), c('older', 100), c('gone', 450), c('stub', 480, { slim: true }), c('empty', 490, { messages: [] })];
  assert.deepStrictEqual(ids(mine, [row('same', 303), row('grown', 350), row('older', 200)], [{ id: 'gone' }]), ['new', 'grown']);
  // A list that is full says nothing about what is older than its end; a pinned chat stands first at any age.
  assert.deepStrictEqual(ids([c('new', 500), c('old', 100)], [row('pin', 5, 1), row('x', 400), row('y', 300)], [], 3), ['new']);
  assert.deepStrictEqual(ids([], [], []), []);
});
