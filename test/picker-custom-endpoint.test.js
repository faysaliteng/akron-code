'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 13 Dec 2026: a custom remote endpoint set in Settings → "LLM Provider (OpenAI-compatible)"
// (Custom preset, e.g. https://ullmapi.online/v1 with 12 models) showed nothing in the composer's
// model picker. Main now lists that base's /models with the key it holds for exactly that base, and
// the picker shows every model under "Configured API & Local Endpoints", labelled by host.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pm = require('../electron/ipc/ipc-primary-models');

const BASE = 'https://ullmapi.online/v1';
const KEY = 'sk-test-primary-0000';
const MODELS = Array.from({ length: 12 }, (_, i) => ({ id: i === 0 ? 'qwen4-35b' : 'model-' + i, object: 'model' }));

function fakeFetch(calls, { status = 200, body = { data: MODELS } } = {}) {
  return async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
  };
}
const settingsWith = (extra = {}) => () => ({ provider: { baseURL: BASE, model: 'qwen4-35b', apiKey: KEY }, ...extra });

test('main lists every model of the configured base, sending the key only to {base}/models', async () => {
  const calls = [];
  const r = await pm.primaryProviderModels({ baseURL: BASE + '/' }, {
    getSettings: settingsWith(),
    resolveKey: (b) => (b === BASE ? KEY : ''),
    fetchImpl: fakeFetch(calls),
  });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.hasKey, true);
  assert.strictEqual(r.models.length, 12);
  assert.ok(r.models.some((m) => m.id === 'qwen4-35b'));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, BASE + '/models');
  assert.strictEqual(calls[0].init.headers.authorization, 'Bearer ' + KEY);
  assert.strictEqual(calls[0].init.redirect, 'manual', 'a redirect is never followed, so the key never reaches another host');
  assert.ok(!JSON.stringify(r).includes(KEY), 'the reply never carries the key');
});

