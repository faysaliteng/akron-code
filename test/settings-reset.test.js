'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Reset settings: per-section and full reset produce exactly the defaults (from
// the app's own source of truth), a backup is kept (last five) and can be
// restored, and secrets / sign-ins / chats are never read into a backup or
// changed on disk.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-reset-'));
process.env.AUTOBOT_HOME = HOME;

const store = require('../electron/store');
const reset = require('../electron/settings-reset');

const esm = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

// The Appearance defaults live in a .jsx module: compile it the way
// test/appearance-timestamps.test.js does and read the real exported object.
function loadAppearanceDefaults() {
  const rel = 'src/components/settings/ExtendedSettingsPanels.jsx';
  const code = require('esbuild').transformSync(read(rel), { loader: 'jsx', format: 'cjs', jsx: 'transform', sourcefile: rel }).code;
  const mod = { exports: {} };
  const stub = new Proxy({}, { get: (_t, p) => (p === 'default' ? { createElement: () => ({}) } : () => ({})) });
  new Function('require', 'module', 'exports', code)(() => stub, mod, mod.exports);
  return mod.exports.DEFAULT_APPEARANCE_SETTINGS;
}
const DEFAULT_APPEARANCE = loadAppearanceDefaults();
const ENV = { defaultAppearance: DEFAULT_APPEARANCE, featureDefaults: { ...store.DEFAULT_FEATURES } };

const load = async () => ({
  R: await esm('src/utils/settingsReset.js'),
  P: await esm('src/utils/settingsPersistence.js'),
  T: await esm('src/typography.js'),
});
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test.after(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (_) {} });

/** A settings object where every persisted key has been changed away from its default. */
function tweaked(P, defs) {
  const out = {};
  for (const k of P.PERSISTED_SETTINGS_KEYS) {
    const d = defs[k];
    if (typeof d === 'boolean') out[k] = !d;
    else if (typeof d === 'number') out[k] = d + 7;
    else if (typeof d === 'string') out[k] = d + '-changed';
    else if (d && typeof d === 'object') out[k] = { ...d, tweaked: true };
    else out[k] = 'custom-' + k;
  }
  return out;
}

