'use strict';
require('./helpers/seal-home');
// Hunt 53: transport fixes in providertransport.js, llm.js, llm-helpers.js and usage-estimator.js.
// Every provider here is a fake: global.fetch is stubbed per test, no request leaves this process,
// no key is real, and the sealed home keeps plan-usage.json out of the owner's ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pt = require('../electron/providertransport');
const llm = require('../electron/llm');
const { parseArgs } = require('../electron/llm-helpers');
const usageEstimator = require('../electron/usage-estimator');
const planUsage = require('../electron/plan-usage');

const I = pt._internal;
const noop = () => {};
const realFetch = global.fetch;

/** A Response whose body is the given chunks, sent one read per chunk (optionally with a delay). */
function chunkedResponse(chunks, { status = 200, headers = {}, delayMs = 0 } = {}) {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream({
    async pull(c) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (i >= chunks.length) { c.close(); return; }
      c.enqueue(enc.encode(chunks[i++]));
    },
  });
  return new Response(body, { status, headers });
}
/** A stream that never ends: `first` once, then `filler` every `everyMs`. */
function endlessResponse(first, filler, everyMs, headers = {}) {
  const enc = new TextEncoder();
  let sentFirst = false;
  const body = new ReadableStream({
    async pull(c) {
      if (!sentFirst) { sentFirst = true; if (first) { c.enqueue(enc.encode(first)); return; } }
      await new Promise((r) => setTimeout(r, everyMs));
      c.enqueue(enc.encode(filler));
    },
  });
  return new Response(body, { status: 200, headers });
}
async function rejection(p) {
  try { await p; } catch (e) { return e; }
  assert.fail('expected a throw');
}
function withFetch(fn) {
  return async (t) => {
    try { await fn(t); } finally { global.fetch = realFetch; }
  };
}
const sse = (events) => events.map((e) => (typeof e === 'string' ? e : 'data: ' + JSON.stringify(e) + '\n\n')).join('');

// ---------------------------------------------------------------------------
// 1. Anthropic 429: a proper httpError, never a ReferenceError; the allowance hint is a courtesy
// ---------------------------------------------------------------------------
test('item 1: an Anthropic 429 throws an httpError with status 429 (no ReferenceError), rate-limit classified', withFetch(async () => {
  global.fetch = async () => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"Rate limit reached"}}', {
    status: 429, headers: { 'content-type': 'application/json', 'retry-after': '7' },
  });
  const provider = { transport: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant-api03-test-not-a-real-key' };
  const err = await rejection(pt.chatCompletion(provider, [{ role: 'user', content: 'hi' }], null, noop));
  assert.ok(!(err instanceof ReferenceError), 'ReferenceError leaked: ' + err.message);
  assert.equal(err.status, 429);
  assert.equal(err.transport, 'anthropic');
  assert.equal(err.retryAfterMs, 7000);
  assert.ok(llm.isRateLimitError(err), 'must classify as a rate limit: ' + err.message);
  assert.equal(err.hint, undefined, 'an API-key row has no plan allowance to report');
}));

