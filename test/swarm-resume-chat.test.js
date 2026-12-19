'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A stopped swarm resumed from the Team & Routing board after an app restart used to run on the default
// settings, without its chat's MCP tools, and its answer came as an app notice. Now its saved state names
// its chat (id, model, mode; never a key) and the resume runs as that chat's next turn (swarm-resume.js):
// the agent loop recognises the queued message and runs the Swarm resume itself, so the answer is in the chat.
// The end-to-end tests drive the real agent loop and Swarm against the mock model server (no real model).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.HELIO_BACKOFF_MS = '20';
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-swarm-resume-chat-'));
process.env.AKRON_SWARM_STATE_DIR = STATE_DIR;

const swarmState = require('../electron/swarm-state');
const swarmResume = require('../electron/swarm-resume');
const swarmControl = require('../electron/swarm-control');
const coreMissing = require('./helpers/private-part').core();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(15); } // eslint-disable-line no-await-in-loop
  throw new Error('timed out waiting');
}

const SECRET = 'sk-test-0000-never-saved-9f3c';
const savedRun = (id, extra = {}) => ({
  id, goal: 'build the two mock parts', status: 'stopped', cwd: '',
  tasks: [
    { id: 't1', title: 'Mock part 1', prompt: 'Create mock-swarm/part-1.txt', tier: 'heavy', owns: ['mock-swarm/part-1.txt'] },
    { id: 't2', title: 'Mock part 2', prompt: 'Create mock-swarm/part-2.txt', tier: 'heavy', owns: ['mock-swarm/part-2.txt'] },
  ],
  results: { t1: { status: 'done', result: 'Mock worker finished its part.\n\nREPORT\nFiles: mock-swarm/part-1.txt\nChecks: none\nBlockers: none' } },
  ...extra,
});

// ---- saved chat info ----

test('chatInfo keeps the chat id, model and mode, and never a key or token', () => {
  const c = swarmState.chatInfo({
    convId: 'chat-1', title: 'My chat', swarm: true, permissionMode: 'acceptEdits',
    provider: { baseURL: 'https://api.example/v1', model: 'm-1', routingMode: 'direct', apiKey: SECRET, accessToken: SECRET, refreshToken: SECRET, headers: { Authorization: 'Bearer ' + SECRET } },
  });
  assert.deepEqual(c, { convId: 'chat-1', title: 'My chat', provider: { baseURL: 'https://api.example/v1', model: 'm-1', routingMode: 'direct' }, mode: { swarm: true, permissions: 'acceptEdits' } });
  assert.ok(!JSON.stringify(c).includes(SECRET));
  assert.equal(swarmState.chatInfo({ convId: '' }), null, 'no chat: nothing saved');
  assert.equal(swarmState.chatInfo({ convId: 'scratch' }), null, 'the scratch run is not a chat');
});

test('savedProvider: the saved model with its key looked up in the settings, never from the state file', () => {
  const settings = { provider: { baseURL: 'https://a.example/v1', model: 'a-1', apiKey: 'key-a' }, providerKeys: { 'https://b.example/v1/': 'key-b' } };
  assert.deepEqual(swarmResume.savedProvider({ provider: { baseURL: 'https://b.example/v1', model: 'b-2' } }, settings), { baseURL: 'https://b.example/v1', model: 'b-2', apiKey: 'key-b' });
  assert.deepEqual(swarmResume.savedProvider({ provider: { baseURL: 'https://a.example/v1', model: 'a-9' } }, settings), { baseURL: 'https://a.example/v1', model: 'a-9', apiKey: 'key-a' });
  assert.equal(swarmResume.savedProvider({ provider: null }, settings), null);
  assert.equal(swarmResume.savedProvider(null, settings), null);
});

// ---- arm / claim ----

