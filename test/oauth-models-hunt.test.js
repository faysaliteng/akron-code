'use strict';
require('./helpers/seal-home');
// Bug hunt on electron/ipc/ipc-oauth-models.js: local-router host check, active orchestrator row re-anchoring,
// IPv6 mirror after a cancelled login, manual sign-in that fails at once, OpenRouter retry after a failed warm.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const shellCalls = [];
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { dialog: {}, shell: { openExternal: (u) => shellCalls.push(u) }, app: {}, BrowserWindow: class {} };
  return origLoad.apply(this, arguments);
};
const mod = require('../electron/ipc/ipc-oauth-models');
Module._load = origLoad;
const { isLocalRouterBase, reanchorActiveIndex } = mod._internal;

function register(over = {}) {
  const handlers = new Map();
  const ctx = {
    ipcMain: { handle: (n, fn) => handlers.set(n, fn), on: () => {}, removeHandler: () => {} },
    store: { getSettings: () => over.settings || {}, setSettings: () => {} },
    secretstore: {},
    freellm: { loadConfig: () => over.freellmConfig || null },
    providerOauth: over.providerOauth || { status: () => ({ providers: [] }) },
    providertransport: {},
    modelCatalog: over.modelCatalog || { register() {}, hasLiveCatalog: () => false, fmtWindow: String },
    orchPool: over.orchPool || { pruneUnserved: async (rows) => ({ providers: rows, dropped: [], remapped: [] }) },
    normalizeReconnectCode: (x) => x, isRetryableLine: () => false, winFor: () => null, broadcast: () => {},
    poolNoticeDeduper: { shouldEmitPruned: () => true, shouldEmitMoved: () => true, reset() {} },
    bundledRuntimeDir: () => '', getRuntimes: () => null, runtimePathPrefix: () => '',
  };
  const api = mod(ctx);
  return { api, handlers };
}

test('isLocalRouterBase accepts the router only on loopback http with its port', () => {
  for (const ok of ['http://localhost:3001/v1', 'http://127.0.0.1:31415/v1', 'http://LOCALHOST:3001', 'http://[::1]:3001/v1']) {
    assert.equal(isLocalRouterBase(ok), true, ok);
  }
  for (const bad of ['http://localhost:3001.evil.com/v1', 'http://evil.com/localhost:3001', 'http://notlocalhost:3001',
    'https://localhost:3001/v1', 'http://localhost:3002/v1', 'http://user@localhost:3001/v1', 'http://evil.com/?x=127.0.0.1:3001', '', 'junk']) {
    assert.equal(isLocalRouterBase(bad), false, bad);
  }
});

test('isLocalRouterBase accepts the port the local router moved to', () => {
  const lr = require('../electron/local-router-url');
  assert.equal(isLocalRouterBase('http://127.0.0.1:3005/v1'), false);
  lr.setLocalRouterBase('http://127.0.0.1:3005/v1');
  try { assert.equal(isLocalRouterBase('http://127.0.0.1:3005/v1'), true); } finally { lr.setLocalRouterBase(''); }
});

test('look-alike hosts never get the router token', () => {
  const { api } = register({ settings: { provider: { apiKey: 'K', baseURL: 'http://localhost:3001.evil.com/v1' }, providerKeys: {} }, freellmConfig: { token: 'ROUTER', configured: true } });
  for (const baseURL of ['http://localhost:3001.evil.com/v1', 'http://evil.com/localhost:3001', 'http://notlocalhost:3001']) {
    const out = api.hydrateLocalFreeLlmProvider({ baseURL, model: 'm' });
    assert.equal(out.apiKey, undefined, baseURL);
  }
  assert.equal(api.hydrateLocalFreeLlmProvider({ baseURL: 'http://127.0.0.1:3001/v1', model: 'm' }).apiKey, 'ROUTER');
  assert.equal(api.freellmFallbackApiKey(), '');
});

test('the saved key is reused only when the saved base is the real router', () => {
  const real = register({ settings: { provider: { apiKey: ' SAVED ', baseURL: 'http://localhost:3001/v1' } } }).api;
  assert.equal(real.freellmFallbackApiKey(), 'SAVED');
});

