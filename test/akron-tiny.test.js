'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Tiny: the small model on Akron's server (owner, 9 Dec 2026). These tests use a fake
// server call; the real model and the website route have their own tests (tiny-server/,
// website/app/test/tiny.test.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tiny-test-'));
const keepAlive = setInterval(() => {}, 100);
test.after(() => { clearInterval(keepAlive); fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); });

const tiny = require('../electron/akron-tiny');
const llm = require('../electron/llm');

// A stand-in for akroncode.dev: answers each POST with `reply(body)`; records the calls.
function fakeServer(reply) {
  const calls = [];
  const call = async (method, pathname, body) => {
    calls.push({ method, pathname, body });
    const r = reply(body);
    if (r instanceof Error) throw r;
    return r;
  };
  call.calls = calls;
  return call;
}
const httpError = (status, message) => Object.assign(new Error(message), { status });

test('status: on Akron\'s server, nothing installed on this computer; signed out means not ready', () => {
  const st = tiny.status();
  assert.equal(st.server, true);
  assert.equal(st.ready, false, 'signed out in the sealed test home');
  assert.equal(st.signedIn, false);
  assert.match(st.base, /MiniCPM5-2B .* Apache-2\.0/);
  assert.equal(tiny.isReady(), false);
  assert.equal(typeof tiny.downloadModel, 'undefined', 'no model download any more');
  assert.equal(typeof tiny.install, 'undefined');
});

test('the old local model is removed once; settings and the shared router stay', async () => {
  const dir = tiny.baseDir();
  fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'models', 'MiniCPM5-2B-Q4_K_M.gguf'), Buffer.alloc(1000));
  fs.mkdirSync(path.join(dir, 'runtime', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.mjs'), 'x');
  fs.writeFileSync(path.join(dir, 'state.json'), '{"enabled":true}');
  fs.writeFileSync(path.join(dir, 'router.json'), '{}');
  const r = await tiny.cleanupLocalModel();
  assert.equal(r.freed, 1001);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['router.json', 'state.json']);
});

test('server problems make Tiny step aside for a while; a model error does not', async () => {
  tiny._resetBackoff();
  await assert.rejects(tiny.complete({ user: 'hi', call: fakeServer(() => httpError(502, 'tiny_failed')) }), /tiny_failed/);
  assert.equal(tiny.status().pausedUntil, 0, 'a 502 is one bad answer, not a dead server');
  await assert.rejects(tiny.complete({ user: 'hi', call: fakeServer(() => httpError(503, 'tiny_not_configured')) }), /tiny_not_configured/);
  assert.ok(tiny.status().pausedUntil > Date.now(), 'not set up: paused');
  assert.match(tiny.status().lastError, /tiny_not_configured/);
  tiny._resetBackoff();
  const call = fakeServer(() => ({ ok: true, text: 'hello', ms: 40 }));
  const r = await tiny.complete({ system: 's', user: 'hi', maxTokens: 50, call });
  assert.equal(r.text, 'hello');
  assert.deepEqual(call.calls[0], { method: 'POST', pathname: '/api/app/tiny/complete', body: { system: 's', user: 'hi', schema: null, maxTokens: 50 } });
});