test('item 1: claudeAllowanceHint reads the official CLI figures kept by plan-usage.js and never throws', () => {
  const file = planUsage.file();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const resetAt = Date.now() + 40 * 60000;
  fs.writeFileSync(file, JSON.stringify([
    { account: 'claude:acct', label: 'claude', windows: [
      { name: '5-hour', key: 'five_hour', used: 1, resetAtMs: resetAt, status: 'rejected' },
      { name: 'weekly', key: 'seven_day', used: 0.42, resetAtMs: resetAt + 86400000, status: '' },
    ], status: 'rejected', at: Date.now() },
  ]));
  const hint = I.claudeAllowanceHint({ oauthProvider: 'claude:acct', model: 'claude-sonnet-4-6' });
  assert.match(hint, /the Claude plan's 5-hour allowance is 100% used \(resets .*in 40 min\)/);
  assert.match(hint, /send this request again after the reset/);
  // A window under its limit names the fullest window and no "send again" tail.
  fs.writeFileSync(file, JSON.stringify([{ account: 'claude:acct', windows: [{ name: 'weekly', key: 'seven_day', used: 0.42, resetAtMs: resetAt, status: '' }], at: Date.now() }]));
  assert.match(I.claudeAllowanceHint({ oauthProvider: 'claude:acct' }), /weekly allowance is 42% used/);
  // Not a Claude subscription row: nothing to say.
  assert.equal(I.claudeAllowanceHint({ transport: 'anthropic', apiKey: 'sk-ant-api03-x' }), '');
  assert.equal(I.claudeAllowanceHint({ oauthProvider: 'chatgpt:acct' }), '');
  assert.equal(I.claudeAllowanceHint(null), '');
  // A corrupt store never throws.
  fs.writeFileSync(file, '{not json');
  assert.equal(I.claudeAllowanceHint({ oauthProvider: 'claude:acct' }), '');
  fs.rmSync(file, { force: true });
});

test('item 1: when the allowance is known, the 429 carries the hint and is hopeless to retry', withFetch(async () => {
  const file = planUsage.file();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([{ account: 'claude:acct', windows: [{ name: '5-hour', key: 'five_hour', used: 1, resetAtMs: Date.now() + 600000, status: 'rejected' }], at: Date.now() }]));
  global.fetch = async () => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"Rate limit reached"}}', { status: 429 });
  // An explicit official key beside the subscription id passes the CLI-only guard; the 429 then reads the plan figures.
  const provider = { transport: 'anthropic', model: 'claude-sonnet-4-6', oauthProvider: 'claude:acct', apiKey: 'sk-ant-api03-test-not-a-real-key' };
  const err = await rejection(pt.chatCompletion(provider, [{ role: 'user', content: 'hi' }], null, noop));
  assert.equal(err.status, 429);
  assert.match(String(err.hint), /5-hour allowance is 100% used/);
  assert.equal(err.retryHopeless, true);
  fs.rmSync(file, { force: true });
}));

