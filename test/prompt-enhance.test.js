'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('assert');
const { enhancePrompt, preferredRows, cleanOutput, inBand } = require('../electron/prompt-enhance');

const router = {
  ORCH_PAID_API_PRESETS: [
    { id: 'deepseek', name: 'DeepSeek Official API', baseURL: 'https://api.deepseek.com/v1', models: [{ id: 'deepseek-chat', label: 'DeepSeek Chat', tier: 'heavy' }] },
    { id: 'tokenrouter', name: 'TokenRouter', baseURL: 'https://api.tokenrouter.com/v1', models: [{ id: 'deepseek/deepseek-v4.1-flash-1017', label: 'DeepSeek V4.1 Flash', tier: 'small' }] },
  ],
  resolvePaidProviderApiKey: (row) => (row.id === 'tokenrouter' ? 'tr-key' : ''),
};

test('prefers DeepSeek, then TokenRouter, only when a key exists', () => {
  const rows = preferredRows({ router, settings: {}, secretstore: null });
  assert.deepStrictEqual(rows.map((r) => r.model), ['deepseek/deepseek-v4.1-flash-1017']);
});

test('rewrites with the first preferred row and keeps it clean', async () => {
  const seen = [];
  const llm = {
    normalizeProvider: (r) => r,
    chatWithFailover: async (o) => { seen.push(o.list.map((r) => r.model)); o.onDelta('```\nGoal: add a /api/cities endpoint.\n```', false); },
  };
  const out = await enhancePrompt({ text: 'add cities api', llm, router, settings: {}, buildProviderChain: () => [{ baseURL: 'x', model: 'claude-opus-5-5' }, { baseURL: 'y', model: 'claude-sonnet-5' }] });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.text, 'Goal: add a /api/cities endpoint.');
  assert.deepStrictEqual(seen[0], ['deepseek/deepseek-v4.1-flash-1017', 'claude-sonnet-5']); // Opus is above the band and dropped
});

test('empty and oversized prompts are refused without a model call', async () => {
  const llm = { normalizeProvider: (r) => r, chatWithFailover: async () => { throw new Error('should not be called'); } };
  assert.strictEqual((await enhancePrompt({ text: '  ', llm, router })).ok, false);
  assert.strictEqual((await enhancePrompt({ text: 'x'.repeat(12001), llm, router })).ok, false);
  assert.strictEqual(cleanOutput('Enhanced prompt: do X', 'orig'), 'do X');
  assert.strictEqual(cleanOutput('', 'orig'), 'orig');
});

test('model band: Gemini 3 Flash / DeepSeek V4.1 up to Claude Sonnet 5 only', () => {
  for (const ok of ['deepseek-chat', 'deepseek/deepseek-v4.1-flash-1017', 'gemini-3-flash', 'gemini-3.5-flash-preview', 'claude-sonnet-5', 'claude-sonnet-5-5']) assert.ok(inBand(ok), ok);
  for (const no of ['claude-opus-5-5', 'deepseek-reasoner', 'gemini-2.5-flash', 'gemini-3-flash-lite', 'claude-haiku-5-5', 'gpt-5-mini', 'llama-3.1-8b-instant']) assert.ok(!inBand(no), no);
});

test('an output that echoes the instructions is rejected and the prompt is left alone', async () => {
  const llm = { normalizeProvider: (r) => r, chatWithFailover: async (o) => { o.onDelta('Rewrite the request "what can i do" so it can be executed precisely. Keep the user\'s intent, scope and language exactly.', false); } };
  const out = await enhancePrompt({ text: 'what can i do means inhindoeng', llm, router, settings: {}, buildProviderChain: () => [] });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /unchanged/);
});
