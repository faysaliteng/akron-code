'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('mock-llm (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// scripts/dev/mock-llm.mjs: the mock OpenAI-compatible model server the owner uses to hand-test a
// main turn, a sub-agent and a Swarm (and their token counts) on the Windows / Linux VMs with no AI
// account (5 Dec: the Environment panel read "0 in · 0 out" during a swarm). These tests drive the
// real Akron code paths against it: llm.runAgent for the main agent, Task and Swarm, and swarm.js's
// own plan parser (extractJSON + normalizePlan) and prompts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.HELIO_BACKOFF_MS = '20';

const MOCK = path.join(__dirname, '..', 'scripts', 'dev', 'mock-llm.mjs');
let mock; // the module
let srv;
let base;
const lines = [];

test.before(async () => {
  mock = await import(pathToFileURL(MOCK).href);
  srv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: (l) => lines.push(l) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); // a free port
  base = `http://127.0.0.1:${srv.address().port}/v1`;
});
test.after(() => new Promise((r) => srv.close(() => r())));

const provider = () => ({ baseURL: base, model: 'mock-frontier', apiKey: '', supportsTools: true });
const workspace = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mock-llm-'));
const statsDelta = (before) => {
  const now = srv.stats.byRole;
  const out = {};
  for (const k of Object.keys(now)) out[k] = now[k] - ((before && before[k]) || 0);
  return out;
};
const post = (body) => fetch(base + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function readSse(res) {
  const text = await res.text();
  return text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter((p) => p && p !== '[DONE]').map((p) => JSON.parse(p));
}

async function runTurn(content, opts = {}) {
  const gate = require('../electron/provider-gate');
  if (typeof gate.reset === 'function') gate.reset();
  const llm = require('../electron/llm');
  const cwd = opts.cwd || workspace();
  const events = [];
  const out = await llm.runAgent({
    provider: provider(),
    messages: [{ role: 'user', content }],
    cwd,
    permissions: 'auto',
    permissionMode: 'auto',
    swarm: opts.swarm === true,
    emit: (e) => events.push(e),
  });
  const last = [...out].reverse().find((m) => m && m.role === 'assistant' && String(m.content || '').trim());
  return { out, events, cwd, answer: last ? String(last.content) : '' };
}

test('lists its models at /v1/models', async () => {
  const r = await fetch(base + '/models');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.data.map((m) => m.id), mock.MODELS);
  assert.ok(mock.MODELS.includes('mock-frontier'));
});