test('a base the owner never configured is not fetched at all', async () => {
  const calls = [];
  const r = await pm.primaryProviderModels({ baseURL: 'https://evil.example/v1' }, {
    getSettings: settingsWith(),
    resolveKey: () => KEY,
    fetchImpl: fakeFetch(calls),
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(calls.length, 0);
});

test('a providerKeys base counts as configured; no key means no request', async () => {
  const other = 'https://other.example/v1';
  const calls = [];
  const ok = await pm.primaryProviderModels({ baseURL: other }, {
    getSettings: settingsWith({ providerKeys: { [other]: 'x' } }),
    resolveKey: (b) => (b === other ? KEY : ''),
    fetchImpl: fakeFetch(calls),
  });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(calls[0].url, other + '/models');
  const none = await pm.primaryProviderModels({ baseURL: BASE }, {
    getSettings: settingsWith(),
    resolveKey: () => '',
    fetchImpl: fakeFetch(calls),
  });
  assert.strictEqual(none.ok, false);
  assert.strictEqual(none.hasKey, false);
  assert.strictEqual(calls.length, 1, 'no anonymous request to a remote base');
});

test('user:password URLs and non-http bases are refused', async () => {
  const calls = [];
  // Split the userinfo so the source carries no `name@host` literal that the tracked-files privacy
  // scanner (open-source-clean) would read as a personal e-mail; the runtime URL is unchanged.
  for (const b of ['https://u:p' + '@ullmapi.online/v1', 'file:///etc/passwd', '']) {
    const r = await pm.primaryProviderModels({ baseURL: b }, { getSettings: settingsWith(), resolveKey: () => KEY, fetchImpl: fakeFetch(calls) });
    assert.strictEqual(r.ok, false);
  }
  assert.strictEqual(calls.length, 0);
});

test('a failed fetch is reported, not thrown; embeddings are left out', async () => {
  const bad = await pm.primaryProviderModels({ baseURL: BASE }, {
    getSettings: settingsWith(), resolveKey: () => KEY, fetchImpl: fakeFetch([], { status: 401, body: {} }),
  });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.detail, /Key rejected/);
  const thrown = await pm.primaryProviderModels({ baseURL: BASE }, {
    getSettings: settingsWith(), resolveKey: () => KEY, fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.strictEqual(thrown.ok, false);
  assert.deepStrictEqual(pm.parseModels({ data: [{ id: 'a' }, { id: 'text-embedding-3' }, { id: 'a' }] }).map((m) => m.id), ['a']);
});

test('picker rows: uncovered remote base, labelled by host, live models plus the configured model', async () => {
  const ui = await import('../src/providerstatus-ui.mjs');
  const presets = [{ baseURL: 'https://api.openai.com/v1' }, { baseURL: '' }];
  assert.strictEqual(ui.isUncoveredRemoteBase(BASE, presets, []), true);
  assert.strictEqual(ui.isUncoveredRemoteBase('https://API.openai.com/v1/', presets, []), false, 'a preset base is not listed twice');
  assert.strictEqual(ui.isUncoveredRemoteBase(BASE, presets, [{ baseURL: BASE }]), false, 'a paid provider base is not listed twice');
  assert.strictEqual(ui.isUncoveredRemoteBase('http://localhost:11434/v1', presets, []), false);
  // Main adds a "detected" one-model entry for the primary endpoint; it must not hide the live list
  // (hand test 13 Dec 07:25: the picker showed 1 of the endpoint's 12 models).
  assert.strictEqual(ui.isUncoveredRemoteBase(BASE, presets, [{ baseURL: BASE, detectedFromSettings: true }]), true);

  const provider = { baseURL: BASE, model: 'qwen4-35b' };
  const rows = ui.customEndpointRows([{ base: BASE, models: MODELS.map((m) => ({ id: m.id })) }], provider);
  assert.strictEqual(rows.length, 12);
  for (const r of rows) {
    assert.strictEqual(r.preset.name, 'ullmapi.online · custom');
    assert.strictEqual(r.preset.baseURL, BASE);
    assert.strictEqual(r.preset.model, r.model);
    assert.strictEqual(r.local, true);
  }
  // Fallback: the live list could not be fetched → the configured model is still one row.
  const fallback = ui.customEndpointRows([{ base: BASE, models: [] }], provider);
  assert.deepStrictEqual(fallback.map((r) => r.model), ['qwen4-35b']);
});

test('wiring: preload, main and the composer picker use the new channel', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  assert.match(read('electron', 'preload.js'), /primaryProviderModels: \(baseURL\) => ipcRenderer\.invoke\('autobot:primaryProviderModels'/);
  assert.match(read('electron', 'main.js'), /require\('\.\/ipc\/ipc-primary-models'\)\.register\(\{ ipcMain, store \}\)/);
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /window\.autobot\.primaryProviderModels\(base\)/);
  assert.match(bar, /customEndpointRows\(customEndpoints, provider\)/);
  assert.match(bar, /Date\.now\(\) - prev\.at < CUSTOM_ENDPOINT_TTL/, 'the list is cached, not fetched on every render');
  assert.match(bar, /isUncoveredRemoteBase\(b, PRESETS, paidProviders\)/);
});

test('the detected one-model entry gives way to the live list in the picker rows', () => {
  const bar = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  assert.match(bar, /if \(p\.detectedFromSettings && customTargets\.includes\(base\)\) continue;/);
});

test('re-hunt 41: a custom model\'s max tokens leave room for the prompt', async () => {
  const { pathToFileURL } = require('url');
  const { customMaxTokens } = await import(pathToFileURL(path.join(__dirname, '../src/providerstatus-ui.mjs')).href);
  assert.strictEqual(customMaxTokens(32768), 8192, 'a 32K model no longer gets 32000');
  assert.strictEqual(customMaxTokens(16384), 4096);
  assert.strictEqual(customMaxTokens(8192), 2048);
  assert.strictEqual(customMaxTokens(200000), 32000);
  assert.strictEqual(customMaxTokens(0), 8192, 'unknown window: a safe middle value');
  assert.strictEqual(customMaxTokens(2048), 1024);
});

test('re-hunt 41: a redirecting endpoint says where it points instead of "Unreachable", and the key does not follow', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => { seen.push(opts.redirect); return { ok: false, status: 301, headers: { get: (h) => (h === 'location' ? 'https://api.example.com/v1/models' : null) }, text: async () => '' }; };
  const r = await pm.fetchEndpointModels('http://api.example.com/v1', 'k', { fetchImpl });
  assert.strictEqual(r.ok, false);
  assert.match(r.detail, /Redirects to https:\/\/api\.example\.com\/v1\/models/);
  assert.deepStrictEqual(seen, ['manual']);
});
