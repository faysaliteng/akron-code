'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// llm.complete() / fim.completeOnce(): the verified FIM token-template table, the
// request shape per provider (against fake local HTTP servers), abort, the chat
// allowlist, and that llm.complete delegates to fim.js. Network = localhost only.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const fim = require('../electron/ide/fim');
const llm = require('../electron/llm');

function fakeServer(handler) {
  const reqs = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const rec = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null, closed: false };
      reqs.push(rec);
      res.on('close', () => { if (!res.writableEnded) rec.closed = true; });
      handler(req, res, rec);
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    resolve({ srv, reqs, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); }) });
  }));
}
const json = (res, obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

// ---- Template table: every entry carries the source it was verified against ----

test('FIM_TEMPLATES: every entry has a dated verified-source comment with the exact URL', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'fim.js'), 'utf8');
  const begin = src.indexOf('// FIM_TEMPLATES:BEGIN');
  const end = src.indexOf('// FIM_TEMPLATES:END');
  assert.ok(begin > 0 && end > begin, 'table is fenced with BEGIN/END markers');
  const block = src.slice(begin, end);
  // Split into one chunk per entry (from one `id:` to the next).
  const ids = [...block.matchAll(/^\s*id: '([^']+)',$/gm)];
  assert.strictEqual(ids.length, fim.FIM_TEMPLATES.length, 'every runtime entry is in the fenced block');
  assert.deepStrictEqual(ids.map((m) => m[1]), fim.FIM_TEMPLATES.map((t) => t.id));
  for (let i = 0; i < ids.length; i++) {
    const chunk = block.slice(ids[i].index, i + 1 < ids.length ? ids[i + 1].index : block.length);
    assert.match(chunk, /\/\/ Verified 2026-11-29:/, `${ids[i][1]}: verified date`);
    const urls = [...chunk.matchAll(/\/\/.*?(https:\/\/\S+)/g)].map((m) => m[1]);
    assert.ok(urls.some((u) => /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/blob\/main\/(tokenizer_config\.json|tokenizer\.json|README\.md)$/.test(u)),
      `${ids[i][1]}: cites a Hugging Face tokenizer/model-card URL (${urls.join(', ')})`);
  }
  for (const t of fim.FIM_TEMPLATES) {
    assert.ok(t.match instanceof RegExp, `${t.id}: match`);
    assert.ok(t.pre && t.suf && typeof t.mid === 'string', `${t.id}: pre/suf/mid`);
    assert.ok(['psm', 'spm'].includes(t.order), `${t.id}: order`);
    assert.ok(Array.isArray(t.stop) && t.stop.length, `${t.id}: stop`);
  }
  // Left-out models are marked in the required wording.
  assert.match(src, /\/\/ deepseek-coder-v2: token template unverified — disabled/);
});

test('templates: model matching, prompt layout and request format detection', () => {
  const id = (m) => (fim.fimTemplateFor(m) || {}).id || null;
  assert.strictEqual(id('Qwen/Qwen2.5-Coder-7B'), 'qwen2.5-coder');
  assert.strictEqual(id('qwen2.5-coder:1.5b-base'), 'qwen2.5-coder');
  assert.strictEqual(id('Qwen/Qwen2.5-Coder-7B-Instruct'), null, 'instruct variants are not in the table');
  assert.strictEqual(id('bigcode/starcoder2-15b'), 'starcoder2');
  assert.strictEqual(id('deepseek-coder:6.7b-base'), 'deepseek-coder-v1-base');
  assert.strictEqual(id('deepseek-coder-v2:16b-lite-base'), null, 'v2 is unverified');
  assert.strictEqual(id('codellama:7b-code'), 'codellama-infill');
  assert.strictEqual(id('codellama/CodeLlama-13b-Instruct-hf'), 'codellama-infill');
  assert.strictEqual(id('codellama/CodeLlama-34b-hf'), null, '34B has no infilling');
  assert.strictEqual(id('codellama/CodeLlama-7b-Python-hf'), null, 'Python variants have no infilling');
  assert.strictEqual(id('mistralai/Codestral-22B-v0.1'), 'codestral-22b');

  const t = (name) => fim.FIM_TEMPLATES.find((x) => x.id === name);
  assert.strictEqual(fim.applyFimTemplate(t('qwen2.5-coder'), 'P', 'S'), '<|fim_prefix|>P<|fim_suffix|>S<|fim_middle|>');
  assert.strictEqual(fim.applyFimTemplate(t('starcoder2'), 'P', 'S'), '<fim_prefix>P<fim_suffix>S<fim_middle>');
  assert.strictEqual(fim.applyFimTemplate(t('deepseek-coder-v1-base'), 'P', 'S'), '<｜fim▁begin｜>P<｜fim▁hole｜>S<｜fim▁end｜>');
  assert.strictEqual(fim.applyFimTemplate(t('codellama-infill'), 'P', 'S'), '<PRE> P <SUF>S <MID>');
  assert.strictEqual(fim.applyFimTemplate(t('codestral-22b'), 'P', 'S'), '[SUFFIX]S[PREFIX]P', 'Codestral is suffix-first');

  const fmt = (baseURL, model) => fim.detectFimFormat({ baseURL, model });
  assert.strictEqual(fmt('http://127.0.0.1:8000/v1/', 'bigcode/starcoder2-7b'), 'completions');
  assert.strictEqual(fmt('http://127.0.0.1:11434/', 'deepseek-coder:6.7b-base'), 'ollama');
  assert.strictEqual(fmt('http://127.0.0.1:11434/', 'codestral:22b'), 'ollama', 'a local Codestral is not sent to the Mistral API shape');
  assert.strictEqual(fmt('https://api.openai.com/v1/', 'gpt-4o-mini'), 'chat');
  assert.strictEqual(fmt('https://openrouter.ai/api/v1/', 'anthropic/claude-sonnet-4.5'), 'chat');
  assert.strictEqual(fmt('https://api.openai.com/v1/', 'o3-mini'), 'none', 'reasoning models are not on the chat allowlist');
  assert.strictEqual(fmt('http://127.0.0.1:8000/v1/', 'my-org/some-base-model'), 'none');
  assert.strictEqual(fmt('http://127.0.0.1:11434/', 'nomic-embed-text'), 'none');
});

