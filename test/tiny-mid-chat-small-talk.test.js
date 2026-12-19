'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 115 (owner, 6 Dec 04:46): Auto was on and "hi" in a chat with history was answered by the
// chat's Claude Sonnet session (27.6k tokens). Only a chat's FIRST message was a lean turn, so Akron
// Tiny and the built-in reply never saw later small talk. Now small talk anywhere in a chat costs
// nothing (Tiny, else the built-in reply) or, when a model must answer, goes with the short prompt,
// no tools and only the last few plain messages. A bare "ok"/"sure" after an offer still does work.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
// Its own data folder: under `npm test` all files share one, and models another test saved there can steer Auto.
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-115-'));

const ROOT = path.join(__dirname, '..');
const llm = require(path.join(ROOT, 'electron', 'llm'));
const tiny = require(path.join(ROOT, 'electron', 'akron-tiny'));

function fakeProvider() {
  const bodies = [];
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    bodies.push(JSON.parse(raw || '{}'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [{ delta: { content: 'Hello again!' }, finish_reason: 'stop' }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [], usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, bodies, baseURL: `http://127.0.0.1:${srv.address().port}/v1` })));
}

const LONG = 'The login form now checks the e-mail field and shows an error under it. '.repeat(40);
const history = (last) => [
  { role: 'user', content: 'add validation to the login form' },
  { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'Read', arguments: '{"file_path":"src/login.js"}' } }] },
  { role: 'tool', tool_call_id: 't1', content: 'x'.repeat(30000) },
  { role: 'assistant', content: LONG },
  { role: 'user', content: last },
];
const run = (baseURL, last, extra = {}) => {
  const events = [];
  return llm.runAgent({
    provider: { baseURL, apiKey: 'test-key', model: 'claude-sonnet-5-5', routingMode: 'auto' },
    messages: history(last), maxSteps: 2, useMemory: false, cwd: ROOT,
    emit: (e) => events.push(e), ...extra,
  }).then((messages) => ({ messages, events }));
};
const said = (msgs) => String([...msgs].reverse().find((m) => m.role === 'assistant').content || '').trim();
const sysChars = (body) => (body.messages || []).filter((m) => m.role === 'system').reduce((n, m) => n + String(m.content || '').length, 0);

test('helpers: small talk later in a chat qualifies; a go-ahead, a request or a first message does not', () => {
  const h = (t) => [{ role: 'system', content: 'S' }, ...history(t)];
  for (const t of ['hi', 'hello there', 'thanks', 'thank you so much', 'ok thanks', 'how are you?', 'bye']) assert.equal(llm.isMidChatSmallTalk(h(t), true), true, t);
  for (const t of ['ok', 'okay', 'sure', 'yes', 'sounds good', 'perfect', 'go ahead', 'sure go ahead']) assert.equal(llm.isMidChatSmallTalk(h(t), true), false, t);
  assert.equal(llm.isMidChatSmallTalk(h('hi'), false), false, 'not small talk');
  assert.equal(llm.isMidChatSmallTalk([{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }], true), false, 'a first message is the old lean path');
  const short = llm.smallTalkMessages([{ role: 'system', content: 'S' }, ...history('hi')]);
  assert.deepEqual(short.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.ok(!short.some((m) => m.role === 'tool' || m.tool_calls), 'no tool steps');
  assert.ok(short[2].content.length <= 601, 'long replies are cut');
  assert.equal(short[3].content, 'hi');
  assert.equal(llm.nativeReply('hi', null, true), 'Hi again! What would you like to do next?');
  assert.equal(llm.nativeReply('thanks', null, true), 'You\'re welcome! Tell me if you need anything else.');
});

test('"hi" later in a chat without Akron Tiny: the built-in reply, zero tokens, no model call', async () => {
  const fp = await fakeProvider();
  try {
    const { messages, events } = await run(fp.baseURL, 'hi');
    assert.equal(fp.bodies.length, 0, 'no model was called, not even Auto\'s classifier');
    assert.equal(said(messages), 'Hi again! What would you like to do next?');
    const usage = events.find((e) => e.type === 'usage');
    assert.equal(usage.usage.total_tokens, 0);
    assert.equal(usage.model, 'Akron built-in');
  } finally { fp.srv.close(); }
});

test('"hi" later in a chat with Akron Tiny ready: Tiny answers from the last few messages, zero tokens', async (t) => {
  const fp = await fakeProvider();
  t.mock.method(tiny, 'isReady', () => true);
  // Hunt 47: the fake endpoint listens on 127.0.0.1, which reads as a local model (no Tiny for those);
  // here it stands in for a cloud model. test/hunt47-tiny-privacy.test.js covers the local case.
  t.mock.method(tiny, 'isLocalChat', () => false);
  let seen = null;
  t.mock.method(tiny, 'chat', async (msgs) => { seen = msgs; return { role: 'assistant', content: 'Hi! Want me to test the login form next?', tool_calls: [], finish_reason: 'stop', model: 'Akron Tiny', servedBy: 'Akron Tiny', local: true, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, local: true } }; });
  try {
    const { messages } = await run(fp.baseURL, 'hi');
    assert.equal(fp.bodies.length, 0, 'no model was called');
    assert.equal(said(messages), 'Hi! Want me to test the login form next?');
    assert.ok(seen, 'Tiny got the turn');
    assert.ok(sysChars({ messages: seen }) < 3000, 'short prompt');
    assert.ok(!seen.some((m) => m.role === 'tool'), 'no tool output');
    assert.ok(seen.some((m) => m.role === 'assistant' && /login form/.test(m.content)), 'recent context included');
    assert.equal(seen[seen.length - 1].content, 'hi');
  } finally { fp.srv.close(); }
});

