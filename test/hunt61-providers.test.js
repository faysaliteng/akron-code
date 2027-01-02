'use strict';
require('./helpers/seal-home');
// Hunt round 23 (models, accounts, routing): the request shapes of Claude 4.7+ and 5.x, OpenAI's reasoning
// models, and the picked thinking level on its way to every provider.
const test = require('node:test');
const assert = require('node:assert/strict');

const pt = require('../electron/providertransport');
const llm = require('../electron/llm');
const cli = require('../electron/cli-runner');
const { toAnthropicBody } = pt._internal;

const user = [{ role: 'user', content: 'hi' }];
const body = (model, extra = {}, max = 32000, messages = user) => toAnthropicBody({ model, ...extra }, messages, null, max);

// Runs fn with a fetch that records each request body and answers with `reply(body, n)`.
async function withFetch(reply, fn) {
  const orig = global.fetch;
  const sent = [];
  global.fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    sent.push(b);
    return reply(b, sent.length);
  };
  try { return { out: await fn(), sent }; } finally { global.fetch = orig; }
}
const sse = (events) => new Response(events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
const bad = (message) => new Response(JSON.stringify({ error: { type: 'invalid_request_error', message } }), { status: 400, headers: { 'content-type': 'application/json' } });
const oaiOk = () => sse([{ choices: [{ delta: { content: 'ok' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const anthOk = (blocks = []) => sse([
  ...blocks,
  { type: 'content_block_delta', index: 9, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
  { type: 'message_stop' },
]);

test('claudeGeneration reads every spelling of a Claude id', () => {
  const g = pt.claudeGeneration;
  for (const id of ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-mythos-5', 'us.anthropic.claude-opus-5-6-v1:0', 'claude-opus-5-6@20261219', 'anthropic/claude-opus-5.6']) {
    assert.deepEqual(g(id), { adaptive: true, thinksByDefault: true, canDisable: false }, id);
  }
  for (const id of ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-5-5']) assert.deepEqual(g(id), { adaptive: true, thinksByDefault: true, canDisable: true }, id);
  for (const id of ['claude-opus-4-7', 'claude-opus-4.8']) assert.deepEqual(g(id), { adaptive: true, thinksByDefault: false, canDisable: false }, id);
  for (const id of ['claude-opus-4-6', 'claude-sonnet-4-5', 'claude-opus-4-20250514', 'claude-3-7-sonnet-20250219', 'gpt-5', '', null]) assert.equal(g(id).adaptive, false, String(id));
});

test('Claude 4.7+/5.x: a picked level is sent as effort, never as a token budget', () => {
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1', 'claude-opus-4-8']) {
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
      const b = body(model, { reasoningLevel: level }, 4096);
      assert.deepEqual(b.thinking, { type: 'adaptive', display: 'summarized' }, model + ' ' + level);
      assert.deepEqual(b.output_config, { effort: level });
      assert.ok(b.max_tokens > 4096, 'thinking counts towards max_tokens');
      for (const k of ['temperature', 'top_p', 'top_k', 'tool_choice']) assert.ok(!(k in b), k);
    }
  }
  const old = body('claude-sonnet-4-6', { reasoningLevel: 'xhigh' });
  assert.deepEqual(old.thinking, { type: 'enabled', budget_tokens: 16384 }, 'older models keep the budget, xhigh is not lost');
  assert.ok(!old.output_config);
});

test('Claude 5.x: a short or no-thinking call leaves room for the answer', () => {
  const off = body('claude-haiku-5-5', {}, 32);
  assert.deepEqual(off.thinking, { type: 'disabled' });
  assert.equal(off.max_tokens, 32);
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2']) {
    const b = body(model, { _disableThinking: true, reasoningLevel: 'low' }, 32);
    assert.equal(b.thinking, undefined, 'disabled is a 400 on ' + model);
    assert.deepEqual(b.output_config, { effort: 'low' });
    assert.ok(b.max_tokens >= 4096);
  }
  const auto = body('claude-opus-5-6', { reasoningLevel: 'auto' });
  assert.ok(!auto.thinking && !auto.output_config);
  assert.equal(auto.max_tokens, 32000);
  assert.deepEqual(Object.keys(body('claude-opus-4-8', { _disableThinking: true }, 300)).sort(), ['max_tokens', 'messages', 'model', 'stream']);
});

test('Claude 5.x: old thinking blocks are not sent back, and an earlier tool turn without them keeps thinking on', () => {
  const messages = [
    { role: 'user', content: 'read a.js' },
    { role: 'assistant', content: 'Reading', _anthropicThinkingBlocks: [{ type: 'thinking', thinking: 'x', signature: 's' }], tool_calls: [{ id: 't1', type: 'function', function: { name: 'Read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 't1', content: 'done' },
  ];
  const b = body('claude-opus-5-6', { reasoningLevel: 'high' }, 32000, messages);
  assert.ok(!JSON.stringify(b.messages).includes('"thinking"'));
  assert.equal(b.thinking.type, 'adaptive');
  assert.equal(body('claude-sonnet-4-6', { reasoningLevel: 'high' }, 32000, messages).messages[1].content[0].type, 'thinking');
});

test('a gateway that refuses effort, or an old signature, is answered without them', async () => {
  const p = { transport: 'anthropic', apiKey: 'k', baseURL: 'http://localhost:9' };
  const a = await withFetch((b) => (b.output_config ? bad('output_config: Extra inputs are not permitted') : anthOk()),
    () => pt.chatCompletion({ ...p, model: 'claude-opus-5-6', reasoningLevel: 'high' }, user, null, () => {}, undefined, 32000));
  assert.equal(a.out.content, 'ok');
  assert.equal(a.out.thinkingDropped, true);
  assert.equal(a.sent.length, 2);
  const messages = [...user, { role: 'assistant', content: 'yes', _anthropicThinkingBlocks: [{ type: 'thinking', thinking: 'x', signature: 'stale' }] }, { role: 'user', content: 'go' }];
  const s = await withFetch((b) => (JSON.stringify(b.messages).includes('stale') ? bad('messages.1.content.0: Invalid `signature` in `thinking` block') : anthOk()),
    () => pt.chatCompletion({ ...p, model: 'claude-sonnet-4-6', reasoningLevel: 'high' }, messages, null, () => {}, undefined, 32000));
  assert.equal(s.out.content, 'ok');
});

test('normalizeProvider keeps xhigh and max; providers with fewer levels get their highest', async () => {
  for (const l of ['low', 'medium', 'high', 'xhigh', 'max']) assert.equal(llm.normalizeProvider({ baseURL: 'http://localhost:9/v1', model: 'm', reasoningLevel: l }).reasoningLevel, l);
  assert.equal(llm.normalizeProvider({ baseURL: 'http://localhost:9/v1', model: 'm', reasoningLevel: 'silly' }).reasoningLevel, 'auto');
  const send = async (p) => (await withFetch(() => bad('stop here'), () => pt.chatCompletion({ apiKey: 'k', reasoningLevel: 'xhigh', ...p }, user, null, () => {}, undefined, 4000).catch(() => {}))).sent[0];
  assert.equal((await send({ transport: 'grok', model: 'grok-4.5' })).reasoning.effort, 'high');
  assert.equal((await send({ transport: 'google', model: 'gemini-2.5-pro' })).generationConfig.thinkingConfig.thinkingBudget, 24576);
  assert.equal((await send({ transport: 'zai', model: 'glm-5.4' })).thinking.type, 'enabled');
});

test('OpenAI-compatible path: no temperature for Claude 4.7+/5.x, and room for its thinking', async () => {
  const run = (model, max) => withFetch(oaiOk, () => llm.chatCompletion(llm.normalizeProvider({ baseURL: 'http://localhost:9/v1', apiKey: 'k', model }), user, null, () => {}, undefined, max));
  for (const model of ['claude-opus-5-6', 'anthropic/claude-sonnet-5.5']) {
    const { sent } = await run(model, 32);
    assert.ok(!('temperature' in sent[0]), model);
    assert.ok(sent[0].max_tokens >= 4096);
  }
  const { sent } = await run('claude-sonnet-4-6', 32);
  assert.equal(sent[0].temperature, 0.7);
  assert.equal(sent[0].max_tokens, 32);
});

test('OpenAI reasoning models: max_completion_tokens and no temperature, learned for the next turn', async () => {
  const p = llm.normalizeProvider({ baseURL: 'http://localhost:9/oai/v1', apiKey: 'k', model: 'gpt-5', maxTokens: 32000 });
  const reply = (b) => {
    if ('max_tokens' in b) return bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
    if ('temperature' in b) return bad("Unsupported value: 'temperature' does not support 0.7 with this model. Only the default (1) value is supported.");
    return oaiOk();
  };
  const first = await withFetch(reply, () => llm.chatCompletion(p, user, null, () => {}));
  assert.equal(first.out.content, 'ok');
  assert.equal(first.sent.at(-1).max_completion_tokens, 32000);
  assert.ok(first.sent.at(-1).stream_options, 'nothing else is given up');
  const second = await withFetch(reply, () => llm.chatCompletion(p, user, null, () => {}));
  assert.equal(second.sent.length, 1, 'the next turn asks the right way at once');
});

test('the picked level reaches Claude Code and Codex', () => {
  const eff = (args) => (args.includes('--effort') ? args[args.indexOf('--effort') + 1] : '');
  const claude = (level, opts = {}) => eff(cli.buildCliInvocation('claude', { model: 'claude-opus-5-6', reasoningLevel: level }, 'hi', '', { cwd: '/p', permissions: 'auto', ...opts }));
  assert.equal(claude('xhigh'), 'xhigh');
  assert.equal(claude('auto'), '');
  assert.equal(claude('high', { fastTurn: true }), '');
  assert.equal(eff(cli.warmSpecForKind('claude', '/bin/claude', { model: 'claude-opus-5-6', reasoningLevel: 'high' }, { cwd: '/p', permissions: 'auto', mcpConfigFile: '/tmp/m.json' }).args), 'high');
  const codex = (level) => cli.buildCliInvocation('codex', { model: 'gpt-5.5', reasoningLevel: level }, 'hi', '', { cwd: '/p', permissions: 'auto' });
  assert.ok(codex('high').includes('model_reasoning_effort=high'));
  assert.ok(codex('max').includes('model_reasoning_effort=xhigh'));
  assert.ok(!codex('auto').some((a) => /reasoning_effort/.test(a)));
});

test('"gemini" is not a "mini": flagship Gemini models are not ranked as small ones', () => {
  const ro = require('../electron/rescue-order');
  const ap = require('../electron/model-autopick');
  assert.deepEqual(['gemini-4-neon-high', 'gemini-2.5-pro', 'gemini-3.8-flash', 'gpt-5-mini'].map(ro.tierOf), [2, 3, 1, 1]);
  const haiku = { oauthProvider: 'claude:a', model: 'claude-haiku-5-5' };
  const carbon = { oauthProvider: 'antigravity:a', model: 'gemini-4-carbon-high' };
  assert.equal(ro.orderRescue([carbon, haiku], { oauthProvider: 'x:a', model: 'grok-4-fast' })[0], haiku, 'a small model is rescued by a small one');
  assert.ok(ap.capability('gemini-2.5-pro') > 45);
  assert.equal(ap.capability('gpt-4.1-mini'), 45);
  const row = (model) => ({ baseURL: 'https://api.example.com/v1', apiKey: 'k-' + model, model });
  assert.equal(llm.leanProviderOrder([row('gemini-4-carbon-high'), row('claude-haiku-5-5')])[0].model, 'claude-haiku-5-5');
});

test('"Free only" leaves out a paid gateway that happens to use port 3001', () => {
  const ap = require('../electron/model-autopick');
  const rows = [
    { baseURL: 'https://gateway.example.com:3001/v1', apiKey: 'k', model: 'claude-opus-5-6' },
    { baseURL: 'http://localhost:3001/v1', model: 'llama-3.3-70b' },
    { baseURL: 'https://openrouter.ai/api/v1', apiKey: 'k', model: 'meta/llama:free' },
  ];
  assert.deepEqual(ap.candidates(rows, 'free', 4, false).map((r) => r.model).sort(), ['llama-3.3-70b', 'meta/llama:free']);
});

test('lanes: every variable that names the copied database follows, others stay', () => {
  const ldb = require('../electron/lanes-db');
  const loop = [127, 0, 0, 1].join('.');
  const vars = {
    DATABASE_URL: 'postgresql://a:p@localhost:5432/shop?schema=public',
    DIRECT_URL: `postgresql://a:p@${loop}/shop`,
    ANALYTICS_URL: 'postgres://a:p@localhost:5432/other',
    REMOTE_URL: 'postgres://a:p@db.example.com:5432/shop',
    NAME: 'shop',
  };
  assert.deepEqual(ldb.sameDatabaseVars(vars, ldb.postgresFromEnv(vars), 'shop_lane_1'), [['DIRECT_URL', `postgresql://a:p@${loop}/shop_lane_1`]]);
  assert.match(require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'lanes.js'), 'utf8'), /sameDatabaseVars\(vars, pg, c\.name\)\) ldb\.setEnvVar\(envFile, k, u\)/);
});

// ---- media studio ----
const mg = require('../electron/media-gen');
const ffmpeg = mg.resolveFfmpeg();
const noFfmpeg = ffmpeg && mg.resolveFfprobe() ? false : 'no ffmpeg here';
const ff = (...a) => require('child_process').execFileSync(ffmpeg, ['-v', 'error', '-y', ...a], { maxBuffer: 1 << 28 });
const mediaDir = () => require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'hunt61-media-'));

test('WebP without cwebp or ffmpeg is a picture other programs can read', { skip: noFfmpeg }, () => {
  const w = 5; const h = 3; const rgba = Buffer.alloc(w * h * 4, 255);
  for (let i = 0; i < w * h; i++) { rgba[i * 4] = i * 10; rgba[i * 4 + 1] = 200 - i; rgba[i * 4 + 2] = i * 3; }
  const file = require('path').join(mediaDir(), 'a.webp');
  require('fs').writeFileSync(file, mg.encodeLosslessWebpVP8L(w, h, rgba));
  assert.ok(ff('-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-').equals(rgba));
});

test('a phone photo stored on its side is edited upright', async () => {
  const w = 48; const h = 32; const data = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const i = (y * w + x) * 4; data[i + 1] = 0; data[i + 2] = 0; } // red, top left
  const jpg = require('jpeg-js').encode({ width: w, height: h, data }, 95).data;
  const tiff = Buffer.alloc(26);
  tiff.write('MM', 0, 'latin1'); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4); tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x112, 10); tiff.writeUInt16BE(3, 12); tiff.writeUInt32BE(1, 14); tiff.writeUInt16BE(6, 18);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 34]), Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const file = require('path').join(mediaDir(), 'p.jpg');
  require('fs').writeFileSync(file, Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]));
  const img = await mg.decodeImageBuffer(file);
  assert.deepEqual([img.width, img.height], [32, 48]);
  const green = (x, y) => img.data[(y * img.width + x) * 4 + 1];
  assert.ok(green(24, 8) < 80 && green(8, 8) > 180, 'the red corner is top right after a quarter turn');
  // Cut-off or odd EXIF never stops the decode.
  require('fs').writeFileSync(file, Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, 12]), Buffer.from('Exif\0\0MM\0\0', 'latin1'), jpg.subarray(2)]));
  assert.equal((await mg.decodeImageBuffer(file)).width, 48);
});

