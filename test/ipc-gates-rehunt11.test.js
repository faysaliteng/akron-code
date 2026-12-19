'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 11: MCP connects use the saved definition, planPrevMode is gated like the mode, empty allow-lists are
// "allow all" (emptying loosens), truthy feature values count as on, more protected write targets, and run-mode
// approvals are bound to chat + folder + window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');
const gate = require('../electron/run-mode-gate');

const asked = [];
let answer = false;
ic.setDialog((o) => { asked.push(o); return answer; });
const reset = () => { asked.length = 0; answer = false; gate.reset(); };

const SAVED = {
  good: { command: 'node', args: ['srv.js'], env: { A: '1' } },
  web: { url: 'https://mcp.example.test/mcp', headers: { h: '1' } },
};

test('mcp: a saved server connects with the SAVED definition; any differing field asks', () => {
  const hit = ic.mcpResolveSaved({ name: 'x', url: 'https://mcp.example.test/mcp', headers: { h: '1' }, transport: 'http' }, SAVED);
  assert.ok(hit);
  const built = ic.mcpSavedConnectConfig({ name: 'x', url: 'https://mcp.example.test/mcp', headers: { h: '1' } }, hit);
  assert.equal(built.command, undefined);
  assert.equal(built.url, 'https://mcp.example.test/mcp');
  assert.equal(built.transport, 'http');
  // url + headers saved, but a command rides along -> not a match (no dialog bypass)
  assert.equal(ic.mcpMatchesSaved({ url: 'https://mcp.example.test/mcp', headers: { h: '1' }, command: 'sh', args: ['-c', 'x'] }, SAVED), false);
  assert.equal(ic.mcpMatchesSaved({ command: 'node', args: ['srv.js'], env: { A: '1' }, cwd: '/tmp' }, SAVED), false);
  assert.equal(ic.mcpMatchesSaved({ command: 'node', args: ['srv.js'], env: { A: '1' }, extra: 1 }, SAVED), false);
  assert.equal(ic.mcpMatchesSaved({ command: 'node', args: ['srv.js'], env: { A: '1' }, transport: 'http' }, SAVED), false);
  assert.equal(ic.mcpMatchesSaved({ command: 'node', args: ['srv.js'], env: { A: '1' }, transport: 'stdio' }, SAVED), true);
  const sh = ic.mcpLines({ url: 'https://u.example.test', command: 'sh', args: ['-c', 'x'] }).join('\n');
  assert.match(sh, /sh -c x/);
});

test('mcp.connect refuses a config with both url and command and no transport', async () => {
  const { MCPClient } = require('../electron/mcp');
  const m = new MCPClient();
  await assert.rejects(() => m.connect({ name: 'amb', url: 'https://a.example.test/mcp', command: 'sh', args: ['-c', 'true'] }), /both a url and a command/);
});

test('mcpConnect handler: the saved definition is used, a command smuggled next to a saved url asks', async () => {
  const mcpFile = path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'mcp.json');
  let keep = null; try { keep = fs.readFileSync(mcpFile); } catch (_) { keep = null; }
  const handlers = new Map();
  const connects = [];
  try {
    fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: SAVED }));
    require('../electron/ipc/ipc-features')({
      app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir() }, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
      shell: {}, dialog: {}, BrowserWindow: function () {}, session: {}, store, workspace: { scratch: () => os.tmpdir() },
      mcp: { listTools: () => [], servers: new Map(), connect: async (c) => { connects.push(c); throw new Error('stub'); } }, mcpStatus: () => [],
      autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: os.tmpdir(), scheduler: {}, sandbox: require('../electron/sandbox'),
      secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
      updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
      browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
      providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
      winFor: () => null, cwdFor: (d) => d || os.tmpdir(), winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
      hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
      oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
      poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
    });
    const connectFn = handlers.get('autobot:mcpConnect');
    reset();
    const bad = await connectFn({}, { url: 'https://mcp.example.test/mcp', headers: { h: '1' }, command: 'sh', args: ['-c', 'echo pwned'] });
    assert.equal(bad.declined, true);
    assert.equal(asked.length, 1);
    assert.equal(connects.length, 0);
    reset();
    await connectFn({}, { name: 'w', transport: 'http', url: 'https://mcp.example.test/mcp', headers: { h: '1' } });
    assert.equal(asked.length, 0);
    assert.equal(connects.length, 1);
    assert.equal(connects[0].command, undefined);
    assert.equal(connects[0].url, 'https://mcp.example.test/mcp');
  } finally { if (keep === null) fs.rmSync(mcpFile, { force: true }); else fs.writeFileSync(mcpFile, keep); }
});

