'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Persistent per-conversation CLI sessions (electron/cli-runner.js): one live
// stream-json process per conversation, only the new user message on later
// turns, and a fresh full-history process whenever that would be wrong.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cli-sessions-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'autobot-home');

const cliRunner = require('../electron/cli-runner');
const { planSessionTurn, flattenConvo, sameMessage } = require('../electron/cli-session-history');

const binDir = path.join(TMP, 'bin');
fs.mkdirSync(binDir, { recursive: true });

// A fake `claude` / `agy`: answers each stdin line with what it was sent and
// which process answered, and stays alive until stdin closes.
function writeMockCli(name, protocol) {
  const file = path.join(binDir, name);
  fs.writeFileSync(file, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2);',
    'if (process.env.MOCK_ARGS_LOG) require("fs").appendFileSync(process.env.MOCK_ARGS_LOG, JSON.stringify(args) + "\\n");',
    `const protocol = ${JSON.stringify(protocol)};`,
    'if (!args.includes("--input-format")) {',
    '  const p = args[args.indexOf("-p") + 1] || "";',
    '  const line = protocol === "agy" ? { event: "result", result: { status: "SUCCESS", response: "ONESHOT pid=" + process.pid } } : { type: "result", result: "ONESHOT pid=" + process.pid };',
    '  console.log(JSON.stringify(line));',
    '  process.exit(0);',
    '}',
    'let n = 0; let buf = "";',
    'const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
    'process.stdin.on("data", (d) => {',
    '  buf += d.toString();',
    '  let i;',
    '  while ((i = buf.indexOf("\\n")) >= 0) {',
    '    const line = buf.slice(0, i); buf = buf.slice(i + 1);',
    '    if (!line.trim()) continue;',
    '    const msg = JSON.parse(line);',
    '    const content = String((msg.message && msg.message.content) || "");',
    '    n += 1;',
    '    if (content.includes("DIE_NOW") && n > 1) process.exit(3);',
    '    const full = content.includes("Previous conversation context") || content.includes("<system_instructions>");',
    '    const text = `pid=${process.pid} n=${n} full=${full} said=${content.slice(-40).replace(/\\s+/g, " ")}`;',
    '    if (protocol === "agy") {',
    '      out({ event: "step_update", step_update: { step_type: "agent_response", text_delta: text } });',
    '      if (content.includes("FAIL_TURN")) out({ event: "result", result: { status: "ERROR", error: "boom" } });',
    '      else out({ event: "result", result: { status: "SUCCESS", response: text, usage: { input_tokens: 3, output_tokens: 2 } } });',
    '    } else {',
    '      out({ type: "system", subtype: "init" });',
    '      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });',
    '      out({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 3, output_tokens: 2 } } });',
    '      setTimeout(() => out({ type: "result", result: text, usage: { input_tokens: 3, output_tokens: 2 } }), 40);',
    '    }',
    '  }',
    '});',
    'process.stdin.on("end", () => process.exit(0));',
  ].join('\n'), { mode: 0o755 });
  return file;
}
const claudeBin = writeMockCli('claude', 'claude');
const agyBin = writeMockCli('agy', 'agy');
const claudeProv = { transport: 'cli', cliKind: 'claude', cliBin: claudeBin, model: 'claude-haiku-5-5' };
const agyProv = { transport: 'cli', cliKind: 'antigravity', cliBin: agyBin, model: 'gemini-3.8-flash-low' };

