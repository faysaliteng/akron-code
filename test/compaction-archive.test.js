'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 28: staged compaction with the history on disk. Turns that leave the window are written word
// for word to ~/.autobot/transcripts/<chat>/compaction/; a summary started at ~50% replaces them when it
// covers them (even at the next turn); PreCompact runs before the swap with the real figures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-compaction-'));
// An empty home of its own: the system prompt read this Mac's ~/.claude files, so the token counts below
// passed here and failed on a clean CI machine (3 Dec 21:20, v1.7.41 release build).
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-compaction-home-'));
const ca = require('../electron/compaction-archive');
const { sanitizeHistory } = require('../electron/llm-helpers');

test.after(() => { fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); fs.rmSync(process.env.HOME, { recursive: true, force: true }); });

test('segments are written word for word, indexed, numbered and capped', () => {
  const msgs = [
    { role: 'user', content: 'Please fix the rounding in tip.js' },
    { role: 'assistant', content: 'Reading it.', tool_calls: [{ id: 't1', function: { name: 'Read', arguments: '{"file_path":"tip.js"}' } }] },
    { role: 'tool', name: 'Read', content: 'function tip(x) { return x * 0.15 }' },
  ];
  const a = ca.writeSegment({ convId: 'chat/one', messages: msgs, model: 'claude-haiku-5-5', contextTokens: 100000, contextWindow: 128000, trigger: 'tool-loop-80pct', now: Date.UTC(2026, 11, 3) });
  // A cleaned id also gets `-<sha1 8>` so `chat/one` and `chat_one` never share a folder (re-hunt 43).
  assert.ok(a.file.startsWith(path.join(process.env.AUTOBOT_HOME, 'transcripts', ca.safeId('chat/one'), 'compaction')), 'inside the test home, unsafe id cleaned');
  assert.match(ca.safeId('chat/one'), /^chat_one-[0-9a-f]{8}$/);
  const text = fs.readFileSync(a.file, 'utf8');
  assert.match(text, /^# Compacted turns, segment 1\n\n2026-12-03T00:00:00\.000Z · 3 messages · model claude-haiku-5-5 · tool-loop-80pct · at 100,000 of 128,000 tokens/);
  assert.match(text, /### 1\. user\n\nPlease fix the rounding in tip\.js/);
  assert.match(text, /Tool call: Read \{"file_path":"tip\.js"\}/);
  assert.match(text, /### 3\. tool \(Read\)\n\nfunction tip\(x\) \{ return x \* 0\.15 \}/);
  const b = ca.writeSegment({ convId: 'chat/one', messages: [{ role: 'user', content: 'x'.repeat(ca.SEGMENT_CAP + 1000) }] });
  assert.equal(b.segment, 2);
  assert.ok(fs.statSync(b.file).size <= ca.SEGMENT_CAP + 200);
  assert.match(fs.readFileSync(b.file, 'utf8'), /…\[segment cut at 5 MB\]/);
  const index = fs.readFileSync(a.index, 'utf8');
  assert.match(index, /- \[segment_001\.md\]\(segment_001\.md\) · 2026-12-03T00:00:00\.000Z · 3 messages · first request: Please fix the rounding in tip\.js/);
  assert.match(index, /- \[segment_002\.md\]/);
  assert.equal(ca.writeSegment({ convId: 'x', messages: [] }), null);
  assert.equal(ca.writeSegment({ convId: '', messages: msgs }), null, 'no chat, no archive (it once went to transcripts/scratch)');
  const home = process.env.AUTOBOT_HOME;
  delete process.env.AUTOBOT_HOME;
  try { assert.equal(ca.writeSegment({ convId: 'c', messages: msgs }), null, 'under the test runner, never the real ~/.autobot'); } finally { process.env.AUTOBOT_HOME = home; }
});

test('a background summary: made from the older turns; used only when it covers what is dropped', async () => {
  const older = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }, { role: 'assistant', content: 'd' }];
  let seen = null;
  const job = ca.startBackgroundSummary(older, async (chat) => { seen = chat; return 'The user asked for a, then c; the agent answered b and d. Nothing else happened.'; });
  await job.promise;
  assert.equal(job.failed, false);
  assert.match(job.text, /^The user asked for a/);
  assert.equal(seen[0].content, ca.SUMMARY_SYSTEM);
  assert.match(seen[1].content, /^TRANSCRIPT OF THE EARLIER TURNS:\n\nuser: a\n\nassistant: b/);
  assert.equal(ca.coverage(job.covered, older.slice(0, 2)), 1);
  assert.equal(ca.coverage(job.covered, [...older, { role: 'user', content: 'new' }]), 0.8);
  const bad = ca.startBackgroundSummary(older, async () => { throw new Error('rate limited'); });
  await bad.promise;
  assert.deepEqual([bad.failed, bad.text, bad.reason], [true, null, 'rate limited'], 'the reason is kept for the debug log');
  const empty = ca.startBackgroundSummary(older, async () => 'ok');
  await empty.promise;
  assert.equal(empty.failed, true, 'a reply too short to be a summary is not used');
  assert.equal(empty.reason, 'too short (2 characters)');
});

test('sanitizeHistory: the archive path and a ready summary go into the note', () => {
  const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'first ask' }];
  for (let i = 0; i < 10; i++) { msgs.push({ role: 'user', content: `turn ${i} ` + 'q'.repeat(3000) }); msgs.push({ role: 'assistant', content: `reply ${i} ` + 'r'.repeat(3000) }); }
  msgs.push({ role: 'user', content: 'latest ask' });
  let dropped = null; let info = null;
  const out = sanitizeHistory(msgs, { maxChars: 20000, onDropped: (d) => { dropped = d; return { file: '/tmp/seg.md' }; }, summaryFor: () => 'SUMMARY: turns 0 to 6 built the parser.', onCompact: (x) => { info = x; } });
  assert.ok(dropped.length > 5);
  assert.match(dropped[0].content, /^turn 0 /, 'the oldest middle turns, whole');
  const note = out.find((m) => /conversation_summary/.test(String(m.content)));
  assert.ok(note, 'the summary note');
  assert.match(note.content, /^<conversation_summary>\nThe earlier part of this session \(\d+ turns\) left the model's context window\. Summary of it:\nSUMMARY: turns 0 to 6 built the parser\.\n<\/conversation_summary>\nThe earlier turns are saved word for word in \/tmp\/seg\.md — Read it if you need the exact text\.$/);
  assert.deepEqual([info.summarized, info.archive], [true, '/tmp/seg.md']);
  // No summary: the mechanical digest, still with the archive line.
  const out2 = sanitizeHistory(msgs, { maxChars: 20000, onDropped: () => ({ file: '/tmp/seg2.md' }) });
  const note2 = out2.find((m) => /^\[Compacted/.test(String(m.content)));
  assert.match(note2.content, /The earlier turns are saved word for word in \/tmp\/seg2\.md/);
  // A summary that misses the newest dropped turns: those get the digest under it.
  const out3 = sanitizeHistory(msgs, { maxChars: 20000, summaryFor: () => ({ text: 'SUMMARY of the old part.', partial: true }) });
  const note3 = out3.find((m) => /conversation_summary/.test(String(m.content)));
  assert.match(note3.content, /<\/conversation_summary>\nNewer turns that also left, not in that summary:\nRequests: /);
});

async function withServer(fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      seen.push(JSON.stringify(parsed.messages || []));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 }, model: parsed.model }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}/v1`, seen); } finally { try { srv.closeAllConnections(); } catch (_) {} await new Promise((r) => srv.close(r)); }
}

const turns = (n, tag) => {
  const out = [];
  for (let i = 0; i < n; i++) { out.push({ role: 'user', content: `${tag} turn ${i}: ` + 'A'.repeat(25000) }); out.push({ role: 'assistant', content: `${tag} reply ${i}: ` + 'B'.repeat(4000) }); }
  return out;
};

test('a real run: dropped turns are on disk and the model is told where', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL, seen) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: [...turns(16, 'disk'), { role: 'user', content: 'what next?' }],
      maxSteps: 2, useMemory: false, autoCompactWindow: 'auto', convId: 'conv-disk', backgroundSummary: false,
      emit: (e) => events.push(e),
    });
    const ac = events.find((e) => e && e.type === 'auto-compact' && e.dropped > 0);
    assert.ok(ac && ac.archive, 'the compaction names its archive');
    assert.ok(ac.archive.startsWith(path.join(process.env.AUTOBOT_HOME, 'transcripts', 'conv-disk', 'compaction', 'segment_')));
    const saved = fs.readFileSync(ac.archive, 'utf8');
    assert.ok(saved.includes('disk turn 1: ' + 'A'.repeat(25000)), 'the oldest dropped turn, whole (turn 0 frames the task and stays)');
    assert.ok(seen.some((w) => w.includes('saved word for word in ' + ac.archive)), 'the model is told where');
    assert.ok(events.some((e) => e && e.type === 'notice' && /The exact turns are saved in /.test(e.text)));
  });
});

test('a summary started at ~55% in one turn replaces the old turns at the next turn\'s compaction', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL, seen) => {
    const provider = { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false };
    const base = turns(9, 'sum'); // ~55% (owner 12 Dec: summary from 50%, compaction at 60%) of a 128K window: the summary starts, nothing is dropped yet
    const ev1 = [];
    let asked = 0;
    await runAgent({
      provider, messages: [...base, { role: 'user', content: 'keep going' }], maxSteps: 1, useMemory: false, autoCompactWindow: 'auto', convId: 'conv-sum', backgroundSummary: true,
      summarizeOlder: async () => { asked++; return 'BACKGROUND SUMMARY: the user sent twelve long sum turns; the agent replied to each; no files changed.'; },
      emit: (e) => ev1.push(e),
    });
    assert.ok(ev1.some((e) => e && e.type === 'status' && e.phase === 'summarizing'), 'started in the background');
    assert.ok(!ev1.some((e) => e && e.type === 'auto-compact' && e.dropped > 0), 'nothing dropped yet at ~55%');
    const job = ca.pendingFor('conv-sum');
    await job.promise;
    assert.equal(asked, 1);
    const ev2 = [];
    seen.length = 0;
    await runAgent({
      provider, messages: [...base, { role: 'user', content: 'keep going' }, { role: 'assistant', content: 'ok' }, ...turns(5, 'more'), { role: 'user', content: 'now?' }],
      maxSteps: 1, useMemory: false, autoCompactWindow: 'auto', convId: 'conv-sum', backgroundSummary: true,
      summarizeOlder: async () => { asked++; return 'should not be needed again for this test, it is long enough'; },
      emit: (e) => ev2.push(e),
    });
    const ac = ev2.find((e) => e && e.type === 'auto-compact' && e.dropped > 0);
    assert.ok(ac, 'compacted at 80%');
    assert.equal(ac.summarized, true, 'with the background summary');
    assert.ok(seen.some((w) => w.includes('BACKGROUND SUMMARY: the user sent twelve long sum turns')), 'the model sees the summary');
    assert.ok(ev2.some((e) => e && e.type === 'notice' && /^Summarised \d+ earlier turns/.test(e.text)));
    assert.equal(ca.pendingFor('conv-sum'), null, 'used once');
  });
});

test('wired: PreCompact runs before the swap with the real figures; summaries are off under tests unless asked', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  const n = (src.match(/await preCompactHook\('(pre-turn-80pct|tool-loop-80pct)', /g) || []).length;
  assert.equal(n, 3, 'before each planned compaction');
  for (const k of ['context_tokens: tokens', 'context_window_size: modelBudget.window', 'context_usage_percent:', 'message_count: messages.length', 'is_first_compaction: compactionCount === 0']) assert.ok(src.includes(k), k);
  assert.match(src, /\(ranBefore \? null : hooks\.runEvent\('PreCompact', payload/, 'not run twice');
  assert.match(src, /const bgSummaryAllowed = opts\.backgroundSummary === true \|\| \(opts\.backgroundSummary !== false && !process\.env\.NODE_TEST_CONTEXT\);/);
  assert.match(src, /const compactAt = customCompactTokens > 0 \? customCompactTokens : modelBudget\.window \* contextPipeline\.AUTO_COMPACT_TRIGGER_RATIO;/, '`/autocompact <tokens>` moves the background start too');
});

test('with /autocompact <tokens>, the summary starts the same distance before that threshold', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL) => {
    const ev = [];
    const msgs = [];
    for (let i = 0; i < 6; i++) { msgs.push({ role: 'user', content: `small ${i}: ` + 'w'.repeat(2400) }); msgs.push({ role: 'assistant', content: `ans ${i}: ` + 'v'.repeat(2400) }); }
    msgs.push({ role: 'user', content: 'go on' });
    await runAgent({
      provider: { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: msgs, maxSteps: 1, useMemory: false, autoCompactWindow: '16000', convId: 'conv-custom', backgroundSummary: true,
      summarizeOlder: async () => 'SUMMARY of the small turns, long enough to be used later on.',
      emit: (e) => ev.push(e),
    });
    assert.ok(ev.some((e) => e && e.type === 'status' && e.phase === 'summarizing' && /compacts at 16,000\)/.test(e.text)), JSON.stringify(ev.filter((e) => e.type === 'status' || e.type === 'auto-compact').slice(0, 4)));
  });
});

test('/autocompact <tokens>: the compaction target follows that threshold, so it really gets under it', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL) => {
    const ev = [];
    const msgs = [];
    for (let i = 0; i < 8; i++) { msgs.push({ role: 'user', content: `q ${i}: ` + 'k'.repeat(4000) }); msgs.push({ role: 'assistant', content: `a ${i}: ` + 'm'.repeat(4000) }); }
    msgs.push({ role: 'user', content: 'and now?' });
    await runAgent({
      provider: { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: msgs, maxSteps: 1, useMemory: false, autoCompactWindow: '16000', convId: 'conv-threshold', backgroundSummary: false,
      emit: (e) => ev.push(e),
    });
    const ac = ev.find((e) => e && e.type === 'auto-compact');
    assert.ok(ac, 'compacted');
    assert.ok(ac.dropped >= 4, `dropped ${ac.dropped} (3 Dec hand test: a threshold under 20% of the window dropped next to nothing)`);
    assert.ok(ac.afterTokens < 16000, `after ${ac.afterTokens} tokens, under the 16,000 threshold`);
  });
});

test('under a low /autocompact threshold nothing is cut out of a message (only the real window does that)', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL, seen) => {
    const ev = [];
    const long = 'L'.repeat(6000);
    await runAgent({
      provider: { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: [{ role: 'user', content: 'first: ' + long }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'next' }],
      maxSteps: 1, useMemory: false, autoCompactWindow: '3000', convId: 'conv-nocut', backgroundSummary: false,
      emit: (e) => ev.push(e),
    });
    assert.ok(seen.some((w) => w.includes('first: ' + long)), 'the long message reached the model whole');
    assert.ok(!seen.some((w) => /characters omitted to fit the model context window/.test(w)));
    assert.ok(!ev.some((e) => e && e.type === 'notice' && /was longer than .* context window/.test(e.text)), 'no false "longer than the window" notice');
  });
});

test('the swap waits a moment for a summary that is still being written', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL, seen) => {
    const provider = { baseURL, apiKey: 'test-key', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false };
    const base = turns(9, 'wait');
    let release;
    const gate = new Promise((r) => { release = r; });
    await runAgent({
      provider, messages: [...base, { role: 'user', content: 'go' }], maxSteps: 1, useMemory: false, autoCompactWindow: 'auto', convId: 'conv-wait', backgroundSummary: true,
      summarizeOlder: async () => { await gate; return 'LATE SUMMARY: eleven long wait turns, answered one by one, nothing else.'; },
      emit: () => {},
    });
    assert.ok(ca.pendingFor('conv-wait') && !ca.pendingFor('conv-wait').text, 'still being written when the next turn starts');
    setTimeout(() => release(), 1500); // finishes during the next turn's wait (up to 8 s)
    const ev = [];
    seen.length = 0;
    await runAgent({
      provider, messages: [...base, { role: 'user', content: 'go' }, { role: 'assistant', content: 'ok' }, ...turns(5, 'later'), { role: 'user', content: 'now?' }],
      maxSteps: 1, useMemory: false, autoCompactWindow: 'auto', convId: 'conv-wait', backgroundSummary: true,
      summarizeOlder: async () => 'unused here, but long enough to count as a summary text',
      emit: (e) => ev.push(e),
    });
    assert.ok(ev.some((e) => e && e.type === 'status' && /Waiting a moment for the background summary/.test(e.text)));
    const ac = ev.find((e) => e && e.type === 'auto-compact' && e.dropped > 0);
    assert.equal(ac && ac.summarized, true, 'the late summary was used');
    assert.ok(seen.some((w) => w.includes('LATE SUMMARY: eleven long wait turns')));
  });
});

test('wired: a summary covering a quarter or more is used; a finished one is redone when 4 more turns are older', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /return cov >= 0\.25 \? \{ text: j\.text, partial: cov < 0\.999 \} : null;/, 'hand test: 6 of 9 dropped turns covered (33%) was rejected at 50%');
  assert.match(src, /if \(cur && !cur\.failed && \(!cur\.text \|\| older\.length < cur\.count \+ 4\)\) return;/);
  assert.match(src, /logCompaction\('summary-check', \{ ready:/, 'the debug log says why a summary was or was not used');
});
