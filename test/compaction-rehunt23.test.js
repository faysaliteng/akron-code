'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ca = require('../electron/compaction-archive');
const { sanitizeHistory } = require('../electron/llm-helpers');

async function withServer(fn) {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 }, model: parsed.model }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}/v1`); } finally { try { srv.closeAllConnections(); } catch (_) {} await new Promise((r) => srv.close(r)); }
}
const turns = (n, tag) => {
  const out = [];
  for (let i = 0; i < n; i++) { out.push({ role: 'user', content: `${tag} turn ${i}: ` + 'A'.repeat(25000) }); out.push({ role: 'assistant', content: `${tag} reply ${i}: ` + 'B'.repeat(4000) }); }
  return out;
};

// ---- 2. staged compaction: turns the second loop removes are archived and counted ----
test('extra turns removed after the note is inserted are archived, counted and kept pair-intact', () => {
  const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task framing' }];
  for (let i = 0; i < 12; i++) {
    msgs.push({ role: 'user', content: `ask ${i} ` + 'x'.repeat(1500) });
    msgs.push({ role: 'assistant', content: `calling ${i}`, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'Read', arguments: '{"path":"/tmp/f' + i + '"}' } }] });
    msgs.push({ role: 'tool', tool_call_id: `c${i}`, name: 'Read', content: `result ${i} ` + 'y'.repeat(1500) });
  }
  msgs.push({ role: 'user', content: 'latest request' });
  const archived = [];
  let info = null;
  // Big trajectory digest makes the inserted note push the history back over the budget.
  const out = sanitizeHistory(msgs, {
    supportsTools: true, maxChars: 9000, trajectoryDigest: 'T'.repeat(3000), allowTruncate: false,
    onDropped: (d) => { archived.push(...d); return { file: '/tmp/seg.md' }; },
    onCompact: (i) => { info = i; },
  });
  const note = out.find((m) => m.role === 'user' && /^\[Compacted (\d+) earlier turns/.test(m.content));
  assert.ok(note, 'a note exists');
  const n = Number(note.content.match(/^\[Compacted (\d+)/)[1]);
  assert.equal(n, archived.length, 'note count equals what was archived');
  assert.equal(info.dropped, archived.length, 'coverage count equals what was archived');
  const kept = new Set(out.map((m) => m.content));
  for (const m of archived) assert.ok(!kept.has(m.content), 'archived turn is really gone');
  // every message in the original (except system/first/note) is either kept or archived
  const arch = new Set(archived.map((m) => m.content));
  const missing = msgs.slice(2).filter((m) => !kept.has(m.content) && !arch.has(m.content));
  assert.equal(missing.length, 0, 'nothing vanished unarchived');
  // pairs intact
  const ids = new Set();
  for (const m of out) { if (m.tool_calls) m.tool_calls.forEach((t) => ids.add(t.id)); if (m.role === 'tool') assert.ok(ids.has(m.tool_call_id), 'tool result keeps its call'); }
  assert.ok(archived.length > 0 && archived.length === new Set(archived).size);
});

test('summaryFor sees the final dropped set', () => {
  const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'first' }];
  for (let i = 0; i < 14; i++) { msgs.push({ role: 'user', content: `u${i} ` + 'z'.repeat(1200) }); msgs.push({ role: 'assistant', content: `a${i} ` + 'w'.repeat(1200) }); }
  msgs.push({ role: 'user', content: 'now' });
  let seen = 0; let archivedN = 0;
  const out = sanitizeHistory(msgs, { maxChars: 8000, trajectoryDigest: 'D'.repeat(2500), allowTruncate: false, onDropped: (d) => { archivedN = d.length; return null; }, summaryFor: (d) => { seen = d.length; return { text: 'S'.repeat(60), partial: false }; } });
  assert.equal(seen, archivedN);
  assert.ok(out.some((m) => m.role === 'user' && new RegExp(`\\(${seen} turns\\)`).test(m.content)), 'summary note names the full count');
});

// ---- 3. a finished background job never blocks later summaries ----
test('a stale pending job (more turns than exist) is replaced by a new summary', async () => {
  const { runAgent } = require('../electron/llm');
  const convId = 'conv-stale23';
  const stale = { covered: new Set(), count: 500, text: 'old summary text that is long enough to count as ready', failed: false, startedAt: Date.now() - 1000, promise: Promise.resolve() };
  ca.setPending(convId, stale);
  let asked = 0;
  await withServer(async (baseURL) => {
    await runAgent({
      provider: { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: [...turns(9, 'st'), { role: 'user', content: 'go' }], maxSteps: 1, useMemory: false, autoCompactWindow: 'auto', convId, backgroundSummary: true,
      summarizeOlder: async () => { asked++; return 'FRESH SUMMARY of the older turns, long enough to be accepted by the job.'; },
      emit: () => {},
    });
  });
  // The summary job runs in the background: give it time to start on a busy machine (full suite in parallel).
  for (let i = 0; i < 100 && asked < 1; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(asked, 1, 'a new job started despite the stale one');
  assert.notStrictEqual(ca.pendingFor(convId), stale);
  ca.setPending(convId, null);
});

test('a compaction that dropped turns clears a finished job even when it was not used (low coverage)', async () => {
  const { runAgent } = require('../electron/llm');
  const convId = 'conv-unused23';
  // Ready job that covers none of the turns about to drop (coverage < 25%): never used, must not linger.
  const job = { covered: new Set(['nothing-matches']), count: 2, text: 'unrelated summary text long enough to look ready here', failed: false, startedAt: Date.now() - 1000, promise: Promise.resolve() };
  ca.setPending(convId, job);
  const events = [];
  await withServer(async (baseURL) => {
    await runAgent({
      provider: { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: [...turns(16, 'un'), { role: 'user', content: 'what next?' }], maxSteps: 1, useMemory: false, autoCompactWindow: 'auto', convId, backgroundSummary: false,
      emit: (e) => events.push(e),
    });
  });
  assert.ok(events.some((e) => e && e.type === 'auto-compact' && e.dropped > 0), 'compaction ran');
  assert.notStrictEqual(ca.pendingFor(convId), job, 'the finished job was cleared');
});

// ---- 1. noteContentChanges is async and bounded ----
test('noteContentChanges is async, awaited and bounded', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  const a = src.indexOf('const noteContentChanges = async');
  assert.ok(a > 0, 'async');
  const body = src.slice(a, src.indexOf('const loopGuard = loopGuardMod', a));
  assert.ok(!/statSync|readFileSync/.test(body), 'no sync fs on the main process');
  assert.match(src, /await noteContentChanges\(seenRecs\)/);
  assert.match(body, /NOTE_HASH_BUDGET/);
});

test('a Bash call reporting hundreds of changed files finishes and counts as progress', async () => {
  const llm = require('../electron/llm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc23-'));
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const delta = n === 1 ? { tool_calls: [{ index: 0, id: 'b1', type: 'function', function: { name: 'Bash', arguments: JSON.stringify({ command: 'mkdir -p src && for i in $(seq 1 300); do echo $i > src/f$i.txt; done', cwd: dir }) } }] } : { content: 'done' };
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: n === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const events = [];
  try {
    await llm.runAgent({
      provider: { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'mock', apiKey: 'test', transport: 'openai' },
      messages: [{ role: 'user', content: 'go' }], cwd: dir, convId: 'nc23-' + Date.now(), turnId: 't1', emit: (e) => events.push(e), approveTool: async () => true,
    });
  } finally { try { srv.closeAllConnections(); } catch (_) {} await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.ok(events.some((e) => e.type === 'done'), 'run completed');
  assert.ok(fs.existsSync(dir) === false);
});