test('an AI edit never saves an unrelated new picture as the edited one', async (t) => {
  const dir = mediaDir();
  const file = require('path').join(dir, 'in.png');
  const { PNG } = require('pngjs');
  require('fs').writeFileSync(file, PNG.sync.write(new PNG({ width: 40, height: 40 })));
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ data: [{ b64_json: require('fs').readFileSync(file).toString('base64') }] }), { status: 200 }); };
  t.after(() => { globalThis.fetch = realFetch; });
  await assert.rejects(mg.editImage({ input_path: file, operation: 'ai_edit', instruction: 'make the sky red', model: 'gpt-image-1', noSubscription: true },
    { cwd: dir, store: false, provider: { baseURL: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-image-1' } }), /cannot change an existing one/);
  assert.equal(calls, 0);
  assert.deepEqual(require('fs').readdirSync(dir), ['in.png']);
});

test('video edits: .webm in and out, sound kept, sizes, portrait phone video, WebVTT times', { skip: noFfmpeg }, async () => {
  const dir = mediaDir();
  const at = (n) => require('path').join(dir, n);
  const ctx = { cwd: dir };
  ff('-f', 'lavfi', '-i', 'testsrc=size=161x91:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libvpx', at('a.webm'));
  for (const a of [{ operation: 'trim', end_sec: 0.5 }, { operation: 'speed', speed_factor: 4 }, { operation: 'compress' }, { operation: 'resize', width: 80 }, { operation: 'add_subtitles', subtitles_srt: '1\n00:00.000 --> 00:01.000\nhi\n' }, { operation: 'compress', output_path: 'b.mp4' }]) {
    const r = await mg.editVideo({ input_path: 'a.webm', ...a }, ctx);
    assert.equal(r.hasAudio, true, a.operation);
    assert.equal(r.videoCodec, a.output_path ? 'h264' : 'vp8', a.operation);
    if (a.operation === 'resize') assert.deepEqual([r.width, r.height], [80, 46]);
  }
  // The new sound replaces the old one: the source is silent here only in the new track.
  ff('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '1', at('silence.wav'));
  const swapped = await mg.editVideo({ input_path: 'a.webm', operation: 'add_audio', extra_inputs: ['silence.wav'] }, ctx);
  assert.ok(ff('-i', swapped.path, '-vn', '-ac', '1', '-f', 's16le', '-').every((b) => b === 0 || b === 255 || b === 1), 'only the new, silent track');
  // Portrait phone video: stored 64x32, shown 32x64.
  ff('-f', 'lavfi', '-i', 'color=c=blue:size=64x32:rate=10:duration=1', '-pix_fmt', 'yuv420p', at('flat.mp4'));
  ff('-display_rotation', '90', '-i', at('flat.mp4'), '-c', 'copy', at('phone.mp4'));
  const probe = await mg.probeVideo(at('phone.mp4'));
  assert.deepEqual([probe.width, probe.height], [32, 64]);
  for (const a of [{ operation: 'trim', end_sec: 0.5 }, { operation: 'compress' }]) { const r = await mg.editVideo({ input_path: 'phone.mp4', ...a }, ctx); assert.deepEqual([r.width, r.height], [32, 64], a.operation); }
  // Two cues, WebVTT times without hours: the second one is on the picture only in its own time.
  ff('-f', 'lavfi', '-i', 'color=c=blue:size=320x120:rate=10:duration=2', '-pix_fmt', 'yuv420p', at('blue.mp4'));
  const sub = await mg.editVideo({ input_path: 'blue.mp4', operation: 'add_subtitles', subtitles_srt: 'WEBVTT\n\n00:00.000 --> 00:00.500\nA\n\n00:01.000 --> 00:02.000\nHELLO\n' }, ctx);
  const white = (sec) => ff('-ss', String(sec), '-i', sub.path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-').filter((v) => v > 180).length;
  assert.equal(white(0.8), 0);
  assert.ok(white(1.5) > 50);
});

test('ffmpeg that ends early gives an error, not an unhandled EPIPE', { skip: noFfmpeg }, async () => {
  // GenerateVideo pipes its frames into ffmpeg; an unknown container makes ffmpeg stop at once.
  const dir = mediaDir();
  await assert.rejects(mg.generateVideo({ prompt: 'x', duration_sec: 2, forceOffline: true, output_path: 'v.nosuchformat' }, { cwd: dir, store: false }), /ffmpeg.* exited/);
  await new Promise((r) => setTimeout(r, 50));
});

test('second opinion: a review whose fix holds a code block is read; Grok, Kimi and GLM are three vendors', () => {
  const duet = require('../electron/duet-review');
  const review = { summary: 's', findings: [{ title: 't', fix: 'Use:\n```js\nif (a) { b(); }\n```' }] };
  const json = JSON.stringify(review);
  for (const reply of [json, '```json\n' + json + '\n```', 'Here it is:\n```json\n' + json + '\n```\nDone.']) assert.deepEqual(duet.parseJsonResponse(reply), review);
  assert.deepEqual(duet.parseJsonResponse('Example: { not json }\n```json\n{"summary":"x","findings":[]}\n```'), { summary: 'x', findings: [] });
  assert.equal(duet.parseJsonResponse('null').unanswered, true);
  assert.deepEqual(['grok-4.7', 'kimi-k3', 'glm-5.4', 'zai-coding'].map(duet.detectModelFamily), ['grok', 'kimi', 'glm', 'glm']);
  const bon = require('../electron/best-of-n');
  assert.deepEqual(bon.pickCandidates(['grok-4.7', 'grok-4.6', 'kimi-k3', 'glm-5.4'].map((model) => ({ model })), { n: 3 }).map((r) => r.model), ['grok-4.7', 'kimi-k3', 'glm-5.4']);
});

test('Codex usage: every model call of the turn counts, the cached part once', async () => {
  const { EventEmitter } = require('events');
  const { PassThrough } = require('stream');
  const cas = require('../electron/codex-app-server');
  const usage = require('../electron/usage-estimator');
  const bd = (i, c, o) => ({ inputTokens: i, cachedInputTokens: c, outputTokens: o, totalTokens: i + o });
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    const send = (o) => child.stdout.write(JSON.stringify(o) + '\n');
    child.kill = () => { setImmediate(() => child.emit('exit', null, 'SIGTERM')); return true; };
    child.stdin.on('data', (d) => String(d).split('\n').filter(Boolean).map((l) => JSON.parse(l)).forEach((m) => {
      if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 't' } } });
      else if (m.method === 'turn/start') {
        send({ id: m.id, result: { turn: { id: 'T2' } } });
        const tick = (last, total) => send({ method: 'thread/tokenUsage/updated', params: { threadId: 't', turnId: 'T2', tokenUsage: { last, total, modelContextWindow: 100000 } } });
        // The thread already holds 5,500 tokens of an earlier turn; this turn makes three calls.
        tick(bd(1000, 0, 100), bd(6000, 2000, 600));
        tick(bd(1200, 1000, 50), bd(7200, 3000, 650));
        tick(bd(1300, 1200, 30), bd(8500, 4200, 680));
        send({ method: 'item/agentMessage/delta', params: { threadId: 't', turnId: 'T2', delta: 'ok' } });
        send({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'T2', status: 'completed' } } });
      } else if (m.id != null) send({ id: m.id, result: {} });
    }));
    return child;
  };
  const r = await cas.runTurn({ bin: '/fake/codex', env: process.env, cwd: process.env.AUTOBOT_HOME || __dirname, provider: { model: 'm' }, convId: 'h61-usage', messages: [{ role: 'user', content: 'hi' }], prompt: 'hi', spawnImpl });
  cas.disposeAll('test');
  const u = usage.normalizeCallUsage(r.usage);
  assert.deepEqual([u.prompt_tokens, u.completion_tokens, u.cache_read_input_tokens, u.total_tokens, u.context_tokens], [3500, 180, 2200, 3680, 1300]);
  const cli = require('../electron/cli-runner');
  const st = { streamedText: '', seenToolIds: new Set() };
  cli.parseNdjsonEvent({ type: 'turn.completed', usage: { input_tokens: 3500, cached_input_tokens: 2200, output_tokens: 180 } }, st, () => {}, () => {});
  const e = usage.normalizeCallUsage(st.usage);
  assert.deepEqual([e.prompt_tokens, e.cache_read_input_tokens, e.total_tokens], [3500, 2200, 3680]);
});