// ---------------------------------------------------------------------------
// 2. Gemini usage: cached tokens counted once
// ---------------------------------------------------------------------------
test('item 2: Gemini cached prompt tokens are counted once by the meter', withFetch(async () => {
  global.fetch = async () => new Response(JSON.stringify({
    candidates: [{ content: { role: 'model', parts: [{ text: 'hello' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount: 20, totalTokenCount: 1020 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const provider = { transport: 'google', model: 'gemini-2.5-flash', apiKey: 'test-not-a-real-key' };
  const msg = await pt.chatCompletion(provider, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(msg.usage.input_tokens, 400, 'input_tokens is the uncached tail');
  assert.equal(msg.usage.cache_read_input_tokens, 600);
  const n = usageEstimator.normalizeCallUsage(msg.usage);
  assert.equal(n.prompt_tokens, 1000, 'the whole prompt, cached part included, once');
  assert.equal(n.cache_read_input_tokens, 600);
  assert.equal(n.total_tokens, 1020);
}));

test('item 2: a cached count larger than the prompt count never goes negative', withFetch(async () => {
  global.fetch = async () => new Response(JSON.stringify({
    candidates: [{ content: { role: 'model', parts: [{ text: 'x' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 150, candidatesTokenCount: 1, totalTokenCount: 101 },
  }), { status: 200 });
  const msg = await pt.chatCompletion({ transport: 'google', model: 'gemini-2.5-flash', apiKey: 'test-not-a-real-key' }, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(msg.usage.input_tokens, 0);
  assert.equal(msg.usage.cache_read_input_tokens, 150);
}));

// ---------------------------------------------------------------------------
// 3. parseArgs: unwrap a model mistake, keep a genuine `input` parameter
// ---------------------------------------------------------------------------
test('item 3: a tool whose only parameter is `input` keeps its arguments', () => {
  const schema = { type: 'object', properties: { input: { type: 'object' } }, required: ['input'] };
  const raw = '{"input":{"query":"cats","limit":3}}';
  assert.deepEqual(parseArgs(raw, schema), { input: { query: 'cats', limit: 3 } });
  // Without a schema an object under input / parameters / args is never unwrapped either.
  assert.deepEqual(parseArgs(raw), { input: { query: 'cats', limit: 3 } });
  assert.deepEqual(parseArgs('{"parameters":{"a":1}}'), { parameters: { a: 1 } });
  assert.deepEqual(parseArgs('{"args":{"a":1}}'), { args: { a: 1 } });
  // A schema that declares `arguments` keeps that too.
  assert.deepEqual(parseArgs('{"arguments":{"a":1}}', { properties: { arguments: { type: 'object' } } }), { arguments: { a: 1 } });
});

test('item 3: clear envelopes are still unwrapped', () => {
  // The OpenAI field name wrapped around the object (the shape the older test already relied on).
  assert.deepEqual(parseArgs('{"arguments":{"file_path":"/tmp/b"}}'), { file_path: '/tmp/b' });
  // Double-encoded arguments under any wrapper key.
  assert.deepEqual(parseArgs('{"input":"{\\"file_path\\":\\"/tmp/c\\"}"}'), { file_path: '/tmp/c' });
  // A whole tool call pasted as the arguments.
  assert.deepEqual(parseArgs('{"function":{"name":"Write","arguments":"{\\"file_path\\":\\"/tmp/d\\"}"}}'), { file_path: '/tmp/d' });
  assert.deepEqual(parseArgs('{"function":{"name":"Write","arguments":{"file_path":"/tmp/e"}}}'), { file_path: '/tmp/e' });
  // With a schema that has no such property, an object under `input` is the mistake and is unwrapped.
  const schema = { properties: { file_path: { type: 'string' }, content: { type: 'string' } } };
  assert.deepEqual(parseArgs('{"input":{"file_path":"/tmp/f","content":"x"}}', schema), { file_path: '/tmp/f', content: 'x' });
  // A one-key object whose key is not a wrapper name is untouched.
  assert.deepEqual(parseArgs('{"command":"ls"}'), { command: 'ls' });
});

// ---------------------------------------------------------------------------
// 4. OpenAI-compatible path: SSE decided by the body, not the content-type
// ---------------------------------------------------------------------------
const compat = { baseURL: 'http://198.51.100.7/v1/', model: 'test-model', apiKey: 'test-not-a-real-key' };
const compatEvents = [
  { id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'Hel' } }] },
  { id: 'c1', choices: [{ index: 0, delta: { content: 'lo' } }] },
  { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
  'data: [DONE]\n\n',
];

test('item 4: data: frames served as text/plain are streamed, not parsed as JSON', withFetch(async () => {
  global.fetch = async () => chunkedResponse([sse(compatEvents)], { headers: { 'content-type': 'text/plain' } });
  const msg = await llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(msg.content, 'Hello');
  assert.equal(msg.finish_reason, 'stop');
}));

test('item 4: data: frames with no content-type at all are streamed too', withFetch(async () => {
  global.fetch = async () => chunkedResponse(['\n\n', sse(compatEvents)]);
  const msg = await llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(msg.content, 'Hello');
}));

test('item 4: a JSON body labelled text/event-stream is still read as one reply', withFetch(async () => {
  const json = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'one shot' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2 } });
  global.fetch = async () => chunkedResponse([json], { headers: { 'content-type': 'text/event-stream' } });
  const msg = await llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(msg.content, 'one shot');
}));

test('item 4: a 200 whose body is neither SSE nor JSON is a transient 502, not a SyntaxError', withFetch(async () => {
  global.fetch = async () => chunkedResponse(['<html>gateway hiccup</html>'], { headers: { 'content-type': 'text/html' } });
  const err = await rejection(llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop));
  assert.ok(!(err instanceof SyntaxError), 'SyntaxError leaked: ' + err.message);
  assert.equal(err.status, 502);
  assert.equal(err.transient, true);
}));

// ---------------------------------------------------------------------------
// 5. openStream sniffing: leading whitespace and comment lines decide nothing
// ---------------------------------------------------------------------------
test('item 5: a first chunk of newlines does not make the SSE body read as JSON', async () => {
  const opened = await I.openStream(chunkedResponse(['\n\n', 'data: {"a":1}\n\n', 'data: {"a":2}\n\n']));
  assert.equal(opened.isSse, true);
  const got = [];
  for await (const ev of pt.sseEvents(opened.stream)) got.push(ev);
  assert.deepEqual(got, [{ a: 1 }, { a: 2 }], 'the kept-alive chunk and the first event are both replayed');
});

test('item 5: a leading comment line is skipped and the real first bytes decide', async () => {
  const asJson = await I.openStream(chunkedResponse([': keep-alive\n\n', '{"choices":[]}']));
  assert.equal(asJson.isSse, false);
  assert.equal(await new Response(asJson.stream).text(), ': keep-alive\n\n{"choices":[]}');
  const asSse = await I.openStream(chunkedResponse([': ping\n', '\n', 'event: message\ndata: {"b":1}\n\n']));
  assert.equal(asSse.isSse, true);
  const onlyWhitespace = await I.openStream(chunkedResponse(['\n', '  \n']));
  assert.equal(onlyWhitespace.empty, true);
  assert.equal(I.sniffBodyKind('\uFEFF  \n: c\n'), '');
  assert.equal(I.sniffBodyKind(': c\ndata: {}'), 'sse');
  assert.equal(I.sniffBodyKind('\n\n[1]'), 'json');
  assert.equal(I.sniffBodyKind('<html>'), 'sse');
});

// ---------------------------------------------------------------------------
// 6. OpenAI-compatible SSE: a clean EOF without finish_reason or [DONE] is a cut reply
// ---------------------------------------------------------------------------
test('item 6: partial text with a clean EOF and no finish_reason is thrown as a cut reply', withFetch(async () => {
  global.fetch = async () => chunkedResponse([sse([
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello, the answer is' } }] },
  ])], { headers: { 'content-type': 'text/event-stream' } });
  const err = await rejection(llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop));
  assert.equal(err.transient, true);
  assert.equal(err.partialContent, 'Hello, the answer is');
  assert.ok(err.replyCut, 'marked as a cut reply like the transports: ' + err.message);
}));

test('item 6: [DONE] alone, or a finish_reason alone, still completes the reply', withFetch(async () => {
  global.fetch = async () => chunkedResponse([sse([{ choices: [{ index: 0, delta: { content: 'done by sentinel' } }] }, 'data: [DONE]\n\n'])], { headers: { 'content-type': 'text/event-stream' } });
  assert.equal((await llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop)).content, 'done by sentinel');
  global.fetch = async () => chunkedResponse([sse([{ choices: [{ index: 0, delta: { content: 'done by reason' }, finish_reason: 'stop' }] }])], { headers: { 'content-type': 'text/event-stream' } });
  assert.equal((await llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop)).content, 'done by reason');
}));

// ---------------------------------------------------------------------------
// 7. Z.ai tool calls without an id get unique ids
// ---------------------------------------------------------------------------
test('item 7: a streamed Z.ai tool call without an id gets a fresh unique id each turn', withFetch(async () => {
  const turn = () => chunkedResponse([sse([
    { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, function: { name: 'Read', arguments: '{"file_path":"/tmp/a"}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    'data: [DONE]\n\n',
  ])], { headers: { 'content-type': 'text/event-stream' } });
  global.fetch = async () => turn();
  const provider = { transport: 'zai', model: 'glm-4.6', apiKey: 'test-not-a-real-key' };
  const a = await pt.chatCompletion(provider, [{ role: 'user', content: 'hi' }], null, noop);
  const b = await pt.chatCompletion(provider, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(a.tool_calls.length, 1);
  assert.notEqual(a.tool_calls[0].id, 'toolu_akron_1');
  assert.notEqual(a.tool_calls[0].id, b.tool_calls[0].id, 'two turns, two ids');
  assert.match(a.tool_calls[0].id, /^call_[a-f0-9]{12}_Read$/);
}));

test('item 7: history tool calls without ids are sent to Z.ai with distinct ids', () => {
  const wire = I.toZaiMessages([
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'Read', arguments: '{}' } }] },
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'Read', arguments: '{}' } }] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'call_keep', type: 'function', function: { name: 'Read', arguments: '{}' } }] },
  ]);
  const ids = wire.filter((m) => m.role === 'assistant').map((m) => m.tool_calls[0].id);
  assert.equal(new Set(ids).size, 3, 'no duplicate ids: ' + ids.join(','));
  assert.ok(!ids.includes('toolu_akron_1'));
  assert.equal(ids[2], 'call_keep');
});

