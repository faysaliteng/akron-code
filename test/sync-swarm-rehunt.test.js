'use strict';
require('./helpers/seal-home');
// Re-hunt, 12 Dec 2026: sync stalled on 500+ chats sharing one timestamp; sub-swarm usage was priced into a
// member's cost; a maxBuffer overflow counted as a time cap; related .ts tests with no runner passed silently;
// Redis lanes 1 and 16 shared a database.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('600 chats sharing one timestamp all sync (keyset paging by time and id)', async () => {
  const sdb = require('../electron/session-db');
  const se = require('../electron/sync-engine');
  const o = { dbPath: path.join(tmp('rh-sdb-'), 'chats.sqlite') };
  const convs = new Map();
  for (let i = 0; i < 600; i++) {
    const c = { id: 'c' + String(i).padStart(4, '0'), title: 't' + i, updatedAt: 5000, messages: [{ id: 'm' + i, role: 'user', content: 'x' + i, ts: 5000 }] };
    convs.set(c.id, c);
    await sdb.upsertConversation(c, o);
  }
  // listChangedSince alone: pages walk through every row exactly once.
  const seen = [];
  let since = 0; let after;
  for (let n = 0; n < 5; n++) {
    const rows = await sdb.listChangedSince(since, { ...o, limit: 250, afterId: after });
    if (!rows.length) break;
    seen.push(...rows.map((r) => r.id));
    since = rows[rows.length - 1].updated_at; after = rows[rows.length - 1].id;
  }
  assert.equal(new Set(seen).size, 600);
  assert.equal(seen.length, 600);
  // No afterId: still strictly newer only (backward compatible).
  assert.equal((await sdb.listChangedSince(5000, o)).length, 0);

  const pushed = new Set();
  const local = {
    batch: 500, keyset: true,
    listChanged: async (s, id) => (await sdb.listChangedSince(s, { ...o, limit: 500, afterId: id || undefined })).map((r) => ({ id: r.id, updatedAt: Number(r.updated_at) })),
    get: async (id) => convs.get(id),
    upsert: async () => {},
  };
  const state = {};
  const request = async (method, p) => { if (method === 'POST') pushed.add(p); return { ok: true, logs: [], changes: [], since: 0 }; };
  const eng = se.createSyncEngine({ request, keys: { deviceId: 'd1', groupKey: crypto.randomBytes(32) }, state, local, now: () => 999999 });
  for (let i = 0; i < 3; i++) { try { await eng.tick(); } catch (_) { /* pull side of the fake server */ } }
  assert.equal(pushed.size, 600);
  assert.equal(state.localLastId, '', 'cursor cleared once the walk is through');
});

test('an adapter without keyset paging keeps the old since - 1 walk', async () => {
  const se = require('../electron/sync-engine');
  const convs = Array.from({ length: 5 }, (_, i) => ({ id: 'c' + i, title: 't', updatedAt: 100 + i, messages: [{ id: 'm' + i, role: 'user', content: 'x', ts: 100 + i }] }));
  const pushed = new Set();
  const local = { batch: 2, listChanged: async (s) => convs.filter((c) => c.updatedAt > s).slice(0, 2).map((c) => ({ id: c.id, updatedAt: c.updatedAt })), get: async (id) => convs.find((c) => c.id === id), upsert: async () => {} };
  const request = async (m, p) => { if (m === 'POST') pushed.add(p); return { ok: true, logs: [], since: 0 }; };
  const state = {};
  const eng = se.createSyncEngine({ request, keys: { deviceId: 'd1', groupKey: crypto.randomBytes(32) }, state, local, now: () => 9999 });
  for (let i = 0; i < 5; i++) { try { await eng.tick(); } catch (_) {} }
  assert.equal(pushed.size, 5);
});