test('reanchorActiveIndex follows the active row through dedupe, remap and pruning', () => {
  const rows = [
    { baseURL: 'http://a/v1', model: 'x' },
    { baseURL: 'http://a/v1', model: 'X' }, // duplicate of row 0
    { baseURL: 'http://b/v1', model: 'y' },
    { baseURL: 'http://c/v1', model: 'z' },
  ];
  const { nextRows, rowOfOrig } = register().api.normalizeSavedOrchestratorRows(rows, new Map());
  assert.equal(nextRows.length, 3);
  assert.equal(reanchorActiveIndex(1, rowOfOrig, nextRows, []), 0, 'deduped active row lands on the kept one');
  assert.equal(reanchorActiveIndex(2, rowOfOrig, nextRows, []), 1, 'no-drop path moves the index after a dedupe above');
  assert.equal(reanchorActiveIndex(3, rowOfOrig, nextRows, [{ index: 0 }]), 1, 'pruned row above shifts it');
  assert.equal(reanchorActiveIndex(3, rowOfOrig, nextRows, [{ index: 2 }]), 0, 'active row itself pruned');
});

test('validateOrchestrator keeps the same active model after dedupe (no-drop) and prune paths', async () => {
  const rows = [
    { baseURL: 'http://a/v1', model: 'x' },
    { baseURL: 'http://a/v1', model: 'x' },
    { baseURL: 'http://b/v1', model: 'y' },
  ];
  const { api } = register();
  const out = await api.validateOrchestrator({ providers: rows, activeIndex: 2 }, () => {});
  assert.equal(out.providers.length, 2);
  assert.equal(out.providers[out.activeIndex].model, 'y');

  const pruning = register({ orchPool: { pruneUnserved: async (r) => ({ providers: r.slice(1), dropped: [{ index: 0, entry: r[0], why: 'gone' }], remapped: [] }) } }).api;
  const out2 = await pruning.validateOrchestrator({ providers: rows, activeIndex: 2 }, () => {});
  assert.equal(out2.providers[out2.activeIndex].model, 'y');
});

test('mirrorLoopbackOnIpv6 closes its listener when the flow was cancelled while binding', async () => {
  const net = require('net');
  const upstream = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => upstream.once('listening', r));
  const port = upstream.address().port;
  const { api } = register();
  const { execFile } = require('child_process');
  void execFile;
  // A live-looking flow whose pid owns `port` is hard to fake; drive the function through a flow that is
  // live at the start and dies before the bind finishes.
  const flow = { alive: true, child: { pid: process.pid, exitCode: null, signalCode: null } };
  const origCreate = net.createServer;
  let created = null;
  net.createServer = function (...a) {
    const s = origCreate.apply(this, a);
    created = s;
    const origListen = s.listen;
    s.listen = function (opts, cb) { flow.alive = false; return origListen.call(this, opts, cb); };
    return s;
  };
  try {
    const got = await api.mirrorLoopbackOnIpv6(flow);
    {
      assert.ok(created, 'relay server was created');
      assert.equal(got, 0);
      assert.equal(flow.relay, undefined, 'a dead flow gets no relay');
      assert.equal(created.listening, false, 'listener closed');
    }
  } finally { net.createServer = origCreate; upstream.close(); void port; }
});

test('providerSignInManual returns the failure at once instead of waiting 4 s with an empty url', async () => {
  const { handlers } = register({ providerOauth: { status: () => ({ providers: [] }), authorize: () => Promise.reject(new Error('boom')) } });
  const sent = [];
  const t0 = Date.now();
  const res = await handlers.get('autobot:providerSignInManual')({ sender: { send: (...a) => sent.push(a) } }, 'openai');
  assert.equal(res.ok, false);
  assert.match(res.error, /boom/);
  assert.ok(Date.now() - t0 < 1500, 'did not wait out the 4 s timer');
  assert.equal(sent.length, 0, 'no event for a flow id the renderer never learned');
});

