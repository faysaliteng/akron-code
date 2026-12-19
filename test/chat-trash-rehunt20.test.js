'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sessionDb = require('../electron/session-db');

function full(n, id = 'c1', updatedAt = 2000) {
  const messages = [];
  for (let i = 0; i < n; i++) messages.push({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `message number ${i} body` });
  return { id, title: 'Big chat', cwd: '/x', createdAt: 1000, updatedAt, messages };
}
function slim(c) { return { ...c, messages: c.messages.slice(-2).map((m) => ({ ...m, content: m.content.slice(0, 5) })), slim: true }; }
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trash20-'));
  const dbPath = path.join(dir, 'akron.db');
  await sessionDb.initSessionDb({ dbPath });
  return { dir, dbPath };
}

test('trashing a slim stub keeps the full history through restore', async () => {
  const { dir, dbPath } = await setup();
  try {
    const f = full(50);
    await sessionDb.upsertConversation(f, { dbPath });
    const r = await sessionDb.trashConversation('c1', slim(f), { dbPath });
    assert.equal(r.ok, true);
    assert.equal((await sessionDb.listTrash({ dbPath })).length, 1);
    const back = await sessionDb.restoreConversation('c1', { dbPath });
    assert.equal(back.conv.messages.length, 50);
    assert.ok(!back.conv.slim);
    assert.equal(back.conv.messages[0].content, 'message number 0 body');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a stale shorter copy does not replace the saved chat', async () => {
  const { dir, dbPath } = await setup();
  try {
    await sessionDb.upsertConversation(full(50, 'c1', 5000), { dbPath });
    await sessionDb.trashConversation('c1', full(10, 'c1', 3000), { dbPath });
    const back = await sessionDb.restoreConversation('c1', { dbPath });
    assert.equal(back.conv.messages.length, 50);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('WAL replay after a crash keeps the full chat', async () => {
  const { dir, dbPath } = await setup();
  try {
    const f = full(50);
    await sessionDb.upsertConversation(f, { dbPath });
    const crashDir = path.join(dir, 'crash');
    fs.mkdirSync(crashDir);
    const crashDb = path.join(crashDir, 'akron.db');
    await sessionDb.trashConversation('c1', slim(f), { dbPath });
    if (fs.existsSync(dbPath)) fs.copyFileSync(dbPath, crashDb);
    fs.copyFileSync(sessionDb.walPathFor(dbPath), sessionDb.walPathFor(crashDb));
    const wal = fs.readFileSync(sessionDb.walPathFor(crashDb), 'utf8');
    assert.ok(!/"slim":true/.test(wal), 'slim stub must not be in the WAL');
    await sessionDb.initSessionDb({ dbPath: crashDb });
    const back = await sessionDb.restoreConversation('c1', { dbPath: crashDb });
    assert.equal(back.conv.messages.length, 50);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('normal trash with a full newer copy saves it, and restore works', async () => {
  const { dir, dbPath } = await setup();
  try {
    await sessionDb.upsertConversation(full(5, 'c1', 2000), { dbPath });
    await sessionDb.trashConversation('c1', full(8, 'c1', 3000), { dbPath });
    const back = await sessionDb.restoreConversation('c1', { dbPath });
    assert.equal(back.conv.messages.length, 8);
    await sessionDb.trashConversation('n1', full(3, 'n1'), { dbPath });
    const t = await sessionDb.listTrash({ dbPath });
    assert.deepEqual(t.map((x) => x.id), ['n1']);
    assert.equal((await sessionDb.restoreConversation('n1', { dbPath })).conv.messages.length, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
