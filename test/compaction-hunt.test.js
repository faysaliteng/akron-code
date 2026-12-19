'use strict';
require('./helpers/seal-home');
// Bug hunt: compaction coverage, tool-result groups, partial-reply cleanup.
const test = require('node:test');
const assert = require('node:assert/strict');
const ca = require('../electron/compaction-archive');
const { sanitizeHistory } = require('../electron/llm-helpers');
const { lastIndexOfSynthetic } = require('../electron/agent-loop');

test('summary coverage counts only the messages the summarizer saw', async () => {
  const msgs = [];
  for (let i = 0; i < 40; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i} ` + 'x'.repeat(2400) });
  let seen = '';
  const job = ca.startBackgroundSummary(msgs, async (chat) => { seen = chat[1].content; return 'a summary that is long enough to be accepted by the check'; });
  await job.promise;
  assert.ok(job.count > 0 && job.count < msgs.length);
  assert.match(seen, /later part cut/);
  assert.doesNotMatch(seen, /earlier part cut/);
  assert.equal(ca.coverage(job.covered, msgs.slice(0, job.count)), 1);
  assert.ok(ca.coverage(job.covered, msgs) < 1);
  assert.equal(ca.coverage(job.covered, msgs.slice(job.count)), 0);
});

test('a short history is fully covered', async () => {
  const msgs = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }];
  const job = ca.startBackgroundSummary(msgs, async () => 'x'.repeat(60));
  await job.promise;
  assert.equal(job.count, 2);
  assert.equal(ca.coverage(job.covered, msgs), 1);
});

test('compaction keeps the newest assistant message with its tool results', () => {
  const calls = [1, 2, 3].map((n) => ({ id: `c${n}`, type: 'function', function: { name: 'Bash', arguments: '{}' } }));
  const hist = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'do it' },
    { role: 'assistant', content: 'running', tool_calls: calls },
    ...calls.map((c) => ({ role: 'tool', tool_call_id: c.id, name: 'Bash', content: 'r' + c.id + 'y'.repeat(500) })),
  ];
  const out = sanitizeHistory(hist, { supportsTools: true, maxChars: 400, allowTruncate: false });
  const a = out.findIndex((m) => m.role === 'assistant');
  assert.ok(a >= 0, 'the last assistant message stays');
  assert.equal(out.filter((m) => m.role === 'tool').length, 3);
  assert.equal(out[a + 1].role, 'tool');
});

test('older tool groups drop whole, never leaving orphaned tool results', () => {
  const mk = (id) => ({ id, type: 'function', function: { name: 'Bash', arguments: '{}' } });
  const hist = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'go' }];
  for (const id of ['a', 'b', 'c']) {
    hist.push({ role: 'assistant', content: '', tool_calls: [mk(id + '1'), mk(id + '2')] });
    hist.push({ role: 'tool', tool_call_id: id + '1', name: 'Bash', content: 'z'.repeat(300) });
    hist.push({ role: 'tool', tool_call_id: id + '2', name: 'Bash', content: 'z'.repeat(300) });
  }
  const out = sanitizeHistory(hist, { supportsTools: true, maxChars: 1500, allowTruncate: false });
  let open = new Set();
  for (const m of out) {
    if (m.role === 'assistant') open = new Set((m.tool_calls || []).map((t) => t.id));
    if (m.role === 'tool') { assert.ok(open.has(m.tool_call_id), 'tool result has its call'); }
  }
  const last = out[out.length - 1];
  assert.equal(last.role, 'tool');
  assert.equal(last.tool_call_id, 'c2');
  assert.ok(out.some((m) => m.role === 'assistant' && m.tool_calls && m.tool_calls[0].id === 'c1'));
});

test('rebuilt synthetic messages are found by role and content', () => {
  const ref = { role: 'user', content: '[continue] x' };
  const msgs = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'part' }, { role: 'user', content: '[continue] x' }];
  assert.equal(lastIndexOfSynthetic(msgs, ref), 2);
  assert.equal(lastIndexOfSynthetic(msgs, { role: 'assistant', content: 'part' }), 1);
  assert.equal(lastIndexOfSynthetic(msgs, { role: 'assistant', content: 'nope' }), -1);
});