test('a streamed reply ends with a usage chunk: prompt = ceil(chars / 4), completion fixed', async () => {
  const messages = [{ role: 'system', content: 'You are Akron Code.' }, { role: 'user', content: 'What is in this folder?' }];
  const res = await post({ model: 'mock-frontier', messages, stream: true, stream_options: { include_usage: true } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const chunks = await readSse(res);
  const text = chunks.map((c) => (c.choices && c.choices[0] && c.choices[0].delta && c.choices[0].delta.content) || '').join('');
  assert.match(text, /mock model server/);
  const finish = chunks.find((c) => c.choices && c.choices[0] && c.choices[0].finish_reason);
  assert.equal(finish.choices[0].finish_reason, 'stop');
  const u = chunks[chunks.length - 1].usage;
  const chars = 'You are Akron Code.'.length + 'What is in this folder?'.length;
  assert.deepEqual(u, { prompt_tokens: Math.ceil(chars / 4), completion_tokens: 50, total_tokens: Math.ceil(chars / 4) + 50 });
  assert.match(lines[lines.length - 1], /role=main .*-> text \| prompt=\d+ completion=50 total=\d+/);
});

test('a JSON (non-stream) reply carries usage too, and --usage-scale multiplies it', async () => {
  const messages = [{ role: 'user', content: 'x'.repeat(40) }];
  const res = await post({ model: 'mock-small', messages });
  const j = await res.json();
  assert.equal(j.model, 'mock-small');
  assert.deepEqual(j.usage, { prompt_tokens: 10, completion_tokens: 50, total_tokens: 60 });
  assert.deepEqual(mock.usageFor(messages, { usageScale: 1000, completionTokens: 7 }), { prompt_tokens: 10000, completion_tokens: 7000, total_tokens: 17000 });
});

test('command line: --host 0.0.0.0 --port N for a VM, defaults 127.0.0.1:8799', () => {
  assert.deepEqual([mock.parseArgs([]).host, mock.parseArgs([]).port], ['127.0.0.1', 8799]);
  const a = mock.parseArgs(['--host', '0.0.0.0', '--port=9123', '--usage-scale', '1000', '--latency-ms', '0']);
  assert.equal(a.host, '0.0.0.0');
  assert.equal(a.port, 9123);
  assert.equal(a.usageScale, 1000);
  assert.equal(a.latencyMs, 0);
  assert.throws(() => mock.parseArgs(['--nope']), /unknown option/);
});

test('main agent: a real Akron turn calls Write, gets the result, answers, and every call reports usage', async () => {
  const before = { ...srv.stats.byRole };
  const { events, cwd, answer } = await runTurn('Please write a file for me');
  assert.equal(fs.readFileSync(path.join(cwd, 'mock-llm-main.txt'), 'utf8'), 'written by the mock model server\n');
  assert.match(answer, /Done \(mock model\)\. The Write step finished/);
  assert.deepEqual(statsDelta(before), { ...Object.fromEntries(Object.keys(srv.stats.byRole).map((k) => [k, 0])), main: 2 });
  const done = events.find((e) => e.type === 'done');
  assert.ok(done && done.usage, 'the turn ends with its usage');
  assert.equal(done.usage.calls, 2);
  assert.equal(done.usage.completion_tokens, 100);
  assert.ok(done.usage.prompt_tokens > 0);
});

test('sub-agent: the main agent calls Task, the sub-agent request is told apart and answered', async () => {
  const before = { ...srv.stats.byRole };
  const { events, answer } = await runTurn('Use a sub-agent to look at this');
  const d = statsDelta(before);
  assert.equal(d.main, 2);
  assert.equal(d.subagent, 1);
  assert.ok(events.some((e) => e.type === 'subagent' && e.status === 'done'), 'the sub-agent card finishes');
  assert.match(answer, /The Task step finished/);
});

test('Swarm plan: the reply to the real SUPERVISOR_PLAN_PROMPT parses with swarm.js extractJSON + normalizePlan', async () => {
  const swarm = require('../electron/swarm');
  const content = swarm.SUPERVISOR_PLAN_PROMPT.replace('{MAX}', '4').replace('{ROSTER}', 'mock-frontier (critical)').replace('{MCP}', '').replace('{GOAL}', 'build a frontend and a backend')
    + '\n\nPROJECT FOLDER (what is there now):\n(empty)';
  const body = { model: 'mock-frontier', messages: [{ role: 'system', content: 'planner' }, { role: 'user', content }] };
  assert.equal(mock.classifyRequest(body), 'plan');
  const j = await (await post(body)).json();
  const plan = swarm.normalizePlan(swarm.extractJSON(j.choices[0].message.content), { maxTasks: 4 });
  assert.ok(plan, 'the swarm parser accepts the plan');
  assert.equal(plan.subtasks.length, 2);
  assert.deepEqual(plan.subtasks.map((t) => t.owns[0]), ['mock-swarm/part-1.txt', 'mock-swarm/part-2.txt']);
  assert.ok(plan.subtasks.every((t) => t.tier === 'heavy' && /build a frontend and a backend/.test(t.prompt)));
  assert.ok(plan.synthesis);
  assert.ok(j.usage.prompt_tokens > 0);
});

test('Swarm review: the real SUPERVISOR_MERGE_PROMPT is answered with the final answer naming the files', async () => {
  const swarm = require('../electron/swarm');
  const content = swarm.SUPERVISOR_MERGE_PROMPT.replace('{FILES}', '').replace('{RESULTS}', '### Mock part 1\nREPORT\nFiles: mock-swarm/part-1.txt\n\n### Mock part 2\nREPORT\nFiles: mock-swarm/part-2.txt');
  const body = { model: 'mock-frontier', messages: [{ role: 'user', content }] };
  assert.equal(mock.classifyRequest(body), 'review');
  const j = await (await post(body)).json();
  const text = j.choices[0].message.content;
  assert.match(text, /mock-swarm\/part-1\.txt/);
  assert.match(text, /mock-swarm\/part-2\.txt/);
  assert.equal(j.choices[0].finish_reason, 'stop');
});

test('Swarm worker: writes its owned file and posts to the board, then reports in the footer swarm.js parses', () => {
  const swarm = require('../electron/swarm');
  const prompt = 'You are one worker on a multi-agent team. Other workers...\nYOUR SUBTASK (heavy tier): Mock part 2\nCreate it.\nYou own these files/areas: mock-swarm/part-2.txt. Do not modify files owned by other agents.';
  const tools = ['Write', 'Read', 'swarm_post_message'].map((name) => ({ type: 'function', function: { name, parameters: {} } }));
  const first = mock.buildReply({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: prompt }], tools });
  assert.equal(first.role, 'worker');
  assert.deepEqual(first.tool_calls.map((c) => c.function.name), ['Write', 'swarm_post_message']);
  assert.equal(JSON.parse(first.tool_calls[0].function.arguments).file_path, 'mock-swarm/part-2.txt');
  const second = mock.buildReply({ messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: '', tool_calls: first.tool_calls }, { role: 'tool', name: 'Write', tool_call_id: first.tool_calls[0].id, content: 'ok' }], tools });
  assert.deepEqual(swarm.parseWorkerReport(second.content), { files: ['mock-swarm/part-2.txt'], checks: 'none (mock model)', blockers: '' });
});

