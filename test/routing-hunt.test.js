'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const tr = require('../electron/task-router');
const orch = require('../electron/orch-router');

const noStore = { getSettings: () => ({}), getOrchestrator: () => null };

test('proof-of-concept (hyphenated) is code, not a proof', () => {
  const r = tr.scorePromptComplexity('implement a proof-of-concept login form');
  assert.ok(!(r && r.reasoning), JSON.stringify(r));
});

test('writing tests with "rigorous" is code, not a proof', () => {
  const r = tr.scorePromptComplexity('write rigorous tests for parseDate');
  assert.ok(!(r && r.reasoning), JSON.stringify(r));
});

test('a real proof request still goes to the reasoning tier', () => {
  const r = tr.scorePromptComplexity('Prove that the square root of 2 is irrational');
  assert.equal(r.reasoning, true);
  assert.equal(r.complexity, 5);
});

test('media chain skips disabled pools and disabled / unreachable rows', () => {
  const base = {
    pools: { enabled: false, roles: { image_gen: { models: ['dall-e-3'] } } },
    providers: [
      { model: 'imagen-4', enabled: false, baseURL: 'https://off.example.test/v1' },
      { model: 'gpt-image-1' },
      { model: 'flux-dev', baseURL: 'https://on.example.test/v1' },
    ],
  };
  const chain = orch.resolveMediaChain({ kind: 'image', orchestrator: base, store: false, settings: {}, oauthAccounts: [], localEndpoints: [] });
  const models = chain.candidates.map((c) => c.model);
  assert.ok(!models.includes('dall-e-3'), models.join());
  assert.ok(!models.includes('imagen-4'), models.join());
  assert.ok(!models.includes('gpt-image-1'), models.join());
  assert.ok(models.includes('flux-dev'), models.join());
});

test('fast model is chosen by provider key before the model name', () => {
  const agy = orch.selectFastConversationalModel({ oauthProvider: 'antigravity', model: 'claude-sonnet-5-5' });
  assert.equal(agy.model, 'gemini-4-neon-low');
  assert.ok(tr.VENDOR_MODELS_BY_PROVIDER.antigravity.includes(agy.model));
  const claude = orch.selectFastConversationalModel({ oauthProvider: 'claude', model: 'claude-sonnet-5-5' });
  assert.match(claude.model, /^claude-haiku/);
  const byName = orch.selectFastConversationalModel({ model: 'claude-sonnet-5-5' });
  assert.match(byName.model, /^claude-haiku/);
});

test('ChatGPT fast model is one the account accepts', () => {
  const r = orch.selectFastConversationalModel({ oauthProvider: 'chatgpt', model: 'gpt-5.6-terra' });
  assert.equal(r.model, 'gpt-5.6-luna');
  assert.ok(tr.VENDOR_MODELS_BY_PROVIDER.chatgpt.includes(r.model));
  assert.notEqual(orch.selectFastConversationalModel({ model: 'gpt-5.6-terra' }).model, 'gpt-5-4');
});

test('vision role survives the reasoning and dispatcher floors (role kept, tier raised)', async () => {
  for (const floorRole of ['', 'planner']) {
    const r = await tr.classifyAndSelect({
      messages: [{ role: 'user', content: 'Prove that the product of two odd numbers is odd' }],
      attachments: [{ isImage: true, mimeType: 'image/png' }],
      store: noStore,
      floorRole,
    });
    const c = r.classification || r;
    assert.equal(c.role, 'vision', JSON.stringify(c));
    assert.ok(c.tier === 'heavy' || c.tier === 'critical', JSON.stringify(c));
  }
});

test('a Google image row with a key but no address still works (fixed address)', () => {
  const orch = require('../electron/orch-router');
  const r = orch.resolveMediaChain({ kind: 'image', orchestrator: { providers: [{ id: 'g', role: 'image', model: 'imagen-4', apiKey: 'k', enabled: true }] }, env: {} });
  const c = (r.candidates || []).find((x) => /imagen/.test(x.model));
  assert.ok(c && /generativelanguage/.test(c.baseURL), JSON.stringify(r.candidates));
});