test('arm writes the request into the saved state; only the same chat\'s turn with that message claims it, once', () => {
  swarmState.save(savedRun('sw-claim', { chat: { convId: 'chat-C', provider: { model: 'm' } } }));
  const armed = swarmResume.arm('sw-claim', ['t2']);
  assert.equal(armed.ok, true);
  assert.equal(armed.convId, 'chat-C');
  assert.equal(armed.taskId, 'swarm-resume:sw-claim');
  assert.match(armed.text, /^\[Resume the stopped Swarm \(swarm run sw-claim\)\]/);
  assert.match(armed.text, /Mock part 2/);
  assert.ok(swarmResume.pending(swarmState.load('sw-claim')), 'saved: survives a restart');
  const msgs = [{ role: 'user', content: armed.text }];
  assert.equal(swarmResume.claim('chat-OTHER', msgs), null, 'another chat cannot claim it');
  assert.equal(swarmResume.claim('chat-C', [{ role: 'user', content: 'hello' }]), null);
  assert.deepEqual(swarmResume.claim('chat-C', msgs), { stateId: 'sw-claim', onlyTasks: ['t2'] });
  assert.equal(swarmResume.claim('chat-C', msgs), null, 'used up: sending the same words again is an ordinary message');
  assert.equal(swarmResume.pending(swarmState.load('sw-claim')), false);
});

test('a request older than a day, or one nobody armed, is never claimed', () => {
  swarmState.save(savedRun('sw-old', { chat: { convId: 'chat-O' }, resumeRequest: { at: Date.now() - swarmResume.TTL_MS - 1000 } }));
  assert.equal(swarmResume.claim('chat-O', [{ role: 'user', content: swarmResume.requestText(swarmState.load('sw-old')) }]), null);
  swarmState.save(savedRun('sw-unarmed', { chat: { convId: 'chat-U' } }));
  assert.equal(swarmResume.claim('chat-U', [{ role: 'user', content: swarmResume.requestText(swarmState.load('sw-unarmed')) }]), null, 'typed by hand: not a resume');
  assert.equal(swarmResume.arm('sw-missing').ok, false);
});

// ---- the board's IPC ----

function ipc({ conversations = {} } = {}) {
  const handlers = {};
  require('../electron/ipc/ipc-swarm-control')({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    BrowserWindow: { getAllWindows: () => [] },
    store: { getSettings: () => ({}) }, runAgent: async () => [], hydrateProvider: async (p) => p,
    sessionDb: { getConversation: async (id) => conversations[id] || null },
  });
  return handlers['autobot:swarmControl'];
}
const fakeSender = () => { const sent = []; return { sent, send: (ch, payload) => sent.push({ ch, payload }), isDestroyed: () => false }; };