test('Swarm end to end: a real Akron turn with Swarm on plans, runs 2 workers, reviews, and reports usage', async () => {
  const before = { ...srv.stats.byRole };
  const { events, cwd, answer } = await runTurn('Run a swarm: build a tiny frontend and a backend in parallel', { swarm: true });
  const d = statsDelta(before);
  assert.equal(d.plan, 1, 'one supervisor plan');
  assert.equal(d.worker, 4, 'two workers, two calls each (tools, then report)');
  assert.equal(d.review, 1, 'one supervisor review');
  assert.equal(d.main, 2, 'the main agent: Swarm call, then the final answer');
  for (const n of [1, 2]) assert.match(fs.readFileSync(path.join(cwd, 'mock-swarm', `part-${n}.txt`), 'utf8'), new RegExp(`mock-swarm/part-${n}\\.txt`));
  const doneSwarm = events.find((e) => e.type === 'swarm' && e.phase === 'done');
  assert.ok(doneSwarm, 'the swarm finished');
  assert.match(doneSwarm.answer, /mock team finished both parts/);
  // The swarm's own token count (what the swarm cards and the Environment panel's
  // "Now running · Tokens" add up): non-zero, and every member is counted.
  const sub = events.filter((e) => e.type === 'usage' && e.subrun && e.usage);
  assert.ok(sub.length, 'subrun usage events');
  const last = sub[sub.length - 1].usage;
  assert.ok(last.total_tokens > 0 && last.calls >= 6, `swarm usage ${JSON.stringify(last)}`);
  assert.equal(last.completion_tokens, 50 * last.calls, 'completion = 50 per call');
  const workerUsage = events.filter((e) => e.type === 'swarm' && e.phase === 'agent-usage' && /^t\d$/.test(e.id));
  assert.ok(workerUsage.some((e) => e.id === 't1' && e.tokens > 0) && workerUsage.some((e) => e.id === 't2' && e.tokens > 0), 'each worker card counts tokens');
  assert.match(answer, /The Swarm step finished/);
});

