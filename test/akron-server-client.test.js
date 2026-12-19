'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 7, the app side of "Your server" (electron/cloud-client.js) against a real Akron Server
// over HTTP: pairing with the fingerprint check, keys sealed to the pinned server key, Run on server
// with the result brought back into the chat, pushed automations (lease, slot claims, runs back into
// history) and end-to-end encrypted session sync between two devices, where the server only ever
// holds ciphertext. No real model: the server's runAgent is a fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cc = require('../electron/cloud-crypto');
const daemon = require('../electron/daemon');
const remoteServer = require('../electron/remote-server');
const { createCloudClient, parsePairing } = require('../electron/cloud-client');
const syncEngine = require('../electron/sync-engine');

const TOKEN = 'S'.repeat(64);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(20); }
}

function fakeSecrets() { const m = new Map(); return { get: (k) => m.get(k) || null, set: (k, v) => { m.set(k, v); return true; }, del: (k) => m.delete(k), _m: m }; }
function fakeEnv() {
  const profiles = new Map();
  const tokens = new Map();
  return {
    profiles, tokens,
    saveRemoteProfile(p) { profiles.set(p.id, { id: p.id, name: p.name, url: p.url, remoteCwd: p.remoteCwd }); if (p.token) tokens.set(p.id, p.token); return { ok: true }; },
    deleteRemoteProfile(id) { profiles.delete(id); tokens.delete(id); return { ok: true }; },
    async remoteFetch(profile, method, endpoint, body) {
      const token = profile.token || tokens.get(profile.id);
      const r = await fetch(String(profile.url).replace(/\/+$/, '') + endpoint, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error((j && j.error) || `HTTP ${r.status}`);
      return j;
    },
  };
}
function fakeDb() {
  const convs = new Map();
  return {
    convs,
    async upsertConversation(c) { convs.set(c.id, { ...JSON.parse(JSON.stringify(c)), updatedAt: c.updatedAt || Date.now() }); },
    async getConversation(id) { const c = convs.get(id); return c ? JSON.parse(JSON.stringify(c)) : null; },
    async listConversations() { return [...convs.values()].map((c) => ({ id: c.id, title: c.title, updated_at: c.updatedAt })); },
    async listChangedSince(since, { limit = 200 } = {}) { return [...convs.values()].filter((c) => (c.updatedAt || 0) > since).sort((a, b) => a.updatedAt - b.updatedAt).slice(0, limit).map((c) => ({ id: c.id, updated_at: c.updatedAt })); },
  };
}

let root; let srv; let rs; let base; let agentCalls = [];
test.before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cloud-'));
  const dataDir = path.join(root, 'server');
  fs.mkdirSync(path.join(dataDir, 'proj'), { recursive: true });
  srv = daemon.createServerParts({
    dataDir,
    cwd: dataDir,
    token: TOKEN,
    runAgentImpl: async (o) => { agentCalls.push(o); await sleep(30); return [...o.messages, { role: 'assistant', content: `Server report for: ${o.messages[o.messages.length - 1].content}` }]; },
    resolveRuntime: async () => ({ provider: { model: 'mock-frontier' } }),
    push: { sendPushAlert: async () => ({ ok: true }) },
  });
  rs = remoteServer.createRemoteServer({ port: 0, host: '127.0.0.1', token: TOKEN, workspaceRoot: dataDir, dataDir, api: srv.api });
  const started = await rs.start();
  base = `http://127.0.0.1:${started.port}`;
});
test.after(async () => {
  await srv.tasks.stop();
  await rs.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

const pairingFor = (fp, url = base, token = TOKEN) => 'akron-pair:1:' + Buffer.from(JSON.stringify({ u: url, t: token, f: fp.replace(/\s/g, '') })).toString('base64url');

function client(name, extra = {}) {
  const env = fakeEnv();
  const db = fakeDb();
  const secrets = fakeSecrets();
  const sched = require('../electron/scheduler').createScheduler({ dataDir: path.join(root, `${name}-sched`) });
  const events = [];
  const c = createCloudClient({ statePath: path.join(root, `${name}-cloud.json`), environments: env, sessionDb: db, secretstore: secrets, scheduler: sched, broadcast: (e) => events.push(e), ...extra });
  return { c, env, db, secrets, sched, events };
}

test('pairing: the string is checked against the key the server shows; a swapped key is refused', async () => {
  assert.throws(() => parsePairing('hello'), /not an Akron Server pairing string/);
  const fp = srv.vault.publicInfo().fingerprint;
  const { c, env } = client('pair');
  const wrong = cc.fingerprint(cc.generateKeyPair().publicKey);
  const bad = await c.pair({ pairing: pairingFor(wrong) });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /does not match the fingerprint/);
  assert.equal(env.profiles.size, 0, 'nothing saved after a mismatch');
  const manual = await c.pair({ url: base, token: TOKEN });
  assert.equal(manual.needsConfirm, true, 'without a fingerprint the user must confirm the one shown');
  assert.equal(manual.fingerprint, fp);
  const good = await c.pair({ pairing: pairingFor(fp) });
  assert.equal(good.ok, true, good.error);
  assert.equal(good.fingerprint, fp);
  assert.equal(env.tokens.get('rem_yourserver'), TOKEN, 'the token goes to the secret store, not the state file');
  assert.ok(!fs.readFileSync(path.join(root, 'pair-cloud.json'), 'utf8').includes(TOKEN));
  const st = await c.status();
  assert.equal(st.online, true);
  assert.equal(st.fingerprint, fp);
});

test('keys: only chosen API keys are sealed to the pinned key, listed without secrets, and revocable', async () => {
  const fp = srv.vault.publicInfo().fingerprint;
  const { c } = client('keys', {
    keySource: async () => [
      { id: 'main', name: 'OpenAI', baseURL: 'https://api.example/v1', model: 'gpt-x', apiKey: 'sk-CHOSEN-111111' },
      { id: 'orch_1', name: 'Other', baseURL: 'https://other.example/v1', model: 'o', apiKey: 'sk-NOT-CHOSEN-2222' },
    ],
    pushConfig: () => ({ enabled: true, ntfy: { enabled: true, topicUrl: 'https://ntfy.sh/me', token: 'ntfy-tok-xyz' }, telegram: {}, webhook: {}, events: {} }),
  });
  assert.equal((await c.sendKeys({ ids: ['main'] })).ok, false, 'not paired yet');
  await c.pair({ pairing: pairingFor(fp) });
  const sendable = await c.listSendable();
  assert.ok(!JSON.stringify(sendable).includes('sk-CHOSEN'), 'the picker never gets a key');
  assert.equal(sendable.keys[0].hint, '…1111');
  const r = await c.sendKeys({ ids: ['main'], includePush: true });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(srv.vault.providers().map((p) => p.apiKey), ['sk-CHOSEN-111111']);
  assert.equal(srv.vault.pushConfig().ntfy.token, 'ntfy-tok-xyz');
  const st = await c.status();
  assert.deepEqual(st.keysSent.map((k) => k.id).sort(), ['main', 'push']);
  assert.ok(!JSON.stringify(st).includes('sk-CHOSEN'));
  assert.equal((await c.revokeKey('main')).removed, 1);
  assert.equal(srv.vault.providers().length, 0);
  await c.revokeKey('all');
});

test('Run on server: the chat shows it running; the result comes back into the same chat when the Mac is online', async () => {
  const fp = srv.vault.publicInfo().fingerprint;
  const { c, db, events } = client('run');
  await c.pair({ pairing: pairingFor(fp) });
  await db.upsertConversation({ id: 'conv_9', title: 'Refactor', messages: [{ id: 'm1', role: 'user', content: 'Earlier question', ts: 1 }, { id: 'm2', role: 'assistant', content: 'Earlier answer', ts: 2 }] });
  const r = await c.submitTask({ chatId: 'conv_9', prompt: 'Rename the helpers', cwd: 'proj', permissions: { profile: 'build', commands: ['npm test'] }, maxSteps: 40 });
  assert.equal(r.ok, true, r.error);
  let conv = await db.getConversation('conv_9');
  assert.equal(conv.messages.length, 4);
  assert.match(conv.messages[3].content, /Running on your server/);
  assert.ok(events.some((e) => e.type === 'scheduled-session' && e.convId === 'conv_9'));
  const call = await until(() => agentCalls.find((o) => o.messages[o.messages.length - 1].content === 'Rename the helpers'));
  assert.deepEqual(call.messages.slice(0, 2).map((m) => m.content), ['Earlier question', 'Earlier answer'], 'the chat so far goes with it');
  assert.equal(call.maxSteps, 40);
  assert.ok(call.toolAllow.has('Bash'));
  await until(() => srv.tasks.get(r.task.id).status === 'succeeded');
  const col = await c.collectResults();
  assert.equal(col.collected, 1);
  conv = await db.getConversation('conv_9');
  assert.equal(conv.messages.length, 4, 'the running note is replaced, not duplicated');
  assert.equal(conv.messages[3].content, 'Server report for: Rename the helpers');
  assert.equal(conv.messages[3].serverTask.status, 'succeeded');
  assert.equal((await c.collectResults()).collected, 0, 'collected once');
  // A task from a brand-new chat gets its own chat.
  const n = await c.submitTask({ prompt: 'New thing' });
  await until(() => srv.tasks.get(n.task.id).status === 'succeeded');
  await c.collectResults();
  assert.match((await db.getConversation(n.chatId)).messages[1].content, /Server report for: New thing/);
});

test('pushed automations: the Mac claims its slots, a slot the server ran is skipped here, server runs come back', async () => {
  const fp = srv.vault.publicInfo().fingerprint;
  const { c, sched, db } = client('sched');
  await c.pair({ pairing: pairingFor(fp) });
  const made = sched.create({ taskId: 'nightly-check', name: 'Nightly check', prompt: 'Check the build', cadence: 'daily', time: '03:00' });
  assert.equal(made.ok, true);
  const r = await c.pushSchedules({ ids: ['nightly-check'], permissions: { profile: 'read' } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(srv.schedules.list()[0].id, 'nightly-check');
  assert.equal(srv.schedules.macActive(), true, 'pushing starts the lease');
  const task = sched.list()[0];
  // The server already ran this slot (Mac was off): the Mac skips it.
  assert.equal(srv.schedules.claim('nightly-check', task.nextRunAt, 'server').ok, true);
  assert.deepEqual(await c.gate(task, 'missed'), { skip: true, reason: 'This slot already ran on your server.' });
  assert.equal(await c.gate(task, 'manual'), null, 'Run now is never blocked');
  // The next slot is the Mac's.
  assert.equal(await c.gate({ ...task, nextRunAt: task.nextRunAt + 86_400_000 }, 'scheduled'), null);
  assert.equal(srv.schedules.claim('nightly-check', task.nextRunAt + 86_400_000, 'server').ok, false);
  // A server run is pulled into this Mac's history and shown as a chat.
  srv.schedules.release();
  await srv.schedules.scheduler.start(srv.schedules.runTask, () => {});
  await srv.schedules.scheduler.runNow('nightly-check', 'manual');
  srv.schedules.scheduler.stop();
  const pulled = await c.pullScheduleRuns();
  assert.equal(pulled.imported, 1);
  const local = sched.list()[0];
  assert.equal(local.runs[0].trigger, 'server');
  assert.equal(local.runs[0].output, 'Server report for: Check the build');
  const chat = [...db.convs.values()].find((x) => x.automationId === 'nightly-check');
  assert.match(chat.title, /on your server/);
  assert.equal((await c.pullScheduleRuns()).imported, 0);
  assert.equal((await c.unpushSchedule('nightly-check')).ok, true);
  assert.equal(srv.schedules.list().length, 0);
});

test('session sync: two devices share chats through the server, which only stores ciphertext', async () => {
  const fp = srv.vault.publicInfo().fingerprint;
  const A = client('syncA');
  const B = client('syncB');
  await A.c.pair({ pairing: pairingFor(fp) });
  await B.c.pair({ pairing: pairingFor(fp) });
  assert.equal((await A.c.enableSync({ deviceName: 'Mac A' })).ok, true);
  const second = await B.c.enableSync({ deviceName: 'Mac B' });
  assert.equal(second.needsJoin, true, 'a second device joins instead of making a new key');
  const prep = B.c.prepareJoin();
  const inv = await A.c.addSyncDevice({ name: 'Mac B', publicKey: prep.publicKey });
  assert.equal(inv.ok, true, inv.error);
  assert.equal(inv.fingerprint, prep.fingerprint);
  assert.equal((await B.c.joinSync({ invitation: inv.invitation })).ok, true);

  await A.db.upsertConversation({ id: 'chat_secret', title: 'Payroll plan', updatedAt: Date.now(), messages: [{ id: 'a1', role: 'user', content: 'TOP-SECRET-QUESTION', ts: 1000 }, { id: 'a2', role: 'assistant', content: 'TOP-SECRET-ANSWER', ts: 2000 }] });
  assert.equal((await A.c.syncNow()).ok, true);
  const r = await B.c.syncNow();
  assert.equal(r.ok, true, r.error);
  const onB = await B.db.getConversation('chat_secret');
  assert.equal(onB.title, 'Payroll plan');
  assert.deepEqual(onB.messages.map((m) => m.content), ['TOP-SECRET-QUESTION', 'TOP-SECRET-ANSWER']);

  // Both write at once: messages merge, the later title wins on both sides.
  await sleep(5);
  await B.db.upsertConversation({ ...onB, title: 'Payroll plan v2', updatedAt: Date.now(), messages: [...onB.messages, { id: 'b1', role: 'user', content: 'From B', ts: 3000 }] });
  const onA = await A.db.getConversation('chat_secret');
  await A.db.upsertConversation({ ...onA, updatedAt: Date.now(), messages: [...onA.messages, { id: 'a3', role: 'user', content: 'From A', ts: 3500 }] });
  await A.c.syncNow();
  await B.c.syncNow();
  await A.c.syncNow();
  const finalA = await A.db.getConversation('chat_secret');
  const finalB = await B.db.getConversation('chat_secret');
  assert.deepEqual(finalA.messages.map((m) => m.id), ['a1', 'a2', 'b1', 'a3']);
  assert.deepEqual(finalB.messages.map((m) => m.id), ['a1', 'a2', 'b1', 'a3']);
  assert.equal(finalA.title, 'Payroll plan v2');
  assert.equal(finalB.title, 'Payroll plan v2');

  // The server folder holds no chat id, title or message in the clear.
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(root, 'server', 'sync'))) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const secret of ['TOP-SECRET', 'Payroll', 'chat_secret', 'From A']) assert.ok(!txt.includes(secret), `${path.basename(f)} holds "${secret}"`);
  }
  // A device token reaches only the sync routes.
  const keysB = JSON.parse(B.secrets.get('akron:cloud-sync-v1'));
  const denied = await fetch(base + '/v1/tasks', { headers: { Authorization: `Bearer ${keysB.deviceToken}` } });
  assert.equal(denied.status, 401);
  // Revoked: the token stops working.
  await A.c.revokeSyncDevice(keysB.deviceId);
  assert.equal((await B.c.syncNow()).ok, false);
});