test('defaults come from the single source of truth, not a copied list', async () => {
  const { R, P, T } = await load();
  assert.ok(DEFAULT_APPEARANCE && DEFAULT_APPEARANCE.theme === 'dark' && Object.keys(DEFAULT_APPEARANCE).length > 20, 'real Appearance defaults loaded');
  const defs = R.defaultSettings(ENV);
  assert.deepStrictEqual(defs, P.mergeBootSettings({ defaultAppearance: DEFAULT_APPEARANCE, normalizeTypography: T.normalizeTypography }), 'same code path the app boots with');
  for (const [k, v] of Object.entries(DEFAULT_APPEARANCE)) assert.deepStrictEqual(defs[k], v);
  assert.deepStrictEqual(defs.typography, T.normalizeTypography(undefined));
  assert.deepStrictEqual(reset.defaults().features, { ...store.DEFAULT_FEATURES });
  assert.deepStrictEqual(store.getFeatures === undefined ? null : Object.keys(store.DEFAULT_FEATURES).sort(), Object.keys(reset.defaults().features).sort());
  // The reset modules carry key names only: no default values of their own.
  const src = read('src', 'utils', 'settingsReset.js');
  assert.doesNotMatch(src, /emerald-carbon|staplebops|#10b981|9222|:\s*(true|false|\d+)\s*[,}]/);
  assert.doesNotMatch(read('electron', 'settings-reset.js'), /computerUse:|chromePort:|quickEntry:/);
  // The UI hands the app's own defaults to the reset helpers.
  const panel = read('src', 'components', 'settings', 'HealthResetPanel.jsx');
  assert.match(panel, /import \{ DEFAULT_APPEARANCE_SETTINGS, UI_DESIGN_PREFS_KEY \} from '\.\/ExtendedSettingsPanels\.jsx'/);
  assert.match(panel, /computeReset\(scope, \{ settings, features \}, \{ featureDefaults, defaultAppearance: DEFAULT_APPEARANCE_SETTINGS \}\)/);
  assert.match(panel, /settingsDefaults\(\)/);
});

test('every persisted setting belongs to exactly one section; nothing secret is resettable', async () => {
  const { R, P } = await load();
  const seen = new Map();
  for (const id of R.resettableSections()) {
    for (const k of R.sectionKeys(id, ENV).settings) {
      assert.ok(!seen.has(k), k + ' is in both ' + seen.get(k) + ' and ' + id);
      seen.set(k, id);
    }
  }
  assert.deepStrictEqual([...seen.keys()].sort(), [...P.PERSISTED_SETTINGS_KEYS].sort(), 'section map covers the persisted-settings allowlist exactly');
  const featKeys = R.resettableSections().flatMap((id) => R.sectionKeys(id, ENV).features);
  assert.strictEqual(new Set(featKeys).size, featKeys.length, 'each feature toggle has one home');
  for (const k of Object.keys(store.DEFAULT_FEATURES)) assert.ok(featKeys.includes(k), 'feature ' + k + ' is resettable');
  for (const k of [...seen.keys(), ...featKeys]) assert.doesNotMatch(k, /key|token|secret|password|oauth|account|provider$|conv|memories|plugin|git/i, k + ' must not be resettable');
  // Sections that hold accounts / content offer nothing to reset.
  for (const id of ['git', 'mcp', 'skills', 'agentsmd', 'media', 'migrate', 'about', 'feedback', 'shortcuts', 'project', 'environments', 'rea']) {
    assert.strictEqual(R.hasResettableKeys(id), false, id);
  }
  // Every section id used here exists in the app's section list.
  const appSrc = read('src', 'App.jsx');
  for (const id of R.resettableSections()) assert.ok(appSrc.includes("{ id: '" + id + "', group:"), 'section ' + id + ' exists');
});

test('resetting one section produces exactly its defaults and leaves everything else alone', async () => {
  const { R, P } = await load();
  const defs = R.defaultSettings(ENV);
  const featureDefaults = reset.defaults().features;
  for (const id of R.resettableSections()) {
    const settings = { ...tweaked(P, defs), provider: { apiKey: 'sk-keep' }, _runtimeOnly: 1 };
    const features = { computerUse: false, chrome: true, bridges: true, chromeHost: 'example.test', chromePort: 1, extensions: true, developerMode: true, buddy: true, remoteControl: true, computerUseTeach: true, quickEntry: false, trustedFolders: true, remoteServerEnabled: true, reaDisabled: true };
    const before = JSON.parse(JSON.stringify({ settings, features }));
    const res = R.computeReset(id, { settings, features }, ENV);
    const keys = R.sectionKeys(id, ENV);

    assert.deepStrictEqual({ settings, features }, before, 'inputs are not mutated');
    for (const k of keys.settings) {
      assert.deepStrictEqual(res.nextSettings[k], defs[k], id + '.' + k + ' is the default');
      if (defs[k] === undefined) assert.ok(!(k in res.nextSettings), id + '.' + k + ' is unset, like a fresh install');
    }
    for (const k of Object.keys(settings)) {
      if (!keys.settings.includes(k)) assert.deepStrictEqual(res.nextSettings[k], settings[k], k + ' untouched by resetting ' + id);
    }
    for (const k of keys.features) {
      if (k in featureDefaults) assert.strictEqual(res.nextFeatures[k], featureDefaults[k]); else assert.ok(!(k in res.nextFeatures));
    }
    for (const k of Object.keys(features)) {
      if (!keys.features.includes(k)) assert.strictEqual(res.nextFeatures[k], features[k], 'feature ' + k + ' untouched by resetting ' + id);
    }
    // The dialog lists exactly the keys that change.
    assert.deepStrictEqual(res.changes.map((c) => c.key).sort(), [...keys.settings, ...keys.features].sort(), id + ': every tweaked key is listed');
    for (const c of res.changes) assert.ok(c.label && c.section === id && (c.store === 'settings' || c.store === 'features'));
    assert.deepStrictEqual(res.nextSettings.provider, { apiKey: 'sk-keep' });
  }
});

test('"Reset all" equals a fresh install; a second reset changes nothing', async () => {
  const { R, P } = await load();
  const defs = R.defaultSettings(ENV);
  const featureDefaults = reset.defaults().features;
  const settings = tweaked(P, defs);
  const features = { ...featureDefaults, computerUse: false, chromePort: 1, remoteServerEnabled: true };
  const res = R.computeReset('all', { settings, features }, ENV);
  assert.deepStrictEqual(P.extractPersistedSettings(res.nextSettings), P.extractPersistedSettings(defs));
  assert.deepStrictEqual(res.nextFeatures, featureDefaults);
  assert.strictEqual(res.changes.filter((c) => c.store === 'settings').length, P.PERSISTED_SETTINGS_KEYS.length);
  const again = R.computeReset('all', { settings: res.nextSettings, features: res.nextFeatures }, ENV);
  assert.deepStrictEqual(again.changes, [], 'idempotent');
  // Already-default sections report no changes (the dialog says so and disables the button).
  assert.deepStrictEqual(R.computeReset('notifications', { settings: defs, features: featureDefaults }, ENV).changes, []);
  assert.strictEqual(R.prettyValue(undefined), 'default');
  assert.strictEqual(R.prettyKey('chatSidePadding'), 'Chat side padding');
  assert.match(R.NEVER_RESET_TEXT, /API keys/);
  assert.match(R.NEVER_RESET_TEXT, /sign-ins/);
  assert.match(R.NEVER_RESET_TEXT, /chats/);
  assert.match(R.NEVER_RESET_TEXT, /memory/);
  assert.match(R.NEVER_RESET_TEXT, /plugins/);
  assert.match(R.NEVER_RESET_TEXT, /git accounts/);
});

test('backups: written before a reset, scrubbed of secrets, newest five kept', () => {
  assert.strictEqual(reset.backupDir(), path.join(HOME, 'settings-backups'), 'lives in the Akron data dir');
  assert.strictEqual(reset.KEEP_BACKUPS, 5);
  const ids = [];
  for (let i = 0; i < 8; i += 1) {
    const r = reset.createBackup({
      reason: 'reset-section', section: 'Appearance', now: 1700000000000 + i * 1000,
      settings: { theme: 'light', chatFontSize: 10 + i, apiKey: 'sk-leak', provider: { apiKey: 'sk-leak2' }, nested: { authToken: 't', keep: 1 }, _updatedAt: 5 },
      features: { computerUse: false, chromePort: 9000 + i, password: 'p' },
    });
    assert.strictEqual(r.ok, true);
    ids.push(r.id);
  }
  const list = reset.listBackups();
  assert.strictEqual(list.length, 5);
  assert.deepStrictEqual(list.map((b) => b.id), ids.slice(3).reverse(), 'newest first, oldest three pruned');
  assert.strictEqual(fs.readdirSync(reset.backupDir()).length, 5);
  assert.strictEqual(list[0].createdAt, 1700000000000 + 7000);
  assert.strictEqual(list[0].reason, 'reset-section');
  const b = reset.readBackup(undefined, ids[7]);
  assert.deepStrictEqual(b.settings, { theme: 'light', chatFontSize: 17, nested: { keep: 1 } }, 'keys and tokens never enter a backup');
  assert.deepStrictEqual(b.features, { computerUse: false, chromePort: 9007 });
  const raw = fs.readFileSync(path.join(reset.backupDir(), ids[7] + '.json'), 'utf8');
  assert.doesNotMatch(raw, /sk-leak|authToken|password/);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(reset.backupDir(), ids[7] + '.json')).mode & 0o077, 0, 'backup is private');
  assert.strictEqual(reset.readBackup(undefined, '../../etc/passwd'), null, 'ids are validated');
  assert.strictEqual(reset.restoreBackup({ id: 'settings-nope' }).ok, false);
});