test('small talk a model must answer (no Tiny, no built-in text): short prompt, no tools, recent messages only', async () => {
  const fp = await fakeProvider();
  try {
    const { messages } = await run(fp.baseURL, 'how are you?');
    assert.equal(fp.bodies.length, 1, 'one call (no classifier call first)');
    const body = fp.bodies[0];
    assert.ok(sysChars(body) < 3000, 'short prompt (' + sysChars(body) + ')');
    assert.ok(!body.tools || body.tools.length === 0, 'no tools');
    assert.ok(!body.messages.some((m) => m.role === 'tool'), 'no tool output from earlier steps');
    const chars = JSON.stringify(body.messages).length;
    assert.ok(chars < 5000, 'the whole history is not sent (' + chars + ' characters)');
    assert.equal(said(messages), 'Hello again!');
  } finally { fp.srv.close(); }
});

test('a bare "ok" after an offer still goes to the chat model with its full instructions', async () => {
  const fp = await fakeProvider();
  try {
    await run(fp.baseURL, 'ok');
    const turn = fp.bodies.find((b) => Array.isArray(b.tools) && b.tools.length); // Auto may first ask its classifier
    assert.ok(turn, 'the turn kept its tools: ' + JSON.stringify(fp.bodies.map((b) => ({ sys: sysChars(b), tools: (b.tools || []).length, n: (b.messages || []).length, first: String(((b.messages || [])[0] || {}).content || '').slice(0, 70) }))));
    assert.ok(sysChars(turn) > 8000, 'full instructions (' + sysChars(turn) + ')');
  } finally { fp.srv.close(); }
});

test('Auto: "hi" in a long coding chat stays on the fast tier; "fix the login bug" does not', () => {
  const router = require(path.join(ROOT, 'electron', 'task-router'));
  const st = require(path.join(ROOT, 'electron', 'small-talk'));
  assert.equal(st.isPlainSmallTalk('hi'), true);
  assert.equal(st.isPlainSmallTalk('ok'), false);
  assert.equal(st.isPlainSmallTalk('fix the login bug'), false);
  const src = require('node:fs').readFileSync(path.join(ROOT, 'electron', 'task-router.js'), 'utf8');
  assert.match(src, /isPlainSmallTalk\(text\)\)\) \{/, 'the quick heuristic accepts small talk in a coding chat');
  assert.match(src, /classification\.role === 'fast' && !require\('\.\/small-talk'\)\.isPlainSmallTalk\(text\)\)/, 'no lift to the coding tier for small talk');
  assert.equal(typeof router.scorePromptComplexity, 'function');
});

test('Akron Tiny needs no Node on this computer (it runs on Akron\'s server since 9 Dec 2026)', () => {
  const src = require('node:fs').readFileSync(path.join(ROOT, 'electron', 'akron-tiny.js'), 'utf8');
  assert.doesNotMatch(src, /resolveNodeRuntime|serverNode/);
  assert.equal(typeof tiny.serverNode, 'undefined');
});

test('a reply made on this computer counts zero tokens, never an estimate', () => {
  const est = require(path.join(ROOT, 'electron', 'usage-estimator'));
  const u = est.normalizeCallUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, local: true }, [{ role: 'system', content: 'x'.repeat(2000) }, { role: 'user', content: 'how are you?' }], null, { content: 'Doing well!', local: true });
  assert.equal(u.total_tokens, 0);
  const cloud = est.normalizeCallUsage({}, [{ role: 'system', content: 'x'.repeat(2000) }, { role: 'user', content: 'hi' }], null, { content: 'Hello!' });
  assert.ok(cloud.total_tokens > 0, 'a cloud reply with no reported usage is still estimated');
});

test('Akron Tiny gets its identity sentence only when asked who it is', () => {
  const ask = (t) => tiny.asksIdentity([{ role: 'user', content: t }]);
  for (const t of ['who are you?', 'which model are you', 'what model is this', 'who made you']) assert.equal(ask(t), true, t);
  for (const t of ['how are you?', 'hi', 'thanks', 'bye']) assert.equal(ask(t), false, t);
});

test('"hi" later in a chat when Akron Tiny fails: the built-in reply, still no model call', async (t) => {
  const fp = await fakeProvider();
  t.mock.method(tiny, 'isReady', () => true);
  t.mock.method(tiny, 'chat', async () => { throw new Error('Node.js 20 or newer is needed to run Akron Tiny.'); });
  try {
    const { messages, events } = await run(fp.baseURL, 'hi');
    assert.equal(fp.bodies.length, 0, 'no model was called');
    assert.equal(said(messages), 'Hi again! What would you like to do next?');
    assert.equal(events.find((e) => e.type === 'usage').usage.total_tokens, 0);
  } finally { fp.srv.close(); }
});
