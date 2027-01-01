'use strict';
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const P = require('../providers');
const { createModel } = require('../src/model');

/** A fake fetch: `routes(url, body)` returns `{ sse: [events] }`, `{ json }` or `{ status, text }`. Records every request. */
function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url, headers: init.headers, body });
    const r = routes(url, body, init);
    if (r.status && r.status >= 400) return { ok: false, status: r.status, headers: new Headers(), text: async () => r.text || 'nope', json: async () => ({}) };
    if (r.sse) {
      const chunks = r.sse.map((e) => Buffer.from(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`));
      // Split one event across two chunks to exercise the buffer.
      const parts = [];
      for (const c of chunks) { const h = Math.floor(c.length / 2); parts.push(c.subarray(0, h), c.subarray(h)); }
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/event-stream' }), body: (async function* () { for (const p of parts) yield p; })() };
    }
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => r.json, text: async () => JSON.stringify(r.json) };
  };
  f.calls = calls;
  return f;
}

test('openai-compatible: streamed text and tool calls, usage, key header, base URL normalisation, errors', async () => {
  const fetch = fakeFetch((url, body) => {
    if (body.stream) {
      return { sse: [
        { id: 'c', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', content: 'press ' } }] },
        { choices: [{ index: 0, delta: { content: '"9"\n' } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'click', arguments: '{"x":1' } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ',"y":2}' } }] }, finish_reason: 'tool_calls' }] },
        { usage: { prompt_tokens: 10, completion_tokens: 4 }, choices: [] },
        '[DONE]',
      ] };
    }
    return { json: { model: 'm1', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1 } } };
  });
  const p = P.createProvider({ kind: 'openai-compatible', baseUrl: 'https://example.test/v1', apiKey: 'k-test', model: 'm1', fetch });
  assert.strictEqual(p.baseUrl, 'https://example.test/v1/');
  let streamed = '';
  const r = await p.complete({ messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }], tools: [{ name: 'click', parameters: { type: 'object', properties: {} } }], maxTokens: 50, onDelta: (t) => { streamed += t; } });
  assert.strictEqual(r.text, 'press "9"\n');
  assert.strictEqual(streamed, r.text);
  assert.deepStrictEqual(r.toolCalls, [{ id: 'call_a', name: 'click', args: { x: 1, y: 2 } }]);
  assert.deepStrictEqual(r.usage, { prompt_tokens: 10, completion_tokens: 4 });
  assert.strictEqual(r.finish, 'tool_calls');
  assert.strictEqual(r.model, 'm1');
  const c = fetch.calls[0];
  assert.strictEqual(c.url, 'https://example.test/v1/chat/completions');
  assert.strictEqual(c.headers.authorization, 'Bearer k-test');
  assert.strictEqual(c.body.max_tokens, 50);
  assert.strictEqual(c.body.tools[0].function.name, 'click');
  assert.deepStrictEqual(c.body.stream_options, { include_usage: true });
  // warm is one non-streamed token
  const w = await p.warm();
  assert.ok(w.ms >= 0);
  assert.strictEqual(fetch.calls[1].body.max_tokens, 1);
  assert.strictEqual(fetch.calls[1].body.stream, false);
  // an auth error is typed
  const bad = P.createProvider({ kind: 'openai-compatible', baseUrl: 'https://example.test/v1', apiKey: 'x', model: 'm1', fetch: fakeFetch(() => ({ status: 401, text: 'bad key' })) });
  await assert.rejects(bad.complete({ messages: [{ role: 'user', content: 'U' }] }), (e) => e.code === 'auth' && /401/.test(e.message));
  // no key in the error message
  await assert.rejects(bad.complete({ messages: [{ role: 'user', content: 'U' }] }), (e) => !/x/.test(e.message.replace(/HTTP 401 from the model: bad key/, '')));
  assert.throws(() => P.createProvider({ kind: 'openai-compatible', baseUrl: 'https://example.test/v1' }), /model/);
});

test('anthropic: system goes to the system field, images to blocks, tools to input_schema; streamed text + tool_use', async () => {
  const fetch = fakeFetch(() => ({ sse: [
    { type: 'message_start', message: { usage: { input_tokens: 9 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'type' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"text":"a' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'b"}' } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ] }));
  const p = P.createProvider({ kind: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-x', fetch });
  const png = Buffer.from([137, 80, 78, 71]).toString('base64');
  const r = await p.complete({ messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }] }], tools: [{ name: 'type', parameters: { type: 'object', properties: { text: { type: 'string' } } } }] });
  assert.strictEqual(r.text, 'hi');
  assert.deepStrictEqual(r.toolCalls, [{ id: 'tu_1', name: 'type', args: { text: 'ab' } }]);
  assert.deepStrictEqual(r.usage, { input_tokens: 9, output_tokens: 5 });
  assert.strictEqual(r.finish, 'tool_use');
  const c = fetch.calls[0];
  assert.strictEqual(c.url, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(c.headers['x-api-key'], 'sk-ant-test');
  assert.strictEqual(c.headers['anthropic-version'], '2023-06-01');
  assert.strictEqual(c.body.system, 'SYS');
  assert.strictEqual(c.body.messages[0].content[1].type, 'image');
  assert.strictEqual(c.body.messages[0].content[1].source.media_type, 'image/png');
  assert.strictEqual(c.body.tools[0].input_schema.type, 'object');
});

test('gemini: systemInstruction, inlineData, functionDeclarations; streamed parts; a realtime factory rides along', async () => {
  const fetch = fakeFetch(() => ({ sse: [
    { candidates: [{ content: { parts: [{ text: 'see ' }] } }] },
    { candidates: [{ content: { parts: [{ text: 'this' }, { functionCall: { name: 'click', args: { x: 3, y: 4 } } }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 12 } },
  ] }));
  const p = P.createProvider({ kind: 'gemini', apiKey: 'g-test', model: 'gemini-x', fetch });
  const r = await p.complete({ messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }] }], tools: [{ name: 'click' }] });
  assert.strictEqual(r.text, 'see this');
  assert.deepStrictEqual(r.toolCalls, [{ id: 'call_0', name: 'click', args: { x: 3, y: 4 } }]);
  assert.strictEqual(r.finish, 'STOP');
  const c = fetch.calls[0];
  assert.match(c.url, /\/v1beta\/models\/gemini-x:streamGenerateContent\?alt=sse$/);
  assert.strictEqual(c.headers['x-goog-api-key'], 'g-test');
  assert.strictEqual(c.body.systemInstruction.parts[0].text, 'SYS');
  assert.strictEqual(c.body.contents[0].parts[1].inlineData.mimeType, 'image/jpeg');
  assert.strictEqual(c.body.tools[0].functionDeclarations[0].name, 'click');
  assert.ok(p.realtime && typeof p.realtime.open === 'function');
  assert.strictEqual(p.realtime.backend, 'gemini');
});

test('providerFromEnv picks by kind, by base URL, by key prefix; ollama is an OpenAI-compatible local server; akron-tiny wraps a host client', async () => {
  assert.strictEqual(P.providerFromEnv({}), null);
  const a = P.providerFromEnv({ SWOOPDIVE_PROVIDER: 'anthropic', SWOOPDIVE_API_KEY: 'k' });
  assert.deepStrictEqual([a.kind, a.model], ['anthropic', 'claude-sonnet-5-6']);
  const o = P.providerFromEnv({ SWOOPDIVE_BASE_URL: 'https://example.test/v1', SWOOPDIVE_API_KEY: 'k', SWOOPDIVE_MODEL: 'm' });
  assert.deepStrictEqual([o.kind, o.model, o.baseUrl], ['openai-compatible', 'm', 'https://example.test/v1/']);
  const s = P.providerFromEnv({ SWOOPDIVE_API_KEY: 'sk-ant-abc' });
  assert.strictEqual(s.kind, 'anthropic');
  const g = P.providerFromEnv({ GEMINI_API_KEY: 'g', SWOOPDIVE_MODEL: 'gemini-y' });
  assert.deepStrictEqual([g.kind, g.model], ['gemini', 'gemini-y']);
  const oa = P.providerFromEnv({ OPENAI_API_KEY: 'o' });
  assert.deepStrictEqual([oa.kind, !!oa.realtime], ['openai', true]);
  const ol = P.createProvider({ kind: 'ollama', model: 'qwen3' });
  assert.deepStrictEqual([ol.kind, ol.baseUrl], ['ollama', 'http://127.0.0.1:11434/v1/']);
  assert.throws(() => P.createProvider({ kind: 'nope' }), /kind/i);
  const tiny = { isReady: () => true, chat: async (messages) => ({ content: `tiny:${messages.length}` }) };
  const t = P.createProvider({ kind: 'akron-tiny', tiny });
  const r = await t.complete({ messages: [{ role: 'user', content: 'u' }] });
  assert.match(r.text, /^tiny:/);
  assert.strictEqual(P.isProvider(t), true);
  assert.strictEqual(P.isProvider({}), false);
});

test('realtime shapes: Gemini setup/frame/tool response and OpenAI session/image/function output; a session over a fake socket', async () => {
  const tools = [{ name: 'click', description: 'c', parameters: { type: 'object', properties: { x: { type: 'number' } } } }];
  const G = P.createRealtime ? require('../providers/realtime').geminiShapes({ model: 'g-live', instructions: 'I', tools }) : null;
  assert.strictEqual(G.setup().setup.model, 'models/g-live');
  assert.strictEqual(G.setup().setup.tools[0].functionDeclarations[0].name, 'click');
  assert.strictEqual(G.frame('QUJD', { frameId: 7 }).realtimeInput.video.mimeType, 'image/jpeg');
  assert.strictEqual(G.frameNote({ frameId: 3 }), null, 'text beside a picture would interrupt the model');
  assert.deepStrictEqual(G.parse({ toolCall: { functionCalls: [{ id: 'f1', name: 'click', args: { x: 1 } }] } }), [{ kind: 'toolCall', id: 'f1', name: 'click', args: { x: 1 } }]);
  assert.deepStrictEqual(G.parse({ setupComplete: {} }), [{ kind: 'ready' }]);
  assert.strictEqual(G.toolResult({ id: 'f1', name: 'click', result: { ok: true } }).toolResponse.functionResponses[0].response.ok, true);
  const O = require('../providers/realtime').openaiShapes({ model: 'gpt-rt', instructions: 'I', tools });
  assert.strictEqual(O.setup().type, 'session.update');
  assert.strictEqual(O.setup().session.tools[0].name, 'click');
  assert.match(O.frame('QUJD', { frameId: 3 }).item.content[0].image_url, /^data:image\/jpeg;base64,QUJD$/);
  assert.deepStrictEqual(O.parse({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'click', arguments: '{"x":2}' }), [{ kind: 'toolCall', id: 'c1', name: 'click', args: { x: 2 } }]);
  assert.strictEqual(O.toolResult({ id: 'c1', result: { ok: true } }).item.type, 'function_call_output');

  // A session over a fake websocket: setup goes first, a tool call arrives, the result is answered.
  const sockets = [];
  class FakeWS {
    constructor(url, opts) { this.url = url; this.opts = opts; this.sent = []; this.h = {}; sockets.push(this); setImmediate(() => { this.h.open && this.h.open(); setImmediate(() => this.h.message(JSON.stringify({ setupComplete: {} }))); }); }
    on(ev, fn) { this.h[ev] = fn; }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() { this.h.close && this.h.close(); }
  }
  const rt = P.createRealtime({ backend: 'gemini', apiKey: 'g-key', model: 'g-live', WebSocketImpl: FakeWS });
  assert.strictEqual(rt.available(), true);
  const events = [];
  const s = await rt.open({ instructions: 'I', tools, onEvent: (e) => events.push(e) });
  assert.strictEqual(sockets[0].opts.headers['x-goog-api-key'], 'g-key');
  assert.ok(sockets[0].sent[0].setup, 'setup is the first message');
  s.sendFrame('QUJD', { frameId: 1, capturedAt: 5 });
  s.sendText('Task: x');
  sockets[0].h.message(JSON.stringify({ toolCall: { functionCalls: [{ id: 'f1', name: 'click', args: { x: 1, frame_id: 1 } }] } }));
  assert.deepStrictEqual(events.filter((e) => e.kind === 'toolCall'), [{ kind: 'toolCall', id: 'f1', name: 'click', args: { x: 1, frame_id: 1 } }]);
  s.sendToolResult({ id: 'f1', name: 'click', result: { ok: true } });
  const kinds = sockets[0].sent.map((m) => Object.keys(m)[0]);
  assert.deepStrictEqual(kinds, ['setup', 'realtimeInput', 'clientContent', 'toolResponse']);
  assert.strictEqual(s.stats().sentFrames, 1);
  s.close();
  assert.strictEqual(events[events.length - 1].kind, 'closed');
  // no key → not available, open refuses with a typed error
  const none = P.createRealtime({ backend: 'openai', apiKey: '', model: 'm', WebSocketImpl: FakeWS });
  assert.strictEqual(none.available(), false);
  await assert.rejects(none.open({}), (e) => e.code === 'no_live');
});

test('createModel over providers: fast tier when ready, fallback to main, warm both, no provider is a typed error', async () => {
  const calls = [];
  const main = { id: 'main', complete: async ({ messages, maxTokens }) => { calls.push(['main', maxTokens]); return { text: 'press e1\n', toolCalls: [], ms: 1 }; }, warm: async () => ({ ms: 2 }) };
  let ready = true;
  const fast = { id: 'fast', isReady: () => ready, complete: async ({ maxTokens }) => { calls.push(['fast', maxTokens]); return { text: 'look\n', toolCalls: [], ms: 1 }; }, warm: async () => ({ ms: 1 }) };
  const m = createModel({ provider: main, fastProvider: fast });
  assert.strictEqual(m.hasFast(), true);
  const a = await m.plan({ messages: [{ role: 'user', content: 'u' }], tier: 'fast', onDelta: () => {} });
  assert.strictEqual(a, 'look\n');
  ready = false;
  const b = await m.plan({ messages: [{ role: 'user', content: 'u' }], tier: 'fast', onDelta: () => {} });
  assert.strictEqual(b, 'press e1\n');
  assert.deepStrictEqual(calls.map((c) => c[0]), ['fast', 'main']);
  assert.strictEqual(m.stats().fastFallbacks, 1);
  ready = true;
  const w = await m.warm();
  assert.ok(w && w.main && w.fast, 'both warmed');
  assert.throws(() => createModel({}), (e) => e.code === 'no_provider' && /No model is configured/.test(e.message));
});

test('anthropic: the newer Claude models get no temperature, low effort and room to think; older ones stay as they were', async () => {
  const body = async (model) => {
    const fetch = fakeFetch(() => ({ json: { content: [{ type: 'text', text: 'ok' }] } }));
    await P.createProvider({ kind: 'anthropic', apiKey: 'k', model, fetch }).complete({ messages: [{ role: 'user', content: 'x' }], maxTokens: 120, stream: false });
    return fetch.calls[0].body;
  };
  for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5', 'claude-opus-4-7']) {
    const b = await body(m);
    assert.ok(!('temperature' in b), m);
    assert.deepStrictEqual(b.output_config, { effort: 'low' });
    assert.ok(b.max_tokens >= 2000, `${m}: thinking must not use up the answer`);
  }
  for (const m of ['claude-haiku-4-5', 'claude-sonnet-4-5-20250929', 'claude-3-5-sonnet-20241022', 'claude-opus-4-20250514']) {
    const b = await body(m);
    assert.deepStrictEqual([b.temperature, b.max_tokens, b.output_config], [0, 120, undefined], m);
  }
});

test('a local or custom adapter receives only credentials explicitly assigned to it',async()=>{
  const cloud={OPENAI_API_KEY:'oa',GEMINI_API_KEY:'gm',ANTHROPIC_API_KEY:'an',SWOOPDIVE_MODEL:'fixture'};
  for(const kind of ['local','ollama','custom','compatible','openai-compatible','openai']){
    const address=kind==='openai'||kind==='ollama'||kind==='local'?'':'https://example.test/v1';
    for(const key of ['','chosen']){
      const fetch=fakeFetch(()=>({json:{choices:[{message:{content:'fixture'}}]}}));
      const adapter=P.providerFromEnv({...cloud,SWOOPDIVE_BASE_URL:address,SWOOPDIVE_PROVIDER:kind,SWOOPDIVE_API_KEY:key},{fetch});
      await adapter.complete({messages:[{role:'user',content:'test'}],stream:false});
      const intended=key||(kind==='openai'?'oa':'');
      assert.strictEqual(fetch.calls.length,1);
      assert.strictEqual(fetch.calls[0].headers.authorization,intended?'Bearer '+intended:undefined);
    }
  }
});
