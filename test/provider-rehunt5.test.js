'use strict';
require('./helpers/seal-home');
// Re-hunt 5: a 200 reply that is really an error body, and a stream that ends cleanly without its closing
// event, must never come back as a finished (blank or truncated) assistant turn. Throwaway 127.0.0.1 servers.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const t = require('../electron/providertransport');

function serve(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => handler(req, res));
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      base: 'http://127.0.0.1:' + srv.address().port,
      close: () => new Promise((r) => { try { srv.closeAllConnections(); } catch (_) {} srv.close(r); }),
    }));
  });
}
const sseOf = (events, tail = '') => (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(events.map((e) => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n').join('') + tail);
};
const jsonOf = (obj, raw) => (req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(raw !== undefined ? raw : JSON.stringify(obj));
};
const MSGS = [{ role: 'user', content: 'go' }];
const PROVIDERS = {
  anthropic: (b) => ({ transport: 'anthropic', model: 'claude-sonnet-4-5', apiKey: 'sk-ant-api03-z', baseURL: b }),
  codex: (b) => ({ transport: 'codex', model: 'gpt-5-codex', apiKey: 'sk-proj-test', baseURL: b + '/v1' }),
  google: (b) => ({ transport: 'google', model: 'gemini-3-pro', apiKey: 'AIzaTestKey', baseURL: b + '/v1beta' }),
  zai: (b) => ({ transport: 'zai', model: 'glm-5', apiKey: 'zai-test', baseURL: b }),
};
async function run(name, handler) {
  const s = await serve(handler);
  const deltas = [];
  try {
    return await t.chatCompletion(PROVIDERS[name](s.base), MSGS, null, (d, r) => { if (!r) deltas.push(d); });
  } finally { await s.close(); }
}
const rejectsWith = (p, check) => assert.rejects(p, check);

const ERROR_BODIES = {
  anthropic: [
    [{ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, true],
    [{ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }, false],
  ],
  codex: [
    [{ error: { type: 'server_error', code: 'server_error', message: 'The server had an error' } }, true],
    [{ error: { type: 'invalid_request_error', message: 'bad input' } }, false],
  ],
  google: [
    [{ error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }, true],
    [{ error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT' } }, false],
  ],
  zai: [
    [{ error: { code: 'rate_limit', message: 'Too many requests' } }, true],
    [{ error: { code: '1210', message: 'Invalid API parameter' } }, false],
  ],
};
for (const name of Object.keys(ERROR_BODIES)) {
  test(`${name}: HTTP 200 with a JSON error body rejects, transient only for overload-like errors`, async () => {
    for (const [body, transient] of ERROR_BODIES[name]) {
      await rejectsWith(run(name, jsonOf(body)), (e) => {
        assert.equal(!!e.transient, transient, JSON.stringify(body));
        return true;
      });
    }
  });
  test(`${name}: HTTP 200 with an unreadable body rejects with an excerpt`, async () => {
    await rejectsWith(run(name, jsonOf(null, '{"choices": [ Bad gateway from proxy')), (e) => {
      assert.match(e.message, /not readable JSON.*Bad gateway from proxy/);
      assert.equal(e.transient, true);
      return true;
    });
  });
  test(`${name}: HTTP 200 with an HTML page rejects as transient`, async () => {
    await rejectsWith(run(name, jsonOf(null, '<html>Bad gateway</html>')), (e) => e.transient === true);
  });
}

const isCut = (e) => { assert.ok(e.replyCut, 'is a cut error: ' + e.message); assert.equal(e.transient, true); return true; };

const STREAMS = {
  anthropic: {
    midText: [
      { type: 'message_start', message: { usage: { input_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half a sent' } },
    ],
    midTool: [
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'Write' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.txt","cont' } },
    ],
    full: [
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu2', name: 'Write' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.txt"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ],
  },
  codex: {
    midText: [{ type: 'response.output_text.delta', delta: 'Half a sent' }],
    midTool: [
      { type: 'response.output_item.added', item: { type: 'function_call', id: 'fc1', name: 'Write', call_id: 'c1' } },
      { type: 'response.function_call_arguments.delta', item_id: 'fc1', delta: '{"path":"a.txt","cont' },
    ],
    full: [
      { type: 'response.output_text.delta', delta: 'Done.' },
      { type: 'response.output_item.added', item: { type: 'function_call', id: 'fc2', name: 'Write', call_id: 'c2' } },
      { type: 'response.function_call_arguments.delta', item_id: 'fc2', delta: '{"path":"a.txt"}' },
      { type: 'response.completed', response: {} },
    ],
  },
  google: {
    midText: [{ candidates: [{ content: { parts: [{ text: 'Half a sent' }] } }] }],
    // Gemini sends function calls whole, so a tool cut shows as a stream that never finishes after one.
    midTool: [{ candidates: [{ content: { parts: [{ functionCall: { name: 'Write', args: { path: 'a.txt' } } }] } }] }],
    full: [
      { candidates: [{ content: { parts: [{ text: 'Done.' }] } }] },
      { candidates: [{ content: { parts: [{ functionCall: { name: 'Write', args: { path: 'a.txt' } } }] }, finishReason: 'STOP' }] },
    ],
  },
  zai: {
    midText: [{ choices: [{ delta: { content: 'Half a sent' } }] }],
    midTool: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Write', arguments: '{"path":"a.txt","cont' } }] } }] }],
    full: [
      { choices: [{ delta: { content: 'Done.' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'Write', arguments: '{"path":"a.txt"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ],
  },
};
for (const name of Object.keys(STREAMS)) {
  const S = STREAMS[name];
  test(`${name}: EOF mid-text is a cut error that keeps the written text`, async () => {
    await rejectsWith(run(name, sseOf(S.midText)), (e) => { isCut(e); assert.equal(e.partialContent, 'Half a sent'); return true; });
  });
  test(`${name}: EOF mid-tool-call never returns a tool call`, async () => {
    await rejectsWith(run(name, sseOf(S.midTool)), isCut);
  });
  test(`${name}: a complete stream still succeeds`, async () => {
    const m = await run(name, sseOf(S.full));
    assert.equal(m.content, 'Done.');
    assert.equal(m.tool_calls.length, 1);
    assert.deepEqual(JSON.parse(m.tool_calls[0].function.arguments), { path: 'a.txt' });
  });
}

test('zai: [DONE] alone counts as the closing event', async () => {
  const m = await run('zai', sseOf([{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]']));
  assert.equal(m.content, 'ok');
  assert.equal(m.finish_reason, 'stop');
});
test('codex: response.incomplete counts as the closing event', async () => {
  const m = await run('codex', sseOf([{ type: 'response.output_text.delta', delta: 'cut by limit' }, { type: 'response.incomplete', response: { status: 'incomplete' } }]));
  assert.equal(m.finish_reason, 'length');
});
test('google: a blocked prompt counts as the closing event', async () => {
  const m = await run('google', sseOf([{ promptFeedback: { blockReason: 'SAFETY' } }]));
  assert.equal(m.finish_reason, 'content_filter');
});
test('non-SSE JSON replies that carry content still succeed', async () => {
  const a = await run('anthropic', jsonOf({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }));
  assert.equal(a.content, 'hi');
  const z = await run('zai', jsonOf({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] }));
  assert.equal(z.content, 'hi');
  const g = await run('google', jsonOf({ candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }] }));
  assert.equal(g.content, 'hi');
});
