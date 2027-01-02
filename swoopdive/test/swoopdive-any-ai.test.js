'use strict';
require('./helpers/seal');
/** Any AI service: whose key it is, where an address answers and in which format, models without eyes, and models on this computer. Made-up services play their part. */
const test = require('node:test');
const assert = require('node:assert');
const { createChatDriver, findDoor, listModels } = require('../src/chat-driver'); const { whose, baseOf, where, nameOf, doors, findLocal, runsAt, SERVICES } = require('../src/services');
const KEY = 'svc_0123456789abcdef'; const PIC = { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' };
const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

/** The stream of the Anthropic format, cut at odd places. A block is a text, { think }, or [name, args]. */
function stream(blocks, stop = 'end_turn') {
  const ev = [{ type: 'message_start', message: { id: 'm', content: [] } }, { type: 'ping' }];
  blocks.forEach((b, index) => {
    if (typeof b === 'string') ev.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b } });
    else if (b.think) ev.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.think } });
    else { const t = typeof b[1] === 'string' ? b[1] : JSON.stringify(b[1]); ev.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b[2] || `t${index}`, name: b[0], input: {} } }, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: t.slice(0, 4) } }, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: t.slice(4) } }); }
    ev.push({ type: 'content_block_stop', index });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: stop } }, { type: 'message_stop' });
  const all = Buffer.from(ev.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')); const parts = []; for (let i = 0; i < all.length; i += 41) parts.push(all.subarray(i, i + 41));
  return new Response(new ReadableStream({ start(c) { for (const x of parts) c.enqueue(x); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
}
/** answers: [blocks] or functions (body) → Response, in order; the last one stays. says: what the tools answer. */
function made(answers, says = [], o = {}) {
  const x = { asked: [], urls: [], headers: [], calls: [], events: [] }; const list = [...says];
  x.fetch = async (url, q) => { x.urls.push(url); x.headers.push(q.headers); const body = JSON.parse(q.body); x.asked.push(body); const a = answers[Math.min(x.asked.length, answers.length) - 1]; return typeof a === 'function' ? a(body) : stream(a, a.some((b) => Array.isArray(b)) ? 'tool_use' : 'end_turn'); };
  const tools = { call: async (name, a) => { x.calls.push([name, a]); const s = list.shift() || 'Stopped after 1 actions.'; return typeof s === 'object' ? s : { content: [{ type: 'text', text: s }, ...(/Picture/.test(s) ? [PIC] : [])] }; } };
  x.driver = createChatDriver({ baseUrl: 'https://api.anthropic.com/v1', apiKey: KEY, model: 'claude-x', format: 'anthropic', tools: () => tools, fetchFn: x.fetch, retryMs: 1, ...o }); x.run = (task, more) => x.driver.run({ task, onEvent: (e) => x.events.push(e), ...more }); return x;
}
const unmarked = (m) => JSON.parse(JSON.stringify(m, (k, v) => (k === 'cache_control' ? undefined : v)));
const START = ['swoopdive_start', { task: 't' }]; const NEXT = ['swoopdive_step', { action: 'click', name: 'Next' }]; const END = ['swoopdive_finish', { result: 'Ready', say: 'It is ready.' }]; const OVER = 'Job ended (done): Ready [3 actions, 1.0 s]';

test('Claude with a key thinks harder as well once it wanted to give up', async () => {
  const f = require('../src/formats'); assert.deepStrictEqual([f.anthropic.wish('claude-x'), f.anthropic.wish('claude-x', true)], [{ output_config: { effort: 'low' } }, { output_config: { effort: 'high' } }]); assert.deepStrictEqual(f.openai.wish('some-model', true), {});
  const screen = (s) => ({ content: [{ type: 'text', text: 'Done.' }], screen: s, whole: true, rich: true }); const asked = []; const answers = ['stop I cannot find the way.', 'click Next', 'done Finished | It is finished.'];
  const tools = { news: () => ({ done: Promise.resolve(null), quiet: async () => null }), anew() {}, begin: () => ({ push() {}, end: async () => screen('"Finished" text 9,9'), drop: async () => {} }), call: async (name) => (name === 'swoopdive_finish' ? { content: [{ type: 'text', text: 'Job ended (done): it is there. [1 actions, 0.1 s]' }] } : name === 'swoopdive_stop' ? { content: [{ type: 'text', text: 'Stopped.' }] } : screen('"Next" button 5,5')) };
  const d = createChatDriver({ baseUrl: 'https://api.anthropic.com/v1', apiKey: KEY, model: 'claude-x', format: 'anthropic', hands: 'lines', tools: () => tools, retryMs: 1, fetchFn: async (u, q) => { asked.push(JSON.parse(q.body).output_config.effort); return stream([answers[Math.min(asked.length, 3) - 1]]); } });
  const r = await d.run({ task: 'Go through it', onEvent() {} }); assert.strictEqual(r.status, 'done', r.message); assert.deepStrictEqual(asked, ['low', 'high', 'low']);
});
test('any AI: a job in the Anthropic format: address, key, tools, results and pictures as it wants them', async () => {
  const x = made([[{ think: 'sig1' }, 'I look.', ['swoopdive_start', { task: 't', app: 'Notes' }]], [['swoopdive_step', { action: 'type', text: 'héllo' }]], [END]], ['Started. Picture 1, 8×5 pixels.', { isError: true, content: [{ type: 'text', text: 'Not done: no field. Picture 2, 8×5 pixels.' }, PIC] }, OVER]);
  const r = await x.run('write hello', { context: 'This was spoken.' }); assert.deepStrictEqual([r.status, r.message], ['done', 'It is ready.']); assert.strictEqual(x.urls[0], 'https://api.anthropic.com/v1/messages'); const h = x.headers[0]; assert.deepStrictEqual([h['x-api-key'], h.authorization, h['anthropic-version']], [KEY, undefined, '2023-06-01']);
  const [a, b, c] = x.asked; assert.ok(a.stream && a.max_tokens > 1000 && !('temperature' in a) && !('tool_choice' in a)); assert.match(a.system[0].text, /SwoopDive/); assert.deepStrictEqual(a.output_config, { effort: 'low' }); assert.deepStrictEqual(a.tools.map((t) => [t.name, t.input_schema.type]).slice(0, 2), [['swoopdive_start', 'object'], ['swoopdive_step', 'object']]);
  assert.strictEqual(a.messages[0].content[0].text, 'write hello\n\n(This was spoken.)'); assert.deepStrictEqual(unmarked(b.messages[1]), { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig1' }, { type: 'text', text: 'I look.' }, { type: 'tool_use', id: 't2', name: 'swoopdive_start', input: { task: 't', app: 'Notes' } }] });
  const res = b.messages[2].content; assert.deepStrictEqual([res[0].type, res[0].tool_use_id, res[0].is_error, res[2].type, res[2].source], ['tool_result', 't2', undefined, 'image', { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' }]); assert.strictEqual(c.messages[4].content[0].is_error, true); assert.deepStrictEqual(x.calls[1], ['swoopdive_step', { action: 'type', text: 'héllo' }]);
  assert.deepStrictEqual(x.events.filter((e) => e.kind !== 'usage').map((e) => e.command || e.kind), ['started', 'model_text', 'open Notes', 'type 5 characters', 'ended']);
});

test('any AI: signed thoughts stay valid: nothing earlier is changed, and at most four places are marked for the cache', async () => {
  const view = (n) => ({ content: [{ type: 'text', text: `Done. Picture ${n}, 8×5 pixels.` }, PIC], screen: `In front: App ${n}.`, rich: n % 2 === 0 }); const x = made([[{ think: 'a' }, START], [{ think: 'b' }, NEXT], [{ think: 'c' }, NEXT], [{ think: 'd' }, NEXT], [{ think: 'e' }, NEXT], [END]], [view(1), view(2), view(3), view(4), view(5), OVER]);
  assert.strictEqual((await x.run('go on')).status, 'done'); assert.strictEqual(x.asked.length, 6);
  for (let i = 1; i < x.asked.length; i++) { const p = unmarked(x.asked[i - 1]); const n = unmarked(x.asked[i]); assert.deepStrictEqual(n.messages.slice(0, p.messages.length), p.messages, `request ${i + 1} only adds`); assert.deepStrictEqual([n.system, n.tools], [p.system, p.tools]); assert.ok(JSON.stringify(x.asked[i]).split('"cache_control"').length <= 5); }
});

test('any AI: a long talk is cut back in one stroke, its thoughts with it', async () => {
  const big = (n) => ({ content: [{ type: 'text', text: `Done. Picture ${n}, 8×5 pixels.` }, PIC], screen: `App ${n}. ${'x'.repeat(60000)}`, rich: true }); const x = made([[{ think: 'a' }, START], ...Array(5).fill([{ think: 'b' }, NEXT]), [END]], [1, 2, 3, 4, 5, 6].map(big).concat(OVER));
  assert.strictEqual((await x.run('go on')).status, 'done'); const sizes = x.asked.map((a) => (JSON.stringify(a.messages).match(/x{60000}/g) || []).length); assert.deepStrictEqual(sizes, [0, 1, 2, 3, 1, 2, 3], 'back to the last whole view'); assert.ok(!JSON.stringify(x.asked[5].messages.slice(0, -2)).includes('"thinking"')); assert.match(JSON.stringify(x.asked[5].messages[2]), /left out/);
  for (const a of x.asked) for (const m of a.messages) assert.ok(m.content.length && m.content.every((b) => b.type !== 'text' || b.text.trim()), 'no empty block');
});

test('any AI: what a service refuses is put right once, and the same question is asked again', async () => {
  const no = (message, status = 400) => () => json({ type: 'error', error: { type: 'invalid_request_error', message } }, status);
  const a = made([[{ think: 'a' }, START], no('messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.'), [END]], ['Started. Picture 1, 8×5 pixels.', OVER]); assert.strictEqual((await a.run('go')).status, 'done'); assert.ok(JSON.stringify(a.asked[1]).includes('"thinking"') && !JSON.stringify(a.asked[2]).includes('"thinking"'));
  const b = made([no('max_tokens: 16000 > 8192, which is the maximum allowed'), no('output_config.effort is not supported'), ['Yes.']]); assert.strictEqual((await b.run('are you there?')).message, 'Yes.'); assert.deepStrictEqual(b.asked.map((q) => [q.max_tokens, !!q.output_config]), [[16000, true], [8192, true], [8192, false]]);
  const c = made([no('invalid model')]); const r = await c.run('x'); assert.deepStrictEqual([r.status, r.code, c.asked.length], ['failed', 'live_error', 2]); assert.match(r.message, /^Anthropic: 400 .*invalid model/);
  const d = made([() => stream(['I cannot help with that.'], 'refusal')]); const q = await d.run('x'); assert.strictEqual(q.status, 'failed'); assert.match(q.message, /declined.*cannot help/);
  const e = made([() => new Response('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n', { headers: { 'content-type': 'text/event-stream' } }), ['Yes.']]); assert.strictEqual((await e.run('there?')).message, 'Yes.');
  const say = (m) => new Response(`data: ${JSON.stringify({ choices: [{ delta: m }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }); const call = (name, a2) => ({ tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(a2) }, extra_content: { google: { thought_signature: 'S' } } }] });
  const f = made([() => say({ ...call(...START), reasoning_content: 'hm' }), () => json({ message: "Unexpected role 'user' after role 'tool'" }, 400), () => say(call(...END))], ['Started. Picture 1, 8×5 pixels.', OVER], { format: 'openai', baseUrl: 'https://ai.example/v1' }); assert.strictEqual((await f.run('go')).status, 'done');
  const back = f.asked[1].messages.find((m) => m.tool_calls); assert.deepStrictEqual([back.reasoning_content, back.tool_calls[0].extra_content.google.thought_signature], ['hm', 'S'], 'what belongs to the model goes back to it'); const roles = f.asked[2].messages.map((m) => m.role); assert.ok(!roles.some((role, i) => role === 'user' && roles[i - 1] === 'tool'));
});

/** A computer on the net that answers at some of its places. */
function host(places) { const seen = []; return { seen, fetch: async (url, q = {}) => { seen.push([url, (q.headers || {})['x-api-key'] || '', (q.headers || {}).authorization || '']); const p = places[new URL(url).pathname]; return p ? p(q.body ? JSON.parse(q.body) : null, q) : new Response('404 page not found', { status: 404 }); } }; }
const red = (b) => { const t = JSON.stringify(b.messages); const n = b.tools[b.tools.length - 1]; const s = (n.function ? n.function.parameters : n.input_schema).properties; const word = /pass word is \\?"(\w+)/.exec(JSON.stringify(b)); return s.color ? { color: /image/.test(t) ? 'red' : '?' } : { word: word && /Which pass word/.test(t) ? word[1] : 'Paris' }; };
const chat = (f = red) => (b) => json({ choices: [{ message: { tool_calls: [{ id: '1', function: { name: 'answer', arguments: JSON.stringify(f(b)) } }] } }] }); const messages = (f = red) => (b) => stream([['answer', f(b)]], 'tool_use');
const find = (h, baseUrl, o = {}) => findDoor({ baseUrl, apiKey: KEY, model: 'm', tools: () => ({}), fetchFn: h.fetch, retryMs: 1, ...o });

test('any AI: the format and the exact place are found by trying, and the key stays at that address', async () => {
  const a = host({ '/v1/messages': messages() }); const r = await find(a, 'https://ai.example'); assert.deepStrictEqual([r.format, r.base, r.sees], ['anthropic', 'https://ai.example/v1', true]); assert.ok(a.seen.every(([u]) => new URL(u).origin === 'https://ai.example')); assert.strictEqual(a.seen.at(-1)[1], KEY);
  const b = host({ '/v1/chat/completions': chat(), '/v1/messages': messages() }); assert.deepStrictEqual((({ format, base }) => [format, base])(await find(b, 'https://ai.example/')), ['openai', 'https://ai.example/v1']); assert.strictEqual(b.seen.length, 1, 'the likely place comes first');
  const c = host({ '/anthropic/v1/messages': messages() }); assert.strictEqual((await find(c, 'https://ai.example/anthropic')).base, 'https://ai.example/anthropic/v1'); const d = host({ '/v1/messages': messages() }); assert.strictEqual((await find(d, 'https://ai.example/v1/messages')).format, 'anthropic'); assert.strictEqual(d.seen.length, 1);
  await assert.rejects(find(host({}), 'https://ai.example'), /neither in the OpenAI nor in the Anthropic format/); await assert.rejects(find(host({ '/v1/chat/completions': () => json({ error: { message: `bad key ${KEY}` } }, 401) }), 'https://ai.example'), (e) => /401 .*\(key\)/.test(e.message) && !e.message.includes(KEY));
  const page = () => new Response('<!doctype html><p>Welcome', { headers: { 'content-type': 'text/html' } }); assert.strictEqual((await find(host({ '/v1/chat/completions': page, '/v1/messages': messages() }), 'https://ai.example/v1')).format, 'anthropic');
  let n = 0; await assert.rejects(findDoor({ baseUrl: 'https://ai.example', apiKey: KEY, model: 'm', tools: () => ({}), retryMs: 1, fetchFn: async () => { n++; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } }), /ENOTFOUND/); assert.strictEqual(n, 3, 'an address that is not there is not tried in every format');
  await assert.rejects(find(host({ '/v1/chat/completions': () => json({ error: { message: 'The model `m` does not exist' } }, 404) }), 'https://ai.example/v1/chat/completions'), /does not exist/);
});

test('any AI: a model without eyes works from the words; it gets no picture and is told so', async () => {
  const blind = (b) => (/image/.test(JSON.stringify(b.messages)) ? json({ error: { message: 'image_url is not supported by this model' } }, 400) : chat()(b)); const r = await find(host({ '/v1/chat/completions': blind }), 'https://ai.example/v1'); assert.deepStrictEqual([r.ok, r.sees], [true, false]);
  assert.strictEqual((await find(host({ '/v1/chat/completions': chat((b) => ('color' in red(b) ? { color: 'unknown' } : red(b))) }), 'https://ai.example/v1')).sees, false);
  const x = made([[START], [NEXT], [END]], ['Started. Picture 1, 8×5 pixels.', { content: [{ type: 'text', text: 'Done. Picture 2, 8×5 pixels.' }, PIC], screen: 'In front: Notes.', rich: false }, OVER], { sees: false }); assert.strictEqual((await x.run('go')).status, 'done');
  assert.ok(!x.asked.some((a) => JSON.stringify(a.messages).includes('"image"'))); assert.match(x.asked[0].system[0].text, /You get no pictures/); assert.match(JSON.stringify(x.asked[1].messages), /Nothing on it could be read/); assert.match(JSON.stringify(x.asked[2].messages), /In front: Notes/);
});

test('any AI: a model on this computer: no key, no encryption, and it must be able to keep the rules in mind', async () => {
  const good = host({ '/v1/chat/completions': chat() }); const r = await find(good, 'http://localhost:11434', { apiKey: '' }); assert.deepStrictEqual([r.base, r.name], ['http://localhost:11434/v1', 'Ollama']); assert.deepStrictEqual(good.seen[0].slice(1), ['', '']);
  await assert.rejects(find(host({ '/v1/chat/completions': chat((b) => ('word' in red(b) ? { word: 'none' } : red(b))) }), 'http://localhost:11434', { apiKey: '' }), /context length of 32,000/);
  const f = host({ '/v1/models': () => json({ data: [{ id: 'gemma:4b' }, { id: 'qwen-vl' }, { id: 'nomic-embed-text' }, { id: 'llama3' }] }), '/api/show': (b) => json({ capabilities: { 'gemma:4b': ['completion', 'vision'], 'qwen-vl': ['completion', 'vision', 'tools'], llama3: ['completion', 'tools'] }[b.model] }) });
  assert.deepStrictEqual(await findLocal({ fetchFn: (u, q) => (u.includes(':11434') ? f.fetch(u, q) : Promise.reject(new TypeError('no'))) }), [{ id: 'ollama', name: 'Ollama', url: 'http://localhost:11434/v1', models: ['qwen-vl', 'gemma:4b', 'llama3'] }]);
});

test('any AI: a model that Ollama only passes on to its own servers is told as such, stands behind those of this computer, and is never called a model of this computer', async () => {
  const f = host({ '/v1/models': () => json({ data: [{ id: 'big:cloud' }, { id: 'gpt-oss:120b-cloud' }, { id: 'renamed' }, { id: 'cloudy:7b' }, { id: 'small' }] }), '/api/show': (b) => json({ capabilities: b.model === 'small' ? ['completion'] : ['completion', 'vision', 'tools'], ...(b.model === 'renamed' ? { remote_host: 'https://ollama.com:443', remote_model: 'big' } : {}) }) });
  const [r] = await findLocal({ fetchFn: (u, q) => (u.includes(':11434') ? f.fetch(u, q) : Promise.reject(new TypeError('no'))) });
  assert.deepStrictEqual(r.models.slice(0, 2), ['cloudy:7b', 'small']); assert.deepStrictEqual([...r.cloud].sort(), ['big:cloud', 'gpt-oss:120b-cloud', 'renamed']);
  const at = 'http://localhost:11434/v1'; assert.deepStrictEqual([runsAt(at, 'big:cloud'), runsAt(at, 'gpt-oss:120b-cloud'), runsAt(at, 'cloudy:7b'), runsAt('https://api.openai.com/v1', 'x'), runsAt('http://192.168.1.5:11434/v1', 'big:cloud')], ['cloud', 'cloud', 'here', '', 'cloud']);
});

test('any AI: keys and addresses: whose they are, and what is not taken', () => {
  const of = (k) => { const w = whose(k); return [w.id, w.sure]; }; assert.deepStrictEqual([of('sk-ant-api03-x'), of('sk-or-v1-x'), of('sk-proj-x'), of('sk-0123'), of('AIzaSy'), of('gsk_x'), of('xai-x'), of('nvapi-x'), of('hello'), of('vck_x'), of('sk-tr-v1-x'), of('pplx-x')], [['anthropic', true], ['openrouter', true], ['openai', true], ['openai', false], ['gemini', true], ['groq', true], ['xai', true], ['nvidia', true], [undefined, undefined], ['vercel', true], ['trustedrouter', true], ['perplexity', true]]);
  assert.strictEqual(whose('sk-ant-x').url, 'https://api.anthropic.com/v1'); for (const s of SERVICES) if (s.url) { assert.strictEqual(baseOf(s.url), s.url); assert.strictEqual(nameOf(s.url), s.name); assert.strictEqual(doors(s.url).length, 1); assert.strictEqual(!!s.local, where(s.url) === 'here'); }
  for (const u of ['http://192.168.1.20:11434/v1', 'http://10.0.0.4:1234', 'http://172.20.1.1:8000/v1', 'http://studio-mac.local:1234/v1']) assert.strictEqual(where(u), 'near'); for (const u of ['http://ai.example/v1', 'http://10.0.0.4.evil.example/v1', 'http://172.32.0.1/v1', 'http://x.local.evil.example', 'http://192.168.1.20.nip.example', `https://u:p${'@'}ai.example`]) assert.throws(() => baseOf(u), u);
});

test('any AI: the models are listed in both formats, those that see first, those that cannot work a computer not at all', async () => {
  const a = host({ '/v1/models': () => json({ data: [{ id: 'claude-text', capabilities: { image_input: { supported: false } } }, { id: 'claude-sees', capabilities: { image_input: { supported: true } } }] }) }); assert.deepStrictEqual(await listModels({ baseUrl: 'https://api.anthropic.com/v1', apiKey: KEY, fetchFn: a.fetch }), ['claude-sees', 'claude-text']); assert.strictEqual(a.seen[0][1], KEY);
  const b = host({ '/v1/models': () => json({ data: [{ id: 'text-embedding-3' }, { id: 'openai/gpt-image-2' }, { id: 'google/nano-banana-3' }, { id: 'bytedance/seedance-2-6' }, { id: 'draws', architecture: { output_modalities: ['image'], input_modalities: ['text'] } }, { id: 'only-text', supported_parameters: ['temperature'] }, { id: 'works', supported_parameters: ['tools'] }] }) }); assert.deepStrictEqual(await listModels({ baseUrl: 'https://ai.example', apiKey: KEY, fetchFn: b.fetch }), ['only-text', 'works']);
});

test('any AI: the command line takes a name or an address, lists models, and needs no key for a server on this computer', async () => {
  const seen = []; const server = require('http').createServer((q, a) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { seen.push([q.method, q.url, q.headers.authorization || '', b]); a.setHeader('content-type', 'application/json');
    a.end(JSON.stringify(/models/.test(q.url) ? { data: [{ id: 'small-1' }, { id: 'embed-1' }] } : { choices: [{ message: { content: 'Nothing to do here.' }, finish_reason: 'stop' }] })); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const at = `http://127.0.0.1:${server.address().port}/v1`;
  const cli = (args, env = {}) => new Promise((res) => { const e = { ...process.env, ...env }; for (const k of ['SWOOPDIVE_AI', 'SWOOPDIVE_AI_MODEL', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) if (!(k in env)) delete e[k]; require('child_process').execFile(process.execPath, [require('path').join(__dirname, '../bin/swoopdive.js'), ...args], { env: e, timeout: 20000 }, (x, out, err) => res({ code: x ? x.code : 0, out, err })); });
  try {
    const [m, none, unknown, job] = await Promise.all([cli(['models', '--ai', at]), cli(['run', 'x', '--ai', 'groq']), cli(['run', 'x', '--ai', 'http://example.com', '--model', 'm', '--format', 'openai']), cli(['run', 'say something', '--ai', at, '--model', 'small-1', '--format', 'openai', '--blind', '--calls'], { SWOOPDIVE_AI_KEY: 'k-1' })]);
    assert.deepStrictEqual([m.code, m.out], [0, 'small-1\n']); assert.deepStrictEqual([none.code, /Which model\?/.test(none.err)], [2, true]); assert.ok(unknown.code && /https:/.test(unknown.err), unknown.err);
    assert.match(job.out, /Nothing to do here\./); const asked = seen.find((x) => x[0] === 'POST'); assert.deepStrictEqual([asked[1], asked[2], JSON.parse(asked[3]).model], ['/v1/chat/completions', 'Bearer k-1', 'small-1']); assert.ok(!/k-1/.test(job.out + job.err));
  } finally { server.close(); }
});

test('any AI: the list tells the name of each model and whether it sees pictures', async () => {
  const fetchFn = async () => new Response(JSON.stringify({ data: [{ id: 'blind', name: 'Blind One', input_modalities: ['text'] }, { id: 'sees', display_name: 'Seeing One', input_modalities: ['text', 'image'] }, { id: 'silent' }] }), { headers: { 'content-type': 'application/json' } });
  assert.deepStrictEqual(await listModels({ baseUrl: 'https://ai.example/v1', apiKey: 'k', detail: true, fetchFn }), [{ id: 'sees', name: 'Seeing One', sees: true }, { id: 'silent', name: '', sees: null }, { id: 'blind', name: 'Blind One', sees: false }]);
});
