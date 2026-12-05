'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Tiny: the small local model. These tests use a fake helper process and a
// local HTTP server; the real model is exercised by hand (see docs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tiny-test-'));
const keepAlive = setInterval(() => {}, 100);
test.after(() => { clearInterval(keepAlive); try { require('../electron/akron-tiny').stop(); } catch (_) {} fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); });

const tiny = require('../electron/akron-tiny');
const llm = require('../electron/llm');

// A stand-in for the helper process: answers each JSON line with `reply(req)`.
function fakeServer(reply) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', 0)); };
  child.stdin = { on() {}, write(line) { const req = JSON.parse(line); setImmediate(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ id: req.id, ...reply(req) }) + '\n'))); return true; } };
  setImmediate(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ ready: true, gpu: 'test' }) + '\n')));
  return child;
}

test('status: nothing installed means not ready, and the card can say what it costs', () => {
  const st = tiny.status();
  assert.equal(st.ready, false);
  assert.equal(st.modelInstalled, false);
  assert.equal(st.sizeBytes, 1561318368);
  assert.match(st.base, /MiniCPM5-2B .* Apache-2\.0/);
  assert.match(st.source, /^https:\/\/huggingface\.co\/openbmb\//);
});

test('download: resumes a partial file, verifies the checksum, and removes a file that does not match', async () => {
  const body = crypto.randomBytes(300000);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const ranges = [];
  const srv = http.createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    ranges.push(req.headers.range || '');
    if (m) { res.writeHead(206); res.end(body.subarray(Number(m[1]))); } else { res.writeHead(200); res.end(body); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/m.gguf`;
  const dest = path.join(process.env.AUTOBOT_HOME, 'dl', 'm.gguf');
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest + '.part', body.subarray(0, 100000)); // an interrupted download
    const seen = [];
    await tiny.downloadModel({ model: { url, bytes: body.length, sha256: sha }, dest, onProgress: (p) => seen.push(p.done) });
    assert.equal(ranges[0], 'bytes=100000-', 'it asked only for the missing part');
    assert.ok(fs.readFileSync(dest).equals(body));
    assert.equal(seen[seen.length - 1], body.length);

    const bad = path.join(process.env.AUTOBOT_HOME, 'dl', 'bad.gguf');
    await assert.rejects(tiny.downloadModel({ model: { url, bytes: body.length, sha256: 'f'.repeat(64) }, dest: bad }), /did not match its checksum/);
    assert.equal(fs.existsSync(bad), false);
    assert.equal(fs.existsSync(bad + '.part'), false);
  } finally {
    srv.close();
  }
});

test('chat: a zero-token assistant message, with an honest identity line', async () => {
  let got = null;
  const spawnImpl = () => fakeServer((req) => { got = req; return { ok: true, text: 'I am doing well, thanks!', ms: 5 }; });
  const out = await tiny.chat([
    { role: 'system', content: 'You are Akron Code.\n<runtime_identity>\nActive model on this turn: deepseek-chat\nActive provider / transport: OpenAI-compatible endpoint\n</runtime_identity>' },
    { role: 'user', content: 'how are you today?' },
  ], { spawnImpl, nodePath: process.execPath });
  assert.equal(out.content, 'I am doing well, thanks!');
  assert.equal(out.usage.total_tokens, 0);
  assert.equal(out.model, 'Akron Tiny');
  assert.match(got.system, /Active model on this turn: Akron Tiny \(runs on this computer\)/);
  assert.match(got.system, /This reply came from Akron Tiny, a small model running on your computer/);
  assert.equal(got.user, 'how are you today?');
  tiny.stop();
});

test('recap: structured summary and three prompts; a failure rejects so the caller falls back', async () => {
  let spawnImpl = () => fakeServer(() => ({ ok: true, json: { summary: 'Added a dark mode toggle; 31 tests pass.', prompts: ['Next step: wire it into the mobile menu', '2) run the tests again', 'show me the diff'] }, ms: 9 }));
  const r = await tiny.recap('USER: add dark mode\n\nASSISTANT: done', { spawnImpl, nodePath: process.execPath });
  assert.equal(r.summary, 'Added a dark mode toggle; 31 tests pass.');
  assert.deepEqual(r.prompts, ['wire it into the mobile menu', 'run the tests again', 'show me the diff']);
  tiny.stop();
  spawnImpl = () => fakeServer(() => ({ ok: false, error: 'out of memory' }));
  await assert.rejects(tiny.recap('x', { spawnImpl, nodePath: process.execPath }), /out of memory/);
  tiny.stop();
});

test('recap: suggestions copied from the worked example are dropped unless the conversation is about that', async () => {
  const copied = ['Run ls -la again and count the entries', 'Add a password reset link to the login form', 'Write tests for the login validation'];
  const ls = 'USER: run ls -la in this folder\n\nASSISTANT: ls -la lists 3 entries.';
  assert.deepEqual(tiny.groundedPrompts(copied, ls), ['Run ls -la again and count the entries']);
  // A conversation that really is about a login form keeps them.
  const login = 'USER: add a login form\n\nASSISTANT: Added the login form with password validation in src/Login.jsx.';
  assert.deepEqual(tiny.groundedPrompts(copied, login), copied);
  // Ordinary follow-ups are never dropped.
  assert.deepEqual(tiny.groundedPrompts(['Show me the diff', 'Run the tests again'], ls), ['Show me the diff', 'Run the tests again']);

  const spawnImpl = () => fakeServer(() => ({ ok: true, json: { summary: 'Listed the folder.', prompts: copied }, ms: 5 }));
  const r = await tiny.recap(ls, { spawnImpl, nodePath: process.execPath });
  assert.deepEqual(r.prompts, ['Run ls -la again and count the entries'], 'one left: the caller falls back to the selected model');
  tiny.stop();
  const ipc = require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js');
  assert.match(ipc, /if \(r\.prompts\.length < 2\) return \{ ok: false \}/);
});

test('a request that takes too long is given up on', async () => {
  const child = fakeServer(() => ({ ok: true, text: 'late' }));
  child.stdin.write = () => true; // never answers
  await assert.rejects(tiny.complete({ user: 'hi', timeoutMs: 80, spawnImpl: () => child, nodePath: process.execPath }), /took too long/);
  tiny.stop();
});

test('lean turns use Akron Tiny when it is ready, and fall through to the models when it fails', async (t) => {
  const cliRunner = require('../electron/cli-runner');
  let cloud = 0;
  t.mock.method(cliRunner, 'runCliTurn', async (o) => { cloud += 1; return { role: 'assistant', content: 'from the cloud', tool_calls: [], finish_reason: 'stop', model: o.provider.model, usage: {} }; });
  const row = llm.normalizeProvider({ oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' });
  const base = { list: [row], getIndex: () => 0, setIndex: () => {}, messages: [{ role: 'system', content: 'short' }, { role: 'user', content: 'how are you?' }], emit: () => {} };

  t.mock.method(tiny, 'isReady', () => true);
  t.mock.method(tiny, 'chat', async () => ({ role: 'assistant', content: 'local hello', tool_calls: [], finish_reason: 'stop', model: 'Akron Tiny', servedBy: 'Akron Tiny', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
  let streamed = '';
  const a = await llm.chatWithFailover({ ...base, leanTurn: true, onDelta: (x) => { streamed += x; } });
  assert.equal(a.content, 'local hello');
  assert.equal(streamed, 'local hello');
  assert.equal(cloud, 0, 'no model call was made');

  // Not a lean turn: never local.
  const b = await llm.chatWithFailover({ ...base });
  assert.equal(b.content, 'from the cloud');

  // Akron Tiny fails: the turn still gets answered.
  tiny.chat.mock.mockImplementation(async () => { throw new Error('helper crashed'); });
  const c = await llm.chatWithFailover({ ...base, leanTurn: true });
  assert.equal(c.content, 'from the cloud');
});

test('lean code rule: on coding turns by default, off by setting or environment, with attribution', () => {
  const rule = require('../electron/lean-code-rule');
  assert.match(rule.block({}), /^<lean_code>\nYou are a lazy senior developer\./);
  assert.match(rule.RULE, /Never cut: validation at trust boundaries/);
  assert.equal(rule.block({ leanCode: false }), '');
  assert.equal(rule.block({}, { AKRON_LEAN_CODE: 'off' }), '');
  const notices = fs.readFileSync(path.join(__dirname, '..', 'docs', 'THIRD-PARTY-NOTICES.md'), 'utf8');
  assert.match(notices, /Ponytail[\s\S]*MIT License[\s\S]*Copyright \(c\) 2026 DietrichGebert/);
  assert.match(notices, /MiniCPM5-2B[\s\S]*Apache License 2\.0/);
});

test('hand test 3 Dec 00:09: suggestions and summary sentences written as notes to itself are dropped', () => {
  const tiny = require('../electron/akron-tiny');
  assert.deepStrictEqual(tiny.userPrompts([
    'Verify the Electron fuses were read correctly',
    'Check if the user needs help with the Akron Code app',
    'Confirm the REA connector is still working',
    'Turn the RunAsNode fuse off in the next build',
    'Show me which fuses differ from Electron defaults',
  ]), ['Turn the RunAsNode fuse off in the next build', 'Show me which fuses differ from Electron defaults']);
  assert.strictEqual(tiny.plainSummary('The assistant read the fuses with REA and listed which were on. The next step is to verify the user\'s request was fully addressed.'),
    'The assistant read the fuses with REA and listed which were on.');
  assert.strictEqual(tiny.plainSummary('Added the login form; mobile is untested.'), 'Added the login form; mobile is untested.');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'akron-tiny.js'), 'utf8');
  assert.match(src, /as the user would type them; never about \\"the user\\" or \\"the assistant\\"/);
  assert.match(src, /const prompts = userPrompts\(groundedPrompts\(cleaned, recentText\)\);/);
});
