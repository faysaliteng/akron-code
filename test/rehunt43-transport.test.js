'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const pt = require('../electron/providertransport');

const I = pt._internal;
const A = pt.adapters;

/** A local SSE server: `script(bodyJson, n)` returns the list of events (objects) to send for request n. */
async function sseServer(script) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (_) {}
      seen.push(body);
      const events = script(body, seen.length) || [];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const ev of events) res.write(typeof ev === 'string' ? ev : 'data: ' + JSON.stringify(ev) + '\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  return { base, seen, close: () => new Promise((r) => server.close(r)) };
}

async function rejection(p) {
  try { await p; } catch (e) { return e; }
  assert.fail('expected a throw');
}

const noop = () => {};

// ---------------------------------------------------------------------------
// 1. anthropicFinish
// ---------------------------------------------------------------------------
test('anthropicFinish: model_context_window_exceeded and pause_turn are not a finished answer', () => {
  assert.equal(I.anthropicFinish('model_context_window_exceeded'), 'length');
  assert.equal(I.anthropicFinish('pause_turn'), 'length');
  assert.equal(I.anthropicFinish('max_tokens'), 'length');
  assert.equal(I.anthropicFinish('end_turn'), 'stop');
  assert.equal(I.anthropicFinish('tool_use'), 'tool_calls');
  assert.equal(I.anthropicFinish('refusal'), 'content_filter');
});

test('anthropic stream: stop_reason model_context_window_exceeded comes back as length', async () => {
  const srv = await sseServer(() => [
    { type: 'message_start', message: { model: 'claude-x', usage: { input_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } },
    { type: 'message_delta', delta: { stop_reason: 'model_context_window_exceeded' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);
  try {
    const r = await A.anthropic({ transport: 'anthropic', model: 'claude-x', apiKey: 'sk-ant-api-test', baseURL: srv.base }, [{ role: 'user', content: 'hi' }], null, noop);
    assert.equal(r.finish_reason, 'length');
    assert.equal(r.content, 'partial');
  } finally { await srv.close(); }
});

// ---------------------------------------------------------------------------
// 2. geminiFinish
// ---------------------------------------------------------------------------
test('geminiFinish: failed-generation reasons are never "stop"', () => {
  for (const r of ['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS', 'OTHER', 'IMAGE_OTHER', 'MISSING_THOUGHT_SIGNATURE', 'SOMETHING_NEW']) {
    assert.equal(I.geminiAbnormalFinish(r), true, r);
    assert.equal(I.geminiFinish(r, { text: true, toolCalls: false }), 'length', r + ' with text');
    assert.equal(I.geminiFinish(r, { text: false, toolCalls: true }), 'tool_calls', r + ' with tool calls');
    assert.throws(() => I.geminiFinish(r, { text: false, toolCalls: false }), (e) => {
      assert.equal(e.transient, true);
      assert.equal(e.status, 502);
      assert.match(e.message, new RegExp(r));
      return true;
    });
  }
});

test('geminiFinish: STOP / MAX_TOKENS / filter family', () => {
  assert.equal(I.geminiFinish('STOP', { text: false, toolCalls: false }), 'stop');
  assert.equal(I.geminiFinish('FINISH_REASON_UNSPECIFIED', { text: false, toolCalls: false }), 'stop');
  assert.equal(I.geminiFinish(undefined), 'stop');
  assert.equal(I.geminiFinish('MAX_TOKENS'), 'length');
  for (const r of ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'LANGUAGE', 'NO_IMAGE', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'MODEL_ARMOR']) {
    assert.equal(I.geminiFinish(r, { text: false, toolCalls: false }), 'content_filter', r);
    assert.equal(I.geminiAbnormalFinish(r), false, r);
  }
});

function geminiProvider(base) {
  return { transport: 'google', model: 'gemini-test', apiKey: 'AIzaTestKey', baseURL: base + '/v1beta' };
}

test('google stream: MALFORMED_FUNCTION_CALL with nothing produced throws a transient 502', async () => {
  const srv = await sseServer(() => [{ candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] }]);
  try {
    const e = await rejection(A.google(geminiProvider(srv.base), [{ role: 'user', content: 'hi' }], null, noop));
    assert.equal(e.transient, true);
    assert.equal(e.status, 502);
    assert.match(e.message, /MALFORMED_FUNCTION_CALL/);
  } finally { await srv.close(); }
});

test('google stream: OTHER after partial text is length, not stop', async () => {
  const srv = await sseServer(() => [
    { candidates: [{ content: { parts: [{ text: 'Half an ans' }] } }] },
    { candidates: [{ content: { parts: [] }, finishReason: 'OTHER' }] },
  ]);
  try {
    const r = await A.google(geminiProvider(srv.base), [{ role: 'user', content: 'hi' }], null, noop);
    assert.equal(r.finish_reason, 'length');
    assert.equal(r.content, 'Half an ans');
  } finally { await srv.close(); }
});

// ---------------------------------------------------------------------------
// 3. Gemini tool-call ids
// ---------------------------------------------------------------------------
test('geminiToolCallId: unique, valid for every provider, name sanitized', () => {
  const ids = new Set();
  for (let i = 0; i < 200; i++) ids.add(I.geminiToolCallId('read_file'));
  assert.equal(ids.size, 200);
  for (const name of ['read_file', 'mcp.server/tool name', 'x'.repeat(200), '']) {
    const id = I.geminiToolCallId(name);
    assert.match(id, /^[A-Za-z0-9_-]{1,64}$/, id);
    assert.ok(id.startsWith('call_'));
  }
});

test('google stream: id-less functionCalls get ids that do not repeat across requests', async () => {
  const srv = await sseServer(() => [{ candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: { p: 'a' } } }] }, finishReason: 'STOP' }] }]);
  try {
    const r1 = await A.google(geminiProvider(srv.base), [{ role: 'user', content: 'hi' }], null, noop);
    const r2 = await A.google(geminiProvider(srv.base), [{ role: 'user', content: 'hi' }], null, noop);
    assert.equal(r1.finish_reason, 'tool_calls');
    const a = r1.tool_calls[0].id;
    const b = r2.tool_calls[0].id;
    assert.notEqual(a, b);
    assert.match(a, /^call_[a-f0-9]{12}_read_file$/);
    assert.equal(I.sanitizeToolCallId(a, 1), a, 'already a clean id');
  } finally { await srv.close(); }
});

