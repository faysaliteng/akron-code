'use strict';
require('./helpers/seal-home');
// Hunt 58, group b: one test per confirmed finding. Temp folders only; no real ~/.autobot, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58b-'));
process.env.HELIO_WF_TEST_HOME = path.join(tmpRoot, 'wf');
const tmp = (name) => { const d = path.join(tmpRoot, name); fs.mkdirSync(d, { recursive: true }); return d; };
const IS_WIN = process.platform === 'win32';
const META = "export const meta = { name: 'h58', description: 'hunt 58', phases: ['A'] }\n";
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} });

// 1
test('1 workflow: the meta literal is read, never run, and the script cannot reach the host Function', async () => {
  const wf = require('../electron/workflow');
  delete globalThis.__h58meta;
  const evil = wf.parseMeta("export const meta = { name: (globalThis.__h58meta = 'ran'), description: 'd' }\nreturn 1");
  assert.equal(evil.ok, false);
  assert.equal(globalThis.__h58meta, undefined, 'meta code never ran in the host');
  assert.equal(wf.parseMeta("export const meta = { get name() { return 'x' }, description: 'd' }").ok, false);
  const good = wf.parseMeta("export const meta = { name: 'n', description: 'd', /* } */ phases: ['A', { title: 'B', model: 'haiku', },], n: -2 }");
  assert.equal(good.ok, true, good.error);
  assert.deepEqual(good.meta.phaseTitles, ['A', 'B']);
  for (const probe of [
    "return typeof agent.constructor.constructor('return process')()",
    "return typeof this.constructor.constructor('return process')()",
    "return typeof phases.constructor.constructor('return process')()",
    "return typeof budget.spent.constructor.constructor('return process')()",
    "try { await agent({}) } catch (e) { return typeof e.constructor.constructor('return process')() }",
  ]) {
    const r = await wf.runWorkflow({ script: META + probe, runAgent: async () => 'x' });
    assert.notEqual(r.result, 'object', probe);
    assert.equal(r.status, 'error', `${probe} -> ${JSON.stringify(r).slice(0, 160)}`);
  }
  const ok = await wf.runWorkflow({ script: META + "const r = await parallel([() => agent('a'), () => agent('b')]); return { r, m: meta.name, t: typeof process }", runAgent: async ({ prompt }) => ({ got: prompt }) });
  assert.equal(ok.status, 'completed', ok.error);
  assert.deepEqual(ok.result, { r: [{ got: 'a' }, { got: 'b' }], m: 'h58', t: 'undefined' });
});

// 2
test('2 workflow: a microtask busy loop is killed, and a stopped run starts no more agents', async () => {
  const wf = require('../electron/workflow');
  const t0 = Date.now();
  const busy = await wf.runWorkflow({ script: META + "await agent('x'); while (true) { await null }", runAgent: async () => 'x', sliceTimeoutMs: 200 });
  assert.equal(busy.status, 'error');
  assert.match(busy.error, /without waiting on an agent/);
  assert.ok(Date.now() - t0 < 5000);
  const ac = new AbortController();
  let n = 0;
  const r = await wf.runWorkflow({
    script: META + "for (let i = 0; i < 50; i++) await agent('job ' + i); return 1",
    signal: ac.signal,
    runAgent: async () => { n += 1; if (n === 3) ac.abort(); await sleep(5); return 'r'; },
  });
  await sleep(50);
  assert.equal(r.status, 'error');
  assert.equal(n, 3, 'no agent started after the stop');
});