test('swarm: a sub-swarm usage event is not priced into a member call, so the dollar budget does not stop the run', async () => {
  const why = require('./helpers/private-part').core();
  if (why) return; // the public copy has no core
  const swarm = require('../electron/swarm');
  const events = [];
  const res = await swarm.swarm('One chore', {
    provider: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'mock-model' },
    concurrency: 1, monitor: false, critique: false, retryFailed: false, verifyWorkers: false,
    budget: { usd: 5 },
    emit: (e) => events.push(e),
    tasks: [{ id: 't1', title: 'chore-one', tier: 'small', prompt: 'one' }],
    runAgent: async (opts) => {
      // The member's own usage is tiny; its sub-swarm reports a huge cumulative figure marked subrun.
      opts.emit({ type: 'usage', usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }, model: 'mock-model' });
      opts.emit({ type: 'usage', subrun: true, usage: { prompt_tokens: 9000000, completion_tokens: 1000000, total_tokens: 10000000 } });
      return [...opts.messages, { role: 'assistant', content: 'done' }];
    },
  });
  assert.ok(res.costUsd < 0.05, `run cost ${res.costUsd}`);
  assert.ok(!events.some((e) => e.type === 'notice' && /dollar budget reached/.test(e.text)));
});

test('execFile errors: maxBuffer is a failure with a clear note, only a real kill is a time cap', () => {
  const sv = require('../electron/swarm-verify');
  assert.deepEqual(sv.classifyExecError(null), { timedOut: false, maxBuffer: false });
  assert.deepEqual(sv.classifyExecError({ killed: true, signal: 'SIGKILL', code: null }), { timedOut: true, maxBuffer: false });
  assert.deepEqual(sv.classifyExecError({ killed: true, signal: 'SIGTERM', code: null }), { timedOut: true, maxBuffer: false });
  assert.deepEqual(sv.classifyExecError({ killed: true, signal: 'SIGTERM', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }), { timedOut: false, maxBuffer: true });
  assert.deepEqual(sv.classifyExecError({ killed: false, signal: null, code: 1 }), { timedOut: false, maxBuffer: false });
});

test('a real overflow of output is reported as a failed check, not a time cap', async () => {
  const sv = require('../electron/swarm-verify');
  const dir = tmp('rh-buf-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'a.test.js'), "console.log('x'.repeat(5 * 1024 * 1024));\n");
  const rows = await sv.runTests(dir, ['a.test.js'], { timeoutMs: 60000 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ok, false);
  assert.ok(!rows[0].timedOut);
  assert.match(rows[0].output, /output over 4 MB/);
});

test('related .ts tests with no jest or vitest give a skipped row and an unverified verdict', async () => {
  const sv = require('../electron/swarm-verify');
  const dir = tmp('rh-ts-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x' }));
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(dir, 'a.test.ts'), "import { a } from './a'; if (a !== 1) throw 1;\n");
  const rows = await sv.runTests(dir, ['a.test.ts']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].skipped, true);
  assert.equal(rows[0].unverified, true);
  assert.match(rows[0].output, /no jest or vitest/);
  const v = await sv.verifyWorker({ cwd: dir, files: ['a.ts'], shadowCheck: async () => ({ ok: true, summary: 'ok' }) });
  assert.equal(v.ok, true); // re-hunt 4: unverified is a warning, not a failure the worker could fix
  assert.equal(v.unverified, true);
  assert.match(v.summary, /NOT VERIFIED/);
  assert.match(sv.fixRoundPrompt(v), /tests could not run/);
});

test('redis lanes: each active lane gets its own database; lane 16 never shares lane 1; none left means shared', () => {
  const ldb = require('../electron/lanes-db');
  const vars = { REDIS_URL: 'redis://127.0.0.1:6379/0' };
  const dbs = [];
  for (let i = 1; i <= 16; i++) {
    const r = ldb.redisForLane(vars, i);
    if (i <= 15) { assert.equal(r.local, true); dbs.push(r.db); } else {
      assert.equal(r.local, false, 'the 16th concurrent lane does not get a database');
      assert.equal(r.db, null);
      assert.equal(r.url, vars.REDIS_URL);
    }
  }
  assert.equal(new Set(dbs).size, 15);
  assert.equal(ldb.redisForLane(vars, 1).db, dbs[0], 'asking again for the same lane is stable');
  ldb.releaseRedisDb(1);
  assert.equal(ldb.redisForLane(vars, 16).db, dbs[0], 'a released database is reused');
  for (let i = 1; i <= 16; i++) ldb.releaseRedisDb(i);
});
