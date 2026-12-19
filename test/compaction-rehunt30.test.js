'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('assert');
const { sanitizeHistory } = require('../electron/llm-helpers');

const big = (n, c) => c.repeat(n);
function loop(steps, size) {
  const h = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'first request' },
    { role: 'assistant', content: 'done first' },
    { role: 'user', content: 'LATEST TASK: refactor module X' },
  ];
  for (let k = 1; k <= steps; k++) {
    h.push({ role: 'assistant', content: `step ${k}`, tool_calls: [{ id: `c${k}`, type: 'function', function: { name: 'Read', arguments: '{}' } }] });
    h.push({ role: 'tool', tool_call_id: `c${k}`, name: 'Read', content: `R${k} ` + big(size, 'x') });
  }
  return h;
}
function assertPairs(out) {
  let open = null;
  for (const m of out) {
    if (m.role === 'assistant' && m.tool_calls) open = new Set(m.tool_calls.map((t) => t.id));
    else if (m.role === 'tool') { assert.ok(open && open.has(m.tool_call_id), 'orphan tool_result ' + m.tool_call_id); open.delete(m.tool_call_id); }
    else open = null;
  }
}

test('latest user message survives a long single-turn tool loop', () => {
  const out = sanitizeHistory(loop(12, 6000), { maxChars: 30000 });
  assert.ok(out.some((m) => m.role === 'user' && m.content === 'LATEST TASK: refactor module X'));
  assertPairs(out);
  assert.strictEqual(out[0].role, 'system');
  const idxUser = out.findIndex((m) => m.content === 'LATEST TASK: refactor module X');
  const idxFirst = out.findIndex((m) => m.content === 'first request');
  assert.ok(idxFirst < idxUser);
  // newest step kept, the oldest steps went first
  assert.ok(out.some((m) => m.role === 'tool' && m.tool_call_id === 'c12'));
  assert.ok(!out.some((m) => m.role === 'tool' && m.tool_call_id === 'c1'));
  // every kept step after the user message is a contiguous suffix
  const ids = out.filter((m) => m.role === 'tool').map((m) => Number(m.tool_call_id.slice(1)));
  for (let k = 1; k < ids.length; k++) assert.strictEqual(ids[k], ids[k - 1] + 1);
});

test('very tight budget still keeps the latest user text and valid pairs', () => {
  const out = sanitizeHistory(loop(8, 9000), { maxChars: 12000 });
  assert.ok(out.some((m) => m.role === 'user' && /LATEST TASK/.test(m.content)));
  assertPairs(out);
});

test('normal history: oldest middle turns drop first, latest user last in tail', () => {
  const h = [{ role: 'system', content: 's' }, { role: 'user', content: 'u0' }];
  for (let k = 1; k <= 6; k++) { h.push({ role: 'assistant', content: 'a' + k + big(5000, 'y') }); h.push({ role: 'user', content: 'u' + k }); }
  const out = sanitizeHistory(h, { maxChars: 12000 });
  assert.ok(out.some((m) => m.content === 'u6'));
  assert.ok(out.some((m) => m.content === 'u0'));
  assert.ok(!out.some((m) => m.content === 'u1'));
});
