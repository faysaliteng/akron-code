'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 47, items 1 and 2: text sent to Akron's server (Akron Tiny's small talk and recaps, Auto
// routing) is scrubbed of keys and personal data first and fails closed; a chat on a model served on
// this computer (Ollama, LM Studio, localhost) never sends its lines to Tiny's server.
// Every server here is a stand-in: nothing reaches akroncode.dev or Railway.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt47-tiny-privacy-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const ROOT = path.join(__dirname, '..');
const tiny = require('../electron/akron-tiny');
const ds = require('../electron/tiny-dataset');
const llm = require('../electron/llm');
const lic = require('../electron/license');
assert.ok(ds.dir().startsWith(process.env.AUTOBOT_HOME), 'test home only');

const KEY = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd';
const EMAIL = 'jane.doe@example.com';

function recorder(answer = { ok: true, text: 'hello', ms: 3 }) {
  const calls = [];
  const call = async (method, pathname, body) => { calls.push({ method, pathname, body }); return typeof answer === 'function' ? answer(body) : answer; };
  return { calls, call };
}

function fakeProvider() {
  const bodies = [];
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    bodies.push(JSON.parse(raw || '{}'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [{ delta: { content: 'from the local model' }, finish_reason: 'stop' }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, bodies, baseURL: `http://127.0.0.1:${srv.address().port}/v1` })));
}

test('1b complete(): system and user text are scrubbed before they are sent', async () => {
  tiny._resetBackoff();
  const r = recorder();
  await tiny.complete({ system: `Rules. Contact ${EMAIL}.`, user: `my key is ${KEY} and my home is ${require("node:os").homedir()}/project`, call: r.call });
  assert.equal(r.calls.length, 1);
  const { system, user } = r.calls[0].body;
  assert.doesNotMatch(system, /jane\.doe@example\.com/);
  assert.doesNotMatch(user, /sk-ant-api03-AbCdEf/);
  assert.ok(!user.includes(require("node:os").homedir()), "the home folder is scrubbed");
  assert.match(user, /REDACTED/);
});

test('1b chat() and recap() go through the same scrub', async () => {
  tiny._resetBackoff();
  const r = recorder((body) => (body.schema ? { ok: true, json: { summary: 'Done.', prompts: ['Run the tests', 'Show the diff', 'Commit it'] } } : { ok: true, text: 'Hi!' }));
  await tiny.chat([{ role: 'system', content: 'You are Akron Code.' }, { role: 'user', content: `hi, I am ${EMAIL}` }], { call: r.call, words: `hi, I am ${EMAIL}` });
  await tiny.recap(`USER: deploy with ${KEY}\n\nASSISTANT: deployed`, { call: r.call });
  assert.equal(r.calls.length, 2);
  for (const c of r.calls) {
    assert.doesNotMatch(JSON.stringify(c.body), /jane\.doe@example\.com|sk-ant-api03-AbCdEf/);
  }
});

test('1b fails closed: a scrubber that fails means nothing is sent and the caller falls back', async (t) => {
  tiny._resetBackoff();
  t.mock.method(ds, 'clean', () => '');
  const r = recorder();
  await assert.rejects(tiny.complete({ system: 's', user: 'hello there', call: r.call }), /could not be cleaned/);
  await assert.rejects(tiny.chat([{ role: 'user', content: 'how are you?' }], { call: r.call, words: 'how are you?' }), /could not be cleaned/);
  assert.equal(r.calls.length, 0, 'no request');
  assert.equal(tiny.status().pausedUntil, 0, 'a scrub failure does not pause Tiny');
  ds.clean.mock.mockImplementation(() => { throw new Error('scrubber crashed'); });
  await assert.rejects(tiny.complete({ user: 'hello', call: r.call }), /could not be cleaned/);
  assert.equal(r.calls.length, 0);
});