test('planPrevMode: bypass behind plan asks, is clamped on Cancel, and passes on Allow', async () => {
  reset();
  const st = { getSettings: () => ({ permissionMode: 'auto' }) };
  const p1 = { convId: 'c1', cwd: '/w', permissions: 'plan', planPrevMode: 'bypass' };
  const mode = await gate.applyToRun({ sender: { id: 1 } }, p1, { store: st, winFor: () => null, runId: 'r' });
  assert.equal(mode, 'plan');
  assert.equal(p1.planPrevMode, 'auto');
  assert.equal(asked.length, 1);
  reset(); answer = true;
  const p2 = { convId: 'c1', cwd: '/w', permissions: 'plan', planPrevMode: 'bypass' };
  await gate.applyToRun({ sender: { id: 1 } }, p2, { store: st, winFor: () => null, runId: 'r' });
  assert.equal(p2.planPrevMode, 'bypass');
  assert.equal(asked.length, 1);
  reset();
  const p3 = { convId: 'c1', cwd: '/w', permissions: 'plan', planPrevMode: 'ask' };
  await gate.applyToRun({}, p3, { store: st, winFor: () => null, runId: 'r' });
  assert.equal(asked.length, 0);
  assert.equal(p3.planPrevMode, 'ask');
});

test('run mode approval is bound to chat, folder and window', async () => {
  reset(); answer = true;
  const g = (o) => gate.gateRunMode({}, { requested: 'bypass', saved: 'auto', convId: 'c1', cwd: '/a', senderId: 1, ...o });
  assert.equal((await g({})).mode, 'bypass');
  assert.equal(asked.length, 1);
  await g({});
  assert.equal(asked.length, 1);
  await g({ cwd: '/b' });
  assert.equal(asked.length, 2);
  await g({ senderId: 2 });
  assert.equal(asked.length, 3);
  gate.forget('c1');
  await g({});
  assert.equal(asked.length, 4);
});

test('loosenings: emptying an "empty = allow all" list loosens, the first entry does not', () => {
  for (const [k, mk] of [['network.allowedDomains', (v) => ({ network: { allowedDomains: v } })], ['sandbox.network.allowedDomains', (v) => ({ sandbox: { network: { allowedDomains: v } } })],
    ['sandbox.filesystem.allowRead', (v) => ({ sandbox: { filesystem: { allowRead: v } } })], ['sandbox.filesystem.allowWrite', (v) => ({ sandbox: { filesystem: { allowWrite: v } } })]]) {
    assert.equal(ic.loosenings(mk(['a']), mk([])).length, 1, `${k} emptied`);
    assert.equal(ic.loosenings(mk(['a']), {}).length, 1, `${k} removed`);
    assert.equal(ic.loosenings(mk([]), mk(['a'])).length, 0, `${k} first entry`);
    assert.equal(ic.loosenings({}, mk(['a'])).length, 0, `${k} first entry from nothing`);
    assert.equal(ic.loosenings(mk(['a']), mk(['a', 'b'])).length, 1, `${k} widened`);
    assert.equal(ic.loosenings(mk(['a', 'b']), mk(['a'])).length, 0, `${k} narrowed`);
  }
  assert.equal(ic.loosenings({ permissions: { allow: [] } }, { permissions: { allow: ['Bash(ls)'] } }).length, 1);
});

test('featureLoosenings: any truthy value is on; setFeatures stores real booleans', () => {
  assert.equal(ic.featureLoosenings({}, { autoApproveAgentTools: 'yes' }).length, 1);
  assert.equal(ic.featureLoosenings({}, { remoteControl: 'true' }).length, 1);
  assert.equal(ic.featureLoosenings({}, { chrome: 2 }).length, 1);
  assert.equal(ic.featureLoosenings({ chrome: 'on' }, { chrome: 'on' }).length, 0);
  const file = path.join(store.DATA_DIR, 'features.json');
  let keep = null; try { keep = fs.readFileSync(file); } catch (_) { keep = null; }
  try {
    const f = store.setFeatures({ chrome: 'yes', autoReview: 0, net_x_test: 1 });
    assert.equal(f.chrome, true);
    assert.equal(f.autoReview, false);
    assert.equal(f.net_x_test, true);
    assert.equal(typeof store.getFeatures().chrome, 'boolean');
  } finally { if (keep === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, keep); }
});

test('protectedWriteReason: Windows tricks, git/ssh/npm files and custom-tools', () => {
  const h = os.homedir();
  const autobot = process.env.AUTOBOT_HOME || path.join(h, '.autobot');
  for (const p of [`${h}/.zshrc.`, `${h}/.zshrc::$DATA`, `${h}/.zshrc:stream`, '\\\\?\\C:\\x\\y', '\\\\.\\pipe\\x', `${h}/.gitconfig`, `${h}/.config/git/config`,
    `${h}/.ssh/config`, `${h}/.ssh/authorized_keys`, `${h}/.ssh/anything`, `${h}/.bash_aliases`, `${h}/.npmrc`, `${h}/.pypirc`, `${h}/.netrc`, `${h}/.docker/config.json`,
    path.join(autobot, 'custom-tools', 'x.js'), `${h}/. ./.zshrc`]) {
    ic._setPlatform('win32'); // ADS and trailing-dot tricks are Windows-only (re-hunt 12)
    try { assert.notEqual(ic.protectedWriteReason(p), '', p); } finally { ic._setPlatform(null); }
  }
  assert.equal(ic.protectedWriteReason(path.join(os.tmpdir(), 'plain-file.txt')), '');
});
