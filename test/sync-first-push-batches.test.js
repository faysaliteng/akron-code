'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: a first chat sync sent only the 500 newest chats and moved `since` to now,
// so older chats never synced. The engine now walks oldest-first batches until it is through.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const se = require('../electron/sync-engine');

test('1,200 chats reach the server in batches of 500', async () => {
  const convs = Array.from({ length: 1200 }, (_, i) => ({ id: 'c' + i, title: 'chat ' + i, updatedAt: 1000 + i, messages: [{ id: 'm' + i, role: 'user', content: 'hi ' + i, ts: 1000 + i }] }));
  const pushedChats = new Set();
  const local = {
    batch: 500,
    listChanged: async (since) => convs.filter((c) => c.updatedAt > since).slice(0, 500).map((c) => ({ id: c.id, updatedAt: c.updatedAt })),
    get: async (id) => convs.find((c) => c.id === id),
    upsert: async () => {},
  };
  const state = {};
  const request = async (method, p) => { if (method === 'POST') pushedChats.add(p); return { ok: true, changes: [], since: 0 }; };
  const eng = se.createSyncEngine({ request, keys: { deviceId: 'd1', groupKey: crypto.randomBytes(32) }, state, local, now: () => 999999 });
  const listChanged = local.listChanged;
  let calls = 0; local.listChanged = async (s) => { calls++; return listChanged(s); };
  for (let i = 0; i < 4; i++) { try { await eng.tick(); } catch (_) { /* pull side of the fake server */ } }
  assert.equal(pushedChats.size, 1200);
  assert.ok(calls >= 3);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'cloud-client.js'), 'utf8');
  assert.match(src, /listChangedSince\(Number\(since \|\| 0\), \{ limit: SYNC_BATCH, afterId/);
});
