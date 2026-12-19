'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files or keychain)
// The window never holds a full provider key (electron/key-boundary.js, src/utils/providerKeyMask.js):
// main masks keys on the way out, resolves a masked key coming back by its endpoint, and the window
// moves an old localStorage copy to main once and deletes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');

const kb = require('../electron/key-boundary');

const KEY_A = 'sk-aaaaaaaaaaaaaaaaaaaa1111';
const KEY_B = 'sk-bbbbbbbbbbbbbbbbbbbb2222';
const KEY_C = 'gsk-cccccccccccccccccc3333';
const BASE_A = 'https://api.a.example/v1';
const BASE_B = 'https://api.b.example/v1';
const BASE_C = 'https://api.c.example/v1';

function sources() {
  return {
    settings: {
      provider: { baseURL: BASE_A, apiKey: KEY_A, model: 'a-1' },
      providerKeys: { [BASE_A]: KEY_A, [BASE_B + '/']: KEY_B },
    },
    orchestrator: { enabled: true, providers: [{ id: 'row-c', baseURL: BASE_C, apiKey: KEY_C, model: 'c-1' }] },
    extra: () => [],
  };
}

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle(ch, fn) { handlers.set(ch, fn); }, on() {}, invoke(ch, ...args) { return handlers.get(ch)({ sender: {} }, ...args); } };
}

test('maskDeep masks every key field and every providerKeys value, deep, without touching the rest', () => {
  const s = sources().settings;
  const m = kb.maskDeep({ ...s, theme: 'dark', accounts: [{ accessToken: 'tok-1234567890abcd', refreshToken: 'r' }] });
  assert.equal(m.provider.apiKey, '••••1111');
  assert.equal(m.providerKeys[BASE_A], '••••1111');
  assert.equal(m.providerKeys[BASE_B + '/'], '••••2222');
  assert.equal(m.accounts[0].accessToken, '••••abcd');
  assert.equal(m.accounts[0].refreshToken, '••••', 'a short value shows no characters');
  assert.equal(m.theme, 'dark');
  assert.equal(m.provider.model, 'a-1');
  assert.equal(s.provider.apiKey, KEY_A, 'the source object is not changed');
  assert.equal(kb.hasFullKey(m), false);
  assert.equal(kb.hasFullKey(s), true);
});

test('a masked key is resolved by its endpoint, never by position', () => {
  const src = sources();
  // The window switched to endpoint B: its provider carries B's masked key. The stored provider (same
  // path) is endpoint A, so a path-only restore would have sent A's key to B.
  const out = kb.unmaskDeep({ provider: { baseURL: BASE_B, apiKey: '••••2222', model: 'b-1' } }, src, src.settings);
  assert.equal(out.provider.apiKey, KEY_B);
  const same = kb.unmaskDeep({ provider: { baseURL: BASE_A, apiKey: '••••1111' } }, src, src.settings);
  assert.equal(same.provider.apiKey, KEY_A);
  // Orchestrator rows count too; a trailing slash or localhost spelling does not matter.
  assert.equal(kb.realKeyFor(BASE_C + '/', '••••3333', src), KEY_C);
  assert.equal(kb.realKeyFor('http://localhost:9/v1', '••••', { settings: { providerKeys: { 'http://127.0.0.1:9/v1': 'local-key' } } }), 'local-key');
  // No stored key for the endpoint: empty, never the mask itself.
  const none = kb.unmaskDeep({ provider: { baseURL: 'https://unknown.example/v1', apiKey: '••••9999' } }, src);
  assert.equal(none.provider.apiKey, '');
  // OAuth tokens are fetched fresh by hydration: a masked one becomes ''.
  assert.equal(kb.unmaskDeep({ p: { baseURL: BASE_A, accessToken: '••••abcd' } }, src).p.accessToken, '');
  // Not a provider row (Slack / Linear settings): the mask stays, their handlers read it as "unchanged".
  const lin = { apiKey: '••••abcd', webhookSecret: '••••', akronUserId: 'u1' };
  assert.equal(kb.unmaskDeep(lin, src), lin);
  assert.deepEqual(kb.unmaskArgs(['••••abcd']), ['••••abcd'], 'a bare mask with no endpoint is left alone');
  // A typed (full) key passes through unchanged.
  const typed = { provider: { baseURL: BASE_A, apiKey: 'sk-new-typed-key-0000' } };
  assert.equal(kb.unmaskDeep(typed, src), typed);
});

