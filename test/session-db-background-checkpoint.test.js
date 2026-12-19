'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 70: a checkpoint rewrites the whole database file (92 MB on the owner's Mac) and ran on the main
// thread 30 s after every burst of activity — a likely cause of the Windows "freeze every minute".
// Automatic checkpoints now write in the background, at most every 5 minutes. Temp folder only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ckpt-'));
const dbPath = path.join(dir, 'akron.db');
const sdb = require('../electron/session-db');
test.after(() => { try { sdb.closeSessionDb(dbPath); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); });

const conv = (id, n) => ({ id, title: 'chat ' + id, ts: 1, messages: Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'message ' + i })) });

test('an automatic checkpoint writes the file in the background and empties the WAL; another within 5 minutes waits', async () => {
  await sdb.upsertConversation(conv('a', 4), { dbPath });
  const inst = sdb._instanceFor(dbPath);
  assert.ok(inst && inst.walFrames >= 1, 'the change is in the WAL first');
  inst.lastCheckpointAt = 0;
  assert.strictEqual(sdb._autoCheckpoint(inst), true, 'started');
  assert.strictEqual(inst.checkpointing, true, 'the write is still in flight: the main thread did not wait for the disk');
  for (let i = 0; i < 100 && inst.checkpointing; i++) await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(inst.walFrames, 0);
  assert.strictEqual(fs.readFileSync(sdb.walPathFor(dbPath), 'utf8'), '');
  assert.ok(fs.statSync(dbPath).size > 0);
  // A second one right away is deferred, not run.
  await sdb.upsertConversation(conv('b', 2), { dbPath });
  assert.strictEqual(sdb._autoCheckpoint(inst), false);
  assert.ok(inst.idleTimer, 'scheduled for later');
  // What is on disk plus the WAL still holds both chats after a reopen.
  sdb.closeSessionDb(dbPath);
  assert.deepStrictEqual((await sdb.listConversations({ dbPath })).map((r) => r.id).sort(), ['a', 'b']);
});

test('a background write that finishes after a newer synchronous checkpoint does not replace it', async () => {
  await sdb.upsertConversation(conv('c', 2), { dbPath });
  const inst = sdb._instanceFor(dbPath);
  inst.lastCheckpointAt = 0;
  assert.strictEqual(sdb._autoCheckpoint(inst), true);
  await sdb.upsertConversation(conv('d', 2), { dbPath });
  sdb.checkpointSessionDb(dbPath); // newer, synchronous (as at quit)
  for (let i = 0; i < 100 && inst.checkpointing; i++) await new Promise((r) => setTimeout(r, 10));
  sdb.closeSessionDb(dbPath);
  fs.writeFileSync(sdb.walPathFor(dbPath), ''); // only the file counts now
  assert.ok((await sdb.listConversations({ dbPath })).some((r) => r.id === 'd'), 'the newer file stayed');
});

test('wired: idle and threshold checkpoints go through the background path unless a caller set its own limits', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'session-db.js'), 'utf8');
  assert.match(src, /const MIN_AUTO_CHECKPOINT_GAP_MS = 5 \* 60_000;/);
  assert.match(src, /writeFileDurableAsync\(tmp, data\)/); // hunt 53: fsync before the rename
  assert.match(src, /if \(inst\.ckptGen !== gen\) \{ try \{ fs\.unlinkSync\(tmp\); \} catch \(_\) \{\} return; \} \/\/ a newer checkpoint won/);
  assert.match(src, /if \(\(inst\.walFrames \|\| 0\) === framesAtExport\)/);
  assert.match(src, /try \{ if \(custom\) checkpointInstance\(inst\); else autoCheckpoint\(inst\); \} catch/);
  assert.match(src, /customLimits: Boolean\(opts\.checkpointThreshold \|\| opts\.idleMs != null\)/);
});
