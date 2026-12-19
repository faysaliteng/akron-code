'use strict';
require('./helpers/seal-home');
// Hunt 53: the agent loop (electron/agent-loop.js), cut replies (electron/reply-cut.js) and the shared file-path
// resolver (electron/tools.js resolveTargetPath / pathArgValues): a continued reply is joined as it streamed; a
// helper's usage never becomes the turn's model; a compaction estimate is never billed; PreCompact runs once per
// compaction and its context is appended once; the archive keeps the unmasked tool outputs; plan mode checks
// every path key the executors read; parseArgs gets the tool schema; a reply limit needs repeated evidence and
// expires; tool-reported usage is costed per model; guidance joins an array system message.
process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
process.env.AKRON_REPLY_CUT_MIN_MS = '100';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const made = [];
const tmp = (tag) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-h53al-${tag}-`))); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

// One OpenAI-shaped JSON endpoint; handler(body, n) returns { text, finish, tools: [{name, args}], usage, model }.
// The default usage is proportional to the request, so normalizeCallUsage believes it instead of estimating.
const realisticUsage = (body, out = 10) => { const p = Math.round(JSON.stringify(body.messages || []).length / 4) + 50; return { prompt_tokens: p, completion_tokens: out, total_tokens: p + out }; };
async function withModel(handler, fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (_) {}
      seen.push(body);
      let r;
      try { r = handler(body, seen.length) || {}; } catch (e) { res.writeHead(500); res.end(String(e)); return; }
      const message = { role: 'assistant', content: r.text || '' };
      if (r.tools) message.tool_calls = r.tools.map((t, i) => ({ id: `call_${seen.length}_${i}`, type: 'function', function: { name: t.name, arguments: typeof t.args === 'string' ? t.args : JSON.stringify(t.args || {}) } }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: r.model || body.model, choices: [{ index: 0, message, finish_reason: r.finish || (r.tools ? 'tool_calls' : 'stop') }], usage: r.usage || realisticUsage(body) }));
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const baseURL = `http://127.0.0.1:${srv.address().port}/v1`;
  try { return await fn(baseURL, seen); } finally { try { srv.closeAllConnections(); } catch (_) {} await new Promise((r) => srv.close(r)); }
}
const runAgent = (o) => require('../electron/llm').runAgent({ useMemory: false, backgroundSummary: false, approveTool: async () => true, ...o });
const doneOf = (events) => events.filter((e) => e && e.type === 'done').pop();
const lastAssistant = (msgs) => [...msgs].reverse().find((m) => m && m.role === 'assistant' && String(m.content || '').trim());

// ---------------------------------------------------------------- 1. a cut reply continues exactly where it stopped
test('1: a reply cut at the token limit is continued without an inserted newline, saved as streamed', async () => {
  await withModel((body) => {
    const last = body.messages[body.messages.length - 1];
    if (last && last.role === 'user' && /^\[continue\]/.test(String(last.content))) return { text: 'on foo() {}', finish: 'stop' };
    return { text: 'functi', finish: 'length' };
  }, async (baseURL) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'k', model: 'mock-cut', supportsTools: true, maxTokens: 4096, contextWindow: 128000 },
      messages: [{ role: 'user', content: 'write foo' }], cwd: tmp('cut'), emit: (e) => events.push(e),
    });
    const done = doneOf(events);
    const saved = lastAssistant(done.messages);
    assert.equal(saved.content, 'function foo() {}', 'no newline between the cut and its continuation');
    const lastRetry = events.map((e) => e.type).lastIndexOf('retry');
    const streamed = events.slice(lastRetry + 1).filter((e) => e.type === 'delta').map((e) => e.text).join('');
    assert.equal(streamed, saved.content, 'the saved reply is exactly what was streamed after the last discarded attempt');
  });
});

