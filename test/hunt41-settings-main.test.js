'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
require('./helpers/private-home'); // its own home: it writes settings.json and the secret store
// Hunt 41 (18 Dec 2026), main side of the settings fixes:
//   bug 2: two windows each saved their whole provider / providerKeys / uiSettings object, so the stale one
//          overwrote the other's newer theme or key, and its key map (without the other's new key) replaced
//          the whole map. Main now merges per field / per endpoint and tells the other windows what was saved.
//   bug 5: a key typed after its mask ("••••abcdX") was read as "unchanged" and the edit silently lost.
//          Main now refuses it and says so.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sf = require('../electron/secret-fields');
const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');
const sandbox = require('../electron/sandbox');
const pathsMod = require('../electron/paths');
const keyBoundary = require('../electron/key-boundary');
const registerFeaturesIpc = require('../electron/ipc/ipc-features');

const EP_A = 'https://api.alpha.example/v1';
const EP_B = 'https://api.beta.example/v1';
const KEY_A = 'sk-alpha-0000000000001111';
const KEY_B = 'sk-beta-00000000000002222';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt41-')));
ic.setDialog(() => true);

// Two windows; main sends broadcasts to every window but the sender.
const sent = { A: [], B: [] };
const wcA = { send: (ch, evt) => sent.A.push({ ch, evt }) };
const wcB = { send: (ch, evt) => sent.B.push({ ch, evt }) };
const fakeWindows = [{ isDestroyed: () => false, webContents: wcA }, { isDestroyed: () => false, webContents: wcB }];
const BrowserWindow = function () {};
BrowserWindow.getAllWindows = () => fakeWindows;

const handlers = new Map();
const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), on() {} };
keyBoundary.install(ipcMain); // as in main.js: masked keys in, masked keys out
registerFeaturesIpc({
  app: { getVersion: () => '1.0.0', getPath: () => tmp },
  ipcMain,
  shell: {}, dialog: {}, BrowserWindow, session: {},
  store, workspace: { scratch: () => tmp }, mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
  autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: tmp, scheduler: {}, sandbox,
  secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
  updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
  browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
  providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
  winFor: () => null, cwdFor: (d) => d || tmp, winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
  hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
  oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
  poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: pathsMod, describeConnectError: (e) => String(e),
});
const fromA = (patch) => handlers.get('autobot:setSettings')({ sender: wcA }, patch);
const fromB = (patch) => handlers.get('autobot:setSettings')({ sender: wcB }, patch);
const lastEvt = (w) => { const l = sent[w].filter((x) => x.evt && x.evt.type === 'settings-saved'); return l.length ? l[l.length - 1].evt : null; };

test('mask check: only a mask exactly as main makes it means "unchanged"', () => {
  assert.equal(sf.isMasked('••••'), true);
  assert.equal(sf.isMasked('••••1111'), true);
  assert.equal(sf.isMasked(sf.mask(KEY_A)), true);
  assert.equal(sf.isMasked('••••1111X'), false, 'typed after the mask: not a mask');
  assert.equal(sf.isForgedMask('••••1111X'), true);
  assert.equal(sf.isForgedMask('••••X'), true);
  assert.equal(sf.isForgedMask('sk-real'), false);
  assert.equal(sf.isForgedMask('••••1111'), false);
  // Never stored as a secret, whatever its shape.
  assert.deepEqual(sf.collect({ providerKeys: { [EP_A]: '••••1111X' } }, sf.SPECS.settings), []);
});

test('mergeSettingsPatch: key map per endpoint, uiSettings / uiState / provider per field', () => {
  const cur = {
    providerKeys: { [EP_A]: KEY_A, 'HTTPS://API.BETA.EXAMPLE/v1/': 'old' },
    uiSettings: { theme: 'dark', fontSize: 13 },
    uiState: { webSearch: true, styleId: 'x' },
    provider: { baseURL: EP_A, apiKey: KEY_A, model: 'm1', temperature: 0.7 },
  };
  const out = store.mergeSettingsPatch(cur, {
    providerKeys: { [EP_B]: KEY_B },
    uiSettings: { theme: 'light', fontSize: undefined },
    uiState: { styleId: 'y' },
    provider: { temperature: 0.2 },
  });
  assert.deepEqual(out.providerKeys, { [EP_A]: KEY_A, [EP_B]: KEY_B }, 'the other endpoint kept; the same endpoint (other spelling) replaced');
  assert.deepEqual(out.uiSettings, { theme: 'light' }, 'undefined removes a field');
  assert.deepEqual(out.uiState, { webSearch: true, styleId: 'y' });
  assert.deepEqual(out.provider, { baseURL: EP_A, apiKey: KEY_A, model: 'm1', temperature: 0.2 });
  assert.deepEqual(store.mergeSettingsPatch(cur, { providerKeys: { [EP_A]: null } }).providerKeys, { 'HTTPS://API.BETA.EXAMPLE/v1/': 'old' }, 'null deletes one endpoint only');
  assert.equal(store.mergeSettingsPatch(cur, { theme: 'x' }).providerKeys, undefined, 'keys not in the patch are not touched');
});