test('resetFeatures: only the named toggles go back to the store defaults', () => {
  const file = path.join(HOME, 'features.json');
  fs.writeFileSync(file, JSON.stringify({ ...store.DEFAULT_FEATURES, computerUse: false, chrome: true, chromePort: 1234, quickEntry: false, remoteServerEnabled: true, reaDisabled: true }));
  let r = reset.resetFeatures({ keys: ['chrome', 'chromePort', 'remoteServerEnabled'] });
  assert.deepStrictEqual(r.changed.sort(), ['chrome', 'chromePort', 'remoteServerEnabled']);
  let disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(disk.chrome, store.DEFAULT_FEATURES.chrome);
  assert.strictEqual(disk.chromePort, store.DEFAULT_FEATURES.chromePort);
  assert.ok(!('remoteServerEnabled' in disk), 'a toggle with no default is removed');
  assert.strictEqual(disk.computerUse, false, 'other toggles untouched');
  assert.strictEqual(disk.quickEntry, false);
  assert.strictEqual(disk.reaDisabled, true);

  r = reset.resetFeatures({});
  disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(disk, { ...store.DEFAULT_FEATURES }, 'all toggles = exactly the store defaults');
  assert.deepStrictEqual(reset.resetFeatures({}).changed, [], 'idempotent');
});