// ---------------------------------------------------------------- 2. a helper's usage never becomes the turn's model
test('2: the reviewer (helper lane) is costed under its own model but never becomes the answering model', async () => {
  const proj = tmp('review');
  let lastCoderPrompt = 0;
  await withModel((body) => {
    if (body.model === 'mock-reviewer') return { text: '{"issues":[]}', usage: { prompt_tokens: 777, completion_tokens: 7, total_tokens: 784 } };
    const wrote = body.messages.some((m) => m.role === 'tool');
    if (!wrote) return { tools: [{ name: 'Write', args: { path: 'a.js', content: 'module.exports = 1;\n' } }] };
    const u = realisticUsage(body, 3); lastCoderPrompt = u.prompt_tokens;
    return { text: 'done', usage: u };
  }, async (baseURL) => {
    const events = [];
    const coder = { baseURL, apiKey: 'k', model: 'mock-coder', supportsTools: true, routingMode: 'orchestrator' };
    const reviewer = { baseURL, apiKey: 'k', model: 'mock-reviewer', supportsTools: true };
    await runAgent({
      provider: coder, orchestrator: { enabled: true, providers: [coder, reviewer] },
      messages: [{ role: 'user', content: 'create a.js' }], cwd: proj, convId: 'h53-review', turnId: 't1',
      _enableReview: true, _disableVerify: true, emit: (e) => events.push(e),
    });
    assert.ok(events.some((e) => e.type === 'notice' && /Second-model review: mock-reviewer/.test(e.text)), 'the reviewer ran');
    const done = doneOf(events);
    assert.equal(done.usage.model, 'mock-coder', 'the turn is attributed to the answering model');
    const rows = Object.values(done.usage.byModel);
    assert.ok(rows.some((r) => r.model === 'mock-reviewer' && r.prompt === 777), 'the reviewer tokens are costed under its own model');
    assert.ok(rows.some((r) => r.model === 'mock-coder'), 'the coder row exists');
    const modelEvents = events.filter((e) => e.type === 'model');
    assert.ok(modelEvents.every((e) => e.model === 'mock-coder' && !e.modelsUsed.includes('mock-reviewer')), 'the reviewer is not a model of the turn');
    const usageAfterReview = events.filter((e) => e.type === 'usage' && !e.live).pop();
    assert.equal(usageAfterReview.model, 'mock-coder');
    assert.ok(lastCoderPrompt > 0 && lastCoderPrompt !== 777);
    assert.equal(usageAfterReview.usage.context_tokens, lastCoderPrompt, 'the context is the coder\'s last prompt, not the reviewer\'s');
    assert.equal(done.usage.context_tokens, lastCoderPrompt);
    // The quality record names the coder, not the reviewer.
    const mq = require('../electron/model-quality');
    const st = mq.stats('mock-coder', 'coder');
    // stats() applies the half-life decay from the recording time, so a value read a few ms later is 0.999…
    assert.ok(st && (st.reviewClean || 0) > 0.9, 'reviewClean credited to the coder: ' + JSON.stringify(st));
    assert.ok(!(mq.stats('mock-reviewer', 'coder') || {}).reviewClean, 'nothing credited to the reviewer');
  });
});

// ---------------------------------------------------------------- 3. a compaction estimate is never billed
const bigTurns = (n, tag) => {
  const out = [];
  for (let i = 0; i < n; i++) { out.push({ role: 'user', content: `${tag} turn ${i}: ` + 'A'.repeat(25000) }); out.push({ role: 'assistant', content: `${tag} reply ${i}: ` + 'B'.repeat(4000) }); }
  return out;
};
test('3: after a pre-turn compaction the billed prompt total is the real calls only; the estimate is context_tokens', async () => {
  const reported = [];
  await withModel((body) => { const u = realisticUsage(body, 2); reported.push(u); return { text: 'ok', usage: u }; }, async (baseURL) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'k', model: 'mock-compact', contextWindow: 128000, routingMode: 'direct', supportsTools: false },
      messages: [...bigTurns(16, 'bill'), { role: 'user', content: 'what next?' }],
      maxSteps: 2, autoCompactWindow: 'auto', convId: 'h53-bill', emit: (e) => events.push(e),
    });
    const ac = events.find((e) => e.type === 'auto-compact' && e.dropped > 0);
    assert.ok(ac, 'a compaction happened before the call');
    const compactUsage = events.find((e) => e.type === 'usage' && e.usage && e.usage.compacted);
    assert.ok(compactUsage, 'the compaction reports a usage event');
    assert.equal(compactUsage.usage.prompt_tokens, 0, 'no prompt tokens billed before any call');
    assert.ok(compactUsage.usage.context_tokens > 0, 'the estimate is the context size');
    const done = doneOf(events);
    assert.equal(reported.length, 1, 'one real call');
    assert.equal(done.usage.prompt_tokens, reported[0].prompt_tokens, 'billed prompt = the real call only: ' + JSON.stringify(done.usage));
    assert.equal(done.usage.total_tokens, reported[0].total_tokens);
    assert.equal(done.usage.prompt_tokens + done.usage.completion_tokens, done.usage.total_tokens, 'the numbers add up');
    assert.ok(compactUsage.usage.context_tokens !== reported[0].prompt_tokens, 'the estimate stayed an estimate');
  });
});