test('the tail a mask shows picks the matching key when an endpoint has several', () => {
  const src = { settings: { providerKeys: { [BASE_A]: KEY_A }, provider: { baseURL: BASE_A, apiKey: 'sk-other-key-for-a-7777' } }, orchestrator: {} };
  assert.equal(kb.realKeyFor(BASE_A, '••••7777', src), 'sk-other-key-for-a-7777');
  assert.equal(kb.realKeyFor(BASE_A, '••••1111', src), KEY_A);
});

test('masked providerKeys entries mean unchanged; one with no key behind it is dropped', () => {
  const src = sources();
  const patch = { providerKeys: { [BASE_A]: '••••1111', [BASE_B + '/']: '••••2222', 'https://gone.example/v1': '••••0000', [BASE_C]: 'sk-typed-new-c-key-5555' } };
  const out = kb.unmaskDeep(patch, src, src.settings);
  assert.deepEqual(out.providerKeys, { [BASE_A]: KEY_A, [BASE_B + '/']: KEY_B, [BASE_C]: 'sk-typed-new-c-key-5555' });
});

test('install(): keys go out masked, come back resolved, and the secret blobs stay in main', async () => {
  const ipc = fakeIpc();
  const src = sources();
  kb.install(ipc, { sources: () => src });
  kb.install(ipc, { sources: () => src }); // twice is harmless
  let seen = null;
  ipc.handle('autobot:getSettings', () => src.settings);
  ipc.handle('autobot:setSettings', (_e, patch) => { seen = patch; return { ...src.settings, ...patch }; });
  ipc.handle('autobot:getOrchestrator', async () => src.orchestrator);
  ipc.handle('autobot:run', (_e, payload) => { seen = payload; return { ok: true }; });
  ipc.handle('autobot:ollamaModels', (_e, base, key) => ({ base, key }));
  ipc.handle('autobot:freellmDetect', () => ({ ok: true, unifiedKey: 'freellm-token-abcdef123456' }));
  ipc.handle('autobot:freellmExportKeys', () => ({ ok: true, savedPath: '/x.json', payload: { keys: [KEY_A] } }));
  ipc.handle('autobot:secretGet', (_e, name) => 'value-of-' + name);
  ipc.handle('autobot:secretList', () => [{ name: 'file-secrets:settings.json' }, { name: 'GITHUB_TOKEN' }]);
  ipc.handle('linear:saveConfig', (_e, patch) => { seen = patch; return { ok: true }; });

  const s = await ipc.invoke('autobot:getSettings');
  assert.equal(JSON.stringify(s).includes(KEY_A), false);
  assert.equal(s.provider.apiKey, '••••1111');
  const o = await ipc.invoke('autobot:getOrchestrator');
  assert.equal(o.providers[0].apiKey, '••••3333');

  // A chat turn with the masked provider and orchestrator: the handler gets the real keys.
  const messages = [{ role: 'user', content: 'hi ••••1111' }];
  await ipc.invoke('autobot:run', { runId: 'r1', provider: s.provider, orchestrator: o, messages });
  assert.equal(seen.provider.apiKey, KEY_A);
  assert.equal(seen.orchestrator.providers[0].apiKey, KEY_C);
  assert.equal(seen.messages, messages, 'message history is not walked or copied');

  // A save carrying masked values returns masked values; the handler saw real ones.
  const saved = await ipc.invoke('autobot:setSettings', { provider: { baseURL: BASE_B, apiKey: '••••2222' }, providerKeys: s.providerKeys });
  assert.equal(seen.provider.apiKey, KEY_B);
  assert.equal(seen.providerKeys[BASE_A], KEY_A);
  assert.equal(saved.provider.apiKey, '••••2222');
  assert.equal(JSON.stringify(saved).includes('sk-'), false);

  assert.deepEqual(await ipc.invoke('autobot:ollamaModels', BASE_B, '••••2222'), { base: BASE_B, key: KEY_B });
  assert.equal((await ipc.invoke('autobot:freellmDetect')).unifiedKey, '••••3456');
  assert.deepEqual(await ipc.invoke('autobot:freellmExportKeys'), { ok: true, savedPath: '/x.json' });
  assert.equal(await ipc.invoke('autobot:secretGet', 'file-secrets:settings.json'), null);
  // 1.8.1 round: any other secret (media keys by provider id, the Auto router's OpenRouter key) came out whole.
  assert.equal(await ipc.invoke('autobot:secretGet', 'GITHUB_TOKEN'), '••••OKEN', 'only a mask reaches the window');
  assert.deepEqual(await ipc.invoke('autobot:secretList'), [{ name: 'GITHUB_TOKEN' }]);
  // A Linear save with its masked key: untouched, so linear-agent keeps the stored key.
  await ipc.invoke('linear:saveConfig', { apiKey: '••••wxyz', enabled: true });
  assert.equal(seen.apiKey, '••••wxyz');
});