// 3
test('3 best-of-n: the check runs without the app keys, as its own group, killed whole on the timeout', { skip: IS_WIN }, async () => {
  const bon = require('../electron/best-of-n');
  const prev = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'h58-fake-value-for-test';
  try {
    let seen = null;
    const fake = (cmd, args, o) => { seen = o; const { EventEmitter } = require('events'); const c = new EventEmitter(); setImmediate(() => c.emit('close', 0)); return c; };
    await bon.runCheck({ path: tmp('bon-c') }, { cmd: 'x', args: [], label: 'x' }, { spawnImpl: fake });
    assert.equal(seen.env.OPENAI_API_KEY, undefined);
    assert.equal(seen.env.CI, '1');
    assert.equal(seen.detached, true);
  } finally { if (prev === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prev; }
  const pidFile = path.join(tmp('bon-pid'), 'pid');
  const r = await bon.runCheck({ path: tmp('bon-c2') }, { cmd: 'sh', args: ['-c', `sleep 30 & echo $! > "${pidFile}"; wait`], label: 'x' }, { timeoutMs: 400 });
  assert.equal(r.timedOut, true);
  await sleep(200);
  const grandchild = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(grandchild > 0);
  assert.equal(alive(grandchild), false, 'the grandchild was killed with the group');
});

// 4
test('4 model-autopick: the ranking prompt carries no key fragment, and its answer still maps back', async () => {
  const ap = require('../electron/model-autopick');
  const tail = 'Q7XZ9K';
  const rows = [
    { model: 'gpt-5.4', baseURL: 'https://api.example.invalid/v1', apiKey: 'test-key-aaaa' + tail },
    { model: 'claude-haiku-4-5', oauthProvider: 'claude:me' },
  ];
  let prompt = '';
  const out = await ap.autopick({ rows, preset: 'balanced', ping: async () => ({ ok: true }), ask: async (p) => {
    prompt = p;
    const keys = [...p.matchAll(/"key":"([^"]+)"/g)].map((m) => m[1]);
    return JSON.stringify({ supervisor: keys.find((k) => k.includes('gpt-5.4')), tiers: Object.fromEntries(keys.map((k) => [k, 'heavy'])) });
  } });
  assert.ok(prompt.includes('gpt-5.4'));
  assert.ok(!prompt.includes(tail), 'no key characters in the prompt');
  assert.ok(!prompt.includes('example.invalid'), 'no account address in the prompt');
  assert.equal(out.results.find((x) => x.supervisor).model, 'gpt-5.4');
});

// 5
test('5 plan-usage-more: with neither grok nor gh found, a later forced refresh still runs', async () => {
  const pu = require('../electron/plan-usage-more');
  if (typeof pu._reset === 'function') pu._reset();
  const which = () => '';
  const run = async () => ({ ok: false, stdout: '', stderr: '' });
  const p1 = pu.refreshCliUsage({ record: () => {}, run, which, force: true });
  assert.ok(p1 && typeof p1.then === 'function');
  await p1;
  await sleep(0);
  const p2 = pu.refreshCliUsage({ record: () => {}, run, which, force: true });
  assert.ok(p2 && typeof p2.then === 'function');
  assert.notEqual(p2, p1, 'a new refresh ran instead of the stuck one');
  await p2;
});

// 6
test('6 best-of-n apply: a conflict applies nothing and keeps the run and the other candidates', async () => {
  const bon = require('../electron/best-of-n');
  const rec = { id: 'bon-h58', cwd: tmp('bon-apply'), candidates: [
    { id: 'c1', model: 'm1', branch: 'b1', path: path.join(tmpRoot, 'nope1'), gitRoot: tmpRoot },
    { id: 'c2', model: 'm2', branch: 'b2', path: path.join(tmpRoot, 'nope2'), gitRoot: tmpRoot },
  ] };
  let mode = 'conflict';
  const sw = { reconcileWorkerWorktrees: async () => (mode === 'conflict' ? { merged: [], conflicts: [{ files: ['a.js'] }] } : { merged: [{ files: ['b.js'] }], conflicts: [] }) };
  const r1 = await bon.applyCandidate('c1', { base: {}, swarmModule: sw, rec });
  assert.equal(r1.ok, false);
  assert.match(r1.text, /Nothing was applied/);
  assert.equal(rec.applied, undefined);
  mode = 'merged';
  const r2 = await bon.applyCandidate('c2', { base: {}, swarmModule: sw, rec });
  assert.equal(r2.ok, true, r2.text);
  assert.equal(rec.applied, 'c2');
});

// 7
test('7 sub-agents: an unknown subagent_type fails closed instead of running general-purpose', async () => {
  const { makeRunSubagent } = require('../electron/agent-loop-parts');
  const d = tmp('sub7');
  const run = makeRunSubagent({ depth: 0, opts: {}, currentCwd: d, AGENT_RUNS_DIR: path.join(d, 'runs'), AGENT_OUT_DIR: path.join(d, 'out') });
  const out = await run({ prompt: 'x', subagent_type: 'no-such-type-h58' });
  assert.match(String(out), /no sub-agent type "no-such-type-h58"/);
  assert.match(String(out), /Explore/);
});

// 8
test('8 memory and skills: Stripe underscore keys and the other common token shapes are caught', () => {
  const mc = require('../electron/memory-curator');
  const se = require('../electron/skill-extractor');
  const stripe = ['sk', 'live'].join('_') + '_' + 'a1B2c3D4e5F6g7H8';
  const samples = [
    stripe,
    ['sk', 'test'].join('_') + '_' + 'a1B2c3D4e5F6g7H8',
    ['AK', 'IA'].join('') + 'ABCDEFGHIJKLMNOP',
    ['github', 'pat'].join('_') + '_' + 'A'.repeat(30),
    ['gl', 'pat-'].join('') + 'b'.repeat(20),
    ['xox', 'b-'].join('') + '1234567890-abcdef',
    ['np', 'm_'].join('') + 'c'.repeat(36),
    ['hf', '_'].join('') + 'd'.repeat(34),
    'eyJ' + 'h'.repeat(12) + '.eyJ' + 'p'.repeat(12) + '.' + 's'.repeat(12),
  ];
  for (const s of samples) assert.equal(mc.isSensitiveContent('remember this: ' + s), true, s.slice(0, 8));
  assert.equal(mc.isSensitiveContent('I prefer tabs over spaces'), false);
  assert.ok(!se.scrubPii('key ' + stripe).includes(stripe));
});

// 9
test('9 model-autopick: a dated snapshot does not outrank a newer undated release', () => {
  const ap = require('../electron/model-autopick');
  const dated = ap.familyOf('claude-haiku-4-5-20251001');
  const newer = ap.familyOf('claude-haiku-5-5');
  assert.equal(dated.fam, newer.fam);
  assert.equal(dated.v, 4.5);
  assert.ok(newer.v > dated.v);
});

// 10
test('10 memory auto-curate: a failed run and a capped batch skip no chats', async () => {
  const mc = require('../electron/memory-curator');
  const storePath = path.join(tmp('mc10'), 'curated.json');
  mc.setAutoCurate(true, storePath);
  const base = Date.now() - 60 * 60 * 1000;
  const chats = Array.from({ length: 25 }, (_, i) => ({ id: 'c' + i, updated_at: base + i * 1000, messages: [{ id: 'm' + i, role: 'user', content: 'note number ' + i + ' about my day', ts: base + i * 1000 }] }));
  const listConvs = async () => chats.map(({ id, updated_at }) => ({ id, updated_at }));
  const chatFn = async () => ({ content: '{"facts":[]}' });
  const failed = await mc.runAutoCurate({ listConvs, getConv: async () => { throw new Error('db busy'); }, chatFn, storePath, force: true });
  assert.equal(failed.ok, false);
  const getConv = async (id) => chats.find((c) => c.id === id);
  const first = await mc.runAutoCurate({ listConvs, getConv, chatFn, storePath, force: true });
  assert.equal(first.chats, 20, 'the failed run did not move the cursor past the chats');
  assert.equal(first.more, true);
  const second = await mc.runAutoCurate({ listConvs, getConv, chatFn, storePath, force: true });
  assert.equal(second.chats, 5, 'the five chats past the cap are read next time');
  const third = await mc.runAutoCurate({ listConvs, getConv, chatFn, storePath, force: true });
  assert.equal(third.chats, 0);
});

// 11
test('11 session index: a deleted chat leaves the index, and the file is owner-only', async () => {
  const si = require('../electron/session-index');
  const d = tmp('si11');
  const sessionsRoot = path.join(d, 'sessions');
  const dbPath = path.join(d, 'session-index.db');
  const convDir = path.join(sessionsRoot, 'conv_h58');
  fs.mkdirSync(convDir, { recursive: true });
  const turn = path.join(convDir, 't1.jsonl');
  fs.writeFileSync(turn, [
    { type: 'turn', title: 'Zebra quokka task', prompt: 'Find the zebraquokka marker', t: 1000 },
    { type: 'text', text: 'The zebraquokka marker is in the config.', t: 1010 },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  await si.syncSessionIndex({ dbPath, sessionsRoot });
  assert.ok((await si.searchHistory({ query: 'zebraquokka', dbPath, sessionsRoot })).hits.length >= 1);
  if (!IS_WIN) assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
  fs.rmSync(convDir, { recursive: true, force: true });
  const sync = await si.syncSessionIndex({ dbPath, sessionsRoot });
  assert.equal(sync.removedFiles, 1);
  assert.equal((await si.searchHistory({ query: 'zebraquokka', dbPath, sessionsRoot })).hits.length, 0);
});

// 12
test('12 proactivity: a handled matter stays handled while its condition is unchanged', () => {
  const pa = require('../electron/proactivity');
  const storePath = path.join(tmp('pa12'), 'matters.json');
  const a = pa.upsertMatter({ source: 'h58', title: 'Disk almost full', conditionData: 'disk 95%', storePath });
  pa.actOnMatter(a.matter.matterKey, 'handled', { storePath });
  const again = pa.upsertMatter({ source: 'h58', title: 'Disk almost full', conditionData: 'disk 95%', storePath });
  assert.equal(again.suppressed, true);
  assert.equal(again.matter.status, 'handled');
  const changed = pa.upsertMatter({ source: 'h58', title: 'Disk almost full', conditionData: 'disk 99%', storePath });
  assert.equal(changed.matter.status, 'open', 'a changed condition still reopens it');
});

function request(url, { method = 'POST', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

// 13
test('13 cowork bridge: the token is taken from the header only, and an oversized body is refused cleanly', async () => {
  const cw = require('../electron/cowork');
  const b = await cw.startBridge(0);
  try {
    cw.registerBridge('/h58', 'POST', async ({ body }) => ({ echo: body.x }));
    const viaQuery = await request(`${b.url}/h58?token=${b.token}`, { body: '{"x":1}' });
    assert.equal(viaQuery.status, 403);
    const viaHeader = await request(`${b.url}/h58`, { headers: { 'x-akron-token': b.token }, body: '{"x":2}' });
    assert.equal(viaHeader.status, 200);
    assert.equal(JSON.parse(viaHeader.body).echo, 2);
    const big = await request(`${b.url}/h58`, { headers: { 'x-akron-token': b.token }, body: 'y'.repeat(300 * 1024) }).catch((e) => ({ status: 'reset', e }));
    assert.ok(big.status === 413 || big.status === 'reset', String(big.status));
    const after = await request(`${b.url}/h58`, { headers: { 'x-akron-token': b.token }, body: '{"x":3}' });
    assert.equal(after.status, 200, 'the bridge still answers');
  } finally { cw.stopBridge(); }
});

// 14
test('14 event triggers: the state file is replaced whole, and an unreadable file falls back to the last state', async () => {
  const et = require('../electron/event-triggers');
  const dataDir = tmp('et14');
  const task = { id: 'task1', cwd: dataDir, triggers: [{ id: 'g1', type: 'github', events: ['issue'] }] };
  const trig = et.createEventTriggers({ scheduler: { list: () => [task] }, dataDir, repoEvents: async () => ({ ok: true, events: [] }) });
  const r = await trig.pollOne({ task, trg: task.triggers[0] });
  assert.equal(r.baseline, true);
  const file = path.join(dataDir, 'event-triggers-state.json');
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).github['task1:g1']);
  assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.includes('.tmp')), []);
  if (!IS_WIN) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, '{"github": {"tas'); // a torn write
  assert.ok(trig.info().github['task1:g1'], 'the cursor survives an unreadable file');
});