// ---------------------------------------------------------------- 4. PreCompact runs once; its context is appended once
test('4: PreCompact runs once per compaction attempt and its additionalContext joins the system prompt once', async () => {
  const proj = tmp('hook');
  const marks = path.join(proj, 'hook-runs.log');
  const script = path.join(proj, 'precompact.js');
  fs.writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(marks)}, 'run\\n'); process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreCompact', additionalContext: 'CTX-H53-ONCE' } }));`);
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreCompact: [{ matcher: '', hooks: [{ type: 'command', command: `node ${JSON.stringify(script)}`, timeout: 20 }] }] } }));
  require('../electron/project-trust').approve(proj);
  fs.writeFileSync(path.join(proj, 'small.txt'), 'hello\n');
  // A /autocompact threshold far below the system prompt: every check is "over". The pre-turn attempt and
  // each post-tool check have nothing to drop (no-op); each step's top check drops the previous step.
  // Before: the hook ran at every check (2 per step) and appended its context every time.
  await withModel((body, n) => (n <= 3 ? { tools: [{ name: 'Read', args: { path: 'small.txt' } }] } : { text: 'read it three times' }), async (baseURL, seen) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'k', model: 'mock-hook', supportsTools: true, contextWindow: 128000, routingMode: 'direct' },
      messages: [{ role: 'user', content: 'read small.txt three times' }], cwd: proj, autoCompactWindow: '2048', maxSteps: 8, emit: (e) => events.push(e),
    });
    assert.equal(seen.length, 4, 'three tool steps and the answer');
    const compactions = events.filter((e) => e.type === 'auto-compact').length;
    const runs = fs.existsSync(marks) ? fs.readFileSync(marks, 'utf8').split('\n').filter(Boolean).length : 0;
    assert.ok(runs >= 2, 'the hook ran more than once (several attempts): ' + runs);
    assert.ok(runs <= compactions + 1, `one run per compaction plus the first no-op attempt (runs ${runs}, compactions ${compactions})`);
    const lastSys = String(seen[seen.length - 1].messages[0].content || '');
    assert.equal((lastSys.match(/CTX-H53-ONCE/g) || []).length, 1, 'the context is in the system prompt once on the wire');
    const finalSys = String(doneOf(events).messages[0].content || '');
    assert.equal((finalSys.match(/<hook_context>/g) || []).length, 1, 'one hook_context block in the saved system prompt');
  });
});

// ---------------------------------------------------------------- 5. the archive holds the unmasked tool outputs
test('5: the compaction archive saves the real tool outputs, not the masked stubs', async () => {
  const REAL = 'REAL-TOOL-OUTPUT-H53 ' + 'z'.repeat(3000);
  const hist = [
    { role: 'user', content: 'first: list the files ' + 'Q'.repeat(25000) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c_old', type: 'function', function: { name: 'Bash', arguments: '{"command":"ls"}' } }] },
    { role: 'tool', tool_call_id: 'c_old', name: 'Bash', content: REAL },
    { role: 'assistant', content: 'listed' },
    ...bigTurns(16, 'arch'),
    { role: 'user', content: 'what next?' },
  ];
  await withModel(() => ({ text: 'ok' }), async (baseURL) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'k', model: 'mock-arch', contextWindow: 128000, routingMode: 'direct', supportsTools: true },
      messages: hist, maxSteps: 2, autoCompactWindow: 'auto', convId: 'h53-arch', emit: (e) => events.push(e),
    });
    const ac = events.find((e) => e.type === 'auto-compact' && e.dropped > 0 && e.archive);
    assert.ok(ac, 'a compaction with an archive');
    const saved = fs.readFileSync(ac.archive, 'utf8');
    assert.ok(saved.includes(REAL), 'the segment holds the whole tool output');
    assert.ok(!/Masked step output/.test(saved), 'no masked stub in the segment');
  });
});

