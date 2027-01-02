'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The Swarm's pre-flight ping ("Reply with the single word: ok") goes to the model with the short
// prompt and no tools. It used to carry Akron's full instructions: about 6,300 input tokens per
// account on every Swarm start, counted in no total (Windows 11 check on 1.7.51, 5 Dec).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { runAgent } = require(path.join(ROOT, 'electron', 'llm'));

function fakeProvider() {
  const bodies = [];
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    bodies.push(JSON.parse(raw || '{}'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [], usage: { prompt_tokens: 20, completion_tokens: 1, total_tokens: 21 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, bodies, baseURL: `http://127.0.0.1:${srv.address().port}/v1` })));
}

const sysChars = (body) => (body.messages || []).filter((m) => m.role === 'system').reduce((n, m) => n + String(m.content || '').length, 0);
const ping = (baseURL, extra) => runAgent({
  provider: { baseURL, apiKey: 'test-key', model: 'ping-model' },
  messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
  maxSteps: 1, useMemory: false, toolAllow: new Set(['__none__']), cwd: ROOT, ...extra,
});

test('a lean ping sends a short prompt, no tools, and still reaches the model', async () => {
  const fp = await fakeProvider();
  try {
    // The control is a full (Swarm-on) turn, which always carries the full instructions. A plain
    // OpenAI-compatible row's ordinary turn now takes the compact prompt when the dispatcher plans
    // it solo/solo-small (13 Dec feature), so Swarm-on is the stable "full turn" to contrast the
    // lean pre-flight ping against — and it is the real scenario this ping belongs to.
    const full = await ping(fp.baseURL, { swarm: true });
    const lean = await ping(fp.baseURL, { leanTurn: true, nativeReplies: false });
    assert.equal(fp.bodies.length, 2, 'both pings reached the model');
    const [fullBody, leanBody] = fp.bodies;
    assert.ok(sysChars(fullBody) > 8000, 'the full turn carries the full instructions (' + sysChars(fullBody) + ')');
    assert.ok(sysChars(leanBody) < 3000, 'the lean ping carries a short prompt (' + sysChars(leanBody) + ')');
    assert.ok(!leanBody.tools || leanBody.tools.length === 0, 'no tools on the ping');
    const said = (msgs) => [...msgs].reverse().find((m) => m.role === 'assistant');
    assert.equal(String(said(lean).content).trim(), 'ok');
    assert.equal(String(said(full).content).trim(), 'ok');
  } finally { fp.srv.close(); }
});

test('the ping is answered by the account it asks about, never by Akron Tiny', async (t) => {
  // Signed in to Akron, Tiny said "ok" in the place of an account that did not answer any more.
  const tiny = require('../electron/akron-tiny');
  let asked = 0;
  t.mock.method(tiny, 'isReady', () => true);
  t.mock.method(tiny, 'isLocalChat', () => false); // the made-up server is on this computer
  t.mock.method(tiny, 'chat', async () => { asked += 1; return { role: 'assistant', content: 'ok', model: 'Akron Tiny' }; });
  const fp = await fakeProvider();
  try {
    await ping(fp.baseURL, { leanTurn: true, nativeReplies: false });
    assert.equal(asked, 0);
    assert.equal(fp.bodies.length, 1, 'the account was asked');
  } finally { fp.srv.close(); }
});

test('the Swarm pre-flight asks for the lean ping', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'swarm.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("'Reply with the single word: ok'") && l.includes('runAgent('));
  assert.ok(line, 'the pre-flight ping is in swarm.js');
  assert.match(line, /leanTurn: true/);
  assert.match(line, /nativeReplies: false/);
});