// ---------------------------------------------------------------------------
// 8. Keep-alive traffic does not reset the stall timer; an overall cap ends any stream
// ---------------------------------------------------------------------------
test('item 8: sseChunkCarriesData tells pings and comments from reply bytes', () => {
  assert.equal(pt.sseChunkCarriesData(': keep-alive\n\n'), false);
  assert.equal(pt.sseChunkCarriesData('event: ping\ndata: {"type": "ping"}\n\n'), false);
  assert.equal(pt.sseChunkCarriesData('\n\n'), false);
  assert.equal(pt.sseChunkCarriesData('id: 7\nretry: 3000\n'), false);
  assert.equal(pt.sseChunkCarriesData('data: {"type":"content_block_delta"}\n\n'), true);
  assert.equal(pt.sseChunkCarriesData('{"choices":[]}'), true);
  assert.equal(pt.sseChunkCarriesData('event: ping\ndata: {"x":1}\n'), true);
});

test('item 8: a stream that only pings after its first event ends with a stall error', async () => {
  const prev = process.env.HELIO_STREAM_STALL_MS;
  process.env.HELIO_STREAM_STALL_MS = '250';
  try {
    const opened = await I.openStream(endlessResponse('data: {"a":1}\n\n', 'event: ping\ndata: {"type": "ping"}\n\n', 30));
    assert.equal(opened.isSse, true);
    const started = Date.now();
    const err = await rejection((async () => { for await (const ev of pt.sseEvents(opened.stream)) { void ev; } })());
    assert.match(err.message, /stalled/);
    assert.equal(err.transient, true);
    assert.ok(Date.now() - started < 2000, 'ended by the stall timer, not by luck');
  } finally {
    if (prev === undefined) delete process.env.HELIO_STREAM_STALL_MS; else process.env.HELIO_STREAM_STALL_MS = prev;
  }
});

