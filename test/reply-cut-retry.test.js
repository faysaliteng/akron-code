'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 9 Dec 2026: a third-party Claude gateway closed every reply after ~60 s ("terminated"), so a
// real project failed every time. Akron now keeps what was written, learns the limit, retries in
// shorter steps and continues from where the reply stopped (electron/reply-cut.js).
process.env.AKRON_REPLY_CUT_MIN_MS = '100';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');

function sseLine(ev) { return 'event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n'; }

function gateway({ cutAfterMs }) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      seen.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sseLine({ type: 'message_start', message: { model: body.model, usage: { input_tokens: 10 } } }));
      res.write(sseLine({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
      if (seen.length === 1) {
        // First reply: some text, a tool call that never finishes, then the gateway hangs up.
        res.write(sseLine({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Writing the server first. ' } }));
        res.write(sseLine({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'Write' } }));
        res.write(sseLine({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"server.js","content":"const http' } }));
        setTimeout(() => res.socket.destroy(), cutAfterMs);
        return;
      }
      res.write(sseLine({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done in short steps.' } }));
      res.write(sseLine({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }));
      res.write(sseLine({ type: 'message_stop' }));
      res.end();
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((r) => srv.close(r)) })));
}

test('a reply the gateway cuts off is continued on the same model, in shorter steps', async () => {
  const llm = require('../electron/llm');
  const g = await gateway({ cutAfterMs: 300 });
  const events = [];
  const shown = [];
  let idx = 0;
  try {
    const out = await llm.chatWithFailover({
      list: [llm.normalizeProvider({ transport: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-api03-z', baseURL: g.base })],
      getIndex: () => idx, setIndex: (i) => { idx = i; },
      messages: [{ role: 'system', content: 'You are Akron Code.' }, { role: 'user', content: 'build the notes app' }],
      onDelta: (t) => shown.push(t),
      emit: (e) => events.push(e),
    });
    assert.strictEqual(g.seen.length, 2, 'one retry after the cut');
    assert.match(out.content, /^Writing the server first\. Done in short steps\.$/, 'the text before the cut is kept and continued');
    assert.ok(!(out.tool_calls || []).some((c) => c.function && /const http$/.test(c.function.arguments)), 'the half-written tool call is dropped');
    const sys2 = JSON.stringify(g.seen[1].system);
    assert.match(sys2, /reply_time_limit/, 'the retry tells the model about the limit');
    assert.match(sys2, /at most ONE file per reply/);
    assert.doesNotMatch(JSON.stringify(g.seen[0].system), /reply_time_limit/, 'nothing was known before the first cut');
    assert.ok(events.some((e) => e.type === 'notice' && /closed the reply after \d+ s/.test(e.text) && /retry 1 of 3/.test(e.text)), 'the chat says what happened');
    const limits = JSON.parse(fs.readFileSync(path.join(process.env.AUTOBOT_HOME, 'reply-limits.json'), 'utf8'));
    const entry = limits[new URL(g.base).host + '|claude-opus-5-5']; // hunt 53: per host and model
    assert.ok(entry && entry.cuts === 1 && entry.provisionalS > 0, 'the cut is remembered for this endpoint and model: ' + JSON.stringify(limits));
  } finally { await g.close(); }
});

test('the next turn on that endpoint gets the short-steps guidance from the start', async () => {
  const llm = require('../electron/llm');
  const rc = require('../electron/reply-cut');
  const g = await gateway({ cutAfterMs: 300 });
  try {
    // Hunt 53: a limit needs two agreeing cuts (one alone is a network blip, not a limit).
    rc.noteCut({ baseURL: g.base, model: 'claude-opus-5-5' }, 61000);
    rc.noteCut({ baseURL: g.base, model: 'claude-opus-5-5' }, 61000);
    g.seen.push({}); // the fake gateway's next answer is a full reply
    let idx = 0;
    await llm.chatWithFailover({
      list: [llm.normalizeProvider({ transport: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-api03-z', baseURL: g.base })],
      getIndex: () => idx, setIndex: (i) => { idx = i; },
      messages: [{ role: 'system', content: 'You are Akron Code.' }, { role: 'user', content: 'next task' }],
      emit: () => {},
    });
    assert.match(JSON.stringify(g.seen[1].system), /closes any single reply that runs longer than about 61 seconds/);
  } finally { await g.close(); }
});

test('a user Stop or an ordinary error is not treated as a cut', () => {
  const rc = require('../electron/reply-cut');
  const ac = new AbortController(); ac.abort();
  assert.strictEqual(rc.isCutError(new TypeError('terminated'), ac.signal), false);
  assert.strictEqual(rc.isCutError(Object.assign(new Error('x'), { name: 'AbortError' })), false);
  assert.strictEqual(rc.isCutError(new Error('LLM 400: bad request')), false);
  assert.strictEqual(rc.isCutError(Object.assign(new TypeError('terminated'), { cause: { code: 'UND_ERR_SOCKET' } })), true);
  assert.strictEqual(rc.noteCut({ baseURL: 'https://x.test' }, 50), 0, 'a cut sooner than the minimum is not learned as a limit');
});

test('the same for an OpenAI-format gateway', async () => {
  const llm = require('../electron/llm');
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push(JSON.parse(raw || '{}'));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish) => res.write('data: ' + JSON.stringify({ id: 'c', model: 'gpt-x', choices: [{ index: 0, delta, finish_reason: finish || null }] }) + '\n\n');
      if (seen.length === 1) { chunk({ content: 'Part one. ' }); setTimeout(() => res.socket.destroy(), 250); return; }
      chunk({ content: 'Part two.' }, 'stop'); res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/v1/`;
  try {
    let idx = 0; const events = [];
    const out = await llm.chatWithFailover({
      list: [llm.normalizeProvider({ model: 'gpt-x', apiKey: 'k-test', baseURL: base })],
      getIndex: () => idx, setIndex: (i) => { idx = i; },
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'go' }],
      emit: (e) => events.push(e),
    });
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(out.content, 'Part one. Part two.');
    assert.match(JSON.stringify(seen[1].messages[0]), /reply_time_limit/);
    assert.ok(events.some((e) => /closed the reply/.test(e.text || '')));
  } finally { await new Promise((r) => srv.close(r)); }
});

// Owner, 9 Dec 11:56: with High thinking a big request was cut at 61 s three times before a word
// was written (the model was still thinking), then sat in "Waiting to retry… transient connection
// issue" for minutes. A cut with nothing written retries with thinking off, and when the retries
// are used up the turn ends with a plain error instead of retrying forever.
test('a reply cut while still thinking retries with thinking off, then gives up plainly', async () => {
  process.env.HELIO_BACKOFF_MS = '0';
  const llm = require('../electron/llm');
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push(JSON.parse(raw || '{}'));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sseLine({ type: 'message_start', message: { usage: { input_tokens: 5 } } }));
      res.write(sseLine({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }));
      res.write(sseLine({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Planning the galaxy…' } }));
      setTimeout(() => res.socket.destroy(), 200);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const events = [];
  let idx = 0;
  const t0 = Date.now();
  try {
    await assert.rejects(llm.chatWithFailover({
      list: [llm.normalizeProvider({ transport: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-api03-z', baseURL: base, reasoningLevel: 'high' })],
      getIndex: () => idx, setIndex: (i) => { idx = i; },
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'make a 3D universe' }],
      emit: (e) => events.push(e),
    }), /closed the connection 4 times before the reply was finished/); // 0.2 s each: no limit on the length of a reply
    assert.strictEqual(seen.length, 4, 'the first try and 3 retries, no endless loop');
    assert.ok(seen[0].thinking, 'the first request thinks as chosen');
    assert.ok(seen.slice(1).every((b) => !b.thinking), 'every retry has thinking off');
    assert.ok(events.some((e) => /before the model had written anything\. Retrying with thinking off/.test(e.text || '')));
    assert.ok(!events.some((e) => e.type === 'status' && e.phase === 'retry'), 'no "waiting to retry" loop');
    assert.ok(Date.now() - t0 < 15000);
  } finally { await new Promise((r) => srv.close(r)); delete process.env.HELIO_BACKOFF_MS; }
});

test('an endpoint with a short limit caps thinking at low from the start', () => {
  const rc = require('../electron/reply-cut');
  rc.noteCut({ baseURL: 'https://short.test' }, 61000);
  assert.strictEqual(rc.shapeForLimit({ baseURL: 'https://short.test', reasoningLevel: 'high' }).reasoningLevel, 'low');
  assert.strictEqual(rc.shapeForLimit({ baseURL: 'https://other.test', reasoningLevel: 'high' }).reasoningLevel, 'high', 'no limit known: unchanged');
  assert.strictEqual(rc.shapeForLimit({ baseURL: 'https://other.test' }, { noThinking: true })._disableThinking, true);
});
