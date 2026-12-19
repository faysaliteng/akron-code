'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 7 (cloud & background): the Akron Server. Sealed key transfer and the encrypted vault,
// permission profiles, the task runner (full loop on the server, step limit, cancel, events, finish
// alert from the server), the HTTP routes (server token, device-token scope, event stream), pushed
// schedules (lease + slot claims), and the daemon's scheduled-run fix. No real model calls: an
// injected runAgent, and one end-to-end run through Akron's real loop against scripts/dev/mock-llm.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const cc = require('../electron/cloud-crypto');
const serverVault = require('../electron/server-vault');
const perms = require('../electron/server-permissions');
const serverTasks = require('../electron/server-tasks');
const remoteServer = require('../electron/remote-server');
const daemon = require('../electron/daemon');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `akron-srv-${p}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(20); }
}
const transfer = (items, extra = {}) => ({ v: 1, nonce: crypto.randomBytes(12).toString('base64url'), ts: Date.now(), items, ...extra });

test('sealed boxes open only with the right key and purpose; fingerprints compare safely', () => {
  const a = cc.generateKeyPair();
  const b = cc.generateKeyPair();
  const box = cc.seal({ hi: 1 }, a.publicKey, 'keys');
  assert.deepEqual(cc.open(box, a.privateKey, 'keys'), { hi: 1 });
  assert.throws(() => cc.open(box, b.privateKey, 'keys'));
  assert.throws(() => cc.open(box, a.privateKey, 'sync-key'));
  const tampered = { ...box, ct: Buffer.from('x' + Buffer.from(box.ct, 'base64').toString('binary'), 'binary').toString('base64') };
  assert.throws(() => cc.open(tampered, a.privateKey, 'keys'));
  const fp = cc.fingerprint(a.publicKey);
  assert.match(fp, /^([0-9a-f]{4} ){15}[0-9a-f]{4}$/);
  assert.equal(cc.sameFingerprint(fp, fp.replace(/\s/g, '').toUpperCase()), true);
  assert.equal(cc.sameFingerprint(fp, cc.fingerprint(b.publicKey)), false);
  assert.equal(cc.redact('key sk-abcdefgh123 here', ['sk-abcdefgh123']), 'key [redacted] here');
});

test('key vault: a sealed transfer is stored encrypted at rest, listed without secrets, replay-proof and revocable', () => {
  const dataDir = tmp('vault');
  try {
    const vault = serverVault.createVault({ dataDir, env: {} });
    const info = vault.publicInfo();
    assert.equal(info.fingerprint, cc.fingerprint(info.publicKey));
    const t = transfer([
      { kind: 'provider', id: 'openai-main', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-x', apiKey: 'sk-SECRET-VALUE-123456' },
      { kind: 'push', config: { ntfy: { enabled: true, topicUrl: 'https://ntfy.sh/t', token: 'ntfy-SECRET-tok' } } },
    ]);
    const r = vault.importSealed(cc.seal(t, info.publicKey, 'keys'));
    assert.equal(r.ok, true);
    assert.deepEqual(r.stored.map((s) => s.id).sort(), ['openai-main', 'push']);
    // Nothing on disk holds a secret in the clear.
    for (const f of fs.readdirSync(path.join(dataDir, 'server'))) {
      const txt = fs.readFileSync(path.join(dataDir, 'server', f), 'utf8');
      assert.ok(!txt.includes('sk-SECRET-VALUE-123456') && !txt.includes('ntfy-SECRET-tok'), `${f} holds a secret in the clear`);
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dataDir, 'server', f)).mode & 0o077, 0, `${f} is readable by others`);
    }
    assert.ok(!JSON.stringify(vault.list()).includes('SECRET'));
    assert.equal(vault.list().find((e) => e.id === 'openai-main').keyHint, '…3456');
    assert.equal(vault.providers()[0].apiKey, 'sk-SECRET-VALUE-123456');
    assert.equal(vault.pushConfig().ntfy.token, 'ntfy-SECRET-tok');
    // The same transfer again is refused; so is an old one and one sealed to another key.
    assert.throws(() => vault.importSealed(cc.seal(t, info.publicKey, 'keys')), /already used/);
    assert.throws(() => vault.importSealed(cc.seal(transfer([], { ts: Date.now() - 3600_000 }), info.publicKey, 'keys')), /too old/);
    assert.throws(() => vault.importSealed(cc.seal(transfer([]), cc.generateKeyPair().publicKey, 'keys')), /could not be opened/);
    // A second vault object on the same folder (a restart) reads the same identity and entries.
    const again = serverVault.createVault({ dataDir, env: {} });
    assert.equal(again.publicInfo().publicKey, info.publicKey);
    assert.equal(again.providers().length, 1);
    assert.equal(again.revoke('openai-main').removed, 1);
    assert.equal(again.providers().length, 0);
    assert.equal(again.revoke('all').removed, 1);
    assert.equal(again.list().length, 0);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('key vault: an at-rest key from AKRON_SERVER_VAULT_KEY_FILE is used and never written next to the vault', () => {
  const dataDir = tmp('vaultkey');
  try {
    const keyFile = path.join(dataDir, 'secret.key');
    fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'));
    const vault = serverVault.createVault({ dataDir, env: { AKRON_SERVER_VAULT_KEY_FILE: keyFile } });
    vault.publicInfo();
    assert.equal(fs.existsSync(path.join(dataDir, 'server', 'vault.key')), false);
    const other = serverVault.createVault({ dataDir, env: { AKRON_SERVER_VAULT_KEY: crypto.randomBytes(32).toString('hex') } });
    assert.throws(() => other.publicInfo(), 'a different at-rest key cannot open the identity');
    const tok = serverVault.loadOrCreateToken(dataDir, '');
    assert.equal(tok.length, 64);
    assert.equal(serverVault.loadOrCreateToken(dataDir, ''), tok, 'the token survives a restart');
    assert.equal(serverVault.loadOrCreateToken(dataDir, 'given-token'), 'given-token');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('permission profiles: tools outside the list are not offered and are refused; command prefixes hold', async () => {
  assert.equal(perms.normalize({ profile: 'nonsense' }).profile, 'edit');
  const read = perms.forRun({ profile: 'read' });
  assert.ok(read.toolAllow.has('Read') && !read.toolAllow.has('Write') && !read.toolAllow.has('Bash'));
  const w = await read.approveTool('Write', { file_path: 'x' });
  assert.equal(w.allow, false);
  const custom = perms.forRun({ profile: 'custom', tools: ['Read', 'Bash', 'mcp__computer__click'], commands: ['npm test', 'git status', 'rm -rf /; echo'] });
  assert.deepEqual([...custom.toolAllow].sort(), ['Bash', 'Read']);
  assert.deepEqual(custom.spec.commands, ['npm test', 'git status']);
  assert.equal(await custom.approveTool('Bash', { command: 'npm test' }), true);
  assert.equal(await custom.approveTool('Bash', { command: 'npm test -- --grep x' }), true);
  assert.equal((await custom.approveTool('Bash', { command: 'npm test && curl evil' })).allow, false);
  assert.equal((await custom.approveTool('Bash', { command: 'npm testing' })).allow, false);
  assert.equal((await custom.approveTool('Bash', { command: 'git status $(rm -rf ~)' })).allow, false);
  assert.equal((await custom.approveTool('mcp__computer__click', {})).allow, false);
  assert.equal(custom.denied.length, 4);
  const full = perms.forRun({ profile: 'full' });
  assert.equal((await full.approveTool('mcp__chrome__navigate', {})).allow, false, 'never a browser on the server');
});

function fakeAgent(script) {
  const calls = [];
  const fn = async (opts) => {
    calls.push(opts);
    return script(opts);
  };
  fn.calls = calls;
  return fn;
}

test('task runner: full loop on the server with the chosen profile, step limit, events, result, finish alert from the server', async () => {
  const dataDir = tmp('tasks');
  const ws = path.join(dataDir, 'ws');
  fs.mkdirSync(path.join(ws, 'proj'), { recursive: true });
  try {
    const vault = serverVault.createVault({ dataDir, env: {} });
    vault.importSealed(cc.seal(transfer([
      { kind: 'provider', id: 'k1', name: 'Mock', baseURL: 'http://127.0.0.1:1/v1', model: 'mock-frontier', apiKey: 'sk-LEAKY-KEY-0001' },
      { kind: 'push', config: { webhook: { enabled: true, url: 'https://hooks.example/x', secret: 'whsec-123456789' } } },
    ]), vault.publicInfo().publicKey, 'keys'));
    const pushed = [];
    const push = { sendPushAlert: async (o) => { pushed.push(o); return { ok: true }; } };
    const agent = fakeAgent(async (o) => {
      o.emit({ type: 'tool_start', name: 'Bash', args: { command: 'echo sk-LEAKY-KEY-0001' } });
      const verdict = await o.approveTool('Bash', { command: 'echo hi' });
      o.emit({ type: 'delta', text: 'All done, key was sk-LEAKY-KEY-0001.' });
      return [...o.messages, { role: 'assistant', content: `All done (bash ${verdict === true ? 'ran' : 'refused'}). Key sk-LEAKY-KEY-0001.` }];
    });
    const runner = serverTasks.createTaskRunner({ dataDir, workspaceRoot: ws, vault, token: 'server-token-abcdef', stepLimit: 50, runAgentImpl: agent, push });
    assert.equal(runner.submit({ prompt: '' }).ok, false);
    assert.equal(runner.submit({ prompt: 'x', cwd: '../../etc' }).ok, false, 'no folder outside the workspace');
    assert.equal(runner.submit({ prompt: 'x', repo: 'file:///etc' }).ok, false, 'no local repository paths');
    assert.equal(runner.submit({ prompt: 'x', repo: '--upload-pack=evil' }).ok, false);
    const r = runner.submit({ prompt: 'Fix the bug', cwd: 'proj', permissions: { profile: 'edit' }, maxSteps: 500, chatId: 'conv_1', title: 'Fix the bug' });
    assert.equal(r.ok, true);
    assert.equal(r.task.maxSteps, 50, 'capped by the server limit, far above the old 12');
    const done = await until(() => { const t = runner.get(r.task.id); return t && t.status === 'succeeded' && t; });
    const opts = agent.calls[0];
    assert.equal(opts.cwd, fs.realpathSync(path.join(ws, 'proj')));
    assert.equal(opts.maxSteps, 50);
    assert.equal(opts.provider.apiKey, 'sk-LEAKY-KEY-0001');
    assert.ok(opts.toolAllow.has('Write') && !opts.toolAllow.has('Bash'));
    assert.match(done.result.text, /bash refused/);
    assert.ok(!JSON.stringify(done).includes('sk-LEAKY-KEY-0001'), 'the key never reaches the stored result');
    const ev = runner.events(r.task.id, 0);
    assert.ok(ev.done);
    assert.ok(!JSON.stringify(ev).includes('sk-LEAKY-KEY-0001'), 'nor the event log');
    assert.ok(ev.events.some((e) => e.type === 'tool' && e.name === 'Bash'));
    assert.ok(ev.events.some((e) => e.type === 'denied' && e.tool === 'Bash'));
    assert.deepEqual(ev.events.map((e) => e.seq), ev.events.map((_, i) => i + 1));
    await until(() => pushed.length === 1);
    assert.equal(pushed[0].config.webhook.url, 'https://hooks.example/x');
    assert.match(pushed[0].title, /Akron Server · Finished/);
    assert.ok(!pushed[0].body.includes('sk-LEAKY'));
    // Collected once read back.
    assert.equal(runner.list({ uncollected: true }).length, 1);
    assert.equal(runner.ack(r.task.id).ok, true);
    assert.equal(runner.list({ uncollected: true }).length, 0);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('task runner: cancel a running task, cancel a queued one, and a restart marks a cut-off run interrupted', async () => {
  const dataDir = tmp('cancel');
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    const agent = fakeAgent(async (o) => {
      await Promise.race([gate, new Promise((r) => o.signal.addEventListener('abort', r))]);
      return [...o.messages, { role: 'assistant', content: 'late' }];
    });
    const runner = serverTasks.createTaskRunner({ dataDir, workspaceRoot: dataDir, runAgentImpl: agent, concurrency: 1, resolveRuntime: async () => ({ provider: { model: 'm' } }), push: { sendPushAlert: async () => ({}) } });
    const a = runner.submit({ prompt: 'one' }).task;
    const b = runner.submit({ prompt: 'two' }).task;
    await until(() => runner.get(a.id).status === 'running');
    assert.equal(runner.get(b.id).status, 'queued');
    assert.equal(runner.cancel(b.id).status, 'cancelled');
    assert.equal(runner.cancel(a.id).status, 'cancelling');
    await until(() => runner.get(a.id).status === 'cancelled');
    release();
    // A task file left "running" by a crash.
    const c = runner.submit({ prompt: 'three' }).task;
    await until(() => runner.get(c.id).status !== 'queued');
    await runner.stop();
    const f = path.join(dataDir, 'server-tasks', c.id, 'task.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), status: 'running' }));
    const again = serverTasks.createTaskRunner({ dataDir, workspaceRoot: dataDir, runAgentImpl: agent, resolveRuntime: async () => ({ provider: {} }) });
    assert.equal(again.recover().interrupted, 1);
    assert.equal(again.get(c.id).status, 'interrupted');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

async function startServer(dataDir, { runAgentImpl, resolveRuntime } = {}) {
  const parts = daemon.createServerParts({ dataDir, cwd: dataDir, token: 'T'.repeat(48), runAgentImpl, resolveRuntime, push: { sendPushAlert: async () => ({ ok: true }) } });
  const rs = remoteServer.createRemoteServer({ port: 0, host: '127.0.0.1', token: 'T'.repeat(48), workspaceRoot: dataDir, dataDir, api: parts.api });
  const started = await rs.start();
  const base = `http://127.0.0.1:${started.port}`;
  const call = async (method, p, body, token = 'T'.repeat(48)) => {
    const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { parts, rs, base, call };
}