// ---- Request shapes per provider ----

test('completeOnce: request shape per provider against fake local servers', async () => {
  const fake = await fakeServer((req, res, rec) => {
    if (req.url === '/beta/completions') return json(res, { model: 'deepseek-chat', choices: [{ text: 'ds', finish_reason: 'stop' }], usage: { completion_tokens: 1 } });
    if (req.url === '/v1/fim/completions') return json(res, { model: 'codestral-latest', choices: [{ message: { content: 'ms' }, finish_reason: 'length' }] });
    if (req.url === '/v1/completions') return json(res, { model: rec.body.model, choices: [{ text: 'leg<file_sep>junk', finish_reason: 'length' }] });
    if (req.url === '/v1/chat/completions') return json(res, { model: rec.body.model, choices: [{ message: { content: '```js\nchat()\n```' }, finish_reason: 'stop' }] });
    if (req.url === '/api/show') {
      // qwen's Ollama template handles suffix; deepseek-coder base ships without one.
      return json(res, rec.body.model.startsWith('qwen') ? { template: '{{- if .Suffix }}<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>{{- end }}' } : {});
    }
    if (req.url === '/api/generate') return json(res, { model: rec.body.model, response: rec.body.raw ? 'raw<|EOT|>' : 'native', done: true, done_reason: 'stop', eval_count: 2 });
    res.writeHead(404); res.end();
  });
  const last = (url) => fake.reqs.filter((r) => r.url === url).pop();
  try {
    // DeepSeek native FIM
    let r = await fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/`, model: 'deepseek-chat', apiKey: 'sk-ds', fimFormat: 'deepseek' }, prefix: 'a', suffix: 'b', maxTokens: 9, stop: ['\n'] });
    assert.deepStrictEqual([r.text, r.model, r.finishReason, r.format], ['ds', 'deepseek-chat', 'stop', 'deepseek']);
    let q = last('/beta/completions');
    assert.deepStrictEqual([q.body.prompt, q.body.suffix, q.body.max_tokens, q.body.temperature], ['a', 'b', 9, 0]);
    assert.strictEqual(q.headers.authorization, 'Bearer sk-ds');

    // Mistral / Codestral native FIM
    r = await fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/`, model: 'codestral-latest', apiKey: 'k', fimFormat: 'mistral' }, prefix: 'a', suffix: 'b', temperature: 0.2 });
    assert.deepStrictEqual([r.text, r.finishReason], ['ms', 'length']);
    q = last('/v1/fim/completions');
    assert.deepStrictEqual([q.body.prompt, q.body.suffix, q.body.temperature], ['a', 'b', 0.2]);

    // Ollama, template supports suffix -> native { prompt, suffix }
    r = await fim.completeOnce({ provider: { baseURL: `${fake.url}/`, model: 'qwen2.5-coder:1.5b-base', kind: 'ollama' }, prefix: 'def f(', suffix: '):', maxTokens: 7 });
    assert.deepStrictEqual([r.text, r.format, r.finishReason], ['native', 'ollama', 'stop']);
    q = last('/api/generate');
    assert.deepStrictEqual([q.body.prompt, q.body.suffix, q.body.raw, q.body.options.num_predict], ['def f(', '):', undefined, 7]);
    assert.strictEqual(q.headers.authorization, undefined);

    // Ollama, model template without .Suffix -> raw:true + verified DeepSeek-Coder template
    r = await fim.completeOnce({ provider: { baseURL: `${fake.url}/`, model: 'deepseek-coder:6.7b-base', kind: 'ollama' }, prefix: 'PRE', suffix: 'SUF', stop: ['\n\n'] });
    assert.deepStrictEqual([r.text, r.format, r.template], ['raw', 'ollama-raw', 'deepseek-coder-v1-base'], 'echoed <|EOT|> is cut');
    q = last('/api/generate');
    assert.strictEqual(q.body.raw, true);
    assert.strictEqual(q.body.suffix, undefined);
    assert.strictEqual(q.body.prompt, '<｜fim▁begin｜>PRE<｜fim▁hole｜>SUF<｜fim▁end｜>');
    assert.ok(q.body.options.stop.includes('\n\n') && q.body.options.stop.includes('<｜end▁of▁sentence｜>'));

    // OpenAI-compatible legacy /completions (vLLM / LM Studio / llama.cpp) + StarCoder2 template
    r = await fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/`, model: 'bigcode/starcoder2-7b', apiKey: 'local' }, prefix: 'x = ', suffix: '\nprint(x)', maxTokens: 5 });
    assert.deepStrictEqual([r.text, r.format, r.finishReason], ['leg', 'completions', 'length']);
    q = last('/v1/completions');
    assert.strictEqual(q.body.prompt, '<fim_prefix>x = <fim_suffix>\nprint(x)<fim_middle>');
    assert.ok(q.body.stop.includes('<|endoftext|>') && q.body.stop.includes('<file_sep>'));
    assert.strictEqual(q.body.suffix, undefined, 'the template carries the suffix');
    assert.strictEqual(q.headers.authorization, 'Bearer local');

    // Codestral weights on a local server: suffix-first layout
    await fim.completeOnce({ provider: { baseURL: `${fake.url}/v1`, model: 'mistralai/Codestral-22B-v0.1' }, prefix: 'P', suffix: 'S' });
    assert.strictEqual(last('/v1/completions').body.prompt, '[SUFFIX]S[PREFIX]P');
    // CodeLlama infill layout
    await fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/chat/completions`, model: 'codellama/CodeLlama-7b-hf' }, prefix: 'P', suffix: 'S' });
    assert.strictEqual(last('/v1/completions').body.prompt, '<PRE> P <SUF>S <MID>', 'a /chat/completions base URL is mapped to /completions');

    // Allowlisted instruction model -> /chat/completions
    r = await fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/`, model: 'gpt-4o-mini', apiKey: 'k' }, prefix: 'a', suffix: 'b' });
    assert.deepStrictEqual([r.text, r.format], ['chat()', 'chat']);

    // Not allowlisted, no template, no native endpoint -> refused before any request
    const n = fake.reqs.length;
    await assert.rejects(fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/`, model: 'o3-mini', apiKey: 'k' }, prefix: 'a', suffix: 'b' }), /not available/);
    assert.strictEqual(fake.reqs.length, n);
  } finally {
    await fake.close();
  }
});

