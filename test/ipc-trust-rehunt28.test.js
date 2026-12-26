'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 28: host server toggle + token, relay configure and custom-rule loosening are trusted-sender + native confirm;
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
const toggles = [];
let relaySettings = { enabled: false, relayUrl: '' };
let tokenStore = '';
const BAD = { sender: { getURL: () => 'https://evil.example/' }, senderFrame: { url: 'https://evil.example/', parent: null } };
require('../electron/ipc/ipc-features')({
  app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir() }, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
  shell: {}, dialog: {}, BrowserWindow: function () {}, session: {}, store: Object.assign(Object.create(store), {
    getSettings: () => ({ remoteRelay: relaySettings }),
    setSettings: (p) => { if (p.remoteRelay) relaySettings = p.remoteRelay; },
    getFeatures: () => ({ remoteControl: false, remoteServerEnabled: false }),
    setFeatures: (p) => p,
  }), workspace: { scratch: () => os.tmpdir() },
  mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
  autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: os.tmpdir(), scheduler: {}, sandbox: require('../electron/sandbox'),
  secretstore: { get: () => tokenStore, set: (k, v) => { tokenStore = v; } }, search: {}, sessionDb: {},
  environments: { getState: () => ({}), toggleHostServer: async (en) => { toggles.push(en); return { running: en, state: {} }; }, getHostServerToken: () => 'tok' },
  depManager: {}, updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
  browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
  providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
  winFor: () => null, cwdFor: (d) => d || os.tmpdir(), winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
  hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
  oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
  poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
});

test('envToggleHostServer: untrusted refused, enabling asks, decline does nothing', async () => {
  const f = handlers.get('autobot:envToggleHostServer');
  reset(); toggles.length = 0;
  assert.equal((await f(BAD, true)).ok, false);
  assert.equal(toggles.length, 0);
  const d = await f({}, true);
  assert.equal(d.declined, true); assert.equal(asked.length, 1); assert.equal(toggles.length, 0);
  answer = true;
  await f({}, true);
  assert.deepEqual(toggles, [true]);
  asked.length = 0;
  await f({}, false);
  assert.equal(asked.length, 0);
});

test('envGetHostToken: untrusted refused', async () => {
  const f = handlers.get('autobot:envGetHostToken');
  assert.equal(f(BAD), '');
  assert.equal(f({}), 'tok');
});

test('remoteRelayConfigure: untrusted refused; new relay asks with host line; decline leaves settings', async () => {
  const f = handlers.get('autobot:remoteRelayConfigure');
  reset();
  assert.equal((await f(BAD, { relayUrl: 'wss://relay.example.test/x', token: 't' })).ok, false);
  const d = await f({}, { relayUrl: 'wss://relay.example.test/x', token: 't' });
  assert.equal(d.declined, true);
  assert.equal(asked.length, 1);
  assert.ok(asked[0].lines.some((l) => l === 'Relay host: relay.example.test'));
  assert.equal(relaySettings.enabled, false);
  assert.equal(tokenStore, '');
});

test('saveCustomRule: loosening an existing rule asks; tightening does not', async () => {
  const perms = require('../electron/permissions');
  const orig = { load: perms.loadCustomRules, save: perms.saveCustomRule };
  const saved = [];
  perms.loadCustomRules = () => [{ id: 'r1', pattern: 'rm *', mode: 'ask' }];
  perms.saveCustomRule = (p) => { saved.push(p); return { ok: true }; };
  try {
    const f = handlers.get('autobot:saveCustomRule');
    reset();
    assert.equal((await f({}, { pattern: 'rm *', mode: 'explicit' })).declined, true);
    assert.equal(asked.length, 1); assert.equal(saved.length, 0);
    reset();
    assert.equal((await f({}, { id: 'r1', pattern: 'other', mode: 'handoff' })).ok, true);
    assert.equal(asked.length, 0);
    reset();
    assert.equal((await f({}, { pattern: 'new', mode: 'ask' })).ok, true);
    assert.equal(asked.length, 0);
    // A rule kept under the tool's name before 1.8.62 is the same rule: loosening it asks too.
    perms.loadCustomRules = () => [{ id: 'r2', pattern: 'mcp__computer__deepdive', mode: 'handoff' }];
    reset();
    assert.equal((await f({}, { pattern: 'mcp__computer__swoopdive', mode: 'explicit' })).declined, true);
    assert.equal(asked.length, 1);
  } finally { perms.loadCustomRules = orig.load; perms.saveCustomRule = orig.save; }
});

test('confirm text: bad %-escape user name, MCP env values, project env keys', () => {
  const l = ic.urlLines('', 'https://%zz@evil.example/').join('\n');
  assert.match(l, /Connects to host: evil\.example \(user name given: %zz\)/);
  const m = ic.mcpLines({ command: 'node', args: [], env: { TOKEN: 'abc', LONG: 'x'.repeat(900) } }).join('\n');
  assert.match(m, /TOKEN=abc/);
  assert.match(m, /LONG=.*more characters/);
  const env = {}; for (let i = 0; i < 25; i++) env['K' + i] = 'v' + i;
  const p = ic.projectSettingsLines({ settings: {} }, { env }, 'auto').join('\n');
  assert.match(p, /K0=v0/); assert.match(p, /\(and 5 more\)/);
  const inj = ic.projectSettingsLines({ settings: {} }, { env: { GOOD: 'x\ny', 'A\nFAKE line': 'z' } }, 'auto');
  assert.equal(inj.length, 1); assert.ok(!inj[0].includes('\n')); assert.match(inj[0], /GOOD=x y/);
});
