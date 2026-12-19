'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// FIM tab-completion pipeline: native prompt formats, cache, debounce/abort,
// re-rank filters, budget, and the credential-file guard. Network = localhost fakes only.

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fim = require('../electron/ide/fim');
const aiInline = require('../electron/ide/ai-inline');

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

test('detectFimFormat picks the native FIM format per provider', () => {
  assert.strictEqual(fim.detectFimFormat({ baseURL: 'https://api.deepseek.com/v1/', model: 'deepseek-chat' }), 'deepseek');
  assert.strictEqual(fim.detectFimFormat({ baseURL: 'https://codestral.mistral.ai/v1/', model: 'codestral-latest' }), 'mistral');
  assert.strictEqual(fim.detectFimFormat({ baseURL: 'https://api.mistral.ai/v1/', model: 'mistral-small' }), 'mistral');
  assert.strictEqual(fim.detectFimFormat({ baseURL: 'http://127.0.0.1:11434/', model: 'qwen2.5-coder:1.5b' }), 'ollama');
  // A chat model on Ollama has no FIM template -> instruction prompt.
  assert.strictEqual(fim.detectFimFormat({ baseURL: 'http://127.0.0.1:11434/v1/', model: 'llama3.1' }), 'chat');
  assert.strictEqual(fim.detectFimFormat({ baseURL: 'https://api.openai.com/v1/', model: 'gpt-5-mini' }), 'chat');
});

test('buildFimRequest emits each provider\'s native wire format', () => {
  const args = { prefix: 'function add(a, b) {\n  return ', suffix: ';\n}\n', language: 'javascript', filePath: '/w/add.js', maxTokens: 48, stop: ['\n'] };

  const ds = fim.buildFimRequest({ ...args, provider: { baseURL: 'https://api.deepseek.com/v1/', model: 'deepseek-chat', apiKey: 'sk-ds' } });
  assert.strictEqual(ds.url, 'https://api.deepseek.com/beta/completions');
  assert.strictEqual(ds.body.prompt, args.prefix);
  assert.strictEqual(ds.body.suffix, args.suffix);
  assert.strictEqual(ds.body.max_tokens, 48);
  assert.deepStrictEqual(ds.body.stop, ['\n']);
  assert.strictEqual(ds.headers.Authorization, 'Bearer sk-ds');
  assert.ok(!ds.body.messages);

  const ms = fim.buildFimRequest({ ...args, provider: { baseURL: 'https://codestral.mistral.ai/v1/', model: 'codestral-latest', apiKey: 'k' } });
  assert.strictEqual(ms.url, 'https://codestral.mistral.ai/v1/fim/completions');
  assert.strictEqual(ms.body.model, 'codestral-latest');
  assert.strictEqual(ms.body.prompt, args.prefix);
  assert.strictEqual(ms.body.suffix, args.suffix);

  const ol = fim.buildFimRequest({ ...args, provider: { baseURL: 'http://127.0.0.1:11434/', model: 'qwen2.5-coder:1.5b', apiKey: 'ignored' } });
  assert.strictEqual(ol.url, 'http://127.0.0.1:11434/api/generate');
  assert.strictEqual(ol.body.prompt, args.prefix);
  assert.strictEqual(ol.body.suffix, args.suffix);
  assert.strictEqual(ol.body.stream, false);
  assert.strictEqual(ol.body.options.num_predict, 48);
  assert.deepStrictEqual(ol.body.options.stop, ['\n']);
  assert.ok(!ol.headers.Authorization, 'no key is sent to a local Ollama');

  const ch = fim.buildFimRequest({ ...args, provider: { baseURL: 'https://api.openai.com/v1/', model: 'gpt-5-mini', apiKey: 'k' } });
  assert.strictEqual(ch.url, 'https://api.openai.com/v1/chat/completions');
  assert.strictEqual(ch.body.messages[0].role, 'system');
  assert.ok(ch.body.messages[1].content.includes(`${args.prefix}<CURSOR/>${args.suffix}`));
  assert.ok(ch.body.messages[1].content.includes('add.js (javascript)'));

  // Response parsing per format
  assert.strictEqual(fim.parseFimResponse('deepseek', { choices: [{ text: 'a + b' }], usage: { completion_tokens: 3 } }).text, 'a + b');
  assert.strictEqual(fim.parseFimResponse('mistral', { choices: [{ message: { content: 'a + b' } }] }).text, 'a + b');
  assert.strictEqual(fim.parseFimResponse('ollama', { response: 'a + b', eval_count: 4 }).tokens, 4);
  assert.strictEqual(fim.parseFimResponse('chat', { choices: [{ message: { content: '```js\na + b\n```' } }] }).text, 'a + b');
});