test('two windows: B\'s new key and A\'s theme both survive; neither drops the other\'s', async () => {
  await fromA({ provider: { baseURL: EP_A, apiKey: KEY_A, model: 'm1' }, providerKeys: { [EP_A]: KEY_A }, uiSettings: { theme: 'dark', fontSize: 13 } });
  // B adds a key for another endpoint and changes the font; A (stale) then changes only the theme.
  await fromB({ providerKeys: { [EP_B]: KEY_B }, uiSettings: { fontSize: 15 } });
  await fromA({ uiSettings: { theme: 'light' } });
  // A, whose map still lacks B's key, re-sends its own (now masked) entry.
  await fromA({ providerKeys: { [EP_A]: sf.mask(KEY_A) } });
  const s = store.getSettings();
  assert.equal(s.providerKeys[EP_A], KEY_A);
  assert.equal(s.providerKeys[EP_B], KEY_B, 'window A never drops window B\'s key');
  assert.equal(s.uiSettings.theme, 'light');
  assert.equal(s.uiSettings.fontSize, 15, 'window A never puts back its old font size');
  // A provider field from one window keeps the other fields.
  await fromB({ provider: { temperature: 0.3 } });
  const p = store.getSettings().provider;
  assert.equal(p.baseURL, EP_A);
  assert.equal(p.apiKey, KEY_A);
  assert.equal(p.temperature, 0.3);
});

test('main tells the other windows what was saved, with keys masked, never the sender', async () => {
  sent.A.length = 0; sent.B.length = 0;
  await fromB({ providerKeys: { [EP_B]: KEY_B }, uiSettings: { theme: 'solarized' }, provider: { model: 'm2' } });
  assert.equal(lastEvt('B'), null, 'the sender is not told');
  const evt = lastEvt('A');
  assert.ok(evt, 'window A is told');
  assert.equal(evt.settings.uiSettings.theme, 'solarized');
  assert.equal(evt.settings.provider.model, 'm2');
  assert.equal(evt.settings.providerKeys[EP_B], sf.mask(KEY_B));
  assert.ok(!JSON.stringify(evt).includes(KEY_B) && !JSON.stringify(evt).includes(KEY_A), 'no full key in the broadcast');
  // A deleted endpoint is told as null.
  await fromB({ providerKeys: { [EP_B]: null } });
  assert.deepEqual(lastEvt('A').settings.providerKeys, { [EP_B]: null });
  assert.equal(store.getSettings().providerKeys[EP_A], KEY_A);
  assert.equal(EP_B in store.getSettings().providerKeys, false);
});

test('a key typed after its mask is refused and reported; the stored key stays; a real mask is "unchanged"', async () => {
  const forged = sf.mask(KEY_A) + 'X';
  const r1 = await fromA({ provider: { baseURL: EP_A, apiKey: forged } });
  assert.deepEqual(r1.keyRejected, ['provider.apiKey']);
  assert.match(r1.error, /not saved/);
  assert.equal(store.getSettings().provider.apiKey, KEY_A);
  const r2 = await fromA({ providerKeys: { [EP_A]: forged } });
  assert.deepEqual(r2.keyRejected, ['providerKeys.' + EP_A]);
  assert.equal(store.getSettings().providerKeys[EP_A], KEY_A);
  assert.ok(!JSON.stringify(r2).includes(KEY_A), 'the reply stays masked');
  const r3 = await fromA({ provider: { baseURL: EP_A, apiKey: sf.mask(KEY_A) }, providerKeys: { [EP_A]: sf.mask(KEY_A) } });
  assert.equal(r3.keyRejected, undefined);
  assert.equal(store.getSettings().provider.apiKey, KEY_A);
  // A whole new key replaces it.
  await fromA({ provider: { baseURL: EP_A, apiKey: 'sk-alpha-new-0000009999' } });
  assert.equal(store.getSettings().provider.apiKey, 'sk-alpha-new-0000009999');
});
