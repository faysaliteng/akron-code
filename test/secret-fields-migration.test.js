require('./helpers/seal-home');
// Roadmap Phase 9: provider API keys (settings.json, orchestrator.json), push-channel tokens
// (push-channels.json) and the phone pairing secret (phone-link.json) move into the secret store, once,
// checked by reading back before the plain copy goes; every reader still sees the same values.
// Own temp data folder (never the real ~/.autobot, never the real keychain: plain node has no safeStorage).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-secret-fields-'));
process.env.AUTOBOT_HOME = HOME;
delete process.env.AKRON_USE_SAFE_STORAGE;

const store = require('../electron/store');
const secretstore = require('../electron/secretstore');
const sf = require('../electron/secret-fields');
const push = require('../electron/push-channels');
const phone = require('../electron/phone-link');
const migration = require('../electron/secret-migration');

// Key shapes built from pieces (no real key; nothing for a secret scanner to flag).
const K = {
  anthropic: 'sk-' + 'ant-api03-' + 'A1'.repeat(24),
  openai: 'sk-' + 'proj-' + 'B2'.repeat(24),
  xai: 'xa' + 'i-' + 'C3'.repeat(24),
  pool: 'gs' + 'k_' + 'D4'.repeat(20),
  gateway: 'nva' + 'pi-' + 'E5'.repeat(20),
  ntfy: 'tk_' + 'F6'.repeat(16),
  telegram: '123456789:' + 'G7'.repeat(18),
  webhook: 'whsec-' + 'H8'.repeat(16),
  pairing: 'I9'.repeat(21) + 'x',
};
const file = (n) => path.join(HOME, n);
const write = (n, obj) => fs.writeFileSync(file(n), JSON.stringify(obj, null, 2), { mode: 0o600 });
const read = (n) => fs.readFileSync(file(n), 'utf8');

function seedLegacy() {
  write('settings.json', {
    theme: 'dark',
    provider: { baseURL: 'https://api.anthropic.com', apiKey: K.anthropic, model: 'claude-sonnet-5-5' },
    providerKeys: { 'https://api.openai.com/v1': K.openai, 'https://api.x.ai/v1': K.xai, 'http://127.0.0.1:11434': '' },
    permissions: { allow: ['Read'] },
  });
  write('orchestrator.json', {
    enabled: true,
    activeIndex: 0,
    providers: [
      { id: 'gw|groq|a', name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', apiKey: K.pool, model: 'a' },
      { id: 'gw|ollama|b', name: 'Local', baseURL: 'http://127.0.0.1:11434', apiKey: '', model: 'b' },
    ],
    gateway: { baseURL: 'https://integrate.api.nvidia.com/v1', apiKey: K.gateway },
  });
  write('push-channels.json', {
    enabled: true,
    ntfy: { enabled: true, topicUrl: 'https://ntfy.sh/akron-test', token: K.ntfy },
    telegram: { enabled: true, botToken: K.telegram, chatId: '42' },
    webhook: { enabled: true, url: 'https://hooks.example/akron', secret: K.webhook },
  });
  write('phone-link.json', { roomId: 'a'.repeat(32), secret: K.pairing, enabled: true, createdAt: 1 });
}

const ALL = Object.values(K);
const plainFiles = () => ['settings.json', 'orchestrator.json', 'push-channels.json', 'phone-link.json'].map(read).join('\n');

test('the one-time move takes every key out of the plain files and readers see the same values', () => {
  seedLegacy();
  const beforeSettings = store.getSettings();
  const beforeOrch = store.getOrchestrator();
  const r = migration.runAll();
  assert.strictEqual(r.moved, 9, JSON.stringify(r.results));
  assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results));

  const disk = plainFiles();
  for (const k of ALL) assert.ok(!disk.includes(k), 'a key is still in a plain file');
  const secretsFile = fs.readFileSync(path.join(HOME, 'secrets.json'), 'utf8');
  for (const k of ALL) assert.ok(!secretsFile.includes(k), 'the store file holds no plain text');
  assert.match(secretsFile, /aes-256-gcm/);

  // The files keep their shape: other settings untouched, the key fields blank.
  const s = JSON.parse(read('settings.json'));
  assert.deepStrictEqual(s.permissions, { allow: ['Read'] });
  assert.strictEqual(s.provider.apiKey, '');
  assert.deepStrictEqual(Object.keys(s.providerKeys), Object.keys(beforeSettings.providerKeys));

  // One accessor: same values as before the move.
  assert.deepStrictEqual(store.getSettings(), beforeSettings);
  assert.deepStrictEqual(store.getOrchestrator(), beforeOrch);
  const cfg = push.loadConfig();
  assert.deepStrictEqual([cfg.ntfy.token, cfg.telegram.botToken, cfg.webhook.secret], [K.ntfy, K.telegram, K.webhook]);
  assert.strictEqual(phone.readState().secret, K.pairing);
  assert.strictEqual(phone.pairingUrl('https://akroncode.dev').endsWith('&k=' + K.pairing), true);

  // Nothing left to move the second time.
  assert.strictEqual(migration.runAll().moved, 0);
});

