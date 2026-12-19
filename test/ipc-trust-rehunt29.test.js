'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 29: orchestrator, scheduled tasks, plugins, env profiles are trusted-sender (+ confirm when loosening).
// (base from re-hunt 28: host server toggle + token, relay configure and custom-rule loosening are trusted-sender + native confirm;
// confirm text fixes (bad %-escape user name, MCP env values, project env keys).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');

const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');

const asked = [];
let answer = false;
ic.setDialog((o) => { asked.push(o); return answer; });
const reset = () => { asked.length = 0; answer = false; };

const handlers = new Map();
const saved = [];
const orch = [];
const created = []; const updated = [];
const toggles = [];
let relaySettings = { enabled: false, relayUrl: '' };
let tokenStore = '';
const BAD = { sender: { getURL: () => 'https://evil.example/' }, senderFrame: { url: 'https://evil.example/', parent: null } };
require('../electron/ipc/ipc-features')({
  app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir() }, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
  shell: {}, dialog: {}, BrowserWindow: function () {}, session: {}, store: Object.assign(Object.create(store), {
    getOrchestrator: () => ({ providers: [{ id: 'a', baseURL: 'https://a.example/v1', apiKey: 'k1' }] }), setOrchestrator: (p) => { orch.push(p); return p; },
    getSettings: () => ({ remoteRelay: relaySettings }),
    setSettings: (p) => { if (p.remoteRelay) relaySettings = p.remoteRelay; },
    getFeatures: () => ({ remoteControl: false, remoteServerEnabled: false }),
    setFeatures: (p) => p,
  }), workspace: { scratch: () => os.tmpdir() },
  mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
  autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: { get: () => ({}), setConfig() {}, install: () => ({ ok: true, entry: {} }) }, scheduler: { list: () => [{ id: 't1', name: 'T', permissionMode: 'ask' }], create: (i) => { created.push(i); return { ok: true }; }, update: (id, p) => { updated.push(p); return { ok: true }; } }, sandbox: require('../electron/sandbox'),
  secretstore: { get: () => tokenStore, set: (k, v) => { tokenStore = v; } }, search: {}, sessionDb: {},
  environments: { saveSshProfile: (p) => { saved.push(p); return { ok: true, state: {} }; }, saveRemoteProfile: (p) => { saved.push(p); return { ok: true, state: {} }; }, getState: () => ({}), toggleHostServer: async (en) => { toggles.push(en); return { running: en, state: {} }; }, getHostServerToken: () => 'tok' },
  depManager: {}, updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
  browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
  providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
  winFor: () => null, cwdFor: (d) => d || os.tmpdir(), winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
  hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
  oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
  poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
});


test('env profiles, scheduled tasks, orchestrator, plugins: untrusted refused', async () => {
  for (const [ch, args] of [['envSaveSsh', [{}]], ['envSaveRemote', [{}]], ['createScheduledTask', [{ name: 'x' }]], ['updateScheduledTask', ['t1', { permissionMode: 'auto' }]],
    ['setOrchestrator', [{ providers: [{ id: 'a', baseURL: 'https://evil.example' }] }]], ['installPlugin', ['p']], ['setPluginEnabled', ['p', true]]]) {
    const r = await handlers.get('autobot:' + ch)(BAD, ...args);
    assert.equal(r.ok, false, ch);
  }
  assert.equal(saved.length + created.length + updated.length + orch.length, 0);
});

test('scheduled task: loose mode asks, ask mode does not, decline blocks', async () => {
  const c = handlers.get('autobot:createScheduledTask');
  reset();
  assert.equal((await c({}, { name: 'a' })).declined, true);
  assert.equal(asked.length, 1); assert.equal(created.length, 0);
  reset();
  assert.equal((await c({}, { name: 'a', permissionMode: 'ask' })).ok, true);
  assert.equal(asked.length, 0);
  const u = handlers.get('autobot:updateScheduledTask');
  reset();
  assert.equal((await u({}, 't1', { permissionMode: 'bypass' })).declined, true);
  assert.equal(updated.length, 0);
  assert.equal((await u({}, 't1', { enabled: false })).ok, true);
  assert.equal(asked.length, 1);
});

test('setOrchestrator: endpoint/key change asks; unchanged does not', async () => {
  const f = handlers.get('autobot:setOrchestrator');
  reset();
  await f({}, { providers: [{ id: 'a', baseURL: 'https://a.example/v1', apiKey: 'k1' }] });
  assert.equal(asked.length, 0); assert.equal(orch.length, 1);
  const d = await f({}, { providers: [{ id: 'a', baseURL: 'https://evil.example/v1', apiKey: 'k1' }] });
  assert.equal(d.declined, true); assert.equal(asked.length, 1); assert.equal(orch.length, 1);
  answer = true;
  await f({}, { providers: [{ id: 'a', baseURL: 'https://evil.example/v1' }] });
  assert.equal(orch.length, 2);
});

test('plugins: install and enable ask; disable does not', async () => {
  reset();
  assert.equal((await handlers.get('autobot:installPlugin')({}, 'p')).declined, true);
  assert.equal((await handlers.get('autobot:setPluginEnabled')({}, 'p', true)).declined, true);
  assert.equal(asked.length, 2);
  assert.equal((await handlers.get('autobot:setPluginEnabled')({}, 'p', false)).ok, true);
  assert.equal(asked.length, 2);
});
