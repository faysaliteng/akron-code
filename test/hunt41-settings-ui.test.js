'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 41 (18 Dec 2026), window side of the settings fixes:
//   bug 1: editing only the Base URL kept the old endpoint's key, sent to the new host on the next save.
//   bug 2: a window sent its whole provider and key map on every change and never heard other windows' saves.
//   bug 3: Temperature / Max tokens persisted on every keystroke; an empty or half-typed base URL was saved.
//   bug 4: Temperature / Max tokens were stored and sent as strings ("8192", '').
//   bug 5: typing after a masked key ("••••abcdX") was read as "unchanged"; the field now clears on focus.
//   bug 6: a failed /models refresh kept listing the old models; a key change did not refetch.
//   bug 7: a late /models reply for an endpoint no longer configured was stored and evicted real entries.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// The editor (monaco) and its workers cannot load in node: stand-ins, as nothing here uses them.
const stub = {
  name: 'stub-editor',
  setup(b) {
    b.onResolve({ filter: /monaco|\?worker/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = new Proxy(function () {}, { get: (t, k) => (k === "__esModule" ? false : function () {}) });', loader: 'js' }));
  },
};
async function load(entry) {
  const out = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    plugins: [stub], external: ['react', 'react/jsx-runtime', 'react-dom'],
    loader: { '.json': 'json', '.css': 'empty', '.svg': 'text', '.png': 'dataurl', '.woff2': 'empty', '.ttf': 'empty' },
  });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

const EP_A = 'https://api.alpha.example/v1';
const EP_B = 'https://api.beta.example/v1';

test('bug 1: a new Base URL takes the key saved for that endpoint (or none), never the old one', async () => {
  const { providerFieldEdit } = await load('src/components/settings/SettingsModalBody.jsx');
  const prov = { baseURL: EP_A, apiKey: '••••1111', model: 'm', oauthProvider: 'x', accessToken: '••••tok1', oauth: true };
  const keys = { [EP_B.toLowerCase()]: '••••2222' };
  const keyFor = (b) => keys[String(b).replace(/\/+$/, '').toLowerCase()] || '';
  const toB = providerFieldEdit(prov, 'baseURL', EP_B + '/', keyFor);
  assert.equal(toB.baseURL, EP_B + '/');
  assert.equal(toB.apiKey, '••••2222', 'the new endpoint\'s own key');
  assert.equal(toB.oauthProvider, '');
  assert.equal(toB.accessToken, '');
  assert.equal(toB.oauth, false);
  const toC = providerFieldEdit(prov, 'baseURL', 'https://other.example/v1', keyFor);
  assert.equal(toC.apiKey, '', 'no key known for it: none, not the old endpoint\'s');
  const src = read('src/components/settings/SettingsModalBody.jsx');
  assert.match(src, /const set = \(k\) => \(e\) => \{ const next = providerFieldEdit\(provider, k, e\.target\.value, keyForEntry\);/);
});

test('bug 3: an empty or half-typed base URL is refused; Temperature and Max tokens save on blur / Enter', async () => {
  const { providerFieldEdit, isValidBaseUrl } = await load('src/components/settings/SettingsModalBody.jsx');
  for (const bad of ['', '   ', 'h', 'http', 'https:/', 'localhost:11434', 'ftp://x.example']) {
    assert.equal(isValidBaseUrl(bad), false, bad);
    assert.equal(providerFieldEdit({ baseURL: EP_A }, 'baseURL', bad, () => ''), null, bad);
  }
  assert.equal(isValidBaseUrl('http://localhost:11434/v1'), true);
  const src = read('src/components/settings/SettingsModalBody.jsx');
  assert.match(src, /Temperature<DraftField type="number" step="0\.1" value=\{provider\.temperature\} onCommit=/);
  assert.match(src, /Max tokens<DraftField type="number" value=\{provider\.maxTokens\} onCommit=/);
  assert.doesNotMatch(src, /onChange=\{set\('(temperature|maxTokens|baseURL|model)'\)\}/, 'no per-keystroke save left');
  // A refused value shows the saved one again.
  const body = src.slice(src.indexOf('export function DraftField'), src.indexOf('export function KeyField'));
  assert.match(body, /onCommit\(t\) === false && !focused\.current\) setDraft\(cur\)/);
});

test('bug 4: Temperature and Max tokens are numbers; empty or NaN falls back to the default', async () => {
  const { providerFieldEdit, coerceProviderNumber } = await load('src/components/settings/SettingsModalBody.jsx');
  assert.strictEqual(providerFieldEdit({}, 'maxTokens', '8192').maxTokens, 8192);
  assert.strictEqual(providerFieldEdit({}, 'temperature', '0.2').temperature, 0.2);
  assert.strictEqual(coerceProviderNumber('maxTokens', ''), 8192);
  assert.strictEqual(coerceProviderNumber('maxTokens', 'abc'), 8192);
  assert.strictEqual(coerceProviderNumber('maxTokens', '0'), 8192);
  assert.strictEqual(coerceProviderNumber('maxTokens', '1000.6'), 1001);
  assert.strictEqual(coerceProviderNumber('temperature', ''), 0.7);
  assert.strictEqual(coerceProviderNumber('temperature', '-1'), 0.7);
  assert.strictEqual(coerceProviderNumber('temperature', '0'), 0);
});

test('bug 5: the key field clears a masked key on focus; text typed after a mask never keeps the mask', async () => {
  const { typedKeyValue } = await import(pathToFileURL(path.join(ROOT, 'src/utils/providerKeyMask.js')).href);
  assert.equal(typedKeyValue('••••abcd', '••••abcd'), '••••abcd', 'untouched mask = unchanged');
  assert.equal(typedKeyValue('••••abcd', '••••abcdX'), 'X');
  assert.equal(typedKeyValue('••••abcd', '••••'), '');
  assert.equal(typedKeyValue('••••abcd', 'sk-new'), 'sk-new');
  assert.equal(typedKeyValue('', '••••sk-pasted'), 'sk-pasted');
  const { KeyField } = await load('src/components/settings/SettingsModalBody.jsx');
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const html = renderToStaticMarkup(React.createElement(KeyField, { value: '••••abcd', onChange: () => {}, placeholder: 'sk-…' }));
  assert.match(html, /type="password"/);
  assert.match(html, /placeholder="••••abcd \(saved; type to replace\)"/);
  const src = read('src/components/settings/SettingsModalBody.jsx');
  const body = src.slice(src.indexOf('export function KeyField'), src.indexOf('export const PROVIDER_NUMBER_FIELDS'));
  assert.match(body, /value=\{fresh && masked \? '' :/, 'focused on a mask, the field shows empty');
  assert.match(body, /onChange\(\{ target: \{ value: typedKeyValue\(value, e\.target\.value\) \} \}\)/);
  assert.match(src, /API Key \(optional\)<KeyField type="password" autoComplete="off" value=\{provider\.apiKey\}/);
  assert.match(src, /<KeyField autoFocus value=\{stage\.apiKey\}/, 'the staged-preset key field too');
});

test('bug 2: a window sends only the provider fields and key-map endpoints it changed, and adopts others\' saves', async () => {
  const { providerSavePatch, applySavedPart, rejectedKeyRestore } = await load('src/hooks/usePerConvSessionState.js');
  const prov = { baseURL: EP_A, apiKey: '••••1111', model: 'm1', temperature: 0.7 };
  assert.equal(providerSavePatch(prov, { ...prov }, { [EP_A]: '••••1111' }, { [EP_A]: '••••1111' }), null, 'nothing changed: nothing sent');
  const p1 = providerSavePatch(prov, { ...prov, temperature: 0.2 }, {}, {});
  assert.deepEqual(Object.keys(p1.provider).sort(), ['_updatedAt', 'temperature']);
  assert.equal(p1.providerKeys, undefined);
  const p2 = providerSavePatch(prov, { ...prov, apiKey: 'sk-new' }, {}, {});
  assert.equal(p2.provider.baseURL, EP_A, 'a changed key travels with its base URL');
  const p3 = providerSavePatch(prov, prov, { [EP_A]: '••••1111' }, { [EP_A]: '••••1111', [EP_B]: 'sk-b' });
  assert.deepEqual(p3.providerKeys, { [EP_B]: 'sk-b' }, 'only the new endpoint, not the whole stale map');
  assert.deepEqual(providerSavePatch(prov, prov, { [EP_A]: 'x', [EP_B]: 'y' }, { [EP_A]: 'x' }).providerKeys, { [EP_B]: null });
  // Adopting another window's save.
  const cur = { baseURL: EP_A, model: 'm1' };
  assert.equal(applySavedPart(cur, { model: 'm1', _updatedAt: 5 }), cur, 'same values: same object (no re-render, no echo)');
  assert.deepEqual(applySavedPart(cur, { model: 'm2' }), { baseURL: EP_A, model: 'm2' });
  assert.deepEqual(applySavedPart({ [EP_A]: 'a', [EP_B]: 'b' }, { [EP_B]: null }, { nullDeletes: true }), { [EP_A]: 'a' });
  assert.deepEqual(rejectedKeyRestore({ keyRejected: ['provider.apiKey', 'providerKeys.' + EP_A], provider: { apiKey: '••••1111' }, providerKeys: { [EP_A]: '••••1111' } }),
    { provider: { apiKey: '••••1111' }, providerKeys: { [EP_A]: '••••1111' } });
  const src = read('src/hooks/usePerConvSessionState.js');
  assert.doesNotMatch(src, /setSettings\?\.\(\{ provider: \{ \.\.\.provider, _updatedAt: Date\.now\(\) \}, providerKeys \}\)/, 'no whole-object provider/key-map send');
  assert.match(src, /evt\.type !== 'settings-saved'/, 'the window listens for other windows\' saves');
  assert.match(src, /setProviderKeys\(\(m\) => applySavedPart\(m, s\.providerKeys, \{ nullDeletes: true \}\)\)/);
});

test('bugs 6 and 7: the /models cache is per key, keeps no models on failure, drops replies for dropped endpoints', async () => {
  const { customEpsAfterFetch, customEpFresh, customEpNotice, customEpKeySig } = await load('src/components/chat/InputBarView.jsx');
  const TTL = 5 * 60 * 1000;
  const now = 1_000_000_000;
  assert.equal(customEpKeySig('sk-alpha-0000000000001111'), customEpKeySig('••••1111'), 'a typed key and its mask are the same key');
  assert.notEqual(customEpKeySig('sk-alpha-0000000000001111'), customEpKeySig('sk-alpha-0000000000002222'));
  const ok = { ok: true, models: [{ id: 'm1' }, { id: 'm2' }] };
  let c = customEpsAfterFetch({}, EP_A, ok, { targets: [EP_A], sig: '••••1111', sigNow: '••••1111', now, ttl: TTL });
  assert.deepEqual(c[EP_A].models.map((m) => m.id), ['m1', 'm2']);
  const fresh = customEpsAfterFetch({}, EP_A, ok, { targets: [EP_A], sig: '••••1111', sigNow: '••••1111' });
  assert.equal(customEpFresh(fresh[EP_A], '••••1111'), true);
  assert.equal(customEpFresh(fresh[EP_A], '••••9999'), false, 'a new key fetches again');
  assert.equal(customEpFresh({ ...fresh[EP_A], at: Date.now() - TTL - 1 }, '••••1111'), false, 'an old list is fetched again');
  // Bug 6: a 401 keeps no models and says why.
  c = customEpsAfterFetch(c, EP_A, { ok: false, models: [], detail: 'Key rejected (401)' }, { targets: [EP_A], sig: '••••1111', sigNow: '••••1111', now: now + 2000, ttl: TTL });
  assert.deepEqual(c[EP_A].models, [], 'the old models are not listed any more');
  assert.equal(c[EP_A].ok, false);
  assert.match(customEpNotice(c, [EP_A]), /Could not list models for api\.alpha\.example: Key rejected \(401\)/);
  assert.equal(customEpNotice(c, []), '', 'only configured endpoints are reported');
  assert.equal(customEpNotice(c, [EP_A], { [EP_A]: '••••9999' }), '', 'a failure with an older key is not reported for the new one');
  // Bug 7: a late reply for an endpoint no longer configured is dropped and evicts nothing.
  const full = {};
  for (let i = 0; i < 4; i++) full['https://ep' + i + '.example/v1'] = { ok: true, models: [{ id: 'x' }], sig: '', at: now - i };
  const late = customEpsAfterFetch(full, 'https://gone.example/v1', ok, { targets: Object.keys(full), sig: '', sigNow: '', now: now + 10, ttl: TTL });
  assert.equal(late, full, 'unchanged');
  // A reply fetched with a key that has since changed is dropped too.
  assert.equal(customEpsAfterFetch(full, 'https://ep0.example/v1', ok, { targets: Object.keys(full), sig: '••••1111', sigNow: '••••2222', now, ttl: TTL }), full);
  const src = read('src/components/chat/InputBarView.jsx');
  assert.doesNotMatch(src, /models: live \|\| \(old && old\.models\)/, 'no old models kept after a failure');
  assert.match(src, /provNotice=\{provNotice \|\| \(modelMenuOpen \? customEpNotice\(customEps, customTargets, customKeySigs\) : ''\)\}/);
  assert.match(src, /models: \(e && \(e\.sig \|\| ''\) === \(customKeySigs\[b\] \|\| ''\) && e\.models\) \|\| \[\]/, 'a list fetched with another key is not shown');
  assert.match(src, /\[modelMenuOpen, provider\.baseURL, customTargetsSig, customKeysSig, customEpsTick\]/);
});