test('writes keep keys out of the files; a cleared key is gone from the store too', () => {
  store.setSettings({ provider: { baseURL: 'https://api.x.ai/v1', apiKey: K.xai, model: 'grok-5' } });
  assert.ok(!read('settings.json').includes(K.xai));
  assert.strictEqual(store.getSettings().provider.apiKey, K.xai);
  assert.strictEqual(store.getSettings().providerKeys['https://api.openai.com/v1'], K.openai, 'other keys kept');

  const keys = { ...store.getSettings().providerKeys };
  delete keys['https://api.openai.com/v1'];
  store.setSettings({ providerKeys: keys, provider: { baseURL: 'https://api.x.ai/v1', apiKey: '', model: 'grok-5' } });
  const after = store.getSettings();
  assert.strictEqual(after.provider.apiKey, '');
  assert.strictEqual(after.providerKeys['https://api.openai.com/v1'], undefined);
  const blob = JSON.parse(secretstore.get('file-secrets:settings.json') || '{}');
  assert.ok(!Object.values(blob).includes(K.openai), 'a removed key leaves the store');

  // Pool rows keep their key by row id, whatever their order.
  const o = store.getOrchestrator();
  store.setOrchestrator({ providers: [...o.providers].reverse() });
  const row = store.getOrchestrator().providers.find((p) => p.id === 'gw|groq|a');
  assert.strictEqual(row.apiKey, K.pool);
  assert.ok(!read('orchestrator.json').includes(K.pool));
});

test('a masked key sent back from the window keeps the stored key (it is not dropped from the store)', () => {
  store.setSettings({ provider: { baseURL: 'https://api.anthropic.com', apiKey: K.anthropic, model: 'claude-sonnet-5-5' }, providerKeys: { 'https://api.openai.com/v1': K.openai } });
  const masked = (v) => sf.mask(v);
  // What a window that only ever sees masked keys sends back on an unrelated save.
  store.setSettings({ theme: 'light', provider: { baseURL: 'https://api.anthropic.com', apiKey: masked(K.anthropic), model: 'claude-sonnet-5-5' }, providerKeys: { 'https://api.openai.com/v1': masked(K.openai) } });
  const after = store.getSettings();
  assert.strictEqual(after.provider.apiKey, K.anthropic, 'masked active key kept');
  assert.strictEqual(after.providerKeys['https://api.openai.com/v1'], K.openai, 'masked map key kept');
  assert.ok(!read('settings.json').includes(K.anthropic) && !read('settings.json').includes(K.openai), 'still out of the file');
  // An empty string still clears.
  store.setSettings({ provider: { baseURL: 'https://api.anthropic.com', apiKey: '', model: 'claude-sonnet-5-5' } });
  assert.strictEqual(store.getSettings().provider.apiKey, '');
  assert.strictEqual(store.getSettings().providerKeys['https://api.openai.com/v1'], K.openai);
});

