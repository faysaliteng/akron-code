'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Inline <think>…</think> reasoning (DeepSeek-R1, Qwen "thinking"/uncensored, QwQ, GLM) must stream
// to the thinking channel, not into the visible reply (owner, 13 Dec 2026: "clean response like
// opencode"). makeThinkSplit routes the inside of a think block to onDelta(text, true) and the
// outside to onDelta(text, false), statefully across SSE chunks.
const test = require('node:test');
const assert = require('node:assert/strict');
const llm = require('../electron/llm');

// Feed a stream (split however `chunks` says) and collect the reply text, the thinking text, and
// the clean accumulated content.
function run(chunks) {
  let reply = '';
  let think = '';
  let clean = '';
  const split = llm.makeThinkSplit((text, isThink) => { if (isThink) think += text; else reply += text; });
  const addClean = (c) => { clean += c; };
  for (const c of chunks) split.push(c, addClean);
  split.flush(addClean);
  return { reply, think, clean };
}

test('a whole think block in one chunk goes to thinking, the answer stays clean', () => {
  const r = run(['<think>let me plan this</think>Here is the answer.']);
  assert.equal(r.reply, 'Here is the answer.');
  assert.equal(r.think, 'let me plan this');
  assert.equal(r.clean, 'Here is the answer.');
});

test('a think tag split across chunks is still captured', () => {
  const r = run(['<thi', 'nk>reason', 'ing here</thin', 'k>final text']);
  assert.equal(r.reply, 'final text');
  assert.equal(r.think, 'reasoning here');
});

test('text with no think tags passes straight through, stray < and all', () => {
  const r = run(['if (a ', '< b) return;']);
  assert.equal(r.reply, 'if (a < b) return;');
  assert.equal(r.think, '');
  assert.equal(r.clean, 'if (a < b) return;');
});

test('a < that looks like a tag start but is not stays in the reply', () => {
  const r = run(['value <thingy> stays']);
  assert.equal(r.reply, 'value <thingy> stays');
  assert.equal(r.think, '');
});

test('leading think then answer, streamed char by char, is clean', () => {
  const src = '<think>step 1\nstep 2</think>Done: 2 files written.';
  const r = run([...src]); // one char per chunk
  assert.equal(r.reply, 'Done: 2 files written.');
  assert.equal(r.think, 'step 1\nstep 2');
  assert.equal(r.clean, 'Done: 2 files written.');
});

test('<thinking> long-form tag is handled too', () => {
  const r = run(['<thinking>aaa</thinking>bbb']);
  assert.equal(r.reply, 'bbb');
  assert.equal(r.think, 'aaa');
});

test('an unclosed think block at end is flushed to thinking, not lost', () => {
  // (A second block after a real first one; a tag quoted mid-answer with no earlier block is text.)
  const r = run(['<think>a</think>answer <think>still thinking when the stream ended']);
  assert.equal(r.reply, 'answer ');
  assert.equal(r.think, 'astill thinking when the stream ended');
});

// Re-hunt 41: the three ways the splitter used to lose or leak the answer.
function runFin(chunks) {
  let think = ''; let clean = '';
  const split = llm.makeThinkSplit((text, isThink) => { if (isThink) think += text; });
  const addClean = (c) => { clean += c; };
  for (const c of chunks) split.push(c, addClean);
  const fin = split.flush(addClean);
  return { think, clean: fin && fin.strip ? clean.slice(fin.strip) : clean };
}

test('re-hunt 41: a think block that never closes does not leave an empty reply', () => {
  const r = runFin(['<think>The answer is 42 because', ' of the rules.']);
  assert.equal(r.clean, 'The answer is 42 because of the rules.');
});

test('re-hunt 41: a prefilled <think> (stream starts with reasoning, then </think>) keeps the reasoning out of the reply', () => {
  const r = runFin(['I should greet', ' the user.</th', 'ink>Hello!']);
  assert.equal(r.clean, 'Hello!');
  assert.match(r.think, /I should greet the user\./);
});

test('re-hunt 41: an answer that quotes the tags mid-reply keeps them as text', () => {
  const r = runFin(['Wrap reasoning in ', '<think> and </think> tags.']);
  assert.equal(r.clean, 'Wrap reasoning in <think> and </think> tags.');
  assert.equal(r.think, '');
});

// Re-hunt 41 (sibling hunt): a gateway that ignores stream:true and sends plain JSON.
async function jsonServer(body) {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    req.on('data', () => {}); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(body); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

test('re-hunt 41: a non-streamed JSON reply with <think> keeps the reasoning out of the answer', async (t) => {
  const why = require('./helpers/private-part').core();
  if (why) { t.skip(why); return; }
  const server = await jsonServer(JSON.stringify({ id: 'c', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '<think>secret plan</think>The answer is 4.' } }] }));
  let shown = ''; let thought = '';
  try {
    const msg = await llm.chatCompletion({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test', model: 'm' }, [{ role: 'user', content: 'what is 2+2' }], null, (text, think) => { if (think) thought += text; else shown += text; }, undefined);
    assert.equal(msg.content, 'The answer is 4.', 'history keeps only the answer');
    assert.equal(shown, 'The answer is 4.');
    assert.equal(thought, 'secret plan');
  } finally { server.closeAllConnections && server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});

test('re-hunt 41: a 200 reply with an empty JSON body is a transient 502, not a TypeError', async (t) => {
  const why = require('./helpers/private-part').core();
  if (why) { t.skip(why); return; }
  const server = await jsonServer('null');
  try {
    await assert.rejects(
      llm.chatCompletion({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test', model: 'm' }, [{ role: 'user', content: 'hi' }], null, () => {}, undefined),
      (e) => e.status === 502 && /empty reply/.test(e.message));
  } finally { server.closeAllConnections && server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});