test('restore: puts a backup back, backs up the current state first, and never touches secrets or chats', async () => {
  const { R, P } = await load();
  // A realistic data dir: secrets, sign-ins, chats, memory, plugins, git account.
  fs.mkdirSync(path.join(HOME, 'chat-archive'), { recursive: true });
  fs.mkdirSync(path.join(HOME, 'ide-extensions'), { recursive: true });
  const keep = {
    'secrets.json': JSON.stringify({ v: 1, blob: 'ciphertext' }),
    'provider-oauth.json': JSON.stringify({ accounts: [{ id: 'claude:me', refresh: 'r' }] }),
    'github.json': JSON.stringify({ token: 'gh-not-real' }),
    'memory.json': JSON.stringify({ entries: [{ content: 'prefers tabs', ts: 1 }] }),
    'plugins.json': JSON.stringify({ installed: { linear: true }, config: {} }),
    'orchestrator.json': JSON.stringify({ enabled: true, providers: [{ model: 'm', apiKey: 'sk-pool' }], activeIndex: 0 }),
    [path.join('chat-archive', 'c1.jsonl')]: JSON.stringify({ id: 'm1', content: 'hello' }) + '\n',
    [path.join('ide-extensions', 'registry.json')]: JSON.stringify({ extensions: [{ id: 'x.y' }] }),
  };
  for (const [n, body] of Object.entries(keep)) fs.writeFileSync(path.join(HOME, n), body);
  const settingsFile = path.join(HOME, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ theme: 'dark', provider: { baseURL: 'https://api.example.test', apiKey: 'sk-live-not-real', model: 'm1' }, uiState: { permissions: 'ask' }, uiSettings: { theme: 'dark', chatFontSize: 14 } }));
  fs.writeFileSync(path.join(HOME, 'features.json'), JSON.stringify({ ...store.DEFAULT_FEATURES }));
  const before = Object.fromEntries(Object.keys(keep).map((n) => [n, sha(path.join(HOME, n))]));

  // 1. The user's tweaked state is backed up, then reset.
  const defs = R.defaultSettings(ENV);
  const mine = { ...defs, theme: 'light', chatFontSize: 19, locale: 'de', notifications: { ...defs.notifications, errors: true } };
  const myFeatures = { ...store.DEFAULT_FEATURES, chrome: true, chromePort: 9555 };
  fs.writeFileSync(path.join(HOME, 'features.json'), JSON.stringify(myFeatures));
  const backup = reset.createBackup({ reason: 'reset-all', settings: P.extractPersistedSettings(mine), features: myFeatures });
  assert.strictEqual(backup.ok, true);
  const plan = R.computeReset('all', { settings: mine, features: myFeatures }, ENV);
  reset.resetFeatures({ keys: plan.featureKeys });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(HOME, 'features.json'), 'utf8')), { ...store.DEFAULT_FEATURES });

  // 2. Restore previous settings.
  const res = reset.restoreBackup({ id: backup.id, current: { settings: P.extractPersistedSettings(plan.nextSettings), features: plan.nextFeatures } });
  assert.strictEqual(res.ok, true);
  const restored = R.applyRestoredSettings(plan.nextSettings, res.settings);
  assert.deepStrictEqual(P.extractPersistedSettings(restored), P.extractPersistedSettings(mine), 'settings are back exactly');
  assert.deepStrictEqual(res.features, myFeatures);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(HOME, 'features.json'), 'utf8')), myFeatures);
  const disk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.strictEqual(disk.uiSettings.chatFontSize, 19);
  assert.deepStrictEqual(disk.provider, { baseURL: 'https://api.example.test', apiKey: 'sk-live-not-real', model: 'm1' }, 'provider and API key untouched');
  assert.deepStrictEqual(disk.uiState, { permissions: 'ask' });

  // 3. The restore itself can be undone: the pre-restore state was backed up.
  const undo = reset.readBackup(undefined, res.undoId);
  assert.strictEqual(undo.reason, 'before-restore');
  assert.deepStrictEqual(undo.settings, P.extractPersistedSettings(plan.nextSettings));
  assert.ok(reset.listBackups().length <= 5);

  // 4. Secrets, sign-ins, chats, memory, plugins, extensions, git account: byte-identical.
  for (const n of Object.keys(keep)) assert.strictEqual(sha(path.join(HOME, n)), before[n], n + ' unchanged');
  for (const f of fs.readdirSync(reset.backupDir())) {
    assert.doesNotMatch(fs.readFileSync(path.join(reset.backupDir(), f), 'utf8'), /sk-live-not-real|sk-pool|gh-not-real|ciphertext|prefers tabs/, 'no secret or chat content in ' + f);
  }
});