test('end to end with the real store: a masked save keeps every stored key', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-kb-'));
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  for (const m of ['store', 'secret-fields', 'secretstore', 'key-boundary']) delete require.cache[require.resolve('../electron/' + m)];
  try {
    const store = require('../electron/store');
    const kb2 = require('../electron/key-boundary');
    store.setSettings({ provider: { baseURL: BASE_A, apiKey: KEY_A, model: 'a-1' }, providerKeys: { [BASE_A]: KEY_A, [BASE_B]: KEY_B } });
    const ipc = fakeIpc();
    kb2.install(ipc);
    ipc.handle('autobot:getSettings', () => store.getSettings());
    ipc.handle('autobot:setSettings', (_e, patch) => store.setSettings(patch));
    const masked = await ipc.invoke('autobot:getSettings');
    assert.equal(masked.providerKeys[BASE_B], '••••2222');
    // The window switches to B and saves what it holds (all masked).
    const back = await ipc.invoke('autobot:setSettings', { provider: { ...masked.provider, baseURL: BASE_B, apiKey: masked.providerKeys[BASE_B] }, providerKeys: masked.providerKeys });
    assert.equal(back.provider.apiKey, '••••2222');
    const real = store.getSettings();
    assert.equal(real.provider.apiKey, KEY_B, 'B got its own key, not A\'s');
    assert.equal(real.providerKeys[BASE_A], KEY_A);
    assert.equal(real.providerKeys[BASE_B], KEY_B);
    const file = fs.readFileSync(path.join(home, 'settings.json'), 'utf8');
    assert.equal(file.includes(KEY_A) || file.includes('••••'), false, 'settings.json holds neither the key nor a mask');
  } finally {
    if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev;
    for (const m of ['store', 'secret-fields', 'secretstore', 'key-boundary']) delete require.cache[require.resolve('../electron/' + m)];
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the wire never carries a mask: normalizeProvider resolves it by endpoint', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(src, /startsWith\('••••'\)\) \? require\('\.\/key-boundary'\)\.realKeyFor\(p\.baseURL, p\.apiKey\)/);
});

test('main installs the boundary before any handler and masks the orchestrator broadcast', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const at = main.indexOf("require('./key-boundary').install(ipcMain)");
  assert.ok(at > 0 && at < main.indexOf('ipcMain.handle('), 'installed before the first handler');
  const feat = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(feat, /type: 'orchestrator', orchestrator: require\('\.\.\/key-boundary'\)\.maskDeep\(next\)/);
});

// ---- the window side ----

function memStorage(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}

test('window: masking helpers match main', async () => {
  const w = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'providerKeyMask.js')).href);
  assert.equal(w.maskKey(KEY_A), kb.mask(KEY_A));
  assert.equal(w.maskKey('short'), '••••');
  assert.equal(w.maskKey('••••1111'), '••••1111');
  const v = { provider: { apiKey: KEY_A }, providerKeys: { a: KEY_B, b: '' } };
  assert.deepEqual(w.maskSecrets(v), kb.maskDeep(v));
  const masked = w.maskSecrets(v);
  assert.equal(w.maskSecrets(masked), masked, 'already masked: same object (no React re-render loop)');
  assert.equal(w.hasFullKey(v), true);
  assert.equal(w.hasFullKey(masked), false);
  assert.deepEqual(w.maskKeyMap({ x: KEY_C }), { x: '••••3333' });
});

