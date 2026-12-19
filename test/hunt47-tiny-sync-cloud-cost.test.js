'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 47, items 5, 6 and 8: a reply synced mid-stream is updated on other devices once it is finished
// (and a flagged in-progress reply is held back); the "Your server" background pass respects Local-only
// mode and an organisation's local-only policy; costs are summed per model, 1-hour cache writes are
// priced at 2x, and OpenAI-style reasoning tokens are not counted twice. In-memory stand-ins only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt47-tiny-sync-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const se = require('../electron/sync-engine');
const ue = require('../electron/usage-estimator');

// ---- item 5 -------------------------------------------------------------------------------------------

function fakeSyncServer() {
  const logs = new Map(); // logId -> [{ seq, eid, ct }]
  let seq = 0;
  const request = async (method, p, body) => {
    const u = new URL('http://x' + p);
    if (method === 'POST' && u.pathname.startsWith('/v1/sync/logs/')) {
      const id = u.pathname.split('/').pop();
      const list = logs.get(id) || [];
      for (const e of body.events) list.push({ seq: ++seq, eid: e.eid, ct: e.ct });
      logs.set(id, list);
      return { ok: true };
    }
    if (method === 'GET' && u.pathname === '/v1/sync/changes') {
      const since = Number(u.searchParams.get('since')) || 0;
      const out = [];
      for (const [logId, list] of logs) { const top = list[list.length - 1].seq; if (top > since) out.push({ logId, seq: top }); }
      return { ok: true, logs: out, now: seq };
    }
    if (method === 'GET' && u.pathname.startsWith('/v1/sync/logs/')) {
      const id = u.pathname.split('/').pop();
      const after = Number(u.searchParams.get('after')) || 0;
      return { ok: true, events: (logs.get(id) || []).filter((e) => e.seq > after) };
    }
    throw new Error('unexpected ' + method + ' ' + p);
  };
  return { request, logs };
}

function device(server, deviceId, groupKey, chats) {
  let clock = 1000;
  const local = {
    keyset: false,
    listChanged: async () => [...chats.values()].map((c) => ({ id: c.id, updatedAt: c.updatedAt })),
    get: async (id) => (chats.has(id) ? JSON.parse(JSON.stringify(chats.get(id))) : null),
    upsert: async (conv) => { chats.set(conv.id, conv); },
  };
  return se.createSyncEngine({ request: server.request, keys: { deviceId, groupKey }, state: {}, local, now: () => (clock += 10) });
}

test('5 a reply synced mid-stream is updated on the other device when it is finished', async () => {
  const server = fakeSyncServer();
  const key = crypto.randomBytes(32);
  const a = new Map();
  const b = new Map();
  a.set('c1', { id: 'c1', title: 'Chat', createdAt: 1, updatedAt: 2, messages: [
    { id: 'u1', role: 'user', content: 'write the report', ts: 10 },
    { id: 'a1', role: 'assistant', content: 'The report so f', ts: 20 },
  ] });
  const devA = device(server, 'A', key, a);
  const devB = device(server, 'B', key, b);
  await devA.tick();
  await devB.tick();
  assert.equal(b.get('c1').messages.find((m) => m.id === 'a1').content, 'The report so f');

  a.get('c1').messages[1].content = 'The report so far is done: 3 sections, all checked.';
  a.get('c1').updatedAt = 50;
  await devA.tick();
  await devB.tick();
  assert.equal(b.get('c1').messages.find((m) => m.id === 'a1').content, 'The report so far is done: 3 sections, all checked.');
  assert.equal(b.get('c1').messages.length, 2, 'updated in place, not added twice');

  // Nothing echoes back, and nothing is resent while nothing changed.
  const before = [...server.logs.values()].reduce((n, l) => n + l.length, 0);
  await devB.tick();
  await devA.tick();
  await devB.tick();
  assert.equal([...server.logs.values()].reduce((n, l) => n + l.length, 0), before);
});

test('5 eventsForChat: an unchanged sent id sends nothing; a changed one is an edit; a flagged in-progress reply waits', () => {
  const conv = { id: 'c', title: 't', messages: [{ id: 'm', role: 'assistant', content: 'done', ts: 5 }] };
  const sent = { ids: ['m'], hashes: { m: se.contentHash('done') }, title: 't', started: true };
  assert.deepEqual(se.eventsForChat(conv, sent, { deviceId: 'A', now: 100 }), []);
  const changed = se.eventsForChat({ ...conv, messages: [{ ...conv.messages[0], content: 'done now' }] }, sent, { deviceId: 'A', now: 100 });
  assert.equal(changed.length, 1);
  assert.equal(changed[0].edit, true);
  assert.equal(changed[0].message.content, 'done now');
  // Ids sent before hashes were kept: nothing to compare, nothing sent.
  assert.deepEqual(se.eventsForChat(conv, { ids: ['m'], title: 't', started: true }, { now: 100 }), []);
  const streaming = { id: 'c', title: 't', messages: [{ id: 'u', role: 'user', content: 'q', ts: 1 }, { id: 'p', role: 'assistant', content: 'half', ts: 2, streaming: true }] };
  const evs = se.eventsForChat(streaming, { ids: [], title: 't', started: true }, { now: 100 });
  assert.deepEqual(evs.map((e) => e.message.id), ['u'], 'the reply still being written is not sent');
});

