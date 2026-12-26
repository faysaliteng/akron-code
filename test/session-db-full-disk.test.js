'use strict';
// A disk that gets full while a chat is written to the log leaves half a line there. The next chat, saved when there is
// room again, was glued to that half line: confirmed, and lost when the app ended before the next checkpoint.
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sdb = require('../electron/session-db');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'full-disk-'));
  t.after(() => { sdb.closeSessionDb(); fs.rmSync(dir, { recursive: true, force: true }); });
  const dbPath = path.join(dir, 'akron.db');
  const save = (id) => sdb.upsertConversation({ id, title: `Chat ${id}`, updatedAt: 1766000000000, messages: [{ id: 'm', role: 'user', content: `words of ${id}` }] }, { dbPath });
  /** The disk takes only `n` characters of the next line. */
  const fullAt = async (n, id) => {
    const append = fs.appendFileSync;
    fs.appendFileSync = (file, text, opts) => {
      if (file !== `${dbPath}.wal.jsonl`) return append(file, text, opts);
      append(file, String(text).slice(0, n), opts);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    try { await assert.rejects(save(id), /ENOSPC/); } finally { fs.appendFileSync = append; }
  };
  let crashes = 0;
  /** The chats that are there when the app ends at this moment and starts again. */
  const afterCrash = async () => {
    const other = path.join(dir, `crash${crashes++}`);
    fs.mkdirSync(other);
    for (const end of ['', '.wal.jsonl']) if (fs.existsSync(dbPath + end)) fs.copyFileSync(dbPath + end, path.join(other, `akron.db${end}`));
    return (await sdb.listConversations({ dbPath: path.join(other, 'akron.db') })).map((c) => c.id).sort();
  };
  return { dbPath, save, fullAt, afterCrash };
}

test('the chat saved after a full disk is there after a crash', async (t) => {
  const { dbPath, save, fullAt, afterCrash } = setup(t);
  await save('one');
  await fullAt(40, 'two');
  assert.strictEqual((await save('three')).ok, true);
  assert.deepStrictEqual(await afterCrash(), ['one', 'three']);
  // full several times in a row, once before the first character
  await fullAt(1, 'four'); await fullAt(0, 'four'); await fullAt(70, 'four');
  assert.strictEqual((await save('four')).ok, true);
  assert.deepStrictEqual(await afterCrash(), ['four', 'one', 'three']);
  for (const line of fs.readFileSync(`${dbPath}.wal.jsonl`, 'utf8').trim().split('\n')) JSON.parse(line);
});

test('also when the half line cannot be cut off: the next one has a line of its own', async (t) => {
  const { save, fullAt, afterCrash } = setup(t);
  await save('one');
  await fullAt(40, 'two');
  const cut = fs.ftruncateSync;
  fs.ftruncateSync = () => { throw new Error('EIO: i/o error, ftruncate'); };
  try { assert.strictEqual((await save('three')).ok, true); } finally { fs.ftruncateSync = cut; }
  assert.deepStrictEqual(await afterCrash(), ['one', 'three']);
});

test('a checkpoint in the background keeps what is saved while it writes', async (t) => {
  const { dbPath, save, fullAt, afterCrash } = setup(t);
  await save('one');
  await fullAt(40, 'two');
  const inst = sdb._instanceFor(dbPath);
  inst.lastCheckpointAt = 0;
  assert.strictEqual(sdb._autoCheckpoint(inst, true), true);
  assert.strictEqual((await save('three')).ok, true); // while the file is written
  while (inst.checkpointing) await new Promise((done) => setTimeout(done, 2));
  assert.strictEqual((await save('four')).ok, true);
  // (two is in memory, so the checkpoint has it: its save failed only in the log)
  assert.deepStrictEqual(await afterCrash(), ['four', 'one', 'three', 'two']);
});