test('IPC: Resume of a swarm whose chat exists queues it in that chat (no launcher, no app notice)', async () => {
  const h = ipc({ conversations: { 'chat-I': { id: 'chat-I', messages: [] } } });
  swarmState.save(savedRun('sw-ipc', { chat: { convId: 'chat-I', provider: { baseURL: 'https://x.example/v1', model: 'm-x' }, mode: { swarm: true, permissions: 'auto' } } }));
  let launched = false;
  swarmControl.setLauncher(async () => { launched = true; return { answer: 'x' }; });
  const sender = fakeSender();
  const res = await h({ sender }, { action: 'resume-run', stateId: 'sw-ipc' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.queued, true);
  assert.equal(res.convId, 'chat-I');
  assert.equal(sender.sent.length, 1);
  const { ch, payload } = sender.sent[0];
  assert.equal(ch, 'autobot:event');
  assert.equal(payload.type, 'task-notification');
  assert.equal(payload.convId, 'chat-I');
  assert.equal(payload.taskId, 'swarm-resume:sw-ipc');
  assert.match(payload.text, /swarm run sw-ipc/);
  await sleep(30);
  assert.equal(launched, false, 'not run outside the chat');
  const row = (await h(null, { action: 'list' })).runs.find((r) => r.id === 'sw-ipc');
  assert.equal(row.queued, true);
  assert.equal(row.resumable, false, 'waiting in the chat: no second Resume button');
  assert.deepEqual(row.chat, { convId: 'chat-I', title: '' });
  const again = await h({ sender }, { action: 'resume-run', stateId: 'sw-ipc' });
  assert.equal(again.ok, true);
  assert.equal(sender.sent.length, 1, 'the second press does not queue it twice');
  // The chat's turn claims it.
  assert.deepEqual(swarmResume.claim('chat-I', [{ role: 'user', content: payload.text }]), { stateId: 'sw-ipc', onlyTasks: undefined });
  swarmControl.setLauncher(null);
  swarmState.remove('sw-ipc');
});

test('IPC: Resume of one worker sends only that worker to the chat', async () => {
  const h = ipc({ conversations: { 'chat-W': { id: 'chat-W' } } });
  swarmState.save(savedRun('sw-one', { chat: { convId: 'chat-W' }, results: { t1: { status: 'done' }, t2: { status: 'killed' } } }));
  const sender = fakeSender();
  const res = await h({ sender }, { action: 'resume', runId: 'gone', stateId: 'sw-one', taskId: 't2' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(swarmResume.claim('chat-W', [{ role: 'user', content: sender.sent[0].payload.text }]), { stateId: 'sw-one', onlyTasks: ['t2'] });
  swarmState.remove('sw-one');
});

test('IPC: when the chat no longer exists, the old path runs (launcher, app notice)', async () => {
  const h = ipc({ conversations: {} });
  swarmState.save(savedRun('sw-orphan', { chat: { convId: 'chat-deleted' }, resumeRequest: { at: Date.now() } }));
  let launched = null;
  swarmControl.setLauncher(async (state, o) => { launched = { state, o }; return { answer: 'done elsewhere' }; });
  const sender = fakeSender();
  // A stale request whose chat is gone must not block the resume.
  swarmState.save({ ...swarmState.load('sw-orphan'), resumeRequest: { at: Date.now() - swarmResume.TTL_MS - 1 } });
  const res = await h({ sender }, { action: 'resume-run', stateId: 'sw-orphan' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(!res.queued);
  await until(() => launched);
  assert.equal(launched.state.id, 'sw-orphan');
  assert.equal(sender.sent.length, 0, 'nothing queued in a chat');
  assert.equal(swarmState.load('sw-orphan').resumeRequest, undefined, 'the old request is dropped');
  swarmControl.setLauncher(null);
  await sleep(30);
  swarmState.remove('sw-orphan');
});

test('IPC: a chat in Recently deleted counts as gone: the resume runs outside it, not queued for a hidden chat', async () => {
  // 1.8.1 round: getConversation() also returns a deleted chat's saved copy, so the board queued the resume
  // for a chat the window no longer shows and then hid its Resume button for a day.
  const sdb = require('../electron/session-db');
  const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-swarm-db-')), 'akron.db');
  const o = { dbPath };
  await sdb.upsertConversation({ id: 'chat-T', title: 'Trashed', messages: [{ role: 'user', content: 'x' }] }, o);
  await sdb.trashConversation('chat-T', null, o);
  assert.ok(await sdb.getConversation('chat-T', o), 'the saved copy is still there for Restore');
  assert.equal(await sdb.conversationExists('chat-T', o), false);
  const handlers = {};
  require('../electron/ipc/ipc-swarm-control')({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    BrowserWindow: { getAllWindows: () => [] },
    store: { getSettings: () => ({}) }, runAgent: async () => [], hydrateProvider: async (p) => p,
    sessionDb: { getConversation: (id) => sdb.getConversation(id, o), conversationExists: (id) => sdb.conversationExists(id, o) },
  });
  swarmState.save(savedRun('sw-trashed', { chat: { convId: 'chat-T' } }));
  let launched = false;
  swarmControl.setLauncher(async () => { launched = true; return { answer: 'ran outside' }; });
  const sender = fakeSender();
  const res = await handlers['autobot:swarmControl']({ sender }, { action: 'resume-run', stateId: 'sw-trashed' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(!res.queued, 'not queued for the deleted chat');
  assert.equal(sender.sent.length, 0);
  await until(() => launched);
  // Restored from Recently deleted: the chat exists again.
  await sdb.restoreConversation('chat-T', o);
  assert.equal(await sdb.conversationExists('chat-T', o), true);
  swarmControl.setLauncher(null);
  await sleep(30);
  swarmState.remove('sw-trashed');
});

// ---- end to end: the real agent loop and Swarm on the mock model server ----

let mock;
let srv;
let base;
test.before(async () => {
  if (coreMissing) return;
  mock = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'dev', 'mock-llm.mjs')).href);
  srv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: () => {} });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}/v1`;
});
test.after(() => {
  try { fs.rmSync(STATE_DIR, { recursive: true, force: true }); } catch (_) {}
  return srv ? new Promise((r) => srv.close(() => r())) : undefined;
});
const statsDelta = (before) => { const out = {}; for (const k of Object.keys(srv.stats.byRole)) out[k] = srv.stats.byRole[k] - ((before && before[k]) || 0); return out; };

async function runTurn(content, { convId, swarm = false, cwd, apiKey = '' } = {}) {
  const gate = require('../electron/provider-gate');
  if (typeof gate.reset === 'function') gate.reset();
  const events = [];
  const out = await require('../electron/llm').runAgent({
    provider: { baseURL: base, model: 'mock-frontier', apiKey, supportsTools: true },
    messages: [{ role: 'user', content }],
    cwd, convId, permissions: 'auto', permissionMode: 'auto', swarm,
    emit: (e) => events.push(e),
  });
  const last = [...out].reverse().find((m) => m && m.role === 'assistant' && String(m.content || '').trim());
  return { out, events, answer: last ? String(last.content) : '' };
}

test('a Swarm started in a chat saves that chat, its model and mode with its state (never the key)', { skip: coreMissing }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-src-'));
  const seen = [];
  const realSave = swarmState.save;
  swarmState.save = (s) => { seen.push(JSON.parse(JSON.stringify(s))); return realSave(s); };
  try {
    await runTurn('Run a swarm: build a tiny frontend and a backend in parallel', { convId: 'chat-S', swarm: true, cwd, apiKey: SECRET });
  } finally { swarmState.save = realSave; }
  assert.ok(seen.length, 'the run saved its state');
  const chat = seen[0].chat;
  assert.equal(chat.convId, 'chat-S');
  assert.equal(chat.provider.model, 'mock-frontier');
  assert.equal(chat.provider.baseURL.replace(/\/+$/, ''), base);
  assert.deepEqual(chat.mode, { swarm: true, permissions: 'auto' });
  assert.ok(seen.every((s) => !JSON.stringify(s).includes(SECRET)), 'no key in the saved state');
});

test('the queued message resumes the saved swarm in the chat\'s own turn: answer in the chat, no extra model call', { skip: coreMissing }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-src-'));
  fs.mkdirSync(path.join(cwd, 'mock-swarm'));
  fs.writeFileSync(path.join(cwd, 'mock-swarm', 'part-1.txt'), 'mock worker output for mock-swarm/part-1.txt\n');
  swarmState.save(savedRun('sw-e2e', { cwd, chat: { convId: 'chat-E', provider: { baseURL: base, model: 'mock-frontier' }, mode: { swarm: true, permissions: 'auto' } } }));
  const armed = swarmResume.arm('sw-e2e');
  assert.equal(armed.ok, true);
  const before = { ...srv.stats.byRole };
  // The chat's Swarm switch is off: the resume still runs (the user pressed Resume).
  const { events, answer } = await runTurn(armed.text, { convId: 'chat-E', swarm: false, cwd });
  const d = statsDelta(before);
  assert.ok(events.some((e) => e.type === 'notice' && /Resuming the stopped Swarm/.test(e.text)), 'the chat says it resumes');
  const call = events.find((e) => e.type === 'tool' && e.name === 'Swarm');
  assert.ok(call, 'the Swarm tool ran in this turn');
  assert.equal((call.args && call.args.resume) || JSON.parse(call.args || '{}').resume, 'sw-e2e');
  assert.ok(!d.main, `no model call decided it (main=${d.main})`);
  assert.equal(d.plan || 0, 0, 'no new plan: the saved one is used');
  assert.ok(d.worker >= 1, 'the unfinished worker ran');
  assert.ok(fs.existsSync(path.join(cwd, 'mock-swarm', 'part-2.txt')), 'its file is written');
  assert.match(answer, /mock team finished/i, 'the swarm\'s final answer is the chat\'s reply');
  assert.equal(swarmState.load('sw-e2e'), null, 'finished: nothing left to resume');
  // The same words sent again are an ordinary message (no second resume).
  assert.equal(swarmResume.claim('chat-E', [{ role: 'user', content: armed.text }]), null);
});
