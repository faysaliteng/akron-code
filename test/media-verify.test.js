'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Media model checks: a rejected key, a retired Google model and a missing
// Cloudflare account must never show as "Available".
const test = require('node:test');
const assert = require('assert');
// Isolate the persistent quota verdicts so these tests never read (or write) the
// user's real ~/.autobot/media-quota.json — a real "no quota" verdict cached
// there would otherwise make knownBad() return it instead of null.
{
  const os = require('os'); const fs = require('fs'); const path = require('path');
  process.env.AKRON_MEDIA_QUOTA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-quota-')), 'media-quota.json');
}
const { verifyCatalog, rowMatches, _cache } = require('../electron/media-verify');
const { pickBest, isModelGone } = require('../electron/google-model-resolver');

const res = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

function fakeFetch(routes) {
  return async (url) => {
    for (const [re, r] of routes) if (re.test(url)) return typeof r === 'function' ? r(url) : r;
    throw new Error('unexpected ' + url);
  };
}

test('Google: retired Imagen id is replaced by the newest Imagen the key lists', async () => {
  _cache.clear();
  const fetchImpl = fakeFetch([[/generativelanguage.*\/models\?/, res(200, { models: [
    { name: 'models/imagen-4.0-generate-001', supportedGenerationMethods: ['predict'] },
    { name: 'models/imagen-4.0-fast-generate-001', supportedGenerationMethods: ['predict'] },
    { name: 'models/veo-3.1-generate-preview', supportedGenerationMethods: ['predictLongRunning'] },
  ] })]]);
  const out = await verifyCatalog({
    fetchImpl,
    catalog: { imageModels: [{ id: 'imagen-3.0-generate-002', available: true }], videoModels: [{ id: 'veo-2.0-generate-001', available: true }] },
    imageChain: { candidates: [{ backend: 'gemini', model: 'imagen-3.0-generate-002', apiKey: 'k', baseURL: 'https://generativelanguage.googleapis.com/v1beta' }] },
    videoChain: { candidates: [{ backend: 'google-veo', model: 'veo-2.0-generate-001', apiKey: 'k', baseURL: 'https://generativelanguage.googleapis.com/v1beta' }] },
  });
  assert.strictEqual(out.imageModels[0].verify.status, 'replaced');
  assert.strictEqual(out.imageModels[0].verify.resolved, 'imagen-4.0-generate-001');
  assert.strictEqual(out.videoModels[0].verify.resolved, 'veo-3.1-generate-preview');
  assert.strictEqual(out.imageModels[0].available, true);
});

