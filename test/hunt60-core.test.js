'use strict';
require('./helpers/seal-home');
// Hunt 60 (round 22, core): agent loop, tools, providers. Every provider is a fake (global.fetch stubbed),
// no request leaves this process, no key is real.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

const pt = require('../electron/providertransport');
const ap = require('../electron/apply-patch');
const llm = require('../electron/llm');

const noop = () => {};
const realFetch = global.fetch;
function withFetch(fn) {
  return async (t) => { try { await fn(t); } finally { global.fetch = realFetch; } };
}
async function rejection(p) {
  try { await p; } catch (e) { return e; }
  assert.fail('expected a throw');
}

// ---------------------------------------------------------------------------
// 1. A 200 with no body on the Anthropic / Google / Z.ai / Codex adapters is a transient 502, not an empty answer
// ---------------------------------------------------------------------------
for (const prov of [
  { transport: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant-api03-test-not-a-real-key' },
  { transport: 'google', model: 'gemini-2.5-flash', apiKey: 'test-not-a-real-key' },
  { transport: 'zai', model: 'glm-4.6', apiKey: 'test-not-a-real-key' },
]) {
  test(`hunt60: an empty 200 body from ${prov.transport} throws a transient 502 (retry / failover), never an empty reply`, withFetch(async () => {
    global.fetch = async () => new Response('', { status: 200 });
    const err = await rejection(pt.chatCompletion(prov, [{ role: 'user', content: 'hi' }], null, noop));
    assert.equal(err.status, 502);
    assert.equal(err.transient, true);
    assert.match(err.message, /empty reply/);
  }));
}

// ---------------------------------------------------------------------------
// 2. apply-patch: "\ No newline at end of file" decides the result's final newline
// ---------------------------------------------------------------------------
function applyUnified(orig, patch) {
  const p = ap.parsePatch(patch);
  assert.ok(p.ok);
  const r = ap.applyChunksToText(orig, p.hunks[0].chunks, 'f');
  assert.ok(r.ok, r.error);
  return r.content;
}
test('hunt60: appending after a last line with no newline ends the file with a newline (git diff)', () => {
  const patch = '--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n';
  assert.equal(applyUnified('a\nb', patch), 'a\nb\nc\n');
  assert.equal(applyUnified('a\r\nb', patch), 'a\r\nb\r\nc\r\n');
});
test('hunt60: a hunk that only adds the final newline adds it', () => {
  assert.equal(applyUnified('a\nb', '--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n'), 'a\nb\n');
});
test('hunt60: a hunk that removes the final newline removes it', () => {
  assert.equal(applyUnified('a\nb\n', '--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n+b\n\\ No newline at end of file\n'), 'a\nb');
});
test('hunt60: both sides without a final newline stay without one; a context marker keeps it absent', () => {
  assert.equal(applyUnified('a\nb', '--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n'), 'a\nc');
  assert.equal(applyUnified('a\nb\nc', '--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n-a\n+x\n b\n c\n\\ No newline at end of file\n'), 'x\nb\nc');
});
test('hunt60: the V4A format takes the marker as a marker (it used to be a context line and the hunk failed)', () => {
  assert.equal(applyUnified('a\nb', '*** Begin Patch\n*** Update File: f\n@@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n*** End Patch\n'), 'a\nb\nc\n');
  // A bare context line that starts with a backslash is still text.
  assert.equal(applyUnified('\\section{a}\nx\n', '*** Begin Patch\n*** Update File: f\n@@\n\\section{a}\n-x\n+y\n*** End Patch\n'), '\\section{a}\ny\n');
});

// ---------------------------------------------------------------------------
// 3. ListAgents / TaskStop only see this chat's sub-agents and background jobs
// ---------------------------------------------------------------------------
const sseBody = (evs) => evs.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n';
function scriptedFetch(firstCall, seen) {
  let calls = 0;
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls++;
    seen.push(body.messages);
    const evs = calls === 1
      ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: firstCall } ] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]
      : [{ choices: [{ delta: { content: 'done' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
    return new Response(sseBody(evs), { headers: { 'content-type': 'text/event-stream' } });
  };
}
const compat = { baseURL: 'https://compat.example.test/v1/', model: 'test-model', apiKey: 'test-not-a-real-key' };
function toolResult(seen) {
  const last = seen[seen.length - 1] || [];
  const t = last.find((m) => m.role === 'tool');
  return t ? String(t.content) : '';
}

test('hunt60: ListAgents in one chat does not list another chat\'s sub-agents; TaskStop cannot stop them', withFetch(async () => {
  const reg = llm._agentLoop.subagentControllers;
  const other = { controller: new AbortController(), agentId: 'agent_other', status: 'running', started: Date.now(), owner: 'chat-B' };
  const mine = { controller: new AbortController(), agentId: 'agent_mine', status: 'running', started: Date.now(), owner: 'chat-A' };
  reg.set('Explore codebase', other);
  reg.set('Explore codebase #2', mine);
  try {
    let seen = [];
    global.fetch = scriptedFetch({ name: 'ListAgents', arguments: '{}' }, seen);
    await llm.runAgent({ provider: compat, messages: [{ role: 'user', content: 'list the agents please' }], emit: noop, convId: 'chat-A', cwd: os.tmpdir(), permissionMode: 'auto' });
    const listed = toolResult(seen);
    assert.match(listed, /Explore codebase #2/);
    assert.doesNotMatch(listed, /agent_other/);

    seen = [];
    global.fetch = scriptedFetch({ name: 'TaskStop', arguments: JSON.stringify({ name: 'Explore codebase' }) }, seen);
    await llm.runAgent({ provider: compat, messages: [{ role: 'user', content: 'stop the explore agent' }], emit: noop, convId: 'chat-A', cwd: os.tmpdir(), permissionMode: 'auto' });
    assert.equal(other.controller.signal.aborted, false, 'the other chat\'s agent keeps running');
    assert.equal(mine.controller.signal.aborted, true, 'the substring match is this chat\'s own agent');
  } finally {
    reg.delete('Explore codebase');
    reg.delete('Explore codebase #2');
  }
}));

test('hunt60: ListAgents does not list another chat\'s background jobs', withFetch(async () => {
  const bg = require('../electron/bg');
  const a = bg._create('agent', { label: 'job-of-chat-B', ownerConvId: 'chat-B' });
  const b = bg._create('agent', { label: 'job-of-chat-A', ownerConvId: 'chat-A' });
  try {
    const seen = [];
    global.fetch = scriptedFetch({ name: 'ListAgents', arguments: '{}' }, seen);
    await llm.runAgent({ provider: compat, messages: [{ role: 'user', content: 'list the agents please' }], emit: noop, convId: 'chat-A', cwd: os.tmpdir(), permissionMode: 'auto' });
    const listed = toolResult(seen);
    assert.match(listed, /job-of-chat-A/);
    assert.doesNotMatch(listed, /job-of-chat-B/);
  } finally {
    bg._finish && bg._finish(a, 'stopped');
    bg._finish && bg._finish(b, 'stopped');
  }
}));

// ---------------------------------------------------------------------------
// 4. DeepSeek / Kimi thinking: the reasoning of a tool-call turn goes back on the next step
// ---------------------------------------------------------------------------
test('hunt60: a DeepSeek tool-call turn carries its reasoning_content into the next request (400 "Missing reasoning_content" before)', withFetch(async () => {
  const seen = [];
  let calls = 0;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls++;
    seen.push(body.messages);
    const evs = calls === 1
      ? [
        { choices: [{ delta: { reasoning_content: 'I should list ' } }] },
        { choices: [{ delta: { reasoning_content: 'the agents.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'ListAgents', arguments: '{}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      ]
      : [{ choices: [{ delta: { content: 'done' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
    return new Response(sseBody(evs), { headers: { 'content-type': 'text/event-stream' } });
  };
  const deepseek = { baseURL: 'https://api.deepseek.com/v1/', model: 'deepseek-reasoner', apiKey: 'test-not-a-real-key' };
  await llm.runAgent({ provider: deepseek, messages: [{ role: 'user', content: 'list the agents please' }], emit: noop, convId: 'chat-ds', cwd: os.tmpdir(), permissionMode: 'auto' });
  assert.ok(calls >= 2);
  const second = seen[1];
  const am = second.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  assert.ok(am, 'the tool-call turn is in the next request');
  assert.equal(am.reasoning_content, 'I should list the agents.');
}));

test('hunt60: the reasoning is not sent to a provider that does not take it back', () => {
  const { sanitizeOpenAIWireMessages } = require('../electron/llm-helpers');
  const msgs = [{ role: 'assistant', content: '', reasoning_content: 'x', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'Read', arguments: '{}' } }] }];
  assert.equal('reasoning_content' in sanitizeOpenAIWireMessages(msgs, { baseURL: 'https://api.openai.com/v1/', model: 'gpt-5' })[0], false);
  assert.equal(sanitizeOpenAIWireMessages(msgs, { baseURL: 'https://api.deepseek.com/v1/', model: 'deepseek-reasoner' })[0].reasoning_content, 'x');
});