test('free router: a request that is too large gets its 413; Cohere lists its chat models', async () => {
  const fl = require('../electron/freellm');
  const realFetch = global.fetch;
  const asked = [];
  global.fetch = async (u, o) => {
    if (!/api\.cohere\.com/.test(String(u))) return realFetch(u, o);
    asked.push(String(u));
    if (/compatibility/.test(String(u))) return new Response('{"message":"not found"}', { status: 404 });
    return new Response(JSON.stringify({ models: [{ name: 'command-x', endpoints: ['chat'] }, { name: 'embed-x', endpoints: ['embed'] }] }), { status: 200 });
  };
  let h = null;
  try {
    fl._discoveryCache.clear();
    const ids = (await fl.listModels(fl.normalizeConfig({ providers: { cohere: { apiKey: 'k' } } }))).filter((m) => m.provider === 'cohere').map((m) => m.id);
    assert.deepEqual(ids, ['cohere/command-r-08-2024', 'cohere/command-x']);
    assert.equal(asked.length, 1);
    h = await fl.start({ config: { port: 0, token: 't', providers: { groq: { apiKey: 'k' } } } });
    const body = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(12 * 1024 * 1024) }] });
    const res = await realFetch(h.url + '/chat/completions', { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error.message, /too large/);
  } finally { global.fetch = realFetch; fl._discoveryCache.clear(); if (h) await h.stop(); }
});

