'use strict';
require('./helpers/seal-home');
// Google does not allow its Antigravity plan as the model source of somebody else's agent loop (24 Dec 2026).
const test = require('node:test');
const assert = require('node:assert');
const { createAkronProvider } = require('../electron/swoopdive-host');

const llm = { asked: 0, chatCompletion: async () => { llm.asked++; return { content: 'ok' }; } };
const from = (provider) => createAkronProvider({ env: {}, llm, resolve: async () => ({ provider }) });

test('SwoopDive does not run on a Google Antigravity plan and says what to do instead', async () => {
  for (const p of [{ id: 'g', cliMode: true, transport: 'cli', oauthProvider: 'antigravity', cliId: 'antigravity-cli', model: 'gemini-3.8-flash', baseURL: 'cli://antigravity' }, { id: 'g2', cliMode: true, transport: 'cli', cliId: 'gemini-cli', model: 'gemini-3.8-pro', baseURL: 'cli://gemini' }]) {
    await assert.rejects(from(p).complete({ messages: [{ role: 'user', content: 'hi' }] }), (e) => e.code === 'google_plan' && /another model/.test(e.message) && /Gemini API key/.test(e.message));
  }
  assert.strictEqual(llm.asked, 0, 'nothing reaches the plan');
});

test('a Gemini key and the other plans work as before', async () => {
  const key = { id: 'k', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'x', model: 'gemini-3.8-flash' };
  const claude = { id: 'c', cliMode: true, transport: 'cli', oauthProvider: 'claude', cliId: 'claude-code', model: 'claude-sonnet-5-6', baseURL: 'cli://claude' };
  for (const p of [key, claude]) assert.strictEqual((await from(p).complete({ messages: [{ role: 'user', content: 'hi' }] })).text, 'ok');
});