test('windows are line-aligned and stop sequences follow the cursor context', () => {
  const longPre = Array.from({ length: 400 }, (_, i) => `const v${i} = ${i};`).join('\n') + '\nconst x = ';
  const w = fim.windowAround(longPre, 'tail();\n'.repeat(400), { prefixChars: 500, suffixChars: 200 });
  assert.ok(w.prefix.length <= 500 && w.prefix.startsWith('const v'), 'prefix starts on a line boundary');
  assert.ok(w.prefix.endsWith('const x = '));
  assert.ok(w.suffix.length <= 200 && w.suffix.endsWith('tail();'));
  assert.strictEqual(fim.completionMode('foo(', ')\n'), 'line');
  assert.strictEqual(fim.completionMode('function f() {\n  ', '\n}'), 'block');
  assert.deepStrictEqual(fim.stopSequences('line'), ['\n']);
  assert.notStrictEqual(fim.cacheKey('a', 'b', 'js'), fim.cacheKey('a', 'b', 'py'));
});

test('postProcess drops completions that unbalance brackets/quotes or duplicate the next lines', () => {
  const pp = (raw, prefix, suffix, language = 'javascript') => fim.postProcess(raw, { prefix, suffix, language });
  // Closes a paren the auto-closed `)` after the cursor already closes.
  assert.strictEqual(pp('a, b))', 'const x = foo(', ')\n').dropped, 'unbalanced-brackets');
  assert.strictEqual(pp('a, b', 'const x = foo(', ')\n').text, 'a, b');
  // Suffix overlap is trimmed instead of dropped.
  assert.strictEqual(pp('a, b)', 'const x = foo(', ')\n').text, 'a, b');
  // Closing brace that the suffix also has.
  assert.strictEqual(pp('return a + b;\n}', 'function sum(a, b) {\n  ', '\n}\n').dropped, 'unbalanced-brackets');
  assert.strictEqual(pp('return a + b;', 'function sum(a, b) {\n  ', '\n}\n').text, 'return a + b;');
  // Opens and never closes.
  assert.strictEqual(pp('foo(bar', 'function f() {\n  ', '\n}').dropped, 'unbalanced-brackets');
  // A block opener ending a block completion is fine.
  assert.strictEqual(pp('if (ready) {', 'function f() {\n  ', '\n}').text, 'if (ready) {');
  // Unterminated string.
  assert.strictEqual(pp("const s = 'abc;", 'function f() {\n  ', '\n}').dropped, 'unbalanced-quotes');
  // Apostrophes inside comments are not quotes.
  assert.strictEqual(pp("// don't retry here", 'function f() {\n  ', '\n}').text, "// don't retry here");
  // Python comments use '#'.
  assert.strictEqual(pp("x = 1  # it's fine", 'def f():\n    ', '\n', 'python').text, "x = 1  # it's fine");
  // Duplicates what follows the cursor.
  assert.strictEqual(pp('const z = 3;', 'function f() {\n  ', '\n  const z = 3;\n}').dropped, 'duplicates-suffix');
  // One logical completion: stops at the first blank line.
  assert.strictEqual(pp('a();\nb();\n\nc();', 'function f() {\n  ', '\n}').text, 'a();\nb();');
  // Mid-line -> single line only.
  assert.strictEqual(pp('a, b\nmore()', 'foo(', ')').text, 'a, b');
  // Prose languages skip the bracket filter.
  assert.strictEqual(pp("it's (a note", 'Notes: ', '', 'markdown').text, "it's (a note");
});

