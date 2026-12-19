'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const { _internal } = require('../electron/providertransport');
const { openStream, sseEvents, responsesChat } = _internal;

const enc = new TextEncoder();

/** A fake Response whose body is a hand-driven ReadableStream; records cancel(). */
function fakeBody(chunks, opts = {}) {
  const state = { cancelled: false };
  let i = 0;
  const body = new ReadableStream({
    pull(c) {
      if (i < chunks.length) {
        const ch = chunks[i++];
        if (ch instanceof Error) { c.error(ch); return; }
        c.enqueue(typeof ch === 'string' ? enc.encode(ch) : ch);
      } else if (opts.hang) {
        return new Promise(() => {});
      } else c.close();
    },
    cancel() { state.cancelled = true; },
  });
  return { res: { ok: true, body }, state };
}

async function collect(it) { const out = []; for await (const x of it) out.push(x); return out; }

test('openStream rethrows a non-transient first-read error instead of an empty reply', async () => {
  const { res } = fakeBody([new Error('boom')]);
  await assert.rejects(() => openStream(res), /boom/);
});

test('openStream marks network resets on the first read as transient', async () => {
  const { res } = fakeBody([new TypeError('terminated')]);
  await assert.rejects(() => openStream(res), (e) => e.transient === true);
});

test('openStream: empty only when the body ends immediately', async () => {
  const { res } = fakeBody([]);
  const o = await openStream(res);
  assert.equal(o.empty, true);
});

test('openStream detects SSE that starts with a comment, id, retry, BOM or a tiny chunk', async () => {
  for (const head of [': keep-alive\n\ndata: {}\n\n', 'id: 1\ndata: {}\n\n', 'retry: 100\n\n', '﻿data: {}\n\n', 'da']) {
    const { res } = fakeBody([head]);
    const o = await openStream(res);
    assert.equal(o.isSse, true, JSON.stringify(head));
  }
});

test('openStream keeps JSON bodies as non-SSE', async () => {
  for (const head of ['{"a":1}', '  \n{"a":1}', '[1]']) {
    const { res } = fakeBody([head]);
    const o = await openStream(res);
    assert.equal(o.isSse, false, JSON.stringify(head));
  }
});

test('openStream cancels the reader when the stream stalls', async () => {
  const prev = process.env.HELIO_STREAM_STALL_MS;
  process.env.HELIO_STREAM_STALL_MS = '30';
  const keepAlive = setInterval(() => {}, 1000); // the stall timer is unref'd, so on its own it would not keep the test process alive
  try {
    const { res, state } = fakeBody(['data: {}\n\n'], { hang: true });
    const o = await openStream(res);
    const reader = o.stream.getReader();
    await reader.read();
    await assert.rejects(() => reader.read(), /stalled/);
    assert.equal(state.cancelled, true);
  } finally {
    clearInterval(keepAlive);
    if (prev === undefined) delete process.env.HELIO_STREAM_STALL_MS; else process.env.HELIO_STREAM_STALL_MS = prev;
  }
});

test('sseEvents parses a last data line with no trailing newline', async () => {
  const { res } = fakeBody(['data: {"a":1}\n', 'data: {"b":2}']);
  assert.deepEqual(await collect(sseEvents(res.body)), [{ a: 1 }, { b: 2 }]);
});

test('sseEvents flushes a multi-byte character split across the final chunk', async () => {
  const bytes = enc.encode('data: {"t":"é"}');
  const { res } = fakeBody([bytes.slice(0, 5), bytes.slice(5)]);
  assert.deepEqual(await collect(sseEvents(res.body)), [{ t: 'é' }]);
});

test('sseEvents cancels the reader when the consumer exits early', async () => {
  const { res, state } = fakeBody(['data: {"a":1}\n', 'data: {"b":2}\n'], { hang: true });
  for await (const ev of sseEvents(res.body)) { assert.deepEqual(ev, { a: 1 }); break; }
  assert.equal(state.cancelled, true);
});

function failedFetch(error) {
  const body = 'data: ' + JSON.stringify({ type: 'response.failed', response: { error } }) + '\n\n';
  return async () => fakeBody([body]).res;
}
async function failWith(error) {
  try {
    await responsesChat({ label: 'test', url: 'https://example.invalid/v1', headers: {}, body: { model: 'm' }, fetchImpl: failedFetch(error) });
  } catch (e) { return e; }
  assert.fail('expected a throw');
}

test('response.failed with context_length_exceeded / invalid_prompt / insufficient_quota is not transient', async () => {
  for (const code of ['context_length_exceeded', 'invalid_prompt', 'insufficient_quota']) {
    const e = await failWith({ code, message: 'nope' });
    assert.notEqual(e.transient, true, code);
    assert.equal(e.code, code);
  }
});

test('response.failed with server_error / rate_limit_exceeded / overloaded is transient', async () => {
  for (const error of [{ code: 'server_error', message: 'x' }, { code: 'rate_limit_exceeded', message: 'x' }, { type: 'overloaded_error', message: 'x' }]) {
    const e = await failWith(error);
    assert.equal(e.transient, true, JSON.stringify(error));
  }
});