test('UI: a reset row under every section, Reset all + Restore in General, and the never-reset list is shown', () => {
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.strictEqual(body.split('<ResetSectionFooter').length - 1, 1, 'one shared footer, rendered for whichever section is open');
  assert.match(body, /<ResetSectionFooter key=\{section\} section=\{section\}/);
  const system = body.slice(body.indexOf("{section === 'system' && ("), body.indexOf("{section === 'project' && ("));
  assert.match(system, /<ResetAllCard /);
  assert.match(system, /<DoctorPanel /);
  assert.strictEqual(body.split('<ResetAllCard').length - 1, 1);
  const panel = read('src', 'components', 'settings', 'HealthResetPanel.jsx');
  assert.match(panel, /Reset this section to defaults/);
  assert.match(panel, /Reset all settings/);
  assert.match(panel, /Restore previous settings/);
  assert.match(panel, /NEVER_RESET_TEXT/);
  assert.match(panel, /plan\.changes\.map/, 'the confirm dialog lists every change');
  // The backup is awaited, and a failed backup aborts the reset.
  const confirm = panel.slice(panel.indexOf('const confirm = useCallback'), panel.indexOf('return { plan, busy, error, open, confirm'));
  assert.ok(confirm.indexOf('settingsBackupCreate') < confirm.indexOf('setSettings(plan.nextSettings)'), 'backup comes first');
  assert.match(confirm, /nothing was reset/);
  assert.ok(read('src', 'App.jsx').split('\n').length < 3500);
  assert.ok(read('electron', 'main.js').split('\n').length < 1600);
});