// ---------------------------------------------------------------------------
// 4. toZaiMessages
// ---------------------------------------------------------------------------
test('toZaiMessages: a tool result carries the same sanitized id as its assistant call', () => {
  const out = I.toZaiMessages([
    { role: 'user', content: 'go' },
    { role: 'assistant', content: '', tool_calls: [
      { id: 'call:1/abc', type: 'function', function: { name: 'a', arguments: '{}' } },
      { id: 'call 2', type: 'function', function: { name: 'b', arguments: '{}' } },
    ] },
    { role: 'tool', tool_call_id: 'call:1/abc', content: 'A' },
    { role: 'tool', tool_call_id: 'call 2', content: 'B' },
    { role: 'tool', tool_call_id: 'orphan#id', content: 'C' },
  ]);
  const calls = out[1].tool_calls.map((t) => t.id);
  assert.deepEqual(calls, ['call_1_abc', 'call_2']);
  assert.equal(out[2].tool_call_id, calls[0]);
  assert.equal(out[3].tool_call_id, calls[1]);
  assert.equal(out[4].tool_call_id, 'orphan_id');
});

// ---------------------------------------------------------------------------
// 5. Responses SSE plain `error` event
// ---------------------------------------------------------------------------
function responsesFetch(events) {
  return async () => {
    const text = events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('');
    return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}
function runResponses(events) {
  return I.responsesChat({ label: 'codex', url: 'http://127.0.0.1:9/v1/responses', headers: {}, body: { model: 'm' }, fetchImpl: responsesFetch(events) });
}

test('responses stream: a plain {type:"error"} event throws instead of an empty answer', async () => {
  const e = await rejection(runResponses([
    { type: 'response.output_text.delta', delta: 'hel' },
    { type: 'error', code: 'rate_limit_exceeded', message: 'slow down' },
  ]));
  assert.equal(e.transient, true);
  assert.equal(e.status, 429);
  assert.match(e.message, /slow down/);

  const e2 = await rejection(runResponses([{ type: 'error', code: 'server_error', message: 'boom' }]));
  assert.equal(e2.transient, true);
  assert.match(e2.message, /boom/);

  const e3 = await rejection(runResponses([{ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }]));
  assert.equal(e3.transient, true);
  assert.match(e3.message, /busy/);

  const e4 = await rejection(runResponses([{ type: 'error', code: 'invalid_prompt', message: 'bad' }]));
  assert.notEqual(e4.transient, true);
  assert.equal(e4.code, 'invalid_prompt');
});

// ---------------------------------------------------------------------------
// 6. Responses incomplete_details.reason
// ---------------------------------------------------------------------------
test('responses: incomplete reason maps content_filter vs length', async () => {
  assert.equal(I.responsesIncompleteFinish({ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }), 'content_filter');
  assert.equal(I.responsesIncompleteFinish({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'length');
  assert.equal(I.responsesIncompleteFinish({ status: 'incomplete' }), 'length');
  const r = await runResponses([
    { type: 'response.output_text.delta', delta: 'x' },
    { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] } },
  ]);
  assert.equal(r.finish_reason, 'content_filter');
  const r2 = await runResponses([
    { type: 'response.output_text.delta', delta: 'x' },
    { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] } },
  ]);
  assert.equal(r2.finish_reason, 'length');
});

