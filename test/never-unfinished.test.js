'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "Never unfinished": a provider that runs out of quota / credit or dies in the
// MIDDLE of a reply hands the rest of the reply to the next model, which continues
// from where the text stopped (no restart, no duplicate, no truncated answer).
process.env.HELIO_BACKOFF_MS = '20';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const gate = require('../electron/provider-gate');
const llm = require('../electron/llm');

let bodies = [];
const sse = (res, chunks) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write('data: ' + JSON.stringify(c) + '\n\n');
};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const j = JSON.parse(body || '{}');
    bodies.push({ url: req.url, body: j });
    const model = j.model || 'm';
    if (req.url.startsWith('/quota-mid/')) {
      // Streams half an answer, then the gateway reports the quota is gone.
      sse(res, [
        { model, choices: [{ delta: { role: 'assistant', content: 'Rivers carve valleys by ' } }] },
        { error: { code: 429, message: 'You exceeded your current quota' } },
      ]);
      return res.end();
    }
    if (req.url.startsWith('/length/')) {
      const first = !j.messages.some((m) => m.role === 'assistant');
      sse(res, first
        ? [{ model, choices: [{ delta: { role: 'assistant', content: 'Part one, ' } }] }, { model, choices: [{ delta: {}, finish_reason: 'length' }] }]
        : [{ model, choices: [{ delta: { role: 'assistant', content: 'part two.' } }] }, { model, choices: [{ delta: {}, finish_reason: 'stop' }] }]);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    sse(res, [
      { model, choices: [{ delta: { role: 'assistant', content: 'eroding rock over time.' } }] },
      { model, choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
let base = '';
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + server.address().port; });
test.after(() => server.close());
test.beforeEach(() => { gate.reset(); bodies = []; });

test('quota runs out mid-reply: the next model finishes the same reply from where it stopped', async () => {
  const events = [];
  let shown = '';
  const msg = await llm.chatWithFailover({
    list: [
      { baseURL: base + '/quota-mid/v1', apiKey: 'k1', model: 'model-a' },
      { baseURL: base + '/live/v1', apiKey: 'k2', model: 'model-b' },
    ],
    getIndex: () => 0, setIndex: () => {},
    messages: [{ role: 'user', content: 'How do rivers carve valleys?' }],
    onDelta: (d) => { shown += d; },
    emit: (e) => events.push(e),
    maxTokens: 64,
  });
  assert.strictEqual(msg.content, 'Rivers carve valleys by eroding rock over time.', 'the final answer is the cut-off text + its continuation, once');
  assert.strictEqual(shown, 'Rivers carve valleys by eroding rock over time.', 'what the user saw has no restart or duplicate');
  const second = bodies.find((b) => b.url.startsWith('/live/'));
  assert.ok(second, 'the next model was asked');
  const msgs = second.body.messages;
  assert.strictEqual(msgs[msgs.length - 2].role, 'assistant');
  assert.strictEqual(msgs[msgs.length - 2].content, 'Rivers carve valleys by ');
  assert.match(msgs[msgs.length - 1].content, /Continue it exactly from its last character/);
  assert.ok(events.some((e) => e.type === 'notice' && /stopped in the middle of the reply/.test(e.text)));
});