test('5 mergeEvents: the newest edit wins; an older one does not undo it', () => {
  const local = { id: 'c', title: 't', createdAt: 1, messages: [{ id: 'm', role: 'assistant', content: 'v1', ts: 5 }] };
  const e = (content, ts) => ({ chatId: 'c', type: 'message', edit: true, ts, device: 'B', message: { id: 'm', role: 'assistant', content, ts: 5 } });
  const r1 = se.mergeEvents(local, 'c', [e('v3', 300), e('v2', 200)]);
  assert.equal(r1.conv.messages[0].content, 'v3');
  assert.equal(r1.conv.messages.length, 1);
  const r2 = se.mergeEvents(r1.conv, 'c', [e('v2', 200)]);
  assert.equal(r2.changed, false);
});

// ---- item 6 -------------------------------------------------------------------------------------------

test('6 the "Your server" background pass is skipped in Local-only mode and under an org local-only policy', async (t) => {
  const np = require('../electron/net-policy');
  const op = require('../electron/org-policy');
  let feats = { localOnly: true };
  np._setFeaturesSource(() => feats);
  let ticks = 0;
  const client = { load: () => ({ pushed: {} }), installRunGate: () => {}, backgroundTick: async () => { ticks += 1; return { ok: true, paired: true }; }, releaseLease: async () => {} };
  const ipc = { handle() {} };
  const reg = require('../electron/ipc/ipc-cloud')({ ipcMain: ipc, client, app: null });
  try {
    await reg.pass();
    assert.equal(ticks, 0, 'Local-only: no background pass');
    feats = {};
    await reg.pass();
    assert.equal(ticks, 1, 'allowed again');
    t.mock.method(op, 'localOnly', () => true);
    await reg.pass();
    assert.equal(ticks, 1, 'org local-only: no background pass');
  } finally { reg.stop(); np._setFeaturesSource(null); }
});

// ---- item 8 -------------------------------------------------------------------------------------------

test('8 a turn that used two models is priced per model, not all at the last model\'s rate', () => {
  const totals = {
    prompt_tokens: 200000, completion_tokens: 20000, model: 'gpt-5', provider: 'openai',
    byModel: {
      'claude-opus-5-5|claude': { model: 'claude-opus-5-5', provider: 'claude', prompt: 100000, completion: 10000, cacheRead: 0, cacheWrite: 0 },
      'gpt-5|openai': { model: 'gpt-5', provider: 'openai', prompt: 100000, completion: 10000, cacheRead: 0, cacheWrite: 0 },
    },
  };
  const want = ue.estimateCostUsd('claude-opus-5-5', { prompt_tokens: 100000, completion_tokens: 10000 }) + ue.estimateCostUsd('gpt-5', { prompt_tokens: 100000, completion_tokens: 10000 });
  assert.ok(Math.abs(ue.turnCostUsd(totals, 'gpt-5') - want) < 1e-9);
  assert.ok(ue.turnCostUsd(totals, 'gpt-5') > ue.estimateCostUsd('gpt-5', totals), 'the old figure was too low');
  // A CLI that priced its own calls keeps its figure; a local row costs nothing.
  const mixed = { byModel: { a: { model: 'x', provider: 'opencode', prompt: 5, completion: 5, costUsd: 0.5, costReported: true }, b: { model: 'llama3.1', provider: '127.0.0.1', prompt: 1e6, completion: 1e6 } } };
  assert.equal(ue.turnCostUsd(mixed), 0.5);
  // No rows: one rate, as before.
  assert.equal(ue.turnCostUsd({ prompt_tokens: 1000, completion_tokens: 100 }, 'gpt-5'), ue.estimateCostUsd('gpt-5', { prompt_tokens: 1000, completion_tokens: 100 }));
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /estimatedCost = usageEstimator\.turnCostUsd\(usageTotals,/);
});

test('8 a 1-hour cache write is priced at 2x the input rate, a 5-minute one at 1.25x', () => {
  const p = ue.priceFor('claude-sonnet-5');
  const u = { input_tokens: 100, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 }, output_tokens: 10 };
  const norm = ue.normalizeCallUsage(u);
  const want = ((100 + 1000 * 1.25 + 2000 * 2) / 1e6) * p.in + (10 / 1e6) * p.out;
  assert.ok(Math.abs(ue.estimateCostUsd('claude-sonnet-5', norm) - want) < 1e-12);
  // Without the split every write is a 5-minute one, as before.
  const flat = ue.estimateCostUsd('claude-sonnet-5', { prompt_tokens: 3100, cache_creation_input_tokens: 3000, completion_tokens: 10 });
  assert.ok(Math.abs(flat - (((100 + 3000 * 1.25) / 1e6) * p.in + (10 / 1e6) * p.out)) < 1e-12);
});

test('8 normalizeCallUsage does not add OpenAI-style reasoning on top of completion tokens; Gemini\'s separate thinking still counts', () => {
  // An estimated prompt takes the sum path, where reasoning was added again.
  const wire = [{ role: 'user', content: 'x'.repeat(8000) }];
  const oa = ue.normalizeCallUsage({ prompt_tokens: 1, completion_tokens: 1000, reasoning_tokens: 600 }, wire);
  assert.equal(oa.estimated, true);
  assert.equal(oa.total_tokens, oa.prompt_tokens + 1000);
  const noTotal = ue.normalizeCallUsage({ prompt_tokens: 500, completion_tokens: 1000, reasoning_tokens: 600 });
  assert.equal(noTotal.total_tokens, 1500);
  const gem = ue.normalizeCallUsage({ input_tokens: 500, output_tokens: 10, reasoning_tokens: 600, reasoning_separate: true });
  assert.equal(gem.total_tokens, 1110);
});