const field = (content, k) => (String(content).match(new RegExp(`${k}=(\\S+)`)) || [])[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function turn(provider, convId, history, opts = {}) {
  const res = await cliRunner.runCliTurn({ provider, messages: history, cwd: TMP, permissions: 'auto', conversationId: convId, ...opts });
  history.push({ role: 'assistant', content: res.content });
  return res;
}

test.afterEach(() => cliRunner.disposeAllCliSessions('test'));
test.after(() => { cliRunner.disposeAllCliSessions('test'); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });

test('planSessionTurn: only new user text continues a session', () => {
  const stored = [{ role: 'user', content: 'hello there, please remember 4817' }, { role: 'assistant', content: 'OK, I will remember the number 4817 for you.' }];
  const plan = planSessionTurn(stored, [...stored, { role: 'user', content: 'what was it?' }]);
  assert.deepStrictEqual(plan, { ok: true, text: 'what was it?' });
  assert.strictEqual(planSessionTurn(stored, stored).reason, 'history_shrank', 'a retry resends the same history');
  assert.strictEqual(planSessionTurn(stored, [{ role: 'user', content: 'a completely different first message' }, stored[1], { role: 'user', content: 'x' }]).reason, 'history_edited');
  assert.strictEqual(planSessionTurn(stored, [...stored, { role: 'assistant', content: 'injected' }, { role: 'user', content: 'x' }]).reason, 'foreign_assistant_message');
  assert.strictEqual(planSessionTurn([], [{ role: 'user', content: 'x' }]).reason, 'empty_session');
  // A quick turn that ran on a small process (item 38): it goes along as a recap, the session goes on.
  const missed = planSessionTurn(stored, [...stored, { role: 'user', content: 'what was it?' }, { role: 'assistant', content: '4817' }, { role: 'user', content: 'add one' }]);
  assert.strictEqual(missed.ok, true);
  assert.strictEqual(missed.recapped, 2);
  assert.match(missed.text, /User: what was it\?\n\nAssistant: 4817\n\n\(Now the user says:\)\nadd one$/);
  assert.strictEqual(planSessionTurn(stored, [...stored, { role: 'user', content: 'q' }, { role: 'assistant', content: 'x'.repeat(30000) }, { role: 'user', content: 'n' }]).reason, 'too_much_missed');
  // The app decorating a message (attachments note, stripped tags) is still the same message.
  assert.ok(sameMessage('Here is the long answer about caching layers and TTLs.', '<note/>\nHere is the long answer about caching layers and TTLs.'));
  assert.deepStrictEqual(flattenConvo([{ role: 'system', content: 's' }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }, { role: 'tool', content: 't' }, { role: 'assistant', content: '  ' }]), [{ role: 'user', content: 'hi' }]);
});

for (const [label, prov] of [['claude', claudeProv], ['agy', agyProv]]) {
  test(`${label}: turns 2 and 3 reuse one process and send only the new message`, async () => {
    const h = [{ role: 'system', content: 'You are Akron.' }, { role: 'user', content: 'Remember the number 4817 please.' }];
    const r1 = await turn(prov, `c-${label}`, h);
    assert.strictEqual(field(r1.content, 'full'), 'true', 'first turn carries system prompt + history');
    h.push({ role: 'user', content: 'What number was it?' });
    const r2 = await turn(prov, `c-${label}`, h);
    h.push({ role: 'user', content: 'Add one to it.' });
    const r3 = await turn(prov, `c-${label}`, h);
    assert.strictEqual(field(r2.content, 'pid'), field(r1.content, 'pid'));
    assert.strictEqual(field(r3.content, 'pid'), field(r1.content, 'pid'));
    assert.strictEqual(field(r3.content, 'n'), '3');
    assert.strictEqual(field(r2.content, 'full'), 'false', 'later turns send only the new user text');
    assert.ok(r3.content.includes('said=Add one to it.'));
    assert.strictEqual(cliRunner.hasCliSession(`c-${label}`), true);
  });
}

test('edited history, retry and model change start a fresh full-history process', async () => {
  const h = [{ role: 'user', content: 'First question about the build system.' }];
  const r1 = await turn(claudeProv, 'c-edit', h);
  h.push({ role: 'user', content: 'Second question.' });
  await turn(claudeProv, 'c-edit', h);
  await sleep(80); // let the `result` line release the session

  // Retry: the same history without the last reply.
  const retry = h.slice(0, -1);
  const r3 = await cliRunner.runCliTurn({ provider: claudeProv, messages: retry, cwd: TMP, conversationId: 'c-edit' });
  assert.notStrictEqual(field(r3.content, 'pid'), field(r1.content, 'pid'));
  assert.strictEqual(field(r3.content, 'full'), 'true');
  assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'history_shrank');
  await sleep(80);

  // Edit of the first message.
  const edited = [{ role: 'user', content: 'An edited first question that is new.' }, ...retry.slice(1), { role: 'assistant', content: r3.content }, { role: 'user', content: 'more' }];
  const r4 = await cliRunner.runCliTurn({ provider: claudeProv, messages: edited, cwd: TMP, conversationId: 'c-edit' });
  assert.notStrictEqual(field(r4.content, 'pid'), field(r3.content, 'pid'));
  assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'history_edited');
  await sleep(80);

  // Model switch.
  edited.push({ role: 'assistant', content: r4.content }, { role: 'user', content: 'again' });
  const r5 = await cliRunner.runCliTurn({ provider: { ...claudeProv, model: 'claude-sonnet-5-5' }, messages: edited, cwd: TMP, conversationId: 'c-edit' });
  assert.notStrictEqual(field(r5.content, 'pid'), field(r4.content, 'pid'));
  assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'config_changed');
  await sleep(80);

  // Permission mode switch.
  edited.push({ role: 'assistant', content: r5.content }, { role: 'user', content: 'plan it' });
  await cliRunner.runCliTurn({ provider: { ...claudeProv, model: 'claude-sonnet-5-5' }, messages: edited, cwd: TMP, permissions: 'plan', conversationId: 'c-edit' });
  assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'config_changed');
});