test('main agent: "use skill a, b" calls Skill once per name; "call mcp s t" calls mcp__s__t (Usage page By skill / By MCP server)', () => {
  const req = (t, tools) => ({ messages: [{ role: 'system', content: 'Akron Code' }, { role: 'user', content: t }], tools: tools.map((n) => ({ type: 'function', function: { name: n } })) });
  const names = (r) => r.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)]);
  assert.deepEqual(names(mock.buildReply(req('please use skill r5-hello, csv-check', ['Skill', 'Write']))), [['Skill', { name: 'r5-hello' }], ['Skill', { name: 'csv-check' }]]);
  assert.deepEqual(names(mock.buildReply(req('call mcp akron memory_list', ['Read', 'mcp__akron__memory_list']))), [['mcp__akron__memory_list', {}]]);
  // An unknown tool name falls back to any tool of that server; an unknown server answers in text.
  assert.deepEqual(names(mock.buildReply(req('call mcp akron nope', ['mcp__akron__memory_list']))), [['mcp__akron__memory_list', {}]]);
  // Deferred: ToolSearch first, then (with the tool now offered) the MCP call, then the final text.
  const ask = 'call mcp akron memory_list';
  const step1 = mock.buildReply(req(ask, ['ToolSearch', 'Read']));
  assert.deepEqual(names(step1), [['ToolSearch', { query: 'mcp__akron__' }]]);
  const after = (prev, result, tools) => ({ ...req(ask, tools), messages: [...req(ask, tools).messages, { role: 'assistant', content: '', tool_calls: prev.tool_calls }, { role: 'tool', name: prev.tool_calls[0].function.name, tool_call_id: prev.tool_calls[0].id, content: result }] });
  const step2Body = after(step1, 'Loaded: mcp__akron__memory_list', ['ToolSearch', 'Read', 'mcp__akron__memory_list']);
  const step2 = mock.buildReply(step2Body);
  assert.deepEqual(names(step2), [['mcp__akron__memory_list', {}]]);
  const step3Body = { ...step2Body, messages: [...step2Body.messages, { role: 'assistant', content: '', tool_calls: step2.tool_calls }, { role: 'tool', name: 'mcp__akron__memory_list', tool_call_id: step2.tool_calls[0].id, content: '[]' }] };
  const step3 = mock.buildReply(step3Body);
  assert.equal(step3.tool_calls.length, 0);
  assert.match(step3.content, /Done \(mock model\)/);
  // Akron's own flow: find_mcp_tools, then the exact name it listed (not in the offered tools), then text.
  const ask2 = 'call mcp fs-demo list_allowed_directories';
  const f1 = mock.buildReply(req(ask2, ['find_mcp_tools', 'ToolSearch']));
  assert.deepEqual(names(f1), [['find_mcp_tools', { query: 'list_allowed_directories', server: 'fs-demo' }]]);
  const withResult = (body, prev, content) => ({ ...body, messages: [...body.messages, { role: 'assistant', content: '', tool_calls: prev.tool_calls }, { role: 'tool', name: prev.tool_calls[0].function.name, tool_call_id: prev.tool_calls[0].id, content }] });
  const f2Body = withResult(req(ask2, ['find_mcp_tools', 'ToolSearch']), f1, '- mcp__fs-demo__read_file: read\n- mcp__fs-demo__list_allowed_directories: dirs');
  const f2 = mock.buildReply(f2Body);
  assert.deepEqual(names(f2), [['mcp__fs-demo__list_allowed_directories', {}]]);
  // Akron names the server fs_demo (mcp.js _idFromName): "fs-demo" in the request still finds it.
  const g2 = mock.buildReply(withResult(req(ask2, ['find_mcp_tools']), f1, '### mcp__fs_demo__read_file\n### mcp__fs_demo__list_allowed_directories'));
  assert.deepEqual(names(g2), [['mcp__fs_demo__list_allowed_directories', {}]]);
  const f3 = mock.buildReply(withResult(f2Body, f2, '/tmp'));
  assert.equal(f3.tool_calls.length, 0);
  assert.match(f3.content, /mcp__fs-demo__list_allowed_directories step finished/);
  const none = mock.buildReply(req('call mcp ghost x', ['Skill']));
  assert.equal(none.tool_calls.length, 0);
  assert.match(none.content, /No tool of the MCP server "ghost"/);
});

test('one log line per request names the role and the usage', () => {
  const roles = new Set(lines.map((l) => (/role=(\w+)/.exec(l) || [])[1]));
  for (const r of ['main', 'subagent', 'plan', 'worker', 'review']) assert.ok(roles.has(r), `logged role ${r}`);
  assert.ok(lines.every((l) => /^\[mock-llm\] #\d+ role=\w+ (stream|json) tools=\d+ -> .+ \| prompt=\d+ completion=\d+ total=\d+$/.test(l)), lines.find((l) => !/total=\d+$/.test(l)));
});

test('main agent: a CLI prompt (Akron\'s instructions + the request in one long message) is read by its end, so "Swarm" in the instructions is not the ask', () => {
  const long = `You are Akron. ${'Use the Swarm tool only when the user turns Swarm on. '.repeat(60)}\n\nwrite a file`;
  const r = mock.buildReply({ messages: [{ role: 'system', content: 'Akron Code' }, { role: 'user', content: long }], tools: [{ type: 'function', function: { name: 'Write' } }] });
  assert.deepEqual(r.tool_calls.map((c) => c.function.name), ['Write']);
  const short = mock.buildReply({ messages: [{ role: 'system', content: 'Akron Code' }, { role: 'user', content: 'run a swarm' }], tools: [{ type: 'function', function: { name: 'Write' } }] });
  assert.match(short.content, /did not offer the Swarm tool/);
});

test('main agent: OpenCode\'s lower-case write tool is used, with the path argument its schema names', () => {
  const tool = (n, props) => ({ type: 'function', function: { name: n, parameters: { type: 'object', properties: props } } });
  const r = mock.buildReply({ messages: [{ role: 'system', content: 'OpenCode' }, { role: 'user', content: 'write a file' }], tools: [tool('read', { path: {} }), tool('write', { path: {}, content: {} }), tool('bash', { command: {} })] });
  assert.deepEqual(r.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments).path]), [['write', 'mock-llm-main.txt']]);
  const akron = mock.buildReply({ messages: [{ role: 'system', content: 'Akron Code' }, { role: 'user', content: 'write a file' }], tools: [tool('Write', { file_path: {}, content: {} })] });
  assert.equal(JSON.parse(akron.tool_calls[0].function.arguments).file_path, 'mock-llm-main.txt');
});
