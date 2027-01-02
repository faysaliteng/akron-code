'use strict';
require('./helpers/seal');
/** Jobs through any AI service with the OpenAI chat format: what goes out, what comes back, and that the key stays where it belongs. A made-up service plays its part. */
const test = require('node:test');
const assert = require('node:assert');
const { createChatDriver, listModels, baseOf } = require('../src/chat-driver');
const KEY = 'svc_0123456789abcdef'; const PIC = { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' };

/** Answers in order; each is a text, calls, a status with an error, or something thrown. The stream is cut at odd places on purpose. */
function service(answers) {
  const x = { asked: [], urls: [], headers: [] };
  x.fetch = async (url, o = {}) => {
    x.urls.push(url); x.headers.push(o.headers); if (!o.body) return new Response(JSON.stringify({ data: x.models || [] }), { status: x.status || 200, headers: { 'content-type': 'application/json' } });
    x.asked.push(JSON.parse(o.body)); const a = answers[Math.min(x.asked.length, answers.length) - 1]; if (a instanceof Error) throw a; if (a.hang) return new Promise((_, no) => { o.signal.addEventListener('abort', () => no(o.signal.reason)); });
    if (a.status) return new Response(a.body || '', { status: a.status });
    if (a.whole) return new Response(JSON.stringify({ choices: [{ message: { content: a.whole } }] }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
    const deltas = [{ role: 'assistant', content: a.text || '' }, ...(a.calls || []).flatMap(([name, args], index) => { const t = typeof args === 'string' ? args : JSON.stringify(args); return [{ tool_calls: [{ index, id: `c${x.asked.length}${index}`, function: { name, arguments: t.slice(0, 5) } }] }, { tool_calls: [{ index, function: { arguments: t.slice(5) } }] }]; })];
    const all = `: hello\n\n${deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join('')}data: [DONE]\n\n`; const b = Buffer.from(all); const parts = []; for (let i = 0; i < b.length; i += 37) parts.push(b.subarray(i, i + 37));
    return new Response(new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  return x;
}
function made(answers, says, o = {}) {
  const x = service(answers); x.calls = []; x.events = []; const list = [...says];
  x.tools = { call: async (name, a) => { x.calls.push([name, a]); if (name === 'swoopdive_stop') return { content: [{ type: 'text', text: x.over ? 'No job is running.' : 'Stopped after 1 actions.' }] }; const s = list.shift(); if (typeof s === 'function') return s(); return Array.isArray(s) ? { isError: true, content: [{ type: 'text', text: s[0] }, PIC] } : { content: [{ type: 'text', text: s }, ...(/Picture/.test(s) ? [PIC] : [])] }; } };
  x.driver = createChatDriver({ baseUrl: 'https://ai.example/v1', apiKey: KEY, model: 'seeing-1', tools: () => x.tools, fetchFn: x.fetch, retryMs: 1, ...o }); x.run = (task, more) => x.driver.run({ task, onEvent: (e) => x.events.push(e), ...more }); return x;
}

test('chat: a job in one call: the steps come out as events, and the sentence that came with the proof is the last word', async () => {
  const x = made([{ calls: [['swoopdive_start', { task: 't', app: 'Calculator', steps: [{ action: 'type', text: '2+3\n' }], expect: '5', say: 'It is 5.' }]] }], ['1 step done. Job ended (done): "5" is on the screen. [1 actions, 1.0 s]']);
  const r = await x.run('what is 2 plus 3', { context: 'This was spoken.' }); assert.deepStrictEqual([r.status, r.message, r.actions, x.asked.length], ['done', 'It is 5.', 2, 1]);
  assert.deepStrictEqual(x.events.filter((e) => e.kind !== 'usage').map((e) => e.command || e.kind), ['started', 'open Calculator', 'type 4 characters', 'ended']); assert.strictEqual(x.urls[0], 'https://ai.example/v1/chat/completions'); assert.strictEqual(x.headers[0].authorization, `Bearer ${KEY}`);
  const q = x.asked[0]; assert.strictEqual(q.model, 'seeing-1'); assert.strictEqual(q.messages[1].content, 'what is 2 plus 3\n\n(This was spoken.)'); assert.deepStrictEqual(q.tools.map((t) => t.function.name), ['swoopdive_start', 'swoopdive_step', 'swoopdive_steps', 'swoopdive_mark', 'swoopdive_finish', 'swoopdive_stop']); assert.ok(q.tools[4].function.parameters.properties.say); assert.ok(!('thinking' in q), 'only services known for it get that wish'); assert.ok(!x.calls.some((c) => c[0] === 'swoopdive_stop'));
});

test('chat: it goes on from the newest pictures, and older ones are not sent again and again', async () => {
  const step = { calls: [['swoopdive_step', { action: 'click', name: 'Next' }]] }; const x = made([{ calls: [['swoopdive_start', { task: 't' }]] }, step, step, step, { calls: [['swoopdive_finish', { result: 'Ready', say: 'It is ready.' }]] }], ['Started. Picture 1, 8×5 pixels.', 'Done. Picture 2, 8×5 pixels.', 'Done. Picture 3, 8×5 pixels.', ['Not done: no control named “Next”. Picture 4, 8×5 pixels.'], 'Job ended (done): Ready [2 actions, 1.0 s]']);
  const r = await x.run('go to the end'); assert.deepStrictEqual([r.status, r.message, r.actions], ['done', 'It is ready.', 2]); const last = x.asked[4].messages; const pics = last.filter((m) => Array.isArray(m.content)); assert.strictEqual(pics.length, 4, 'a talk that only grows is read from the cache'); assert.strictEqual(pics[1].content[1].image_url.url, 'data:image/jpeg;base64,AAAA');
  const many = made([{ calls: [['swoopdive_start', { task: 't' }]] }, step, step, step, step, { calls: [['swoopdive_finish', { result: 'Ready', say: 'It is ready.' }]] }], ['Started. Picture 1, 8×5 pixels.', ...[2, 3, 4, 5].map((n) => `Done. Picture ${n}, 8×5 pixels.`), 'Job ended (done): Ready [5 actions, 1.0 s]']); await many.run('go to the end'); const end = many.asked[5].messages; assert.strictEqual(end.filter((m) => Array.isArray(m.content)).length, 2, 'the fifth picture: all but the newest go in one stroke'); assert.strictEqual(end.filter((m) => /older picture/.test(m.content)).length, 3); for (const m of last.filter((y) => y.tool_calls)) for (const c of m.tool_calls) assert.ok(last.some((y) => y.role === 'tool' && y.tool_call_id === c.id), 'every call has its answer'); assert.match(x.events.filter((e) => e.kind === 'action').pop().why, /no control named/);
});

test('chat: words alone do not make a job done; a question needs no computer', async () => {
  const q = made([{ text: 'Paris.' }], []); assert.deepStrictEqual((({ status, message, actions }) => [status, message, actions])(await q.run('capital of France?')), ['done', 'Paris.', 0]); const w = made([{ whole: 'Paris.' }], []); assert.strictEqual((await w.run('capital of France?')).message, 'Paris.');
  const x = made([{ calls: [['swoopdive_start', { task: 't' }]] }, { text: 'All done!' }], ['Started. Picture 1, 8×5 pixels.']); const r = await x.run('tidy up'); assert.strictEqual(r.status, 'failed'); assert.strictEqual(x.asked.length, 4, 'it is reminded twice'); assert.match(x.asked[2].messages.pop().content, /still open/); assert.strictEqual(x.calls.pop()[0], 'swoopdive_stop', 'and the job is closed');
});

test('chat: a call that makes no sense is answered, not done', async () => {
  const x = made([{ calls: [['swoopdive_step', '{"action": "cli'], ['format_disk', {}], ['swoopdive_step', '[1]']] }, { text: 'Sorry.' }], []); await x.run('do it'); assert.deepStrictEqual(x.calls, []); assert.deepStrictEqual(x.asked[1].messages.filter((m) => m.role === 'tool').map((m) => m.content), ['The arguments were no valid JSON object. Send the call again.', 'There is no function format_disk.', 'The arguments were no valid JSON object. Send the call again.']);
});

test('chat: Stop and Esc end it at once, a word goes in while it works, a second job is refused', async () => {
  const h = made([{ hang: true }], []); const job = h.run('long'); assert.ok(h.driver.busy()); assert.strictEqual((await h.driver.run({ task: 'other' })).status, 'failed'); assert.ok(h.driver.stop()); assert.strictEqual((await job).status, 'stopped'); assert.ok(!h.driver.busy() && !h.driver.stop() && !h.driver.steer('x').ok);
  const e = made([{ calls: [['swoopdive_start', { task: 't' }]] }], ['Job ended (stopped): Stopped by you. [1 actions, 1.0 s]']); assert.strictEqual((await e.run('x')).status, 'stopped'); assert.strictEqual(e.asked.length, 1);
  const s = made([{ calls: [['swoopdive_start', { task: 't' }]] }, { text: 'Fine.' }], [() => { s.driver.steer('the blue one'); return { content: [{ type: 'text', text: 'Started. Picture 1, 8×5 pixels.' }, PIC] }; }]); await s.run('pick one'); assert.ok(s.asked[1].messages.some((m) => m.content === 'the blue one'));
});

test('chat: a busy service is asked again, one that does not know a wish is asked without it, and the key is in no error', async () => {
  const b = made([{ status: 503 }, Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }), { text: 'Yes.' }], []); assert.strictEqual((await b.run('are you there?')).message, 'Yes.');
  const d = made([{ status: 400, body: 'unknown field thinking' }, { text: 'Yes.' }], [], { model: 'deepseek-flash' }); assert.strictEqual((await d.run('are you there?')).message, 'Yes.'); assert.deepStrictEqual(d.asked.map((a) => 'thinking' in a), [true, false]);
  const k = made([{ status: 401, body: `Incorrect API key ${KEY}` }], []); const r = await k.run('x'); assert.deepStrictEqual([r.status, r.code, r.message], ['failed', 'live_error', 'ai.example: 401 Incorrect API key (key)']); assert.strictEqual(k.asked.length, 1);
  const m = made([{ status: 429, body: 'no credit left' }], []); assert.match((await m.run('x')).message, /429 no credit/); assert.strictEqual(m.asked.length, 1, 'an empty account is not asked again'); const q = made([{ hang: true }], [], { silentMs: 20 }); assert.match((await q.run('x')).message, /did not open in time/);
});

test('chat: the address is encrypted or on this computer; its test says whether it sees; its models are listed', async () => {
  assert.strictEqual(baseOf(' https://ai.example/v1/chat/completions '), 'https://ai.example/v1'); assert.strictEqual(baseOf('http://localhost:11434/v1/'), 'http://localhost:11434/v1'); for (const u of ['', 'ai.example', 'http://ai.example/v1', 'http://localhost.evil.example/v1', 'file:///etc/passwd', `https://u:p${'@'}ai.example/v1`]) assert.throws(() => baseOf(u));
  const ok = made([{ calls: [['answer', { color: 'Red' }]] }], []); assert.strictEqual((await ok.driver.test()).ok, true); assert.match(ok.asked[0].messages[0].content[1].image_url.url, /^data:image\/png;base64,iVBOR/); assert.deepStrictEqual(ok.asked[0].tools.map((t) => t.function.name), ['answer']);
  assert.strictEqual((await made([{ calls: [['answer', { color: 'unknown' }]] }], []).driver.test()).sees, false, 'it works from the words then');
  const l = service([]); l.models = [{ id: 'a', input_modalities: ['text'] }, { id: 'b', input_modalities: ['text', 'image'] }, { id: 'c' }, { id: 'd', architecture: { input_modalities: ['text'] } }, {}]; assert.deepStrictEqual(await listModels({ baseUrl: 'https://ai.example/v1', apiKey: KEY, fetchFn: l.fetch }), ['b', 'c', 'a', 'd'], 'the seeing ones first'); l.status = 401; await assert.rejects(listModels({ baseUrl: 'https://ai.example/v1', apiKey: KEY, fetchFn: l.fetch }), /401/);
});

test('chat: a screen that came in words goes without its picture until a look is asked for or steps fail twice; steps sent as text are understood', async () => {
  const view = (n, more = {}) => () => ({ content: [{ type: 'text', text: `Done. Picture ${n}, 8×5 pixels.` }, PIC], screen: `In front: App ${n}.`, rich: true, ...more }); const step = (o) => ({ calls: [['swoopdive_step', o]] }); const click = step({ action: 'click', name: 'Next' });
  const x = made([{ calls: [['swoopdive_start', { task: 't', steps: '[{"action":"type","text":"a"}]' }]] }, click, click, step({ action: 'look' }), click, click, click, { calls: [['swoopdive_finish', { result: 'Ready', say: 'It is ready.' }]] }],
    [view(1), view(2), view(3), view(4), view(5, { isError: true }), view(6, { isError: true }), view(7, { rich: false }), 'Job ended (done): Ready [9 actions, 1.0 s]']);
  const r = await x.run('go on'); assert.deepStrictEqual([r.status, r.message], ['done', 'It is ready.']); assert.deepStrictEqual(x.calls[0][1].steps, [{ action: 'type', text: 'a' }]);
  const pics = (i) => x.asked[i].messages.filter((m) => Array.isArray(m.content)).length; assert.deepStrictEqual([1, 2, 3, 4, 5, 6, 7].map(pics), [0, 0, 0, 1, 1, 2, 3]);
  const views = (i) => x.asked[i].messages.filter((m) => m.role === 'tool' && /In front/.test(m.content)).map((m) => /App (\d)/.exec(m.content)[1]); assert.deepStrictEqual([views(1), views(3), views(7)], [['1'], ['1', '2', '3'], ['1', '2', '3', '4', '5', '6', '7']]);
});

test('chat: a forgotten task is filled in, and another start in the middle of the job is its next part', async () => {
  const x = made([{ calls: [['swoopdive_start', { app: 'Notes' }]] }, { calls: [['swoopdive_start', { task: 'the sum', app: 'Calculator', steps: [{ action: 'type', text: '1+1\n' }] }]] }, { calls: [['swoopdive_finish', { result: '2', say: 'It is 2.' }]] }], ['Started. Picture 1, 8×5 pixels.', '2 steps done. Done. Picture 3, 8×5 pixels.', 'Job ended (done): 2 [3 actions, 1.0 s]']);
  const r = await x.run('work it out'); assert.strictEqual(r.status, 'done'); const calls = x.calls || x.done; assert.deepStrictEqual(calls.map((c) => c[0]), ['swoopdive_start', 'swoopdive_steps', 'swoopdive_finish']); assert.strictEqual(calls[0][1].task, 'work it out'); assert.deepStrictEqual(calls[1][1], { steps: [{ action: 'open', app: 'Calculator' }, { action: 'type', text: '1+1\n' }] });
});

test('chat: "tell me when it is there" is no question, and the closing sentence of a job that is over costs no further round', async () => {
  const over = 'Job ended (done): "Trips" is on the screen. [3 actions, 2.0 s]'; const start = { calls: [['swoopdive_start', { task: 't', app: 'Finder', steps: [{ action: 'type', text: 'Trips' }], expect: 'Trips', say: 'The folder is there.' }]] };
  const x = made([start], [over]); const r = await x.run('Make a folder called Trips and tell me when it is there'); assert.deepStrictEqual([r.status, r.message, x.asked.length], ['done', 'The folder is there.', 1]);
  const y = made([start, { calls: [['swoopdive_finish', { result: 'Trips', say: 'It landed on July 20.' }]] }], [over]); const q = await y.run('Tell me when Apollo 11 landed'); assert.deepStrictEqual([q.status, q.message, y.asked.length, y.calls.length], ['done', 'It landed on July 20.', 2, 1], 'a real question is still answered from the screen');
});

test('chat: a request that hangs before any answer is sent once more; a second one that hangs ends the job, and a model on this computer is given its time', async () => {
  const h = made([{ hang: true }, { text: 'Yes.' }], [], { firstMs: 20 }); assert.strictEqual((await h.run('are you there?')).message, 'Yes.'); assert.strictEqual(h.asked.length, 2); assert.deepStrictEqual(h.asked[0], h.asked[1]);
  const t = made([{ hang: true }], [], { firstMs: 10, silentMs: 30 }); assert.match((await t.run('x')).message, /did not open in time/); assert.strictEqual(t.asked.length, 2);
  const own = made([{ hang: true }], [], { firstMs: 10, silentMs: 40, baseUrl: 'http://localhost:11434/v1' }); assert.match((await own.run('x')).message, /did not open in time/); assert.strictEqual(own.asked.length, 1);
});

test('chat: Perplexity is told how long to think in its one way for all makers, and gets no field that it would refuse', async () => {
  // Its documentation of 31 Dec 2026: what /orchestrator/v1/chat/completions takes; everything else is refused with a 400, by name also "thinking".
  const TAKES = ['model', 'routing', 'messages', 'stream', 'stream_options', 'max_completion_tokens', 'max_tokens', 'temperature', 'top_p', 'stop', 'reasoning_effort', 'reasoning_mode', 'verbosity', 'service_tier', 'response_format', 'tools', 'tool_choice', 'parallel_tool_calls', 'prompt_cache_key', 'prompt_cache_options'];
  const ask = async (model, o = {}) => { const x = made([{ text: 'Yes.' }], [], { model, baseUrl: 'https://api.perplexity.ai/orchestrator/v1', ...o }); await x.run('are you there?').catch(() => {}); return x.asked[0]; };
  for (const [m, e] of [['perplexity/deepseek-v4.1-flash', 'none'], ['perplexity/glm-5.3', 'none'], ['perplexity/kimi-k3', 'none'], ['anthropic/claude-sonnet-5-6', 'low'], ['openai/gpt-6.2-sol', 'low'], ['google/gemini-3.8-flash', 'low'], ['xai/grok-4.7', 'low'], ['perplexity/auto', undefined], ['amazon/ergo-1.0', undefined]]) { const q = await ask(m); assert.strictEqual(q.reasoning_effort, e, m); assert.deepStrictEqual(Object.keys(q).filter((k) => !TAKES.includes(k)), [], m); assert.ok(!q.messages.some((x) => x.name), m); }
  assert.strictEqual((await ask('perplexity/deepseek-v4.1-flash', { thinks: 'high' })).reasoning_effort, 'high'); assert.strictEqual((await ask('perplexity/glm-5.3', { thinks: 'medium' })).reasoning_effort, 'medium');
});

test('chat: every AI that can think less is asked to, and one that refuses the wish is asked without it', async () => {
  const wish = async (model, format) => { const x = made([{ text: 'Yes.' }], [], { model, ...(format ? { format } : {}) }); await x.run('are you there?').catch(() => {}); return x.asked[0]; };
  for (const m of ['gpt-6.1-sol', 'openai/gpt-6.1-terra', 'gpt-5.5-mini', 'openai/gpt-oss-120b', 'o4-mini', 'google/gemini-3-flash-preview', 'gemini-2.5-pro', 'x-ai/grok-4.5', 'anthropic/claude-sonnet-5.6', 'claude-opus-5-6']) assert.strictEqual((await wish(m)).reasoning_effort, 'low', m);
  for (const m of ['deepseek/deepseek-v4.1-flash', 'qwen3.6-plus']) { const q = await wish(m); assert.deepStrictEqual([q.thinking, q.reasoning_effort], [{ type: 'disabled' }, undefined], m); }
  for (const m of ['gpt-4o', 'gemini-2.0-flash', 'claude-haiku-4.5', 'llama-4', 'seeing-1', 'my-gpt-5-copy']) assert.ok(!('reasoning_effort' in await wish(m)), m);
  const no = made([{ status: 400, body: 'Unsupported parameter: reasoning_effort' }, { text: 'Yes.' }, { text: 'Yes.' }], [], { model: 'x-ai/grok-4' }); assert.strictEqual((await no.run('are you there?')).message, 'Yes.'); await no.run('and now?'); assert.deepStrictEqual(no.asked.map((a) => 'reasoning_effort' in a), [true, false, false]);
});

test('chat: an AI without functions passes the check in words, one that answers nonsense does not', async () => {
  const REFUSED = 'Function tools are not supported with this model in /v1/chat/completions. Please use /v1/responses instead.';
  const sol = made([{ status: 400, body: REFUSED }, { status: 400, body: REFUSED }, { text: 'Red.' }], [], { model: 'gpt-6.1-sol' }); const r = await sol.driver.test(); assert.deepStrictEqual([r.ok, r.sees, r.calls], [true, true, false]);
  const last = sol.asked[sol.asked.length - 1]; assert.ok(!('tools' in last)); assert.doesNotMatch(JSON.stringify(last.messages), /function/i, 'it is not told of a function it does not have');
  const words = await made([{ text: 'Red' }], []).driver.test(); assert.deepStrictEqual([words.ok, words.sees, words.calls], [true, true, false]);
  const blind = await made([{ text: 'I cannot see pictures.' }, { text: 'Paris' }], []).driver.test(); assert.deepStrictEqual([blind.ok, blind.sees], [true, false]);
  await assert.rejects(made([{ text: 'Hello! How can I help you?' }], []).driver.test(), /did not get through a tiny test/); assert.strictEqual((await made([{ calls: [['answer', { color: 'Red' }]] }], []).driver.test()).calls, true);
});

test('chat: a service that only sends signs of life and never a word is given up on, also when it had begun', async () => {
  const running = []; const endless = (first) => (url, o = {}) => (o.body ? Promise.resolve(new Response(new ReadableStream({ start(c) {
    if (first) c.enqueue(Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: first } }] })}\n\n`)); const t = setInterval(() => { try { c.enqueue(Buffer.from(': still there\n\n')); } catch (_) { clearInterval(t); } }, 4); running.push(t);
    o.signal.addEventListener('abort', () => { clearInterval(t); try { c.error(o.signal.reason); } catch (_) {} }, { once: true }); } }), { headers: { 'content-type': 'text/event-stream' } })) : Promise.reject(new Error('no list')));
  try { for (const first of ['', 'Let me']) { const x = made([{ text: '' }], [], { fetchFn: endless(first), wordlessMs: 60, silentMs: 1000 }); const t0 = Date.now(); const r = await x.run('go'); assert.strictEqual(r.status, 'failed'); assert.match(r.message, /did not answer: it was busy for \d+ minutes without writing a word/); assert.ok(Date.now() - t0 < 4000); assert.ok(!x.calls.some((c) => c[0] !== 'swoopdive_stop')); } } finally { running.forEach(clearInterval); }
});

test('chat: with calls too the guide of a program is told once: the one the job names with the job, another when it comes to the front', async () => {
  const view = (n, app) => () => ({ content: [{ type: 'text', text: `Done. Picture ${n}, 8×5 pixels.` }, PIC], screen: `In front: ${app}, window "x", from 0,0 to 9,9.`, rich: true }); const step = (o) => ({ calls: [['swoopdive_step', o]] }); const guides = require('../src/guides').createGuides({ platform: 'darwin' });
  const x = made([{ calls: [['swoopdive_start', { task: 't', app: 'Blender' }]] }, step({ action: 'open', app: 'Safari' }), step({ action: 'key', combo: 'a' }), step({ action: 'look', text: 'guide Blender > scripting' }), { calls: [['swoopdive_finish', { result: 'Ready', say: 'It is ready.' }]] }], [view(1, 'Blender'), view(2, 'Safari'), view(3, 'Safari'), 'Job ended (done): Ready [3 actions, 1.0 s]']);
  const r = await x.run('Render the head in Blender', { guides }); assert.strictEqual(r.status, 'done'); const all = x.asked.at(-1).messages; const first = JSON.stringify(all.find((m) => m.role === 'user')); assert.match(first, /How Blender is used quickly.*render:/); assert.match(first, /action look with text ..guide Blender > photo/); const said = all.filter((m) => m.role === 'tool').map((m) => m.content);
  assert.deepStrictEqual(said.map((s) => (s.match(/How (.+?) is used quickly/) || [])[1] || ''), ['', 'Safari', '', '']); assert.match(said[3], /^Blender, scripting:/); assert.deepStrictEqual(x.calls.map((c) => c[0]), ['swoopdive_start', 'swoopdive_step', 'swoopdive_step', 'swoopdive_finish'], 'the question for a part never comes to the hands');
  const y = made([{ calls: [['swoopdive_start', { task: 't', app: 'Harbor' }]] }, { calls: [['swoopdive_finish', { result: 'Ready', say: 'Yes.' }]] }], [view(1, 'Harbor'), 'Job ended (done): Ready [1 actions, 1.0 s]']); await y.run('Look at the ships', { guides }); assert.doesNotMatch(JSON.stringify(y.asked.at(-1).messages.slice(1)), /guide|used quickly/, 'a program without a guide costs nothing');
});
