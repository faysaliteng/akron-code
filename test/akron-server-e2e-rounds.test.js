'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Regressions from the Akron Server 1.8.0 end-to-end rounds (docs/test-rounds/akron-server-1.8.0.md):
//   1. `akron daemon start` without --port listened on a random port, not the documented 9478;
//   2. a tool refused by the task's allowlist was missing from the task log and from deniedCount;
//   3. a server restart mid-task marked the task "cancelled", as if the user had cancelled it;
//   4. an "every N minutes" automation ran twice at the Mac → server hand-over;
//   5. session sync: an older remote title beat a newer local rename (last writer did not win);
//   6. a task stopped by its step limit told the user to "say continue" (nobody can, on a server).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const cc = require('../electron/cloud-crypto');
const daemon = require('../electron/daemon');
const serverVault = require('../electron/server-vault');
const serverTasks = require('../electron/server-tasks');
const syncEngine = require('../electron/sync-engine');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `akron-rounds-${p}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(20); }
}
const done = (runner, id) => until(() => { const t = runner.get(id); return t && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status) && t; });

/** An OpenAI-compatible model that misbehaves on purpose (streamed replies). */
function rogueModel() {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      const msgs = body.messages || [];
      const users = msgs.filter((m) => m.role === 'user');
      const last = String((users[users.length - 1] || {}).content || '');
      const hadTool = msgs.some((m) => m.role === 'tool');
      let call = null;
      if (/ROGUE-WRITE/.test(last) && !hadTool) call = { name: 'Write', args: { file_path: 'rogue.txt', content: 'never\n' } };
      else if (/LOOP/.test(last)) call = { name: 'Glob', args: { pattern: '*' } };
      if (/SLOW/.test(last)) await sleep(400);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write('data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'rogue', ...o }) + '\n\n');
      if (call) send({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2, 8), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: null }] });
      else send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Rogue done.' }, finish_reason: null }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] });
      send({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      res.end('data: [DONE]\n\n');
    });
  });
  return srv;
}

test('1. the daemon port: --port when given (0 = any), else AKRON_SERVER_PORT, else the documented 9478', () => {
  assert.equal(daemon.resolveServerPort(null, {}), 9478);
  assert.equal(daemon.resolveServerPort(undefined, { AKRON_SERVER_PORT: '' }), 9478);
  assert.equal(daemon.resolveServerPort(null, { AKRON_SERVER_PORT: '19478' }), 19478);
  assert.equal(daemon.resolveServerPort(null, { AKRON_SERVER_PORT: 'nope' }), 9478);
  assert.equal(daemon.resolveServerPort(0, { AKRON_SERVER_PORT: '19478' }), 0, 'an explicit --port 0 still means any free port');
  assert.equal(daemon.resolveServerPort(8080, { AKRON_SERVER_PORT: '19478' }), 8080);
  // The CLI no longer hands the daemon a 0 when --port is left out.
  const cli = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli', 'index.js'), 'utf8');
  assert.match(cli, /resolveServerPort\(portGiven \? port : null\)/);
  assert.doesNotMatch(cli, /AKRON_SERVER_PORT\) \|\| 0\)/);
});

test('2 + 6. real agent loop: an allowlist refusal is logged and counted; the step limit note fits a server task', async () => {
  const model = rogueModel();
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const dataDir = tmp('loop');
  fs.mkdirSync(path.join(dataDir, 'proj'));
  try {
    const vault = serverVault.createVault({ dataDir, env: {} });
    const box = cc.seal({ v: 1, nonce: crypto.randomBytes(12).toString('base64url'), ts: Date.now(), items: [{ kind: 'provider', id: 'rogue', name: 'Rogue', baseURL: `http://127.0.0.1:${model.address().port}/v1`, model: 'rogue', apiKey: 'rogue-key-12345678' }] }, vault.publicInfo().publicKey, 'keys');
    vault.importSealed(box);
    const runner = serverTasks.createTaskRunner({ dataDir, workspaceRoot: dataDir, vault, push: { sendPushAlert: async () => ({ ok: true }) } });

    const a = runner.submit({ prompt: 'ROGUE-WRITE please', cwd: 'proj', permissions: { profile: 'read' } }).task;
    const ta = await done(runner, a.id);
    assert.equal(ta.status, 'succeeded', ta.error || '');
    assert.equal(fs.existsSync(path.join(dataDir, 'proj', 'rogue.txt')), false, 'a read-only task cannot write');
    assert.equal(ta.result.deniedCount, 1, 'the refusal is counted');
    const evA = runner.events(a.id).events;
    const toolAt = evA.findIndex((e) => e.type === 'tool' && e.name === 'Write');
    const deniedAt = evA.findIndex((e) => e.type === 'denied' && e.tool === 'Write');
    assert.ok(toolAt >= 0 && deniedAt > toolAt, 'the log shows the refusal right after the call');
    assert.equal(evA.filter((e) => e.type === 'denied').length, 1, 'logged once');

    const b = runner.submit({ prompt: 'LOOP forever', cwd: 'proj', permissions: { profile: 'read' }, maxSteps: 2 }).task;
    const tb = await done(runner, b.id);
    assert.equal(tb.status, 'succeeded', tb.error || '');
    assert.match(tb.result.text, /Stopped after 2 steps: the step limit of this server task/);
    assert.doesNotMatch(tb.result.text, /Say "continue"|not a step limit/);
    assert.ok(runner.events(b.id).events.some((e) => e.type === 'notice' && /step limit/.test(e.text)));
    await runner.stop();
  } finally {
    await new Promise((r) => model.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('3. a server stop mid-task marks it interrupted (not cancelled) without an alert; Cancel stays cancelled', async () => {
  const dataDir = tmp('stop');
  const alerts = [];
  try {
    const agent = async (o) => { await new Promise((r) => o.signal.addEventListener('abort', r)); return [...o.messages]; };
    const mk = () => serverTasks.createTaskRunner({ dataDir, workspaceRoot: dataDir, runAgentImpl: agent, resolveRuntime: async () => ({ provider: { model: 'm' } }), push: { sendPushAlert: async (a) => { alerts.push(a); return { ok: true }; } } });
    const runner = mk();
    const a = runner.submit({ prompt: 'long job' }).task;
    const b = runner.submit({ prompt: 'another long job' }).task;
    await until(() => runner.get(a.id).status === 'running' && runner.get(b.id).status === 'running');
    runner.cancel(b.id);
    const tb = await done(runner, b.id);
    assert.equal(tb.status, 'cancelled', 'the user\'s Cancel');
    await runner.stop();
    const ta = runner.get(a.id);
    assert.equal(ta.status, 'interrupted');
    assert.match(ta.error, /server stopped while this task was running/);
    assert.equal(alerts.length, 0, 'no alert for a cancel, none during a shutdown');
    const again = mk();
    assert.deepEqual(again.recover(), { requeued: 0, interrupted: 0 }, 'nothing left half-done for the next start');
    assert.equal(again.get(a.id).status, 'interrupted');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('4. "every N minutes" pushed automation: a Mac run moves the server\'s slot on; stale slots never run twice', async () => {
  const dataDir = tmp('every');
  try {
    const ss = require('../electron/server-schedules').createServerSchedules({ dataDir, runner: { runAndWait: async () => ({ id: 'tsk_x', status: 'succeeded', result: { text: 'ok' } }), ack: () => ({}) } });
    assert.equal(ss.upsert([{ id: 'every-2', name: 'Every 2', prompt: 'p', cadence: 'every', everyMinutes: 2 }]).ok, true);
    const serverSlot = ss.scheduler.list()[0].nextRunAt;
    assert.ok(serverSlot > Date.now(), 'the server computed its own first slot');

    // The Mac runs its own slot, a minute after the server's (an "every" slot is relative to the
    // last run, so the two never name the same minute).
    const macSlot = serverSlot + 70_000;
    assert.equal(ss.claim('every-2', macSlot, 'desktop').ok, true);
    // Before: the server ran its (now stale) slot seconds later. Now its copy moved on past the Mac's run…
    assert.ok(ss.scheduler.list()[0].nextRunAt >= Date.now() + 110_000, 'the server\'s next slot is a full period after the Mac\'s run');
    // …and a stale slot at or before the Mac's run is refused.
    const stale = ss.claim('every-2', serverSlot, 'server');
    assert.equal(stale.ok, false);
    assert.equal(stale.by, 'desktop');
    // A later slot of the server's is fine.
    assert.equal(ss.claim('every-2', macSlot + 120_000, 'server').ok, true);
    // The Mac wakes up with its own stale slot, older than the server's last run: refused.
    assert.equal(ss.claim('every-2', macSlot + 60_000, 'desktop').ok, false);
    // Cron-style aligned slots still work as before: same minute, first claim wins.
    assert.equal(ss.claim('daily', Date.UTC(2026, 11, 11, 9, 0), 'server').ok, true);
    assert.equal(ss.claim('daily', Date.UTC(2026, 11, 11, 9, 0, 20), 'desktop').ok, false);
    assert.equal(ss.claim('daily', Date.UTC(2026, 11, 12, 9, 0), 'desktop').ok, true);
    // The scheduler helper never moves a slot backwards.
    const before = ss.scheduler.list()[0].nextRunAt;
    ss.scheduler.deferNextRun('every-2', 0);
    assert.ok(ss.scheduler.list()[0].nextRunAt >= before);
    assert.equal(ss.scheduler.deferNextRun('nope').ok, false);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('5. session sync: a newer rename on one device beats an older one pushed first by the other', async () => {
  const dataDir = tmp('sync');
  try {
    const store = require('../electron/sync-store').createSyncStore({ dataDir });
    const groupKey = crypto.randomBytes(32);
    const request = (deviceId) => async (method, endpoint, body) => {
      const u = new URL(endpoint, 'http://x');
      if (method === 'GET' && u.pathname === '/v1/sync/changes') return { ok: true, ...store.changes(Number(u.searchParams.get('since')) || 0) };
      const m = /^\/v1\/sync\/logs\/([a-f0-9]+)$/.exec(u.pathname);
      if (m && method === 'GET') return { ok: true, events: store.read(m[1], Number(u.searchParams.get('after')) || 0) };
      if (m && method === 'POST') return store.append(m[1], body.events, deviceId);
      throw new Error('unexpected ' + method + ' ' + endpoint);
    };
    const device = (id) => {
      const convs = new Map();
      let state = {};
      const local = {
        listChanged: async (since) => [...convs.values()].filter((c) => (c.updatedAt || 0) > since).map((c) => ({ id: c.id })),
        get: async (cid) => (convs.has(cid) ? JSON.parse(JSON.stringify(convs.get(cid))) : null),
        upsert: async (c) => { convs.set(c.id, JSON.parse(JSON.stringify(c))); },
      };
      const tick = () => syncEngine.createSyncEngine({ request: request(id), keys: { deviceId: id, groupKey }, state, saveState: (s) => { state = s; }, local }).tick();
      return { convs, tick };
    };
    const A = device('aaaaaa');
    const B = device('bbbbbb');
    const t0 = Date.now();
    A.convs.set('chat1', { id: 'chat1', title: 'Plan', createdAt: t0, updatedAt: t0, messages: [{ id: 'm1', role: 'user', content: 'hi', ts: t0 }] });
    await A.tick();
    await B.tick();
    assert.equal(B.convs.get('chat1').title, 'Plan');

    // A renames first, B renames later; A happens to sync first.
    await sleep(5);
    const tA = Date.now();
    A.convs.set('chat1', { ...A.convs.get('chat1'), title: 'Title by A (older)', updatedAt: tA, messages: [...A.convs.get('chat1').messages, { id: 'm2', role: 'assistant', content: 'from A', ts: tA }] });
    await sleep(5);
    const tB = Date.now();
    B.convs.set('chat1', { ...B.convs.get('chat1'), title: 'Title by B (newer)', updatedAt: tB, messages: [...B.convs.get('chat1').messages, { id: 'm3', role: 'user', content: 'from B', ts: tB }] });
    for (let i = 0; i < 2; i++) { await A.tick(); await B.tick(); }
    for (const D of [A, B]) {
      const c = D.convs.get('chat1');
      assert.equal(c.title, 'Title by B (newer)', 'the later rename wins on every device');
      assert.deepEqual(c.messages.map((m) => m.id), ['m1', 'm2', 'm3']);
    }
    // And the reverse order of syncing gives the same answer.
    await sleep(5);
    const tB2 = Date.now();
    B.convs.set('chat1', { ...B.convs.get('chat1'), title: 'B again (older)', updatedAt: tB2 });
    await sleep(5);
    const tA2 = Date.now();
    A.convs.set('chat1', { ...A.convs.get('chat1'), title: 'A again (newer)', updatedAt: tA2 });
    for (let i = 0; i < 2; i++) { await B.tick(); await A.tick(); }
    assert.equal(A.convs.get('chat1').title, 'A again (newer)');
    assert.equal(B.convs.get('chat1').title, 'A again (newer)');
    // A title event carries the rename time, never earlier than the last synced title.
    assert.equal(syncEngine.localTitleTs({ updatedAt: 500 }, { titleTs: 900 }), 901);
    assert.equal(syncEngine.localTitleTs({ titleUpdatedAt: 700, updatedAt: 999 }, {}), 700);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});