test('1a isLocalChat: Ollama, LM Studio and localhost endpoints are local; cloud rows are not', () => {
  for (const p of [
    { baseURL: 'http://localhost:11434/v1/', model: 'llama3.1' },
    { baseURL: 'http://127.0.0.1:1234/v1', model: 'qwen' },
    { baseURL: 'http://[::1]:8080/v1', model: 'x' },
    { providerId: 'ollama', model: 'gemma' },
    { transport: 'lmstudio', model: 'm' },
    { model: 'llama3.1' }, // a saved row with no endpoint runs on Ollama's default
    'http://localhost:11434',
  ]) assert.equal(tiny.isLocalChat(p), true, JSON.stringify(p));
  for (const p of [
    null, {}, { baseURL: 'https://api.openai.com/v1', model: 'gpt-5' },
    { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' },
    { transport: 'anthropic', model: 'claude-sonnet-5' }, { model: 'auto', routingMode: 'auto' },
  ]) assert.equal(tiny.isLocalChat(p), false, JSON.stringify(p));
});

test('1a chat()/recap() refuse a local provider passed to them', async () => {
  const r = recorder();
  await assert.rejects(tiny.chat([{ role: 'user', content: 'hi' }], { call: r.call, provider: { baseURL: 'http://localhost:11434/v1' } }), /stays on this computer/);
  await assert.rejects(tiny.recap('x', { call: r.call, provider: { providerId: 'ollama' } }), /stays on this computer/);
  assert.equal(r.calls.length, 0);
});

test('1a llm lean turn on a local model: Tiny is not asked, the local model answers', async (t) => {
  const fp = await fakeProvider();
  t.mock.method(tiny, 'isReady', () => true);
  let asked = 0;
  t.mock.method(tiny, 'chat', async () => { asked += 1; return { role: 'assistant', content: 'tiny', tool_calls: [], finish_reason: 'stop', model: 'Akron Tiny', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, local: true } }; });
  try {
    const row = llm.normalizeProvider({ baseURL: fp.baseURL, apiKey: 'x', model: 'llama3.1' });
    const out = await llm.chatWithFailover({ list: [row], getIndex: () => 0, setIndex: () => {}, messages: [{ role: 'system', content: 'short' }, { role: 'user', content: 'how are you?' }], emit: () => {}, leanTurn: true, localModel: true });
    assert.equal(asked, 0, 'Tiny was not asked');
    assert.equal(out.content, 'from the local model');
    assert.equal(fp.bodies.length, 1);
  } finally { fp.srv.close(); }
});

test('1a agent-loop mid-chat small talk on a local model: Tiny is not asked, the built-in reply answers', async (t) => {
  const fp = await fakeProvider();
  t.mock.method(tiny, 'isReady', () => true);
  let asked = 0;
  t.mock.method(tiny, 'chat', async () => { asked += 1; return { role: 'assistant', content: 'tiny says hi', model: 'Akron Tiny' }; });
  try {
    const history = [
      { role: 'user', content: 'add validation to the login form' },
      { role: 'assistant', content: 'The login form now checks the e-mail field. '.repeat(30) },
      { role: 'user', content: 'hi' },
    ];
    const messages = await llm.runAgent({ provider: { baseURL: fp.baseURL, apiKey: 'k', model: 'llama3.1' }, messages: history, maxSteps: 2, useMemory: false, cwd: ROOT, emit: () => {} });
    assert.equal(asked, 0, 'Tiny was not asked');
    assert.equal(fp.bodies.length, 0, 'no model call either: the built-in reply');
    assert.equal(String([...messages].reverse().find((m) => m.role === 'assistant').content).trim(), 'Hi again! What would you like to do next?');
  } finally { fp.srv.close(); }
});

function featuresHandlers(provider) {
  const handlers = new Map();
  const realStore = require('../electron/store');
  require('../electron/ipc/ipc-features')({
    app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir() }, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
    shell: {}, dialog: {}, BrowserWindow: function () {}, session: {}, store: { ...realStore, getSettings: () => ({ provider }) }, workspace: { scratch: () => os.tmpdir() },
    mcp: { listTools: () => [], servers: new Map(), connect: async () => { throw new Error('stub'); } }, mcpStatus: () => [],
    autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: os.tmpdir(), scheduler: {}, sandbox: require('../electron/sandbox'),
    secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
    updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
    browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
    providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
    winFor: () => null, cwdFor: (d) => d || os.tmpdir(), winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
    hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
    oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
    poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
  });
  return handlers;
}

