'use strict';
// A smoke test against a real OpenAI-compatible server. It runs only when the environment names one:
//   DEEPDIVE_LIVE_BASE_URL   e.g. https://<your-server>/v1
//   DEEPDIVE_LIVE_API_KEY    read into the environment at run time (never written into a file or this test)
//   DEEPDIVE_LIVE_MODELS     comma-separated model ids (default: the server's first)
// Without them every case is skipped. The key is read before the seal strips secrets from the environment.
const LIVE = { base: process.env.DEEPDIVE_LIVE_BASE_URL || '', key: process.env.DEEPDIVE_LIVE_API_KEY || '', models: String(process.env.DEEPDIVE_LIVE_MODELS || '').split(',').map((s) => s.trim()).filter(Boolean) };
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const P = require('../providers');
const planner = require('../src/planner');

const skip = !LIVE.base || !LIVE.key;

test('live provider: one planner turn per model answers with parseable commands in under 15 s', { skip: skip && 'DEEPDIVE_LIVE_BASE_URL / DEEPDIVE_LIVE_API_KEY not set' }, async () => {
  const models = LIVE.models.length ? LIVE.models : ['default'];
  const view = ['app: Calculator', '[e1] button "1"', '[e2] button "2"', '[e3] button "+"', '[e4] button "="', '[e5] static text "0"'].join('\n');
  const system = planner.systemPrompt ? planner.systemPrompt({}) : 'Answer with one command per line from: press "Label", type "text", key combo, look, done "text".';
  for (const model of models) {
    const p = P.createProvider({ kind: 'openai-compatible', baseUrl: LIVE.base, apiKey: LIVE.key, model, timeoutMs: 15000 });
    const t0 = Date.now();
    const r = await p.complete({ messages: [{ role: 'system', content: system }, { role: 'user', content: `Task: add 1 and 2.\n\nView:\n${view}` }], maxTokens: 120 });
    const ms = Date.now() - t0;
    const lines = r.text.split('\n').map((l) => l.trim()).filter(Boolean);
    const parsed = lines.map((l) => planner.parseLine(l)).filter(Boolean);
    assert.ok(parsed.length >= 1, `${model}: no command parsed from ${JSON.stringify(r.text.slice(0, 200))}`);
    assert.ok(ms < 15000, `${model}: ${ms} ms`);
    // Printed for the report: model, time, commands — never the key.
    console.log(`[live] ${model}: ${ms} ms, ${parsed.length} command(s): ${parsed.map((c) => c.cmd + (c.label ? ` "${c.label}"` : c.id ? ` ${c.id}` : '')).join(' | ')}`);
  }
});
