'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: pinning, archiving or restoring a synced chat never reached other devices,
// because sync looked at updated_at only. Now meta_changed_at counts too, and the list order stays.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../electron/session-db');

test('a pin or archive after the last sync is listed as changed', async () => {
  const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdb-')), 'chats.sqlite');
  const o = { dbPath };
  await db.upsertConversation({ id: 'a', title: 'A', updatedAt: 1000, messages: [] }, o);
  await db.upsertConversation({ id: 'b', title: 'B', updatedAt: 2000, messages: [] }, o);
  const since = Date.now();
  assert.equal((await db.listChangedSince(since, o)).length, 0);
  await db.pinConversation('a', true, o);
  await db.archiveConversation('b', true, o);
  const ids = (await db.listChangedSince(since - 1, o)).map((r) => r.id).sort();
  assert.deepEqual(ids, ['a', 'b']);
});