test('frontmatter: "- " lines of a description never join the tools list above it', () => {
  const { data } = require('../electron/claudeconfig').parseFrontmatter('---\nname: x\ntools:\n  - Read\n  - Grep\ndescription: |\n  Use when:\n  - the user asks for a script\n---\nbody');
  assert.deepEqual(data.tools, ['Read', 'Grep']);
  assert.match(data.description, /the user asks for a script/);
});

test('terminal CLI: Ctrl+C in the REPL stops the running turn; review --ci fails when the reviewer gave no review', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { PassThrough } = require('node:stream');
  const { execFileSync } = require('node:child_process');
  const cli = require('../electron/cli/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h61-cli-'));
  const errWrite = process.stderr.write; const outWrite = process.stdout.write;
  let said = '';
  const duet = require('../electron/duet-review'); const hydrate = require('../electron/provider-hydrate');
  const real = [duet.runDuetReview, hydrate.resolveRuntimeForTurn];
  try {
    const input = new PassThrough();
    const rl = require('node:readline').createInterface({ input, output: new PassThrough(), terminal: true });
    cli._internal.createReplLineSource(rl, new PassThrough());
    let exited = null; let begun;
    const started = new Promise((r) => { begun = r; });
    process.stderr.write = (s) => { said += s; return true; };
    const turn = cli.runAgentCliTurn({
      prompt: 'long job', cwd: dir, json: false, streamJson: false, sessionDbPath: path.join(dir, 's.db'), providerOverride: { model: 'm', apiKey: 'k', baseURL: 'http://localhost:9/v1' },
      exitImpl: (c) => { exited = c; },
      runAgentImpl: async () => { begun(); await new Promise((r) => setTimeout(r, 400)); return [{ role: 'assistant', content: 'finished' }]; },
    });
    await started;
    input.write('\x03');
    const res = await turn;
    assert.equal(res.exitCode, 130);
    assert.equal(exited, 130);
    assert.equal(res.summary.interrupted, true);
    // Between turns Ctrl+C closes the prompt, as before.
    const closed = new Promise((r) => rl.once('close', r));
    input.write('\x03');
    await closed;

    execFileSync('git', ['init', '-q', dir]);
    fs.writeFileSync(path.join(dir, 'a.js'), 'let a = 1;\n');
    execFileSync('git', ['-C', dir, 'add', 'a.js']);
    hydrate.resolveRuntimeForTurn = async () => ({ provider: { model: 'm', apiKey: 'k', baseURL: 'http://localhost:9/v1' } });
    duet.runDuetReview = async () => ({ ok: false, summary: 'Review not done: the reviewer did not answer.', findings: [] });
    process.stdout.write = () => true;
    said = '';
    assert.equal(await cli.runReviewCli({ cwd: dir, ci: true }), 1);
    assert.match(said, /no review ran.*Review not done/);
    duet.runDuetReview = async () => ({ ok: true, summary: 'ok', findings: [] });
    assert.equal(await cli.runReviewCli({ cwd: dir, ci: true }), 0);
  } finally {
    process.stderr.write = errWrite; process.stdout.write = outWrite;
    [duet.runDuetReview, hydrate.resolveRuntimeForTurn] = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
