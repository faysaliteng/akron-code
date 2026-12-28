'use strict';
// A long streamed reply for the frame-time budget (npm run perf:budgets). scripts/dev/mock-llm.mjs
// answers in three chunks, which is right for its tests but too short to sample frames over; this
// OpenAI-compatible server streams one realistic markdown answer (paragraphs, a list, a code block,
// a table) in `chunks` small pieces, `chunkDelayMs` apart, for the request whose last user message
// is the probe's prompt. Every other request (titles, summaries) gets a one-line answer.
// Plain Node, no dependencies, 127.0.0.1 only.
const http = require('http');

const BODY = [
  'A hash map stores each key in a **bucket** chosen by `hash(key) % capacity`. Two keys can land in the same bucket, which is a *collision*, and the map needs a rule for it.',
  '',
  '## Separate chaining',
  '',
  'Each bucket holds a small list. A lookup hashes the key, walks that list and compares keys with `equals`:',
  '',
  '- insert: append to the bucket\'s list (or replace the value when the key is already there);',
  '- lookup: walk the list until the key matches;',
  '- delete: unlink the matching entry.',
  '',
  '```js',
  'class ChainedMap {',
  '  constructor(capacity = 16) { this.buckets = Array.from({ length: capacity }, () => []); this.size = 0; }',
  '  index(key) { let h = 0; for (const c of String(key)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % this.buckets.length; }',
  '  set(key, value) {',
  '    const b = this.buckets[this.index(key)];',
  '    const hit = b.find((e) => e[0] === key);',
  '    if (hit) hit[1] = value; else { b.push([key, value]); this.size += 1; }',
  '    if (this.size > this.buckets.length * 0.75) this.grow();',
  '  }',
  '  get(key) { const e = this.buckets[this.index(key)].find((x) => x[0] === key); return e ? e[1] : undefined; }',
  '  grow() { const old = this.buckets.flat(); this.buckets = Array.from({ length: this.buckets.length * 2 }, () => []); this.size = 0; for (const [k, v] of old) this.set(k, v); }',
  '}',
  '```',
  '',
  '## Open addressing',
  '',
  'All entries live in one array. On a collision the map *probes* the next slot: linear probing tries `i + 1`, quadratic probing `i + 1, i + 4, i + 9`, and double hashing steps by a second hash. Deletes leave a tombstone so later probes keep walking.',
  '',
  '| Strategy | Memory | Cache behaviour | Worst case |',
  '| --- | --- | --- | --- |',
  '| Chaining | a list per bucket | pointer chasing | O(n) per bucket |',
  '| Linear probing | one array | excellent | clustering |',
  '| Double hashing | one array | good | fewer clusters |',
  '',
  'Either way the **load factor** (entries divided by capacity) decides speed: past about 0.75 the map grows to twice its capacity and re-inserts every entry, so the average lookup stays O(1).',
].join('\n');

/** The reply text, repeated until it is at least `chars` long. */
function replyText(chars = 3000) {
  let s = BODY;
  while (s.length < chars) s += '\n\n' + BODY;
  return s;
}

/** `text` cut into exactly `n` pieces (fewer for a shorter text) of nearly equal length. */
function splitChunks(text, n) {
  const str = String(text || '');
  const count = Math.max(1, Math.min(str.length, Math.floor(n) || 1));
  const out = [];
  for (let k = 0; k < count; k++) out.push(str.slice(Math.floor((k * str.length) / count), Math.floor(((k + 1) * str.length) / count)));
  return out;
}

function lastUserText(body) {
  const msgs = Array.isArray(body && body.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) return m.content.map((p) => (p && (p.text || p.content)) || '').join('\n');
  }
  return '';
}

/** @param {{prompt?: string, chunks?: number, chunkDelayMs?: number, latencyMs?: number}} opts */
function createStreamMock(opts = {}) {
  const cfg = { prompt: 'hash map', chunks: 500, chunkDelayMs: 10, latencyMs: 0, ...opts };
  const long = replyText(Math.max(1500, cfg.chunks * 6));
  const stats = { requests: 0, longReplies: 0 };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && /\/models\/?$/.test(req.url)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-frontier', object: 'model' }, { id: 'mock-small', object: 'model' }] }));
      return;
    }
    if (req.method !== 'POST') { res.writeHead(404); res.end(); return; }
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', async () => {
      stats.requests += 1;
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (_) {}
      const isLong = lastUserText(body).includes(cfg.prompt);
      if (isLong) stats.longReplies += 1;
      const text = isLong ? long : 'Perf probe';
      const model = body.model || 'mock-frontier';
      const usage = { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: Math.ceil(text.length / 4), total_tokens: Math.ceil(raw.length / 4) + Math.ceil(text.length / 4) };
      await new Promise((r) => setTimeout(r, cfg.latencyMs));
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'perf-1', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const send = (obj) => { if (!res.destroyed) res.write('data: ' + JSON.stringify({ id: 'perf-1', object: 'chat.completion.chunk', model, ...obj }) + '\n\n'); };
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
      for (const part of splitChunks(text, isLong ? cfg.chunks : 1)) {
        if (res.destroyed) return;
        if (isLong && !stats.firstSentAt) stats.firstSentAt = Date.now(); // for the wait until the first word is on the screen
        send({ choices: [{ index: 0, delta: { content: part }, finish_reason: null }] });
        if (isLong && cfg.chunkDelayMs > 0) await new Promise((r) => setTimeout(r, cfg.chunkDelayMs));
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      send({ choices: [], usage });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  server.stats = stats;
  return server;
}

module.exports = { createStreamMock, replyText, splitChunks, lastUserText };