test('sync merge rules are pure: dedupe by id, order by time, last writer wins on the title', () => {
  const ev = (o) => ({ chatId: 'c', device: 'x', ...o });
  const m = syncEngine.mergeEvents({ id: 'c', title: 'Old', messages: [{ id: '1', role: 'user', content: 'a', ts: 10 }] }, 'c', [
    ev({ type: 'message', ts: 5, message: { id: '0', role: 'assistant', content: 'earlier', ts: 5 } }),
    ev({ type: 'message', ts: 10, message: { id: '1', role: 'user', content: 'a', ts: 10 } }),
    ev({ type: 'title', title: 'T1', ts: 100, device: 'b' }),
    ev({ type: 'title', title: 'T2', ts: 100, device: 'c' }),
    ev({ type: 'title', title: 'T0', ts: 50 }),
  ], { titleTs: 60 });
  assert.deepEqual(m.conv.messages.map((x) => x.id), ['0', '1']);
  assert.equal(m.conv.title, 'T2', 'same time: the device id breaks the tie the same way everywhere');
  assert.equal(m.titleTs, 100);
  const out = syncEngine.eventsForChat({ id: 'c', title: 'T2', messages: m.conv.messages }, { ids: ['0'], title: 'T2', started: true });
  assert.deepEqual(out.map((e) => e.type), ['message']);
});

test('collectResults merges into a fresh read at the end, never writes back a copy read before its awaits (hunt, 12 Dec 2026)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'cloud-client.js'), 'utf8');
  const body = src.slice(src.indexOf('async function collectResults'), src.indexOf('async function pushSchedules'));
  const loopAt = body.indexOf('for (const t of list)');
  assert.ok(!/const s = load\(\)/.test(body.slice(0, loopAt)), 'no state read before the loop');
  assert.match(body.slice(loopAt), /const s = load\(\);\s*\n\s*if \(!s\.server\) return/);
});