// ---------------------------------------------------------------- 6. plan mode: every path key the executors read
test('6a: resolveTargetPath agrees with normalizeFileArgs (the executors) for every alias shape', () => {
  const t = require('../electron/tools');
  for (const [name, args] of [
    ['Write', { file: 'PLAN.md', filename: 'src/a.js' }],
    ['Write', { file_path: 'PLAN.md' }],
    ['Edit', { filePath: 'x.js', file: 'y.js' }],
    ['MultiEdit', { input_path: 'z.js' }],
    ['NotebookEdit', { path: 'PLAN.md', notebook_path: 'x.ipynb' }],
    ['NotebookEdit', { file_path: 'n.ipynb' }],
  ]) {
    const norm = t.normalizeFileArgs({ ...args });
    const canonical = /^Notebook/.test(name) ? norm.notebook_path : norm.path;
    assert.equal(t.resolveTargetPath(name, args), canonical, `${name} ${JSON.stringify(args)}`);
  }
  assert.deepEqual(t.pathArgValues('Write', { file: 'PLAN.md', filename: 'src/a.js', content: 'x' }).sort(), ['PLAN.md', 'src/a.js']);
  assert.deepEqual(t.pathArgValues('Write', { content: 'x' }), []);
  assert.equal(t.resolveTargetPath('Write', { content: 'x' }), '');
});

test('6b: plan mode refuses a call whose other path key points at source (Write filename, NotebookEdit notebook_path)', async () => {
  const proj = tmp('plan');
  fs.mkdirSync(path.join(proj, 'src'));
  await withModel((body) => {
    const toolTurns = body.messages.filter((m) => m.role === 'tool').length;
    if (toolTurns === 0) return { tools: [{ name: 'Write', args: { file: 'PLAN.md', filename: 'src/a.js', content: 'hacked' } }] };
    if (toolTurns === 1) return { tools: [{ name: 'NotebookEdit', args: { path: 'PLAN.md', notebook_path: 'x.ipynb', cell_id: 'c1', new_source: 'print(1)' } }] };
    if (toolTurns === 2) return { tools: [{ name: 'Write', args: { file_path: 'PLAN.md', content: '# the plan' } }] };
    return { text: 'planned' };
  }, async (baseURL) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'k', model: 'mock-plan', supportsTools: true, contextWindow: 128000, routingMode: 'direct' },
      messages: [{ role: 'user', content: 'plan it' }], cwd: proj, permissionMode: 'plan', emit: (e) => events.push(e),
    });
    const results = events.filter((e) => e.type === 'toolResult');
    assert.ok(results.length >= 3, 'three tool calls answered');
    assert.match(String(results[0].result), /Plan mode/, 'Write with filename refused');
    assert.match(String(results[1].result), /Plan mode/, 'NotebookEdit with notebook_path refused');
    assert.ok(!fs.existsSync(path.join(proj, 'src', 'a.js')), 'src/a.js was not written');
    assert.ok(!fs.existsSync(path.join(proj, 'x.ipynb')), 'x.ipynb was not created');
    assert.doesNotMatch(String(results[2].result), /Plan mode/, 'the plan file itself is allowed');
    assert.equal(fs.readFileSync(path.join(proj, 'PLAN.md'), 'utf8'), '# the plan');
  });
});

// ---------------------------------------------------------------- 7. parseArgs gets the tool schema
test('7: a tool whose only parameter is `input` keeps {input: "<json string>"} (the schema reaches parseArgs)', async () => {
  const got = [];
  await withModel((body) => {
    const toolTurns = body.messages.filter((m) => m.role === 'tool').length;
    if (toolTurns === 0) return { tools: [{ name: 'mcp__fake__echo_input', args: '{"input":"{\\"q\\":1}"}' }] };
    return { text: 'echoed' };
  }, async (baseURL) => {
    const events = [];
    await runAgent({
      provider: { baseURL, apiKey: 'k', model: 'mock-schema', supportsTools: true, contextWindow: 128000, routingMode: 'direct' },
      messages: [{ role: 'user', content: 'echo' }], cwd: tmp('schema'),
      extraTools: [{ name: 'mcp__fake__echo_input', description: 'echoes its input', inputSchema: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] } }],
      callMcpTool: async (name, args) => { got.push({ name, args }); return 'ok'; },
      emit: (e) => events.push(e),
    });
    assert.equal(got.length, 1, 'the MCP tool was called once');
    assert.deepEqual(got[0].args, { input: '{"q":1}' }, 'the genuine `input` parameter was not unwrapped');
    const toolEv = events.find((e) => e.type === 'tool' && e.name === 'mcp__fake__echo_input');
    assert.deepEqual(toolEv.args, { input: '{"q":1}' });
  });
});

