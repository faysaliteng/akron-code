'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What may go to Akron's own server: small talk with the last few lines, and the last message with
// its reply for the recap (privacy policy, Settings > Network & Privacy). Until 1.9.1 the short texts of /compact,
// side questions, /btw, /advisor, history questions, memory curation, learned skills and reviews went
// there too when the person was signed in, and came back as small talk.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const llm = require('../electron/llm');
const lane = require('../electron/helper-lane');
const tiny = require('../electron/akron-tiny');

test('no helper text reaches Akron Tiny, whatever the feature: the chosen model answers', async (t) => {
  const cliRunner = require('../electron/cli-runner');
  const sent = []; let model = 0;
  t.mock.method(cliRunner, 'runCliTurn', async (o) => { model += 1; return { role: 'assistant', content: 'from the chosen model', tool_calls: [], finish_reason: 'stop', model: o.provider.model, usage: {} }; });
  t.mock.method(tiny, 'isReady', () => true);
  t.mock.method(tiny, 'chat', async (m) => { sent.push(m); return { role: 'assistant', content: 'Hi! How can I help?', model: 'Akron Tiny', usage: {} }; });
  const row = llm.normalizeProvider({ oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' });
  const names = Object.keys(lane.FEATURES);
  for (const feature of names) {
    const r = await lane.run({ feature, rows: [row], messages: [{ role: 'system', content: 'Summarize.' }, { role: 'user', content: 'const answer = 42; // our code' }] });
    assert.equal(r.content, 'from the chosen model', feature);
  }
  const once = await llm.chatOnce({ provider: row, messages: [{ role: 'user', content: 'our chat' }], maxTokens: 50 });
  assert.equal(once.content, 'from the chosen model');
  assert.equal(sent.length, 0);
  assert.equal(model, names.length + 1);
});

test('SwoopDive never asks it about a step: no fast tier unless the person saved one', async () => {
  const host = require('../electron/swoopdive-host');
  assert.equal(await host.fastProviderFor({ settings: {} }), null);
  const own = await host.fastProviderFor({ settings: { deepdiveFast: { model: 'small', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k' } } });
  assert.equal(own.model, 'small');
});

test('only two places ask the small model: the chat loop for small talk, and the recap', () => {
  const asks = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js') && e.name !== 'akron-tiny.js') { const s = fs.readFileSync(p, 'utf8'); if (/akron-tiny'\)/.test(s) && /\b(?:tiny|akronTiny)\.(?:chat|recap|complete)\(/.test(s)) asks.push(path.relative(ROOT, p).split(path.sep).join('/')); } } };
  walk(path.join(ROOT, 'electron'));
  assert.deepEqual(asks.sort(), ['electron/agent-loop.js', 'electron/ipc/ipc-features.js', 'electron/llm.js']);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'llm.js'), 'utf8'), /if \(opts\.localModel === true && opts\.leanTurn === true/);
});