test('Cloudflare 401 shows "Key rejected", not Available', async () => {
  _cache.clear();
  const fetchImpl = fakeFetch([[/api\.cloudflare\.com\/client\/v4\/accounts\/abc\/ai\/run\//, res(401, { errors: [{ message: 'Authentication error' }] })]]);
  const out = await verifyCatalog({
    fetchImpl,
    catalog: { imageModels: [{ id: '@cf/black-forest-labs/flux-1-schnell', available: true }], videoModels: [] },
    imageChain: { candidates: [{ backend: 'cloudflare-flux', model: '@cf/black-forest-labs/flux-1-schnell', apiKey: 'bad', baseURL: 'https://api.cloudflare.com/client/v4/accounts/abc' }] },
    videoChain: { candidates: [] },
  });
  const row = out.imageModels[0];
  assert.strictEqual(row.verify.status, 'rejected');
  assert.strictEqual(row.available, false);
  assert.strictEqual(row.statusLabel, 'Key rejected');
  assert.match(row.verify.detail, /Authentication error/);
});

test('Cloudflare with no account id is rejected without a network call', async () => {
  _cache.clear();
  const out = await verifyCatalog({
    fetchImpl: () => { throw new Error('no network expected'); },
    catalog: { imageModels: [{ id: '@cf/black-forest-labs/flux-1-schnell', available: true }], videoModels: [] },
    imageChain: { candidates: [{ backend: 'cloudflare-flux', model: '@cf/black-forest-labs/flux-1-schnell', apiKey: 'k', baseURL: 'https://api.cloudflare.com/client/v4/accounts/' }] },
    videoChain: { candidates: [] },
  });
  assert.match(out.imageModels[0].verify.detail, /Account ID is missing/);
});

test('OpenAI: a model the key no longer lists is "Model retired" with a suggestion', async () => {
  _cache.clear();
  const fetchImpl = fakeFetch([[/api\.openai\.com\/v1\/models/, res(200, { data: [{ id: 'gpt-image-1.5' }, { id: 'gpt-5' }] })]]);
  const out = await verifyCatalog({
    fetchImpl,
    catalog: { imageModels: [{ id: 'gpt-image-1', available: true }], videoModels: [] },
    imageChain: { candidates: [{ backend: 'openai-images', model: 'gpt-image-1', apiKey: 'k', baseURL: 'https://api.openai.com/v1' }] },
    videoChain: { candidates: [] },
  });
  assert.strictEqual(out.imageModels[0].verify.status, 'retired');
  assert.strictEqual(out.imageModels[0].verify.suggest, 'gpt-image-1.5');
});

test('resolver helpers', () => {
  assert.strictEqual(pickBest([{ id: 'imagen-4.0-ultra-generate-001', methods: ['predict'] }, { id: 'imagen-4.0-generate-001', methods: ['predict'] }], 'imagen', 'imagen-3.0-generate-002'), 'imagen-4.0-generate-001');
  assert.strictEqual(pickBest([{ id: 'imagen-4.0-fast-generate-001', methods: ['predict'] }, { id: 'imagen-4.0-generate-001', methods: ['predict'] }], 'imagen', 'imagen-3.0-fast-generate-001'), 'imagen-4.0-fast-generate-001');
  assert.ok(isModelGone(new Error('Google imagen-3.0-generate-002 HTTP 404: models/imagen-3.0-generate-002 is not found for API version v1beta')));
  assert.ok(!isModelGone(new Error('HTTP 429 quota')));
  assert.ok(rowMatches({ id: 'flux-1.1-pro' }, { model: 'black-forest-labs/FLUX.1.1-pro' }));
  assert.ok(!rowMatches({ id: 'auto' }, { model: 'auto' }));
});

test('Google key with no Imagen model at all says "Not on this key", not retired', async () => {
  _cache.clear();
  const fetchImpl = fakeFetch([[/generativelanguage.*\/models\?/, res(200, { models: [{ name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] }] })]]);
  const out = await verifyCatalog({
    fetchImpl,
    catalog: { imageModels: [{ id: 'imagen-4.0-generate-001', available: true }, { id: 'flux-1-schnell', available: true }], videoModels: [] },
    imageChain: { candidates: [
      { backend: 'gemini', model: 'imagen-4.0-generate-001', apiKey: 'k', baseURL: 'https://generativelanguage.googleapis.com/v1beta' },
      { backend: 'pollinations-flux', model: 'flux-1-schnell', apiKey: '' },
      { backend: 'nvidia-flux', model: 'black-forest-labs/flux.1-schnell', apiKey: '' },
    ] },
    videoChain: { candidates: [] },
  }).catch((e) => { throw e; });
  assert.strictEqual(out.imageModels[0].statusLabel, 'Not on this key');
  assert.strictEqual(out.imageModels[0].available, false);
  // the free row uses its own (exact) candidate, not the NVIDIA one
  assert.ok(['free', 'offline'].includes(out.imageModels[1].verify.status), out.imageModels[1].verify.status);
});

test('generation can skip what the check proved unusable; Google says "no access" instead of a raw 404', async () => {
  const { knownBad, noteVerdict, _verdicts, _resetQuota } = require('../electron/media-verify');
  const { resolveGoogleModel } = require('../electron/google-model-resolver');
  _verdicts.clear();
  _resetQuota(); // read the isolated (empty) quota file, not any cached real one
  noteVerdict('imagen-4.0-generate-001', { status: 'unavailable', detail: 'no Imagen on this key' });
  noteVerdict('gemini-2.5-flash-image', { status: 'ok' });
  assert.ok(knownBad('imagen-4.0-generate-001'));
  assert.strictEqual(knownBad('gemini-2.5-flash-image'), null);
  const fetchImpl = async () => res(200, { models: [{ name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] }] });
  await assert.rejects(
    () => resolveGoogleModel({ base: 'https://generativelanguage.googleapis.com/v1beta', headers: { 'x-goog-api-key': 'k2' }, wanted: 'imagen-4.0-generate-001', fetchImpl, force: true }),
    (e) => e.notOnKey && /no access to Imagen/.test(e.message),
  );
});

test('quota: a real 429 marks the model "No quota on this key" per key, Auto skips it, an explicit pick may retry', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  process.env.AKRON_MEDIA_QUOTA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-quota-')), 'media-quota.json');
  const mv = require('../electron/media-verify');
  mv._resetQuota();
  mv._cache.clear();
  const google429 = new Error('Google gemini-2.5-flash-image HTTP 429: You exceeded your current quota, please check your plan and billing details.');
  assert.strictEqual(mv.isQuotaError(google429), true);
  assert.strictEqual(mv.isQuotaError(new Error('HTTP 429: Too Many Requests')), false, 'a burst rate limit is not a quota verdict');
  assert.strictEqual(mv.isQuotaError(new Error('HTTP 500 quota service down')), false);

  mv.noteQuota('gemini-2.5-flash-image', 'key-A', google429.message);
  assert.strictEqual(mv.knownBad('gemini-2.5-flash-image', 'key-A').status, 'noquota');
  assert.strictEqual(mv.knownBad('gemini-2.5-flash-image', 'key-B'), null, 'another key starts fresh');
  mv._resetQuota();
  assert.ok(mv.quotaVerdict('gemini-2.5-flash-image', 'key-A'), 'kept on disk across restarts');

  // The model check (which only lists models) keeps the learned verdict instead of "Verified".
  const fetchImpl = fakeFetch([[/generativelanguage.*\/models\?/, res(200, { models: [{ name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] }] })]]);
  const out = await verifyCatalog({
    fetchImpl,
    catalog: { imageModels: [{ id: 'auto', available: true }, { id: 'gemini-2.5-flash-image', available: true }], videoModels: [] },
    imageChain: { candidates: [{ backend: 'gemini-flash-image', model: 'gemini-2.5-flash-image', apiKey: 'key-A', baseURL: 'https://generativelanguage.googleapis.com/v1beta' }] },
    videoChain: { candidates: [] },
  });
  const row = out.imageModels.find((r) => r.id === 'gemini-2.5-flash-image');
  assert.strictEqual(row.verify.status, 'noquota');
  assert.strictEqual(row.statusLabel, 'No quota on this key');
  assert.strictEqual(row.available, true, 'still selectable: picking it retries once');
  assert.strictEqual(out.imageModels.find((r) => r.id === 'auto').verify.status, 'missing', 'Auto does not count it as working');

  mv.clearQuota('gemini-2.5-flash-image');
  assert.strictEqual(mv.knownBad('gemini-2.5-flash-image', 'key-A'), null, 'a later success clears it');
  delete process.env.AKRON_MEDIA_QUOTA_FILE;
  mv._resetQuota();
});