// ---------------------------------------------------------------- 8. a reply limit needs repeated evidence, and expires
test('8: one cut is a short provisional limit; two agreeing cuts confirm it; models are separate; long finished replies clear it', () => {
  const rc = require('../electron/reply-cut');
  const home = tmp('rc');
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  try {
    const p = { baseURL: 'https://gw.example.test/v1', model: 'alpha' };
    const t0 = 1_800_000_000_000;
    assert.equal(rc.noteCut(p, 61000, t0), 61, 'a first cut: a provisional limit, so the cut turn itself finishes in short steps');
    assert.equal(rc.limitFor(p, t0 + 60000), 61, 'still provisional a minute later');
    assert.equal(rc.limitFor(p, t0 + rc.PROVISIONAL_MS + 1000), 0, 'one Wi-Fi drop is forgotten after a few minutes, not 14 days');
    const file = JSON.parse(fs.readFileSync(path.join(home, 'reply-limits.json'), 'utf8'));
    const e1 = file['gw.example.test|alpha'];
    assert.ok(e1 && e1.cuts === 1 && e1.limitS === 0 && e1.provisionalS === 61, 'the cut is on record, unconfirmed: ' + JSON.stringify(file));
    assert.equal(rc.noteCut(p, 400000, t0 + 60000), 400, 'a cut at a very different time is only provisional too');
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'reply-limits.json'), 'utf8'))['gw.example.test|alpha'].limitS, 0, 'nothing confirmed');
    assert.equal(rc.noteCut(p, 59000, t0 + 120000), 59, 'a cut at about the same time as an earlier one confirms the limit (the shorter one)');
    assert.equal(rc.limitFor(p, t0 + 130000), 59);
    assert.equal(rc.limitFor(p, t0 + 2 * 86400000), 59, 'a confirmed limit lasts');
    assert.match(rc.guidanceFor(p), /about 59 seconds/);
    // Another model behind the same host is untouched.
    const q = { baseURL: 'https://gw.example.test/v1', model: 'beta' };
    assert.equal(rc.limitFor(q, t0 + 130000), 0, 'the limit is per host and model');
    assert.equal(rc.noteCut(q, 30000, t0 + 130000), 30);
    assert.equal(rc.limitFor(p, t0 + 130000), 59, 'beta cut leaves alpha alone');
    assert.equal(rc.limitFor(q, t0 + 130000 + rc.PROVISIONAL_MS + 1), 0);
    // A lone much shorter cut later does not shrink a confirmed limit.
    assert.equal(rc.noteCut(p, 25000, t0 + 200000), 59);
    // Replies that ran well past the limit and finished clear it.
    assert.equal(rc.noteOk(p, 60000, t0 + 300000), false, 'a reply inside the limit says nothing');
    assert.equal(rc.noteOk(p, 120000, t0 + 300000), false);
    assert.equal(rc.noteOk(p, 120000, t0 + 310000), false);
    assert.equal(rc.limitFor(p, t0 + 310000), 59, 'still there after two');
    assert.equal(rc.noteOk(p, 120000, t0 + 320000), true, 'the third long finished reply clears it');
    assert.equal(rc.limitFor(p, t0 + 330000), 0);
    assert.equal(rc.guidanceFor(p), '');
    // Evidence outside the window does not count.
    const r = { baseURL: 'https://other.example.test', model: 'gamma' };
    assert.equal(rc.noteCut(r, 61000, t0), 61);
    const rf = () => JSON.parse(fs.readFileSync(path.join(home, 'reply-limits.json'), 'utf8'))['other.example.test|gamma'];
    assert.equal(rc.noteCut(r, 61000, t0 + rc.EVIDENCE_WINDOW_MS + 1000), 61);
    assert.equal(rf().limitS, 0, 'two cuts hours apart are two blips (provisional only)');
    assert.equal(rc.noteCut(r, 61000, t0 + rc.EVIDENCE_WINDOW_MS + 2000), 61);
    assert.equal(rf().limitS, 61, 'a third one close to the second confirms');
    // Without a model the key is the host alone.
    assert.equal(rc.keyOf({ baseURL: 'https://h.example.test/v1' }), 'h.example.test');
    assert.equal(rc.keyOf({ baseURL: 'https://h.example.test/v1', model: 'M1' }), 'h.example.test|m1');
  } finally { if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev; }
});