test('pipeline: local Ollama FIM request, cache hit, typing-through, and provider pick', async () => {
  const fake = await fakeServer((req, res, rec) => {
    if (req.url === '/api/tags') return json(res, { models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5-coder:1.5b' }] });
    if (req.url === '/api/generate') return json(res, { response: 'a + b;', eval_count: 4 });
    res.writeHead(404); res.end();
  });
  try {
    const pipe = fim.createFimPipeline({ ollamaURL: fake.url, debounceMs: 0 });
    const req = { prefix: 'function add(a, b) {\n  return ', suffix: '\n}\n', language: 'javascript', filePath: '/w/add.js', provider: { baseURL: 'https://api.openai.com/v1/', model: 'gpt-5-mini', apiKey: 'k' } };

    const r1 = await pipe.complete(req);
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.insertText, 'a + b;');
    assert.strictEqual(r1.provider, 'local-ollama');
    assert.strictEqual(r1.format, 'ollama');
    assert.strictEqual(r1.model, 'qwen2.5-coder:1.5b', 'picks the FIM-capable code model, not the chat model');
    const gen = fake.reqs.filter((r) => r.url === '/api/generate');
    assert.strictEqual(gen.length, 1);
    assert.strictEqual(gen[0].body.prompt, req.prefix);
    assert.strictEqual(gen[0].body.suffix, req.suffix);
    assert.ok(gen[0].body.options.num_predict > 0 && Array.isArray(gen[0].body.options.stop));

    // Same window -> cache hit, no request.
    const r2 = await pipe.complete(req);
    assert.strictEqual(r2.cached, true);
    assert.strictEqual(r2.insertText, 'a + b;');
    assert.strictEqual(fake.reqs.filter((r) => r.url === '/api/generate').length, 1);

    // Typing the first chars of the suggestion serves the rest without a request.
    const r3 = await pipe.complete({ ...req, prefix: req.prefix + 'a +' });
    assert.strictEqual(r3.cached, true);
    assert.strictEqual(r3.insertText, ' b;');
    assert.strictEqual(fake.reqs.filter((r) => r.url === '/api/generate').length, 1);

    // Ollama probe is cached (one /api/tags for the whole run).
    assert.strictEqual(fake.reqs.filter((r) => r.url === '/api/tags').length, 1);
    assert.strictEqual(pipe.stats().cacheHits, 2);
  } finally {
    await fake.close();
  }
});

test('pipeline: native DeepSeek FIM row is used when no local model runs', async () => {
  const fake = await fakeServer((req, res) => {
    if (req.url === '/beta/completions') return json(res, { choices: [{ text: 'x * 2' }], usage: { completion_tokens: 3 } });
    res.writeHead(404); res.end();
  });
  try {
    const pipe = fim.createFimPipeline({ disableLocalProbe: true, debounceMs: 0 });
    const r = await pipe.complete({
      prefix: 'const double = (x) => ', suffix: ';\n', language: 'javascript',
      provider: { baseURL: `${fake.url}/v1/`, model: 'deepseek-chat', apiKey: 'sk-test', fimFormat: 'deepseek' },
    });
    assert.strictEqual(r.insertText, 'x * 2');
    assert.strictEqual(r.format, 'deepseek');
    const sent = fake.reqs[0];
    assert.strictEqual(sent.url, '/beta/completions');
    assert.strictEqual(sent.body.prompt, 'const double = (x) => ');
    assert.strictEqual(sent.body.suffix, ';\n');
    assert.deepStrictEqual(sent.body.stop, ['\n'], 'mid-line cursor -> single-line stop');
    assert.strictEqual(sent.headers.authorization, 'Bearer sk-test');
  } finally {
    await fake.close();
  }
});

test('pipeline: a new keystroke aborts the in-flight request; debounce supersedes queued ones', async () => {
  let held = null;
  const fake = await fakeServer((req, res, rec) => {
    if (req.url !== '/api/generate') { res.writeHead(404); return res.end(); }
    if (rec.body.prompt.endsWith('slow')) { held = res; return; } // never answers
    json(res, { response: 'done()', eval_count: 2 });
  });
  try {
    const provider = { baseURL: `${fake.url}/`, model: 'qwen2.5-coder:7b', kind: 'ollama' };
    const pipe = fim.createFimPipeline({ disableLocalProbe: true, debounceMs: 0 });

    const slow = pipe.complete({ prefix: 'function f() {\n  slow', suffix: '\n}', language: 'javascript', provider, channel: 'ed1' });
    // Wait until the server holds the first request.
    for (let i = 0; i < 100 && !held; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(held, 'first request reached the server');
    const fast = pipe.complete({ prefix: 'function f() {\n  slo', suffix: '\n}', language: 'javascript', provider, channel: 'ed1' });
    const [a, b] = await Promise.all([slow, fast]);
    assert.strictEqual(a.aborted, true, 'older request is aborted');
    assert.strictEqual(a.insertText, '');
    assert.strictEqual(b.insertText, 'done()');
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(fake.reqs.find((q) => q.url === '/api/generate').closed, true, 'aborted request closed its socket');
    assert.strictEqual(pipe.stats().aborted, 1);

    // Debounce: three rapid keystrokes -> only the last one is sent.
    const before = fake.reqs.length;
    const deb = fim.createFimPipeline({ disableLocalProbe: true, debounceMs: 60 });
    const p1 = deb.complete({ prefix: 'let a = mk', suffix: '', language: 'javascript', provider, channel: 'ed2' });
    const p2 = deb.complete({ prefix: 'let a = mke', suffix: '', language: 'javascript', provider, channel: 'ed2' });
    const p3 = deb.complete({ prefix: 'let a = mkey', suffix: '', language: 'javascript', provider, channel: 'ed2' });
    const [x1, x2, x3] = await Promise.all([p1, p2, p3]);
    assert.strictEqual(x1.superseded, true);
    assert.strictEqual(x2.superseded, true);
    assert.strictEqual(x3.insertText, 'done()');
    assert.strictEqual(fake.reqs.length - before, 1, 'one request for three keystrokes');
    assert.strictEqual(fake.reqs[fake.reqs.length - 1].body.prompt, 'let a = mkey');

    // Explicit cancel (renderer CancellationToken) aborts too.
    held = null;
    const c = pipe.complete({ prefix: 'x = slow', suffix: '', language: 'javascript', provider, channel: 'ed3' });
    for (let i = 0; i < 100 && !held; i++) await new Promise((r) => setTimeout(r, 10));
    pipe.cancel('ed3');
    assert.strictEqual((await c).aborted, true);
  } finally {
    await fake.close();
  }
});

test('pipeline: filtered completions are dropped and cached; credential files and budget are enforced', async () => {
  const fake = await fakeServer((req, res) => {
    if (req.url === '/api/generate') return json(res, { response: 'a, b))', eval_count: 30 });
    res.writeHead(404); res.end();
  });
  try {
    const provider = { baseURL: `${fake.url}/`, model: 'qwen2.5-coder:7b', kind: 'ollama' };
    const pipe = fim.createFimPipeline({ disableLocalProbe: true, debounceMs: 0 });
    const r = await pipe.complete({ prefix: 'const x = foo(', suffix: ')\n', language: 'javascript', provider });
    assert.strictEqual(r.insertText, '');
    assert.strictEqual(r.dropped, 'unbalanced-brackets');
    const again = await pipe.complete({ prefix: 'const x = foo(', suffix: ')\n', language: 'javascript', provider });
    assert.strictEqual(again.cached, true, 'a dropped result is cached too');
    // (the other request is the one-time /api/show `.Suffix` template probe)
    const gens = () => fake.reqs.filter((q) => q.url === '/api/generate').length;
    assert.strictEqual(gens(), 1);

    // .env and other credential files never reach a model.
    for (const filePath of ['/w/.env', '/w/.env.local', '/w/config/credentials.json', '/home/u/.ssh/id_ed25519', '/w/server.pem']) {
      const b = await pipe.complete({ prefix: 'API_KEY=', suffix: '', language: 'plaintext', filePath, provider });
      assert.strictEqual(b.blocked, 'sensitive-file', filePath);
    }
    assert.strictEqual(gens(), 1);

    // Token budget (budget.js pool): once spent, no more requests.
    const capped = fim.createFimPipeline({ disableLocalProbe: true, debounceMs: 0, tokenBudget: 20 });
    await capped.complete({ prefix: 'const y = foo(', suffix: ')\n', language: 'javascript', provider });
    assert.ok(fake.reqs[fake.reqs.length - 1].body.options.num_predict <= 20, 'max tokens clamped to the remaining budget');
    const n = fake.reqs.length;
    const over = await capped.complete({ prefix: 'const z = foo(', suffix: ')\n', language: 'javascript', provider });
    assert.strictEqual(over.dropped, 'budget');
    assert.strictEqual(fake.reqs.length, n);
    assert.strictEqual(capped.stats().budget.spent, 30);
  } finally {
    await fake.close();
  }
});

test('predictNextEdit: dropping the last use of an imported name predicts the import line', async () => {
  const oldContent = "import { readFile, writeFile } from 'fs';\nconst a = readFile('x');\nwriteFile('y', a);\n";
  const newContent = "import { readFile, writeFile } from 'fs';\nconst a = readFile('x');\nconsole.log(a);\n";
  const res = await aiInline.predictNextEdit({ filePath: 'a.js', oldContent, newContent, editLine: 3 });
  assert.strictEqual(res.source, 'deterministic-import');
  assert.strictEqual(res.prediction.line, 1);
  assert.strictEqual(res.prediction.replacementLineText, "import { readFile } from 'fs';");
});