test('1a replyRecap: a local-model chat gets { ok: false } (its own model writes the recap); a cloud chat uses Tiny', async (t) => {
  t.mock.method(tiny, 'isReady', () => true);
  let asked = 0;
  t.mock.method(tiny, 'recap', async () => { asked += 1; return { summary: 'Done.', prompts: ['Run the tests', 'Show the diff'] }; });
  const local = featuresHandlers({ baseURL: 'http://localhost:11434/v1', model: 'llama3.1' }).get('autobot:replyRecap');
  assert.deepEqual(await local({}, { recent: 'USER: x\n\nASSISTANT: y' }), { ok: false });
  // The window's provider, when it sends one, decides.
  const cloud = featuresHandlers({ transport: 'anthropic', model: 'claude-sonnet-5' }).get('autobot:replyRecap');
  assert.deepEqual(await cloud({}, { recent: 'r', provider: { providerId: 'lmstudio', model: 'q' } }), { ok: false });
  assert.equal(asked, 0);
  // A window that does not say which model the chat has, or says that the reply was written on this computer: nothing goes.
  assert.deepEqual(await cloud({}, { recent: 'USER: x\n\nASSISTANT: y' }), { ok: false });
  assert.deepEqual(await cloud({}, { recent: 'r', provider: { transport: 'anthropic', model: 'claude-sonnet-5' }, ownComputer: true }), { ok: false });
  assert.equal(asked, 0);
  const r = await cloud({}, { recent: 'USER: x\n\nASSISTANT: y', provider: { transport: 'anthropic', model: 'claude-sonnet-5' } });
  assert.equal(r.ok, true);
  assert.equal(asked, 1);
});

// ---- item 2: license.route ---------------------------------------------------------------------------

const signedInStore = { get: (k) => (k === 'akron:account-token' ? 'akc_test_token' : ''), set: () => {}, del: () => {} };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('2 route(): the prompt is scrubbed before it is sent', async () => {
  const bodies = [];
  lic.configure({ fetch: async (url, init) => { bodies.push(JSON.parse(init.body)); return json(200, { role: 'fast' }); }, version: '1.7.46', secretstore: signedInStore });
  lic.clearServerKeyRefusal();
  const r = await lic.route({ prompt: `fix the deploy, key ${KEY}, mail ${EMAIL}`, roster: {} });
  assert.equal(r.role, 'fast');
  assert.equal(bodies.length, 1);
  assert.doesNotMatch(bodies[0].prompt, /sk-ant-api03-AbCdEf|jane\.doe@example\.com/);
  assert.match(bodies[0].prompt, /fix the deploy/);
  assert.ok(bodies[0].prompt.length <= 1200);
});

test('2 route(): a scrubber that fails sends nothing and returns null (the local heuristic routes)', async (t) => {
  const bodies = [];
  lic.configure({ fetch: async (url, init) => { bodies.push(init.body); return json(200, { role: 'fast' }); }, version: '1.7.46', secretstore: signedInStore });
  lic.clearServerKeyRefusal();
  t.mock.method(ds, 'clean', () => { throw new Error('scrubber crashed'); });
  assert.equal(await lic.route({ prompt: 'refactor the parser', roster: {} }), null);
  ds.clean.mock.mockImplementation(() => '');
  assert.equal(await lic.route({ prompt: 'refactor the parser', roster: {} }), null);
  assert.equal(bodies.length, 0, 'no request');
});

test('hunt 48: Akron\'s own loopback proxies to cloud models (free router :3001/:31415, browser bridge :8766) are not local chats', () => {
  const tiny = require('../electron/akron-tiny');
  assert.equal(tiny.isLocalChat({ baseURL: 'http://127.0.0.1:3001/v1', model: 'auto' }), false);
  assert.equal(tiny.isLocalChat({ baseURL: 'http://127.0.0.1:31415/v1', model: 'x' }), false);
  assert.equal(tiny.isLocalChat({ baseURL: 'http://127.0.0.1:8766/v1', model: 'x' }), false);
  assert.equal(tiny.isLocalChat({ baseURL: 'http://127.0.0.1:11434/v1', model: 'llama3' }), true, 'Ollama stays local');
});

test('hunt 49: a router address typed without a scheme (localhost:3001/v1) is still the cloud router', () => {
  const tiny = require('../electron/akron-tiny');
  assert.equal(tiny.isLocalChat({ baseURL: 'localhost:3001/v1', model: 'x' }), false);
  assert.equal(tiny.isLocalChat({ baseURL: 'localhost:11434', model: 'llama3' }), true);
});