test('item 8: a stream of comments before any event is bounded by the stall timer too', async () => {
  const prev = process.env.HELIO_STREAM_STALL_MS;
  process.env.HELIO_STREAM_STALL_MS = '250';
  try {
    const err = await rejection(I.openStream(endlessResponse('', ': keep-alive\n\n', 30)));
    assert.match(err.message, /stalled/);
  } finally {
    if (prev === undefined) delete process.env.HELIO_STREAM_STALL_MS; else process.env.HELIO_STREAM_STALL_MS = prev;
  }
});

test('item 8: the overall cap ends a stream that keeps sending data without finishing', async () => {
  const prev = process.env.HELIO_STREAM_MAX_MS;
  process.env.HELIO_STREAM_MAX_MS = '300';
  try {
    const opened = await I.openStream(endlessResponse('data: {"a":1}\n\n', 'data: {"a":2}\n\n', 20));
    const err = await rejection((async () => { for await (const ev of pt.sseEvents(opened.stream)) { void ev; } })());
    assert.match(err.message, /without finishing/);
    assert.equal(err.transient, true);
  } finally {
    if (prev === undefined) delete process.env.HELIO_STREAM_MAX_MS; else process.env.HELIO_STREAM_MAX_MS = prev;
  }
});

test('item 8: the OpenAI-compatible path in llm.js stalls on pings as well', withFetch(async () => {
  const prev = process.env.HELIO_STREAM_STALL_MS;
  process.env.HELIO_STREAM_STALL_MS = '250';
  try {
    global.fetch = async () => endlessResponse(sse([{ choices: [{ index: 0, delta: { content: 'part' } }] }]), ': keep-alive\n\n', 30, { 'content-type': 'text/event-stream' });
    const started = Date.now();
    const err = await rejection(llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop));
    assert.match(err.message, /stalled/);
    assert.equal(err.transient, true);
    assert.equal(err.partialContent, 'part', 'the text already shown is kept for the next attempt');
    assert.ok(Date.now() - started < 2000);
  } finally {
    if (prev === undefined) delete process.env.HELIO_STREAM_STALL_MS; else process.env.HELIO_STREAM_STALL_MS = prev;
  }
}));

test('item 5: comment lines and then EOF stay an SSE body (the caller sees a cut stream, not an empty reply)', async () => {
  const opened = await I.openStream(chunkedResponse([': ping\n\n', ': ping\n\n']));
  assert.equal(opened.empty, false);
  assert.equal(opened.isSse, true);
  const got = [];
  for await (const ev of pt.sseEvents(opened.stream)) got.push(ev);
  assert.deepEqual(got, []);
});

test('item 4: a bare JSON scalar body (a gateway answering `null`) is the JSON path, an empty reply', withFetch(async () => {
  assert.equal(I.sniffBodyKind('null'), 'json');
  assert.equal(I.sniffBodyKind('"str"'), 'json');
  assert.equal(I.sniffBodyKind('event: x'), 'sse');
  global.fetch = async () => chunkedResponse(['null'], { headers: { 'content-type': 'application/json' } });
  const err = await rejection(llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop));
  assert.equal(err.status, 502);
  assert.match(err.message, /empty reply/);
}));

test('item 4: a response object without a body stream is still read whole through json()', withFetch(async () => {
  global.fetch = async () => ({
    ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), body: null,
    json: async () => ({ choices: [{ message: { role: 'assistant', content: 'from a bodiless reply' }, finish_reason: 'stop' }] }),
  });
  const msg = await llm.chatCompletion(compat, [{ role: 'user', content: 'hi' }], null, noop);
  assert.equal(msg.content, 'from a bodiless reply');
}));