test('chat: a zero-token assistant message, with an honest identity line', async () => {
  let got = null;
  const call = fakeServer((req) => { got = req; return { ok: true, text: 'I am doing well, thanks!', ms: 5 }; });
  const out = await tiny.chat([
    { role: 'system', content: 'You are Akron Code.\n<runtime_identity>\nActive model on this turn: deepseek-chat\nActive provider / transport: OpenAI-compatible endpoint\n</runtime_identity>' },
    { role: 'user', content: 'how are you today?' },
  ], { call, words: 'how are you today?' });
  assert.equal(out.content, 'I am doing well, thanks!');
  assert.equal(out.usage.total_tokens, 0);
  assert.equal(out.model, 'Akron Tiny');
  assert.match(got.system, /Active model on this turn: Akron Tiny \(on Akron's server\)/);
  // Item 115 rounds (6 Dec): the identity sentence only when asked who it is; "how are you" had got it.
  assert.doesNotMatch(got.system, /This reply came from Akron Tiny/);
  assert.match(got.system, /Do not introduce yourself or name a model\./);
  assert.equal(got.user, 'how are you today?');
  const who = await tiny.chat([{ role: 'system', content: 'You are Akron Code.' }, { role: 'user', content: 'which model are you?' }], { call, words: 'which model are you?' });
  assert.equal(who.usage.total_tokens, 0);
  assert.match(got.system, /This reply came from Akron Tiny, a small model on Akron's server/);
});

test('recap: structured summary and three prompts; a failure rejects so the caller falls back', async () => {
  let call = fakeServer(() => ({ ok: true, json: { summary: 'Added a dark mode toggle; 31 tests pass.', prompts: ['Next step: wire it into the mobile menu', '2) run the tests again', 'show me the diff'] }, ms: 9 }));
  const r = await tiny.recap('USER: add dark mode\n\nASSISTANT: done', { call });
  assert.equal(r.summary, 'Added a dark mode toggle; 31 tests pass.');
  assert.deepEqual(r.prompts, ['wire it into the mobile menu', 'run the tests again', 'show me the diff']);
  call = fakeServer(() => ({ ok: false, error: 'out of memory' }));
  await assert.rejects(tiny.recap('x', { call }), /out of memory/);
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

  const call = fakeServer(() => ({ ok: true, json: { summary: 'Listed the folder.', prompts: copied }, ms: 5 }));
  const r = await tiny.recap(ls, { call });
  assert.deepEqual(r.prompts, ['Run ls -la again and count the entries'], 'one left: the caller falls back to the selected model');
  const ipc = require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js');
  assert.match(ipc, /if \(r\.prompts\.length < 2\) return \{ ok: false \}/);
});

test('a request that takes too long is given up on', async () => {
  const call = () => new Promise(() => {}); // never answers
  await assert.rejects(tiny.complete({ user: 'hi', timeoutMs: 80, call }), /took too long/);
  assert.equal(tiny.status().pausedUntil, 0, 'one slow answer does not pause Tiny');
});

test('small talk uses Akron Tiny when it is ready, and falls through to the models when it fails', async (t) => {
  const cliRunner = require('../electron/cli-runner');
  let cloud = 0;
  t.mock.method(cliRunner, 'runCliTurn', async (o) => { cloud += 1; return { role: 'assistant', content: 'from the cloud', tool_calls: [], finish_reason: 'stop', model: o.provider.model, usage: {} }; });
  const row = llm.normalizeProvider({ oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' });
  const base = { list: [row], getIndex: () => 0, setIndex: () => {}, messages: [{ role: 'system', content: 'short' }, { role: 'user', content: 'how are you?' }], emit: () => {} };

  t.mock.method(tiny, 'isReady', () => true);
  t.mock.method(tiny, 'chat', async () => ({ role: 'assistant', content: 'local hello', tool_calls: [], finish_reason: 'stop', model: 'Akron Tiny', servedBy: 'Akron Tiny', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
  let streamed = '';
  const a = await llm.chatWithFailover({ ...base, leanTurn: true, localModel: true, onDelta: (x) => { streamed += x; } });
  assert.equal(a.content, 'local hello');
  assert.equal(streamed, 'local hello');
  assert.equal(cloud, 0, 'no model call was made');

  // Not said to be small talk: never Tiny, lean or not.
  const b = await llm.chatWithFailover({ ...base });
  assert.equal(b.content, 'from the cloud');
  const lean = await llm.chatWithFailover({ ...base, leanTurn: true });
  assert.equal(lean.content, 'from the cloud');

  // Akron Tiny fails: the turn still gets answered.
  tiny.chat.mock.mockImplementation(async () => { throw new Error('helper crashed'); });
  const c = await llm.chatWithFailover({ ...base, leanTurn: true, localModel: true });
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