// ---------------------------------------------------------------------------
// 7. In-stream errors: status and transient computed, real labels
// ---------------------------------------------------------------------------
test('anthropicStreamError: rate_limit_error is transient 429; overloaded/api_error transient; invalid_request not', () => {
  const rl = I.anthropicStreamError({ type: 'error', error: { type: 'rate_limit_error', message: 'slow' } });
  assert.equal(rl.transient, true);
  assert.equal(rl.status, 429);
  assert.match(rl.message, /rate_limit_error: slow/);
  assert.equal(I.anthropicStreamError({ type: 'error', error: { type: 'overloaded_error', message: 'x' } }).transient, true);
  assert.equal(I.anthropicStreamError({ type: 'error', error: { type: 'api_error', message: 'x' } }).transient, true);
  assert.notEqual(I.anthropicStreamError({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } }).transient, true);
});

test('anthropic stream: a mid-stream rate_limit_error is retried (transient 429)', async () => {
  const srv = await sseServer(() => [
    { type: 'message_start', message: { model: 'claude-x' } },
    { type: 'error', error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' } },
  ]);
  try {
    const e = await rejection(A.anthropic({ transport: 'anthropic', model: 'claude-x', apiKey: 'sk-ant-api-test', baseURL: srv.base }, [{ role: 'user', content: 'hi' }], null, noop));
    assert.equal(e.transient, true);
    assert.equal(e.status, 429);
  } finally { await srv.close(); }
});

test('google stream: in-stream error uses the google label and the real status', async () => {
  const srv = await sseServer(() => [{ error: { code: 400, message: 'Request contains an invalid argument.', status: 'INVALID_ARGUMENT' } }]);
  try {
    const e = await rejection(A.google(geminiProvider(srv.base), [{ role: 'user', content: 'hi' }], null, noop));
    assert.doesNotMatch(e.message, /antigravity/i);
    assert.notEqual(e.transient, true);
    assert.equal(e.status, 400);
  } finally { await srv.close(); }
  const srv2 = await sseServer(() => [{ error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }]);
  try {
    const e = await rejection(A.google(geminiProvider(srv2.base), [{ role: 'user', content: 'hi' }], null, noop));
    assert.equal(e.transient, true);
    assert.equal(e.status, 503);
  } finally { await srv2.close(); }
});

test('zai stream: in-stream error is transient only when it should be, with its status', async () => {
  const run = async (error) => {
    const srv = await sseServer(() => [{ error }]);
    try {
      return await rejection(A.zai({ transport: 'zai', model: 'glm-test', apiKey: 'zai-test-key', baseURL: srv.base }, [{ role: 'user', content: 'hi' }], null, noop));
    } finally { await srv.close(); }
  };
  const bad = await run({ code: 400, message: 'invalid parameter' });
  assert.notEqual(bad.transient, true);
  assert.equal(bad.status, 400);
  const rl = await run({ code: 429, message: 'too many requests' });
  assert.equal(rl.transient, true);
  assert.equal(rl.status, 429);
});

// ---------------------------------------------------------------------------
// concatDedupBlocks: only injected copies are dropped
// ---------------------------------------------------------------------------
test('toAnthropicBody keeps two real identical consecutive messages', () => {
  const body = I.toAnthropicBody({ model: 'claude-x' }, [
    { role: 'user', content: 'continue' },
    { role: 'user', content: 'continue' },
  ], [], 4096);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].content.filter((b) => b.type === 'text' && b.text === 'continue').length, 2);

  const body2 = I.toAnthropicBody({ model: 'claude-x' }, [
    { role: 'user', content: 'do it' },
    { role: 'assistant', content: 'Done.' },
    { role: 'assistant', content: 'Done.' },
  ], [], 4096);
  const asst = body2.messages.find((m) => m.role === 'assistant');
  assert.equal(asst.content.filter((b) => b.type === 'text' && b.text === 'Done.').length, 2);
});

test('toAnthropicBody still collapses injected duplicates ([auto-continue], flagged, same message)', () => {
  const nudge = I.toAnthropicBody({ model: 'claude-x' }, [
    { role: 'user', content: '[auto-continue] keep going' },
    { role: 'user', content: '[auto-continue] keep going' },
  ], [], 4096);
  assert.equal(nudge.messages.length, 1);
  assert.equal(nudge.messages[0].content.length, 1);

  const flagged = I.toAnthropicBody({ model: 'claude-x' }, [
    { role: 'user', content: 'hello' },
    { role: 'user', content: 'hello', injected: true },
  ], [], 4096);
  assert.equal(flagged.messages[0].content.length, 1);

  const m = { role: 'user', content: 'same object' };
  const same = I.toAnthropicBody({ model: 'claude-x' }, [m, m], [], 4096);
  assert.equal(same.messages[0].content.length, 1);

  const byId = I.toAnthropicBody({ model: 'claude-x' }, [
    { role: 'user', content: 'x', id: 'u1' },
    { role: 'user', content: 'x', id: 'u1' },
  ], [], 4096);
  assert.equal(byId.messages[0].content.length, 1);
});

test('concatDedupBlocks: the same block object is dropped, equal text from different blocks is kept', () => {
  const b = { type: 'text', text: 'a' };
  assert.equal(I.concatDedupBlocks([b], [b]).length, 1);
  assert.equal(I.concatDedupBlocks([{ type: 'text', text: 'a' }], [{ type: 'text', text: 'a' }]).length, 2);
});
