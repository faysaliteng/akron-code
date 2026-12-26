'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Version 1.8.65: what the agent loop says at the end of a turn reaches every reader once (it was sent as
// { type: 'text', delta }, which nobody reads), a picture survives the context shrinking, and "+500k" limits
// the turn that asked for it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const core = require('./helpers/private-part').core;
const ng = require('../electron/narration-guard');

/** A provider that answers with the given messages in order (the last one again and again). */
async function withServer(replies, fn, { limit = 0 } = {}) {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (!/chat\/completions/.test(req.url)) return send(200, { data: [] });
      bodies.push(JSON.parse(raw));
      if (limit && raw.length > limit) return send(400, { error: { message: "This model's maximum context length is 8192 tokens", code: 'context_length_exceeded' } });
      const r = replies[Math.min(bodies.length - 1, replies.length - 1)];
      const message = { role: 'assistant', content: '', ...(typeof r === 'string' ? { content: r } : r.message) };
      return send(200, { id: 'c', model: 'mock', usage: (r && r.usage) || undefined, choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }] });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}/v1`, bodies); } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
}

async function run(replies, opts = {}, srv = {}) {
  const llm = require('../electron/llm');
  return withServer(replies, async (baseURL, bodies) => {
    const events = [];
    const { model = 'mock-engine', prompt = 'Add a PUT endpoint to src/server.js with tests, then run the tests.', provider = {}, ...rest } = opts;
    const out = await llm.runAgent({ provider: { baseURL, apiKey: 'test', model, ...provider }, messages: [{ role: 'user', content: prompt }], permissionMode: 'auto', useMemory: false, maxSteps: 8, emit: (e) => events.push(e), ...rest });
    return { events, bodies, out };
  }, srv);
}

/** What a reader of the stream ends up with: the deltas, minus what a retry takes back. */
function shown(events) {
  let s = '';
  for (const e of events) {
    if (e.type === 'delta') s += e.text;
    else if (e.type === 'retry') s = s.slice(0, s.length - (Number(e.chars) || 0));
  }
  return s;
}
const times = (s, part) => s.split(part).length - 1;
const FAKE = 'Starting with the server:Now writing the dashboard. Let me run all the tests:All 51 tests pass. Let me start the server:It is up on port 8822 and works.';
const call = (name, args) => ({ message: { content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } });

test('"not done" reaches the chat once, after described steps and after a blank reply', async (t) => {
  const why = core(); if (why) { t.skip(why); return; }
  assert.equal(ng.narratesWithoutTools(FAKE), true);
  const note = ng.GIVE_UP_NOTE.trim();
  const a = await run([FAKE]);
  assert.equal(times(shown(a.events), note), 1, 'the model kept describing steps');
  const b = await run([FAKE, '']);
  assert.equal(shown(b.events).trim(), note, 'the model answered blank after the nudge');
  assert.equal([...a.events, ...b.events].filter((e) => e.type === 'text').length, 0, 'no second kind of event with the same words');
});

test('a blank reply after a tool result: the answer made from that result reaches the chat once', async (t) => {
  const why = core(); if (why) { t.skip(why); return; }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fix65-loop-'));
  try {
    fs.writeFileSync(path.join(cwd, 'notes.txt'), 'the zebraquokka marker\n');
    const { events, out } = await run([call('Read', { path: 'notes.txt' }), ''], { cwd, prompt: 'What does the file notes.txt say?', approveTool: async () => true });
    assert.equal(times(shown(events), 'the zebraquokka marker'), 1);
    assert.match(String(out[out.length - 1].content), /zebraquokka/);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the reply to a late instruction starts a new paragraph', async (t) => {
  const why = core(); if (why) { t.skip(why); return; }
  let asked = 0;
  const pauseController = { waitIfPaused: async () => {}, drainSteering: () => (++asked === 2 ? ['Also name the port.'] : []) };
  const { events } = await run(['The server is written.', 'It listens on port 8822.'], { pauseController, prompt: 'Explain what src/server.js does in this project.' });
  assert.equal(shown(events), 'The server is written.\n\nIt listens on port 8822.');
});

test('every sender uses the event the readers know (window, phone, command line, server)', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === 'vendor' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.js$/.test(e.name) ? [path.join(d, e.name)] : []));
  const bad = walk(path.join(REPO, 'electron')).filter((f) => /emit\(\{ type: 'text', delta\b/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});

test('context shrinking cuts the text of a message and leaves its picture alone', async (t) => {
  const why = core(); if (why) { t.skip(why); return; }
  require('../electron/model-catalog').register('fix65prov', [{ id: 'fix65-window', label: 'W', contextWindow: 200000 }]);
  const url = 'data:image/png;base64,' + 'A'.repeat(40000);
  const text = 'log line\n'.repeat(4000) + 'What is wrong here?';
  const messages = [{ role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url } }] }];
  const { bodies, events } = await run(['Found it.'], { messages, model: 'fix65-window', provider: { oauthProvider: 'fix65prov:acct', supportsTools: false } }, { limit: 86000 });
  assert.ok(bodies.length >= 2, 'the first try was too long');
  const user = bodies[bodies.length - 1].messages.filter((m) => m.role === 'user').pop();
  assert.ok(Array.isArray(user.content), 'still a list of parts');
  assert.equal(user.content.find((p) => p.type === 'image_url').image_url.url, url, 'the picture is untouched');
  const sent = user.content.filter((p) => p.type === 'text').map((p) => p.text).join('');
  assert.ok(sent.length < text.length && !sent.includes('AAAAAAAA'));
  assert.match(sent, /characters omitted to fit the model context window/);
  assert.match(sent, /What is wrong here\?/, 'the question at the end is kept');
  assert.match(shown(events), /Found it\./);
});

test('"+500k" counts for the turn that asks for it, and ends that turn between two steps', async (t) => {
  const why = core(); if (why) { t.skip(why); return; }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fix65-budget-'));
  const said = (events) => events.filter((e) => e.type === 'notice' && /Token budget for this turn/.test(e.text)).map((e) => e.text);
  const usage = { prompt_tokens: 10, completion_tokens: 1200, total_tokens: 1210 };
  try {
    fs.writeFileSync(path.join(cwd, 'notes.txt'), 'x\n');
    const earlier = [{ role: 'user', content: 'refactor this +500k' }, { role: 'assistant', content: 'Done.' }];
    const plain = await run(['Two files.'], { turnStart: true, messages: [...earlier, { role: 'user', content: 'Which files did that refactoring change?' }] });
    assert.deepEqual(said(plain.events), [], 'an earlier turn\'s budget does not come back');
    const loop = { ...call('Read', { path: 'notes.txt' }), usage };
    const now = await run([loop], { turnStart: true, cwd, approveTool: async () => true, messages: [{ role: 'user', content: 'Hello there' }, { role: 'assistant', content: 'Hi.' }, { role: 'user', content: 'read notes.txt over and over +1k' }] });
    assert.equal(said(now.events).length, 1);
    assert.equal(now.bodies.length, 1, 'no further model call once the budget is used up');
    assert.match(shown(now.events), /token budget of 1,000 output tokens is used up/);
    assert.ok(now.events.some((e) => e.type === 'toolResult'), 'the running step was finished first');
    assert.equal(now.events.filter((e) => e.type === 'done').length, 1);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the Workflow tool gets the turn\'s budget as its ceiling', async (t) => {
  const why = core(); if (why) { t.skip(why); return; }
  const pool = require('../electron/budget').createPool();
  pool.applyDirective('go +1k');
  const view = pool.view();
  assert.deepEqual([view.total, view.spent(), view.remaining()], [1000, 0, 1000]);
  let agents = 0;
  const ctx = {
    cwd: os.tmpdir(), emit: () => {}, turnBudget: view,
    runAgent: async () => { agents++; pool.addOutput(1500); return [{ role: 'assistant', content: 'ok' }]; },
  };
  const script = "export const meta = { name: 'b', description: 'b', phases: [] };\nawait agent('one'); await agent('two'); return 'both';";
  const res = await require('../electron/parity').runWorkflowTool({ script }, ctx);
  assert.equal(agents, 1, 'the second agent is not started');
  assert.match(String(res.content || res), /Token budget exhausted \(1500 \/ 1000 output tokens\)/);
});
