'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Managed Auto routing (akroncode.dev): used only when the user has no routing key of
// their own; any failure falls back to the built-in rules; never blocks a message.
const test = require('node:test');
const assert = require('node:assert');
const tr = require('../electron/task-router');
const np = require('../electron/net-policy');

const models = ['claude-opus-5-5', 'gpt-5.5-mini', 'gemini-4-carbon-medium'];
const noKey = { source: 'openrouter_free', apiKey: '' };

test('managed router decides when no key is set', async () => {
  let seen = null;
  tr.setManagedRouter(async (q) => { seen = q; return { role: 'planner', tier: 5, modelId: 'claude-opus-5-5', reason: 'multi-file refactor' }; });
  try {
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'Refactor the auth module across all services', availableModels: models, autoSwitchConfig: noKey, fetchImpl: async () => { throw new Error('no direct calls'); } });
    assert.strictEqual(out.via, 'akron-router');
    assert.strictEqual(out.model, 'claude-opus-5-5');
    assert.ok(seen && seen.prompt.includes('Refactor') && seen.roster && Array.isArray(seen.roster.coder));
  } finally { tr.setManagedRouter(null); }
});

test('managed router failure falls back to built-in rules', async () => {
  tr.setManagedRouter(async () => { const e = new Error('429'); e.status = 429; throw e; });
  try {
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'hi', availableModels: models, autoSwitchConfig: noKey });
    assert.strictEqual(out.via, 'heuristic');
    assert.ok(models.includes(out.model));
  } finally { tr.setManagedRouter(null); }
});

test('a model the server invents is never used', async () => {
  tr.setManagedRouter(async () => ({ role: 'coder', tier: 3, modelId: 'evil-model', reason: 'x' }));
  try {
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'write a function', availableModels: models, autoSwitchConfig: noKey });
    assert.ok(models.includes(out.model), out.model);
  } finally { tr.setManagedRouter(null); }
});

test('the user\'s own key wins over the managed router', async () => {
  let called = false;
  tr.setManagedRouter(async () => { called = true; return null; });
  try {
    const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ model: 'deepseek-v4-flash', choices: [{ message: { content: '{"role":"fast","tier":1,"modelId":"gpt-5.5-mini","reason":"greeting"}' } }] }) });
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'hi', availableModels: models, autoSwitchConfig: { source: 'deepseek_api', apiKey: 'sk-test' }, fetchImpl });
    assert.strictEqual(called, false);
    assert.strictEqual(out.source, 'deepseek_api');
  } finally { tr.setManagedRouter(null); }
});

test('the managed router is listed and Local-only turns it off', () => {
  const c = np.CONNECTIONS.find((x) => x.id === 'managedRouter');
  assert.ok(c && c.hosts.includes('akroncode.dev') && /1,200 characters/.test(c.sends));
  assert.strictEqual(np.allowed('managedRouter', { localOnly: true }), false);
  assert.strictEqual(np.allowed('managedRouter', {}), true);
});