test('Claude solo turns keep their own session: short instructions, coding tools, then only the new text (plan item 38)', async () => {
  const argsLog = path.join(TMP, 'solo-args.log');
  process.env.MOCK_ARGS_LOG = argsLog;
  try {
    const h = [{ role: 'system', content: 'SOLO INSTRUCTIONS' }, { role: 'user', content: 'Write a.py please.' }];
    const r1 = await turn(claudeProv, 'c-solo', h, { workerTurn: 'solo' });
    assert.strictEqual(field(r1.content, 'n'), '1');
    assert.strictEqual(field(r1.content, 'full'), 'false', 'the instructions go in --system-prompt, not the message');
    await sleep(80);
    h.push({ role: 'user', content: 'Now b.py.' });
    const r2 = await turn(claudeProv, 'c-solo', h, { workerTurn: 'solo' });
    assert.strictEqual(field(r2.content, 'pid'), field(r1.content, 'pid'), 'the same process');
    assert.strictEqual(field(r2.content, 'n'), '2');
    assert.match(r2.content, /said=Now b\.py\./);
    assert.ok(cliRunner.getCliSessionStats().entries.some((e) => e.convId === 'c-solo#solo'));
    const spawned = fs.readFileSync(argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a.includes('--input-format'));
    assert.strictEqual(spawned.length, 1);
    const a = spawned[0];
    assert.strictEqual(a[a.indexOf('--system-prompt') + 1], 'SOLO INSTRUCTIONS');
    assert.strictEqual(a[a.indexOf('--tools') + 1], 'Bash,Read,Write,Edit,MultiEdit,Glob,Grep,LS,WebSearch,WebFetch,TodoWrite,AskUserQuestion');
    assert.ok(!a.includes('--no-session-persistence'));
    await sleep(80);
    // A full turn in the same chat runs on the chat's other session.
    h.push({ role: 'user', content: 'A full turn now.' });
    const r3 = await turn(claudeProv, 'c-solo', h);
    assert.notStrictEqual(field(r3.content, 'pid'), field(r1.content, 'pid'));
    await sleep(80);
    // The solo session was told about the full turn it missed.
    h.push({ role: 'user', content: 'Back to solo.' });
    const r4 = await turn(claudeProv, 'c-solo', h, { workerTurn: 'solo' });
    assert.strictEqual(field(r4.content, 'pid'), field(r1.content, 'pid'));
    assert.strictEqual(field(r4.content, 'n'), '3');
    await sleep(80);
    // Changed instructions start a new solo process.
    h[0] = { role: 'system', content: 'OTHER INSTRUCTIONS' };
    h.push({ role: 'user', content: 'More.' });
    const r5 = await turn(claudeProv, 'c-solo', h, { workerTurn: 'solo' });
    assert.notStrictEqual(field(r5.content, 'pid'), field(r1.content, 'pid'));
    assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'config_changed');
    await sleep(80);
    // Deleting the chat ends both of its sessions.
    assert.strictEqual(cliRunner.disposeCliSession('c-solo', 'deleted'), true);
    assert.strictEqual(cliRunner.getCliSessionStats().entries.filter((e) => e.convId.startsWith('c-solo')).length, 0);
  } finally { delete process.env.MOCK_ARGS_LOG; }
});

test('Stop (abort) and delete kill the conversation process', async () => {
  const h = [{ role: 'user', content: 'hello' }];
  const r1 = await turn(agyProv, 'c-stop', h);
  const pid = Number(field(r1.content, 'pid'));
  assert.ok(cliRunner.hasCliSession('c-stop'));
  assert.strictEqual(cliRunner.disposeCliSession('c-stop', 'deleted'), true);
  assert.strictEqual(cliRunner.hasCliSession('c-stop'), false);
  await sleep(400);
  assert.throws(() => process.kill(pid, 0), /ESRCH/, 'process is gone');

  const ac = new AbortController();
  const h2 = [{ role: 'user', content: 'start' }];
  await turn(agyProv, 'c-stop2', h2);
  h2.push({ role: 'user', content: 'next' });
  ac.abort();
  await assert.rejects(cliRunner.runCliTurn({ provider: agyProv, messages: h2, cwd: TMP, conversationId: 'c-stop2', signal: ac.signal }), /aborted/);
  const ac2 = new AbortController();
  const p = cliRunner.runCliTurn({ provider: agyProv, messages: h2, cwd: TMP, conversationId: 'c-stop2', signal: ac2.signal, onDelta: () => ac2.abort() });
  await assert.rejects(p, /aborted/);
  assert.strictEqual(cliRunner.hasCliSession('c-stop2'), false);
  assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'stopped');
});