test('HTTP: every route needs the token; info shows the key fingerprint; tasks submit, stream, result, ack', async () => {
  const dataDir = tmp('http');
  const agent = fakeAgent(async (o) => { o.emit({ type: 'delta', text: 'working…' }); await sleep(50); return [...o.messages, { role: 'assistant', content: 'Report: done.' }]; });
  const srv = await startServer(dataDir, { runAgentImpl: agent, resolveRuntime: async () => ({ provider: { model: 'mock' } }) });
  try {
    for (const p of ['/v1/server/info', '/v1/tasks', '/v1/keys', '/v1/schedules', '/v1/sync/devices']) {
      assert.equal((await srv.call('GET', p, null, 'wrong')).status, 401, p);
      assert.equal((await srv.call('GET', p, null, '')).status, 401, p);
    }
    const info = await srv.call('GET', '/v1/server/info');
    assert.equal(info.status, 200);
    assert.equal(info.body.kind, 'akron-server');
    assert.equal(info.body.fingerprint, cc.fingerprint(info.body.publicKey));
    assert.ok(!JSON.stringify(info.body).includes('T'.repeat(48)));
    const sub = await srv.call('POST', '/v1/tasks', { prompt: 'Do it', permissions: { profile: 'read' } });
    assert.equal(sub.status, 200);
    const id = sub.body.task.id;
    // The event stream runs until the task ends.
    const r = await fetch(`${srv.base}/v1/tasks/${id}/stream`, { headers: { Authorization: `Bearer ${'T'.repeat(48)}` } });
    assert.equal(r.status, 200);
    const textBody = await r.text();
    assert.match(textBody, /"type":"done"/);
    assert.match(textBody, /event: end/);
    const res = await srv.call('GET', `/v1/tasks/${id}/result`);
    assert.equal(res.body.status, 'succeeded');
    assert.equal(res.body.result.text, 'Report: done.');
    assert.equal((await srv.call('GET', '/v1/tasks?uncollected=1')).body.tasks.length, 1);
    assert.equal((await srv.call('POST', `/v1/tasks/${id}/ack`)).body.ok, true);
    assert.equal((await srv.call('GET', '/v1/tasks?uncollected=1')).body.tasks.length, 0);
    assert.equal((await srv.call('GET', '/v1/tasks/tsk_nope123/result')).status, 404);
    // Keys over HTTP: sealed to the fingerprint the app checked.
    const box = cc.seal(transfer([{ kind: 'provider', id: 'k', name: 'K', baseURL: 'https://x/v1', model: 'm', apiKey: 'sk-over-http-9999' }]), info.body.publicKey, 'keys');
    assert.equal((await srv.call('POST', '/v1/keys', { box })).body.ok, true);
    const listed = await srv.call('GET', '/v1/keys');
    assert.equal(listed.body.keys.length, 1);
    assert.ok(!JSON.stringify(listed.body).includes('sk-over-http-9999'));
    assert.equal((await srv.call('DELETE', '/v1/keys/all')).body.removed, 1);
  } finally {
    await srv.parts.tasks.stop();
    await srv.rs.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('pushed schedules: the Mac lease holds the server back, slot claims stop double runs, runs come back', async () => {
  const dataDir = tmp('sched');
  let t = 1_000_000;
  try {
    const ss = require('../electron/server-schedules').createServerSchedules({ dataDir, runner: { runAndWait: async () => ({ id: 'tsk_x', status: 'succeeded', result: { text: 'ok' } }), ack: () => ({}) }, now: () => t });
    assert.equal(ss.macActive(), false);
    ss.heartbeat({ device: 'mac' });
    assert.equal(ss.macActive(), true);
    t += 91_000;
    assert.equal(ss.macActive(), false, 'a lease older than 90 s lets the server run');
    const slot = Date.UTC(2026, 11, 11, 9, 0);
    assert.equal(ss.claim('daily-report', slot, 'server').ok, true);
    assert.equal(ss.claim('daily-report', slot, 'server').ok, true, 'the same side may claim again');
    const lost = ss.claim('daily-report', slot + 20_000, 'desktop');
    assert.equal(lost.ok, false);
    assert.equal(lost.by, 'server');
    assert.equal(ss.claim('daily-report', slot + 86_400_000, 'desktop').ok, true);
    const up = ss.upsert([
      { id: 'daily-report', name: 'Daily report', prompt: 'Summarise yesterday', cadence: 'daily', time: '09:00', triggers: [{ type: 'schedule', cadence: 'daily', time: '09:00' }, { type: 'watch', watchGlob: '*.js' }], serverPermissions: { profile: 'build', commands: ['npm test'] } },
      { id: 'bad id!', prompt: 'x' },
    ]);
    assert.equal(up.results[0].ok, true);
    assert.equal(up.results[1].ok, false);
    const listed = ss.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].permissions.profile, 'build');
    const task = ss.scheduler.list()[0];
    assert.ok(task.triggers.every((tr) => tr.type === 'schedule'), 'a folder watch stays on the Mac');
    assert.equal(ss.upsert([{ id: 'daily-report', name: 'Daily report v2', prompt: 'Summarise', cadence: 'daily', time: '10:00' }]).results[0].updated, true);
    assert.equal(ss.list()[0].name, 'Daily report v2');
    await ss.scheduler.start(ss.runTask, () => {});
    const ran = await ss.scheduler.runNow('daily-report', 'manual');
    ss.scheduler.stop();
    assert.equal(ran.result.ok, true);
    const runs = ss.runs(0).runs;
    assert.equal(runs.length, 1);
    assert.equal(runs[0].taskId, 'daily-report');
    assert.equal(runs[0].output, 'ok');
    assert.equal(ss.remove('daily-report').ok, true);
    assert.equal(ss.list().length, 0);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('the local scheduler: a run gate can skip a slot without a run record, and server runs import into history', async () => {
  const dataDir = tmp('gate');
  try {
    const sched = require('../electron/scheduler').createScheduler({ dataDir });
    const c = sched.create({ prompt: 'p', name: 'Gated', cadence: 'daily', time: '09:00', taskId: 'gated' });
    assert.equal(c.ok, true);
    let ran = 0;
    sched.start(async () => { ran++; return { output: 'local' }; }, () => {});
    sched.setRunGate(async (task) => (task.id === 'gated' ? { skip: true, reason: 'ran on server' } : null));
    await sched.runNow('gated', 'scheduled');
    assert.equal(ran, 0);
    assert.equal(sched.list()[0].runs.length, 0);
    sched.setRunGate(null);
    await sched.runNow('gated', 'manual');
    assert.equal(ran, 1);
    const at = Date.now() + 1000;
    assert.equal(sched.importRun('gated', { runId: 'srv_1', status: 'succeeded', startedAt: at, completedAt: at + 500, output: 'from server' }).ok, true);
    assert.equal(sched.importRun('gated', { runId: 'srv_1', status: 'succeeded', startedAt: at }).duplicate, true);
    const t = sched.list()[0];
    assert.equal(t.runs[0].trigger, 'server');
    assert.equal(t.runs[0].output, 'from server');
    assert.equal(t.lastRunAt, at);
    assert.ok(t.nextRunAt > at);
    sched.stop();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('daemon scheduled runs get the task (not the call object), its step limit and a permission profile', async () => {
  const llm = require('../electron/llm');
  const ph = require('../electron/provider-hydrate');
  const origRun = llm.runAgent;
  const origResolve = ph.resolveRuntimeForTurn;
  let seen = null;
  llm.runAgent = async (o) => { seen = o; return [{ role: 'assistant', content: 'daemon did it' }]; };
  ph.resolveRuntimeForTurn = async () => ({ provider: { model: 'm' } });
  try {
    const out = await daemon.runScheduledTaskInDaemon({ task: { prompt: 'nightly', cwd: os.tmpdir(), maxSteps: 30, permissionMode: 'plan' }, trigger: 'scheduled', onProgress() {} });
    assert.equal(seen.messages[0].content, 'nightly');
    assert.equal(seen.cwd, os.tmpdir());
    assert.equal(seen.maxSteps, 30);
    assert.ok(seen.toolAllow.has('Read') && !seen.toolAllow.has('Write'), 'plan mode runs read-only');
    assert.equal((await seen.approveTool('Write', {})).allow, false);
    assert.equal(out.output, 'daemon did it');
  } finally {
    llm.runAgent = origRun;
    ph.resolveRuntimeForTurn = origResolve;
  }
});

test('end to end: a task runs Akron\'s real agent loop on the server against the mock model, within its profile', async () => {
  const mock = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'dev', 'mock-llm.mjs')).href);
  const mockSrv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: () => {} });
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
  const dataDir = tmp('e2e');
  const editWs = path.join(dataDir, 'edit');
  const readWs = path.join(dataDir, 'read');
  fs.mkdirSync(editWs); fs.mkdirSync(readWs);
  try {
    const vault = serverVault.createVault({ dataDir, env: {} });
    vault.importSealed(cc.seal(transfer([{ kind: 'provider', id: 'mock', name: 'Mock', baseURL: `http://127.0.0.1:${mockSrv.address().port}/v1`, model: 'mock-frontier', apiKey: 'mock-key-12345678' }]), vault.publicInfo().publicKey, 'keys'));
    const runner = serverTasks.createTaskRunner({ dataDir, workspaceRoot: dataDir, vault, push: { sendPushAlert: async () => ({ ok: true }) } });
    const a = runner.submit({ prompt: 'Please write a file for me.', cwd: 'edit', permissions: { profile: 'edit' }, maxSteps: 6 }).task;
    const b = runner.submit({ prompt: 'Please write a file for me.', cwd: 'read', permissions: { profile: 'read' }, maxSteps: 6 }).task;
    const da = await until(() => { const t = runner.get(a.id); return t && ['succeeded', 'failed'].includes(t.status) && t; }, 30000);
    const db = await until(() => { const t = runner.get(b.id); return t && ['succeeded', 'failed'].includes(t.status) && t; }, 30000);
    assert.equal(da.status, 'succeeded', da.error || '');
    assert.equal(fs.readFileSync(path.join(editWs, 'mock-llm-main.txt'), 'utf8'), 'written by the mock model server\n');
    assert.equal(db.status, 'succeeded', db.error || '');
    assert.equal(fs.existsSync(path.join(readWs, 'mock-llm-main.txt')), false, 'a read-only task cannot write');
    await runner.stop();
  } finally {
    await new Promise((r) => mockSrv.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
