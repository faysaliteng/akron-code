'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A key typed in Settings › Orchestrator (a pool row, the role-pools gateway key) used to stay whole in
// window memory until restart: the window sent it to main and kept its own copy. Now, once main has saved
// it, the window keeps main's masked copy (src/utils/providerKeyMask.js adoptSavedSecrets, used by
// App.jsx saveOrchestrator), unless the orchestrator was edited again meanwhile.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const esm = () => import(path.join(ROOT, 'src', 'utils', 'providerKeyMask.js'));

const FULL = 'sk-live-abcdefghijklmnop1234';
const typed = () => ({
  enabled: true,
  providers: [{ id: 'kimi|k2', baseURL: 'https://api.moonshot.ai/v1', model: 'kimi-k2', apiKey: FULL }],
  pools: { enabled: true, gateway: { baseURL: 'http://127.0.0.1:3001/v1', apiKey: 'gw-key-0123456789abcd' }, roles: {} },
  activeIndex: 0,
});

test('after the save: main\'s masked copy replaces the typed key in memory', async () => {
  const m = await esm();
  const sent = typed();
  // What electron/key-boundary.js gives back for autobot:setOrchestrator.
  const saved = m.maskSecrets(typed());
  const kept = m.adoptSavedSecrets(sent, sent, saved);
  assert.equal(kept.providers[0].apiKey, '••••1234');
  assert.equal(kept.pools.gateway.apiKey, '••••abcd');
  assert.equal(m.hasFullKey(kept), false);
  assert.ok(!JSON.stringify(kept).includes(FULL));
});

test('edited again before main answered: the newer value stays as it is (its own save masks it)', async () => {
  const m = await esm();
  const sent = typed();
  const newer = { ...sent, providers: [...sent.providers, { id: 'x', baseURL: 'https://api.x.ai/v1', model: 'grok', apiKey: 'xai-new-key-not-saved-yet' }] };
  const kept = m.adoptSavedSecrets(newer, sent, m.maskSecrets(typed()));
  assert.equal(kept, newer, 'a key not saved yet must not become a mask ("unchanged" to main) and be lost');
});

test('main gave nothing back, or a full key: never adopted whole', async () => {
  const m = await esm();
  const sent = typed();
  assert.equal(m.adoptSavedSecrets(sent, sent, undefined), sent, 'save not confirmed: keep the value');
  assert.equal(m.adoptSavedSecrets(sent, sent, null), sent);
  const unmasked = m.adoptSavedSecrets(sent, sent, typed());
  assert.equal(m.hasFullKey(unmasked), false, 'a full key from main is masked once more');
  assert.equal(unmasked.providers[0].apiKey, '••••1234');
});

test('sendOrchestratorToMain: sends, then adopts main\'s masked copy only if nothing changed meanwhile; never throws', async () => {
  const m = await esm();
  let current = typed();
  const sent = current;
  const adopted = [];
  const api = { setOrchestrator: async (o) => { assert.equal(o, sent); return m.maskSecrets(typed()); } };
  const kept = await m.sendOrchestratorToMain(api, sent, () => current, (k) => { adopted.push(k); current = k; });
  assert.equal(adopted.length, 1);
  assert.equal(m.hasFullKey(current), false);
  assert.equal(kept, current);
  // Edited while main was saving: nothing adopted.
  let cur2 = typed();
  const sent2 = cur2;
  const slow = { setOrchestrator: async () => { cur2 = { ...cur2, enabled: false }; return m.maskSecrets(typed()); } };
  const adopted2 = [];
  await m.sendOrchestratorToMain(slow, sent2, () => cur2, (k) => adopted2.push(k));
  assert.deepEqual(adopted2, []);
  // Main refused or is missing: nothing adopted, no throw.
  assert.equal(await m.sendOrchestratorToMain({ setOrchestrator: async () => { throw new Error('x'); } }, sent, () => sent, () => { throw new Error('no'); }), null);
  assert.equal(await m.sendOrchestratorToMain(null, sent, () => sent, () => {}), null);
  assert.equal(await m.sendOrchestratorToMain({ setOrchestrator: () => { throw new Error('sync'); } }, sent, () => sent, () => {}), null);
});

test('wired: saveOrchestrator adopts main\'s answer; the gateway key field re-mounts on the new mask', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /sendOrchestratorToMain, switchEnvironmentTo \} from '\.\/utils\/appHelpers\.jsx';/);
  assert.match(app, /sendOrchestratorToMain\(window\.autobot, next, \(\) => orchRef\.current, \(kept\) => \{ orchRef\.current = kept; setOrchestrator\(kept\); saveJSON\('autobot:orchestrator', kept\); \}\);/);
  assert.match(read('src', 'utils', 'appHelpers.jsx'), /export \{ sendOrchestratorToMain \} from '\.\/providerKeyMask\.js';/);
  const sections = read('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.match(sections, /key=\{'gw-key\|' \+ \(gateway\.apiKey \? \(isMaskedKey\(gateway\.apiKey\) \? gateway\.apiKey : 'typed'\) : ''\)\}/);
  // Main masks this channel's answer (the boundary the window relies on).
  const kb = require('../electron/key-boundary');
  assert.equal(typeof kb.OUTBOUND['autobot:setOrchestrator'], 'function');
  const out = kb.OUTBOUND['autobot:setOrchestrator'](typed(), []);
  assert.equal(kb.hasFullKey(out), false);
});