// Hunt 53 item 2: the REAL provider-oauth authorize() with a fake CLI login child (no mock that pretends to honour
// waitForCode). The pasted code must reach the child's stdin; the flow then finishes through providerManualResult.
test('providerSignInManual: the pasted code reaches the CLI login child and the flow completes', async () => {
  const { EventEmitter } = require('events');
  const realPo = require('../electron/provider-oauth');
  const written = [];
  let child = null;
  const fakeSpawn = () => {
    child = new EventEmitter();
    child.pid = 4242; child.exitCode = null; child.signalCode = null; child.killed = false;
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = { write: (s) => { written.push(String(s)); setImmediate(() => { child.exitCode = 0; child.emit('exit', 0); }); return true; } };
    child.kill = () => { child.killed = true; child.signalCode = 'SIGTERM'; setImmediate(() => child.emit('exit', null)); return true; };
    setImmediate(() => child.stdout.emit('data', Buffer.from('Open https://auth.example/x and enter the code\n')));
    return child;
  };
  const providerOauth = {
    status: () => ({ providers: [] }),
    authorize: (id, o) => realPo.authorize(id, { ...o, resolveBin: async () => '/fake/bin/codex', spawnImpl: fakeSpawn, execCli: async () => ({ ok: true, stdout: 'Logged in', stderr: '' }) }),
  };
  const { handlers } = register({ providerOauth });
  const sent = [];
  let gotResult; const result = new Promise((r) => { gotResult = r; });
  const res = await handlers.get('autobot:providerSignInManual')({ sender: { send: (...a) => { sent.push(a); gotResult(a); } } }, 'openai');
  assert.equal(res.ok, true);
  assert.equal(res.url, 'https://auth.example/x');
  assert.deepEqual(await handlers.get('autobot:providerSubmitCode')({}, res.flowId, ' '), { ok: false, error: 'paste the code the sign-in page shows' });
  assert.deepEqual(written, [], 'nothing written to the CLI before a real code');
  assert.equal((await handlers.get('autobot:providerSubmitCode')({}, res.flowId, 'ABCD-1234')).ok, true);
  const [channel, flowId, payload] = await result;
  assert.deepEqual(written, ['ABCD-1234\n'], 'the pasted code is written to the CLI stdin with a newline');
  assert.equal(channel, 'autobot:providerManualResult');
  assert.equal(flowId, res.flowId);
  assert.equal(payload.ok, true, JSON.stringify(payload));
  assert.equal(payload.account.provider, 'chatgpt');
  assert.equal((await handlers.get('autobot:providerSubmitCode')({}, res.flowId, 'again')).ok, false, 'a finished flow no longer accepts a code');
  realPo.removeAccount('chatgpt', payload.account.account);
});

test('a failed OpenRouter warm is retried; only a success starts the 24 h window', async () => {
  const { api } = register();
  const origFetch = global.fetch;
  const origIso = process.env.AKRON_NO_DIALOG;
  const origIsolate = process.env.AKRON_ISOLATE_RUNTIMES;
  delete process.env.AKRON_NO_DIALOG; delete process.env.AKRON_ISOLATE_RUNTIMES;
  let calls = 0; let ok = false;
  global.fetch = async () => { calls++; return ok ? { ok: true, json: async () => ({ data: [{ id: 'a/b', context_length: 1000 }] }) } : { ok: false }; };
  try {
    const fs = require('fs'); const path = require('path');
    // a provider catalog already stamped the shared fetchedAt
    fs.writeFileSync(path.join(process.env.AUTOBOT_HOME, 'model-windows-cache.json'), JSON.stringify({ fetchedAt: Date.now(), providers: {} }));
    try { require('../electron/net-policy').allowed = () => true; } catch (_) {}
    await api.warmOpenRouterContextMetadata();
    await api.warmOpenRouterContextMetadata();
    assert.equal(calls, 2, 'failed warm retried despite the shared fetchedAt');
    ok = true;
    assert.ok(await api.warmOpenRouterContextMetadata() > 0);
    await api.warmOpenRouterContextMetadata();
    assert.equal(calls, 3, 'success is cached');
  } finally {
    global.fetch = origFetch;
    if (origIso !== undefined) process.env.AKRON_NO_DIALOG = origIso;
    if (origIsolate !== undefined) process.env.AKRON_ISOLATE_RUNTIMES = origIsolate;
  }
});