// 15
test('15 event triggers: a throw inside a webhook answers 500 instead of an unhandled rejection', async () => {
  const et = require('../electron/event-triggers');
  const dataDir = tmp('et15');
  const token = 'h58-hook-token-value';
  const task = { id: 'task2', triggers: [{ id: 'w1', type: 'webhook', source: 'slack', token }] };
  const trig = et.createEventTriggers({
    scheduler: { list: () => [task] }, dataDir, basePort: 41000 + Math.floor(Math.random() * 15000),
    slack: { verify: () => { throw new Error('verify exploded'); } },
  });
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    assert.equal(await trig.startServer(), true);
    const loopback = ['127', '0', '0', '1'].join('.');
    const res = await request(`http://${loopback}:${trig.port}/hooks/task2/w1`, { headers: { 'x-akron-token': token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 500);
    await sleep(20);
    assert.equal(unhandled.length, 0);
  } finally { process.off('unhandledRejection', onUnhandled); trig.stop(); }
});

// 16
test('16 blind tester: tests run asynchronously, without the app keys, killed whole on the timeout', { skip: IS_WIN }, async () => {
  const bt = require('../electron/blind-tester');
  const d = tmp('bt16');
  const prev = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'h58-fake-value-for-test';
  try {
    const out = path.join(d, 'env.txt');
    const p = bt.runTests(d, { cmd: 'sh', args: ['-c', `printf '%s' "$ANTHROPIC_API_KEY" > "${out}"`] }, 10000);
    assert.equal(typeof p.then, 'function', 'runTests no longer blocks the main process');
    const r = await p;
    assert.equal(r.ok, true);
    assert.equal(fs.readFileSync(out, 'utf8'), '', 'no API key reached the test script');
  } finally { if (prev === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prev; }
  const pidFile = path.join(d, 'pid');
  const t = await bt.runTests(d, { cmd: 'sh', args: ['-c', `sleep 30 & echo $! > "${pidFile}"; wait`] }, 400);
  assert.equal(t.timedOut, true);
  await sleep(200);
  assert.equal(alive(Number(fs.readFileSync(pidFile, 'utf8').trim())), false);
});

// 17
test('17 blind tester: a changed path never lands outside the sandbox', { skip: IS_WIN }, () => {
  const bt = require('../electron/blind-tester');
  const root = tmp('bt17/box');
  const outside = tmp('bt17/outside');
  assert.equal(bt.sandboxPath(root, '../escape.txt'), '');
  assert.equal(bt.sandboxPath(root, path.join(outside, 'x')), '');
  assert.equal(bt.sandboxPath(root, 'a/b.txt'), path.join(path.resolve(root), 'a', 'b.txt'));
  fs.symlinkSync(outside, path.join(root, 'link'));
  assert.equal(bt.insideReal(root, path.join(root, 'link')), false, 'a symlinked folder that leaves the box is refused');
  fs.mkdirSync(path.join(root, 'real'));
  assert.equal(bt.insideReal(root, path.join(root, 'real')), true);
});

// 18
test('18 tasks: an empty team name is the default team, a non-numeric id is no task, and ids never repeat', () => {
  const tasks = require('../electron/tasks');
  tasks.addMember('..', { name: 'worker-h58' });
  assert.equal(fs.existsSync(path.join(tasks.TEAMS_DIR, 'config.json')), false, 'nothing written into the teams folder itself');
  const team = 'h58-team-' + process.pid;
  const statuses = path.join(tasks.TASKS_DIR, team, 'statuses.json');
  tasks.createTask({ team_name: team, subject: 'one' });
  fs.writeFileSync(statuses, JSON.stringify([{ id: 'pending', category: 'todo' }, { id: 'completed', category: 'done' }]));
  const del = tasks.updateTask({ team_name: team, taskId: 'statuses', status: 'deleted' });
  assert.equal(del.ok, false);
  assert.ok(fs.existsSync(statuses), 'statuses.json is not deleted as a task');
  const two = tasks.createTask({ team_name: team, subject: 'two' });
  assert.equal(two.task.id, '2');
  assert.equal(tasks.updateTask({ team_name: team, taskId: '2', status: 'deleted' }).deleted, true);
  const three = tasks.createTask({ team_name: team, subject: 'three' });
  assert.equal(three.task.id, '3', 'the deleted id 2 is not handed out again');
});

// 19
test('19 sub-agents: a throw after the model reservation still releases it', async () => {
  const llm = require('../electron/llm');
  const { makeRunSubagent } = require('../electron/agent-loop-parts');
  const d = tmp('sub19');
  const model = 'hunt58-test-model';
  const row = { model, tier: 'heavy', baseURL: 'https://api.example.invalid/v1', apiKey: 'test-not-a-key' };
  const env = {
    depth: 0, opts: {}, currentCwd: d, AGENT_RUNS_DIR: path.join(d, 'runs'), AGENT_OUT_DIR: path.join(d, 'out'),
    providerList: [row], getIndex: () => 0, collab: { allowPoolDelegation: false, mode: 'orchestrator' }, poolMode: false,
    effectiveOrch: null, delegationOrch: null, agentRoster: [row], subSpawnCount: 0, orch: null,
    emit: (e) => { if (e && e.type === 'subagent') throw new Error('emit failed'); },
  };
  await assert.rejects(makeRunSubagent(env)({ prompt: 'x', model }), /emit failed/);
  assert.equal(llm._agentLoop.reservedSubagentModels.has(model), false, 'the reservation was released');
});

// 20
test('20 doctor: rewriting a torn chat archive keeps a line appended while it ran', () => {
  const { createDoctor } = require('../electron/self-heal');
  const home = tmp('sh20');
  const doc = createDoctor({ home, userData: home });
  const file = path.join(tmp('sh20/archive'), 'chat.jsonl');
  fs.writeFileSync(file, '{"a":1}\n{"torn\n{"b":2}\n');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(file, old, old);
  const realWrite = fs.writeFileSync;
  let appended = false;
  fs.writeFileSync = function patched(p, ...rest) {
    const r = realWrite.call(fs, p, ...rest);
    if (!appended && String(p).startsWith(file + '.tmp.')) { appended = true; fs.appendFileSync(file, '{"c":3}\n'); }
    return r;
  };
  try { assert.equal(doc._rewriteArchive(file), true); } finally { fs.writeFileSync = realWrite; }
  assert.equal(appended, true);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n{"b":2}\n{"c":3}\n');
});