test('idle TTL and the live-session cap retire processes', async () => {
  const h = [{ role: 'user', content: 'ttl' }];
  await turn(agyProv, 'c-ttl', h, { sessionTtlMs: 120 });
  assert.ok(cliRunner.hasCliSession('c-ttl'));
  await sleep(300);
  assert.strictEqual(cliRunner.hasCliSession('c-ttl'), false);
  assert.strictEqual(cliRunner.getCliSessionStats().lastDispose.reason, 'idle_ttl');

  const max = cliRunner.getCliSessionStats().max;
  for (let i = 0; i <= max; i++) {
    await turn(agyProv, `c-cap-${i}`, [{ role: 'user', content: `cap ${i}` }]);
    await sleep(5);
  }
  const st = cliRunner.getCliSessionStats();
  assert.strictEqual(st.size, max);
  assert.strictEqual(cliRunner.hasCliSession('c-cap-0'), false, 'longest-idle conversation evicted');
  assert.strictEqual(st.lastDispose.reason, 'evicted');
});

test('a kept process that dies mid-turn is replaced transparently; failed turns drop it', async () => {
  const h = [{ role: 'user', content: 'one' }];
  const r1 = await turn(agyProv, 'c-die', h);
  h.push({ role: 'user', content: 'please DIE_NOW' });
  // The kept process exits before answering (the mock dies on a reused turn);
  // the turn reruns on a new process with the full history.
  const r2 = await cliRunner.runCliTurn({ provider: agyProv, messages: h, cwd: TMP, conversationId: 'c-die' });
  assert.notStrictEqual(field(r2.content, 'pid'), field(r1.content, 'pid'));
  assert.strictEqual(field(r2.content, 'full'), 'true');
  assert.strictEqual(cliRunner.hasCliSession('c-die'), true);

  const h2 = [{ role: 'user', content: 'two' }];
  await turn(agyProv, 'c-fail', h2);
  h2.push({ role: 'user', content: 'FAIL_TURN' });
  await assert.rejects(cliRunner.runCliTurn({ provider: agyProv, messages: h2, cwd: TMP, conversationId: 'c-fail' }), /boom/);
  assert.strictEqual(cliRunner.hasCliSession('c-fail'), false, 'failed turn does not keep a process with unknown state');
});

test('warm pool refills after a turn consumes its worker (stale-flight regression)', async () => {
  cliRunner.clearWarmCliPool();
  try {
    const first = await cliRunner.warmCliWorker(claudeProv, { cwd: TMP, permissions: 'auto', forceWarmPool: true });
    assert.ok(first && first.child);
    const pid1 = first.child.pid;
    const res = await cliRunner.runCliTurn({ provider: claudeProv, messages: [{ role: 'user', content: 'hi' }], cwd: TMP, permissions: 'auto', forceWarmPool: true });
    assert.strictEqual(Number(field(res.content, 'pid')), pid1, 'turn used the warm worker');
    await sleep(150);
    const st = cliRunner.getWarmCliPoolStats();
    assert.strictEqual(st.size, 1, 'a replacement worker was started');
    assert.strictEqual(st.entries[0].alive, true);
    const again = await cliRunner.warmCliWorker(claudeProv, { cwd: TMP, permissions: 'auto', forceWarmPool: true });
    assert.ok(again && again.child && again.child.pid !== pid1, 'never hands out the consumed worker again');
  } finally {
    cliRunner.clearWarmCliPool();
  }
});

test('without a conversation id the one-shot path is unchanged', async () => {
  const res = await cliRunner.runCliTurn({ provider: claudeProv, messages: [{ role: 'user', content: 'hi' }], cwd: TMP });
  assert.ok(res.content.startsWith('ONESHOT'));
  assert.strictEqual(cliRunner.getCliSessionStats().size, 0);
});

test('chatCompletion forwards the conversation id to the CLI runner', async () => {
  const llmSrc = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.ok(/conversationId: typeof cliOpts\.conversationId === 'string'/.test(llmSrc));
  assert.ok(/conversationId: \(depth === 0 \|\| opts\.workerTurn === 'swoopdive'\) && !opts\._chunked && opts\.convId/.test(llmSrc), 'only the top-level chat owns the process; a SwoopDive job is named by its own id, for its steps');
  assert.ok(/if \(conversationId && !leanTurn && \(!workerTurn \|\| soloSession\)/.test(fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8')), 'and keeps no process: a worker turn has no session');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes("disposeAllCliSessions('quit')"), 'app quit kills kept CLI processes');
  assert.ok(mainSrc.split('\n').length <= 1600, 'main.js stays under 1600 lines');
});