test('window: an old localStorage copy goes to main once (only missing endpoints), then is deleted', async () => {
  const w = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'providerKeyMask.js')).href);
  const storage = memStorage({
    'autobot:providerKeys': { [BASE_A]: 'sk-stale-local-a-key-9999', [BASE_B]: KEY_B },
    'autobot:provider': { baseURL: BASE_C, apiKey: KEY_C, model: 'c' },
    'autobot:sessionConfigs': { conv1: { provider: { baseURL: BASE_B, apiKey: KEY_B } } },
    'autobot:theme': 'dark',
  });
  const calls = [];
  const setSettings = async (patch) => { calls.push(patch); return kb.maskDeep({ providerKeys: { [BASE_A]: KEY_A, [BASE_B]: KEY_B, [BASE_C]: KEY_C } }); };
  const res = await w.migrateLegacyKeys({ storage, diskKeys: { [BASE_A]: '••••1111' }, setSettings });
  assert.equal(res.moved, 2);
  assert.equal(calls.length, 1);
  // Main's key for A wins over the stale local one; B and C were missing in main.
  assert.deepEqual(calls[0].providerKeys, { [BASE_A]: '••••1111', [BASE_B]: KEY_B, [BASE_C]: KEY_C });
  assert.equal(storage.getItem('autobot:providerKeys'), null);
  assert.equal(JSON.parse(storage.getItem('autobot:provider')).apiKey, '••••3333');
  assert.equal(JSON.parse(storage.getItem('autobot:sessionConfigs')).conv1.provider.apiKey, '••••2222');
  assert.equal(storage.getItem('autobot:theme'), '"dark"');
  assert.equal([...storage._m.values()].some((v) => v.includes('sk-')), false, 'no full key left in localStorage');
  assert.equal(JSON.stringify(res.providerKeys).includes('sk-'), false);
  // Second start: nothing to move, no save.
  const again = await w.migrateLegacyKeys({ storage, diskKeys: res.providerKeys, setSettings });
  assert.equal(again.moved, 0);
  assert.equal(calls.length, 1);
});

test('window: a failed save keeps the local copy (nothing is lost)', async () => {
  const w = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'providerKeyMask.js')).href);
  const storage = memStorage({ 'autobot:providerKeys': { [BASE_B]: KEY_B } });
  const res = await w.migrateLegacyKeys({ storage, diskKeys: {}, setSettings: async () => null });
  assert.equal(res.moved, 0);
  assert.ok(storage.getItem('autobot:providerKeys'), 'kept for the next start');
  await assert.rejects(w.migrateLegacyKeys({ storage, diskKeys: {}, setSettings: async () => { throw new Error('ipc down'); } }));
  assert.ok(storage.getItem('autobot:providerKeys'));
});

test('window: no source file writes the old key cache or reads it unmasked', () => {
  const root = path.join(__dirname, '..', 'src');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'locales' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  const bad = [];
  for (const f of walk(root).filter((x) => /\.(jsx?|mjs)$/.test(x))) {
    const t = fs.readFileSync(f, 'utf8');
    if (/saveJSON\(\s*'autobot:providerKeys'/.test(t) || /localStorage\.setItem\(\s*'autobot:providerKeys'/.test(t)) bad.push(f);
  }
  assert.deepEqual(bad, []);
  const helpers = fs.readFileSync(path.join(root, 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(helpers, /SECRET_STORAGE_KEYS\.has\(key\) \? maskSecrets\(parsed\) : parsed/);
  assert.match(helpers, /if \(key === LEGACY_KEYS_STORAGE\) return;/);
});

test('the real secretGet handler gives the window a mask for a provider key kept under a plain name', async () => {
  // 1.8.1 round (leak scan over 172 read-like channels): media keys (secret name = provider id) and the
  // Auto router keys live in the secret store under plain names, and autobot:secretGet returned them whole.
  const secretstore = require('../electron/secretstore');
  const FULL = 'sk-or-v1-eeeeeeeeeeeeeeeeeeee5555';
  secretstore.set('autobot.autoswitch.openrouter_key', FULL);
  const ipc = fakeIpc();
  kb.install(ipc, { sources: () => sources() });
  // The handler ipc-features.js registers (round 16: internal names are refused outright, user names masked).
  ipc.handle('autobot:secretGet', (e, name) => {
    const c = secretstore.checkUserSecretName(name);
    if (!c.ok) throw new Error(c.error);
    return secretstore.get(String(name));
  });
  await assert.rejects(async () => ipc.invoke('autobot:secretGet', 'autobot.autoswitch.openrouter_key'));
  secretstore.set('my-plain-key', FULL);
  assert.equal(await ipc.invoke('autobot:secretGet', 'my-plain-key'), '••••5555');
  assert.equal(await ipc.invoke('autobot:secretGet', 'no-such-secret'), null);
  assert.equal(secretstore.get('autobot.autoswitch.openrouter_key'), FULL, 'main still reads the real key');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  const h = src.slice(src.indexOf("ipcMain.handle('autobot:secretGet'"), src.indexOf("ipcMain.handle('autobot:secretDelete'"));
  assert.match(h, /checkUserSecretName\(name\)[\s\S]*secretstore\.get\(String\(name\)\)/, 'the handler this test mirrors');
});