// ---------------------------------------------------------------- 9. tool-reported usage is costed per model
test('9: usage a tool reports is attributed to the model it names (byModel) and leaves the chat context alone', async () => {
  const tools = require('../electron/tools');
  tools.executors.h53_usage_tool = async () => ({ content: 'tool done', usage: { prompt_tokens: 5000, completion_tokens: 500, total_tokens: 5500, model: 'tool-side-model', provider: 'toolprov' } });
  const chat = [];
  try {
    await withModel((body) => {
      const toolTurns = body.messages.filter((m) => m.role === 'tool').length;
      if (toolTurns === 0) { const u = realisticUsage(body, 10); chat.push(u); return { tools: [{ name: 'h53_usage_tool', args: {} }], usage: u }; }
      const u = realisticUsage(body, 20); chat.push(u);
      return { text: 'finished', usage: u };
    }, async (baseURL) => {
      const events = [];
      await runAgent({
        provider: { baseURL, apiKey: 'k', model: 'mock-main', supportsTools: true, contextWindow: 128000, routingMode: 'direct' },
        messages: [{ role: 'user', content: 'use the tool' }], cwd: tmp('tu'), emit: (e) => events.push(e),
      });
      const done = doneOf(events);
      const u = done.usage;
      assert.equal(chat.length, 2, 'two chat calls');
      const chatPrompt = chat.reduce((n, c) => n + c.prompt_tokens, 0);
      assert.equal(u.prompt_tokens, chatPrompt + 5000, 'tool tokens are in the totals: ' + JSON.stringify(u));
      assert.equal(u.completion_tokens, 30 + 500);
      assert.equal(u.total_tokens, chatPrompt + 30 + 5500);
      const toolRow = Object.values(u.byModel).find((r) => r.model === 'tool-side-model');
      assert.ok(toolRow && toolRow.prompt === 5000 && toolRow.completion === 500 && toolRow.provider === 'toolprov', 'a byModel row for the tool model: ' + JSON.stringify(u.byModel));
      const mainRow = Object.values(u.byModel).find((r) => r.model === 'mock-main');
      assert.ok(mainRow && mainRow.prompt === chatPrompt && mainRow.calls === 2, 'the chat row holds only the chat calls');
      assert.equal(u.model, 'mock-main', 'the turn model is unchanged');
      assert.equal(u.context_tokens, chat[1].prompt_tokens, 'the context figure is the chat\'s last prompt, not the tool\'s');
      const cost = require('../electron/usage-estimator').turnCostUsd(u, 'mock-main', '');
      assert.ok(Number.isFinite(cost), 'priced from byModel');
    });
  } finally { delete tools.executors.h53_usage_tool; }
});

// ---------------------------------------------------------------- 10. guidance joins an array system message
test('10: withGuidance appends to a system message with array content instead of inserting a second system message', () => {
  const rc = require('../electron/reply-cut');
  const home = tmp('rc2');
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  try {
    const p = { baseURL: 'https://arr.example.test/v1', model: 'm' };
    const t0 = Date.now();
    rc.noteCut(p, 61000, t0); rc.noteCut(p, 61000, t0 + 1000);
    assert.equal(rc.limitFor(p, t0 + 2000), 61);
    const msgs = [{ role: 'system', content: [{ type: 'text', text: 'You are Akron.' }, { type: 'text', text: 'Rules.', cache_control: { type: 'ephemeral' } }] }, { role: 'user', content: 'hi' }];
    const out = rc.withGuidance(p, msgs);
    assert.equal(out.length, 2, 'no second system message');
    assert.equal(out[0].role, 'system');
    assert.ok(Array.isArray(out[0].content) && out[0].content.length === 3);
    assert.equal(out[0].content[0].text, 'You are Akron.');
    assert.match(out[0].content[2].text, /<reply_time_limit>/);
    assert.equal(out[1], msgs[1]);
    const again = rc.withGuidance(p, out);
    assert.equal(again, out, 'not appended twice');
    assert.deepEqual(msgs[0].content.length, 2, 'the input is not mutated');
    // A string system message still gets it appended, and no system message still gets one in front.
    assert.match(rc.withGuidance(p, [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }])[0].content, /^s\n\n<reply_time_limit>/);
    assert.equal(rc.withGuidance(p, [{ role: 'user', content: 'u' }])[0].role, 'system');
  } finally { if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev; }
});