test('completeOnce: abort cancels the in-flight request', async () => {
  let held = null;
  const fake = await fakeServer((req, res) => { held = res; });
  try {
    const ac = new AbortController();
    const p = fim.completeOnce({ provider: { baseURL: `${fake.url}/v1/`, model: 'bigcode/starcoder2-3b' }, prefix: 'a', suffix: 'b', signal: ac.signal });
    for (let i = 0; i < 100 && !held; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(held, 'request reached the server');
    ac.abort();
    await assert.rejects(p, (err) => err && (err.name === 'AbortError' || /abort/i.test(err.message)));
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(fake.reqs[0].closed, true, 'socket closed on abort');
  } finally {
    await fake.close();
  }
});

// ---- llm.complete ----

test('llm.complete delegates to fim.completeOnce and maps the result', async () => {
  const orig = fim.completeOnce;
  const calls = [];
  fim.completeOnce = async (o) => { calls.push(o); return { text: 'T', model: 'M', finishReason: 'stop', raw: { x: 1 }, tokens: 1, format: 'completions' }; };
  try {
    const ac = new AbortController();
    const r = await llm.complete({ prefix: 'p', suffix: 's', model: 'bigcode/starcoder2-7b', stop: ['\n'], maxTokens: 12, temperature: 0.1, provider: { baseURL: 'http://127.0.0.1:8000/v1', apiKey: 'k', model: 'ignored' }, signal: ac.signal });
    assert.deepStrictEqual(r, { text: 'T', model: 'M', finishReason: 'stop', raw: { x: 1 } });
    assert.strictEqual(calls.length, 1);
    const c = calls[0];
    assert.deepStrictEqual([c.prefix, c.suffix, c.maxTokens, c.temperature, c.stop[0], c.signal], ['p', 's', 12, 0.1, '\n', ac.signal]);
    assert.strictEqual(c.provider.model, 'bigcode/starcoder2-7b', 'explicit model wins over the provider row');
    assert.strictEqual(c.provider.apiKey, 'k');
  } finally {
    fim.completeOnce = orig;
  }
  await assert.rejects(llm.complete({ prefix: 'a', provider: { cliMode: true, model: 'x' } }), /HTTP/);
});

test('llm.complete end to end: OpenAI-compatible /completions with a verified template', async () => {
  const fake = await fakeServer((req, res, rec) => json(res, { model: rec.body.model, choices: [{ text: ' + b', finish_reason: 'stop' }] }));
  try {
    const r = await llm.complete({ prefix: 'return a', suffix: '\n}', provider: { baseURL: `${fake.url}/v1/`, model: 'Qwen/Qwen2.5-Coder-1.5B' }, maxTokens: 8 });
    assert.deepStrictEqual([r.text, r.model, r.finishReason], [' + b', 'Qwen/Qwen2.5-Coder-1.5B', 'stop']);
    assert.ok(r.raw && Array.isArray(r.raw.choices));
    assert.strictEqual(fake.reqs[0].url, '/v1/completions');
    assert.strictEqual(fake.reqs[0].body.prompt, '<|fim_prefix|>return a<|fim_suffix|>\n}<|fim_middle|>');
    assert.strictEqual(fake.reqs[0].body.temperature, 0);
  } finally {
    await fake.close();
  }
});

// ---- Pipeline settings: per-language off, model pick, no-FIM rows skipped ----

test('pipeline settings: disabled languages, selected model, and rows with no FIM shape', async () => {
  const fake = await fakeServer((req, res, rec) => {
    if (req.url === '/api/tags') return json(res, { models: [{ name: 'qwen2.5-coder:1.5b-base' }, { name: 'starcoder2:3b' }, { name: 'llama3.1:8b' }] });
    if (req.url === '/api/show') return json(res, { template: '{{ .Prompt }}{{ .Suffix }}' });
    if (req.url === '/api/generate') return json(res, { response: 'x1', eval_count: 1 });
    res.writeHead(404); res.end();
  });
  try {
    const pipe = fim.createFimPipeline({ ollamaURL: fake.url, debounceMs: 0 });
    const off = await pipe.complete({ prefix: '# notes\n', suffix: '', language: 'markdown', fimConfig: { disabledLanguages: ['Markdown'] } });
    assert.strictEqual(off.blocked, 'language-disabled');
    assert.strictEqual(fake.reqs.length, 0, 'nothing is sent for a disabled language');

    const picked = await pipe.pickProviders({ fimConfig: { model: 'ollama:starcoder2:3b' } });
    assert.deepStrictEqual([picked[0].model, picked[0].why], ['starcoder2:3b', 'selected']);
    const auto = await pipe.pickProviders({ fimConfig: {} });
    assert.strictEqual(auto[0].model, 'qwen2.5-coder:1.5b-base');

    const rows = {
      provider: { baseURL: 'https://api.openai.com/v1/', model: 'o3-mini', apiKey: 'k' },
      orchestrator: { enabled: false, providers: [{ baseURL: 'https://api.deepseek.com/v1/', model: 'deepseek-chat', apiKey: 'k' }] },
    };
    const cloud = await pipe.pickProviders({ ...rows, fimConfig: { mode: 'cloud', model: 'deepseek-chat' } });
    assert.deepStrictEqual(cloud.map((c) => [c.model, c.why]), [['deepseek-chat', 'selected']], 'o3-mini (no FIM shape) is skipped');

    assert.deepStrictEqual(fim.sanitizeFimConfig({ mode: 'weird', model: 'auto', disabledLanguages: ['Python', 'python', '', 'bad lang!'] }),
      { mode: 'auto', model: '', disabledLanguages: ['python'] });
  } finally {
    await fake.close();
  }
});