test('the Settings page gets push tokens masked; a masked value sent back changes nothing', () => {
  const pub = push.publicConfig(push.loadConfig());
  const shown = JSON.stringify(pub);
  for (const k of [K.ntfy, K.telegram, K.webhook]) assert.ok(!shown.includes(k), 'a push token reached the page');
  assert.ok(sf.isMasked(pub.telegram.botToken));
  push.saveConfig({ telegram: { ...pub.telegram, chatId: '43' } });
  const cfg = push.loadConfig();
  assert.strictEqual(cfg.telegram.botToken, K.telegram, 'masked value did not overwrite the token');
  assert.strictEqual(cfg.telegram.chatId, '43');
  assert.ok(!read('push-channels.json').includes(K.telegram));
});

test('a new phone pairing keeps its secret in the store, not in phone-link.json', () => {
  const s = phone.newPairing(false);
  assert.ok(!read('phone-link.json').includes(s.secret));
  assert.strictEqual(phone.readState().secret, s.secret);
});

test('if the secret store cannot take a value, the plain file is left as it was (nothing is lost)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sf-fail-'));
  const f = path.join(tmp, 'push.json');
  fs.writeFileSync(f, JSON.stringify({ webhook: { url: 'u', secret: K.webhook } }));
  const before = fs.readFileSync(f, 'utf8');
  const broken = { get: () => null, set: () => true, del: () => true, setVerified: () => ({ ok: false }), fileStamp: () => 'x' };
  sf._setStoreForTest(broken);
  try {
    const r = sf.migrateJsonFile(f, sf.SPECS.push, { name: 'file-secrets:test-broken' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(fs.readFileSync(f, 'utf8'), before, 'file untouched');
    // A write with a failing store keeps the value in the file rather than dropping it.
    sf.persist(f, { webhook: { url: 'u', secret: K.webhook } }, sf.SPECS.push, { name: 'file-secrets:test-broken' });
    assert.ok(fs.readFileSync(f, 'utf8').includes(K.webhook));
  } finally {
    sf._setStoreForTest(null);
  }
});

test('a stored record that cannot be read yet (Windows key not unwrapped) is never cached empty or overwritten', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sf-locked-'));
  const f = path.join(tmp, 'settings.json');
  fs.writeFileSync(f, JSON.stringify({ theme: 'dark', provider: { baseURL: 'u', apiKey: '' } }));
  let readable = false;
  let writes = 0;
  const blob = JSON.stringify({ '["provider","apiKey"]': K.anthropic });
  const locked = {
    get: () => (readable ? blob : null), has: () => true, fileStamp: () => 'same-stamp',
    set: () => { writes++; return true; }, del: () => { writes++; return true; }, setVerified: () => { writes++; return { ok: true }; },
  };
  sf._setStoreForTest(locked);
  try {
    const name = 'file-secrets:test-locked';
    assert.strictEqual(sf.hydrate(JSON.parse(fs.readFileSync(f, 'utf8')), name).provider.apiKey, '');
    // An early write (e.g. a window-state save) must not wipe the key it could not read.
    const r = sf.persist(f, { theme: 'light', provider: { baseURL: 'u', apiKey: '' } }, sf.SPECS.settings, { name });
    assert.strictEqual(r.inStore, false);
    assert.strictEqual(writes, 0, 'the unreadable record was left alone');
    readable = true; // same file stamp: the empty result must not have been cached
    assert.strictEqual(sf.hydrate(JSON.parse(fs.readFileSync(f, 'utf8')), name).provider.apiKey, K.anthropic);
  } finally {
    sf._setStoreForTest(null);
  }
});

test('moved secrets use a backend that never prompts, and the move runs off the start-up path', () => {
  const r = secretstore.setVerified('file-secrets:probe', 'v-' + 'Z'.repeat(20));
  assert.strictEqual(r.ok, true);
  if (process.platform !== 'win32') assert.strictEqual(r.enc, 'aes-256-gcm', 'no keychain record on macOS/Linux');
  secretstore.del('file-secrets:probe');
  const root = path.join(__dirname, '..');
  const ipc = fs.readFileSync(path.join(root, 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(ipc, /setTimeout\(\(\) => \{ try \{ require\('\.\.\/secret-migration'\)\.runOnce\(\); \} catch/, 'migration runs from a background timer');
  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  assert.doesNotMatch(main, /secret-migration/, 'main.js start-up never runs the move itself');
  assert.ok((main.match(/\n/g) || []).length <= 1598, 'main.js stays within its line budget');
});
