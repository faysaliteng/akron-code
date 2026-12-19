'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
/**
 * Item 64: OpenCode in Akron's chat. Everything runs against a FAKE `opencode`
 * (a Node script in a temp folder) that prints the event shapes OpenCode 2.4.4
 * prints for `opencode run --format json` (recorded 5 Dec 2026 from one real run
 * on a free model; the tool_use shape is the one the same build's run command
 * writes). No login, no key, no network.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-opencode-'));
process.env.AUTOBOT_HOME = path.join(SCRATCH, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const oc = require('../electron/opencode-cli');
const cliRunner = require('../electron/cli-runner');
const { fitCliArgs } = require('../electron/cli-argv-fit');

test.after(() => { try { fs.rmSync(SCRATCH, { recursive: true, force: true }); } catch (_) {} });

const SID = 'ses_dbb07b4dcffebbDBqMIP73Zi6u';
const LOG = path.join(SCRATCH, 'calls.jsonl');
const CWD = path.join(SCRATCH, 'project');
fs.mkdirSync(CWD, { recursive: true });

// ---------------------------------------------------------------- the fake binary

const FAKE = path.join(SCRATCH, 'opencode');
fs.writeFileSync(FAKE, `#!${process.execPath}
'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
let stdin = '';
try { if (!process.stdin.isTTY) stdin = fs.readFileSync(0, 'utf8'); } catch (_) {}
fs.appendFileSync(process.env.FAKE_OC_LOG, JSON.stringify({ args, stdin, cwd: process.cwd(), env: { auto: process.env.OPENCODE_DISABLE_AUTOUPDATE || '' } }) + '\\n');
if (args[0] === 'models') {
  process.stdout.write('anthropic/claude-sonnet-5-5\\nopencode/tinsel-alpha-free\\nnvidia/moonshotai/kimi-k3.1-pro\\n');
  process.exit(0);
}
const mode = process.env.FAKE_OC_MODE || 'ok';
const si = args.indexOf('--session');
const sid = si >= 0 ? args[si + 1] : ${JSON.stringify(SID)};
const now = 1796453455112;
const out = (type, extra) => process.stdout.write(JSON.stringify({ type, timestamp: now, sessionID: sid, ...extra }) + '\\n');
const step = (msg) => out('step_start', { part: { id: 'prt_s' + msg, sessionID: sid, messageID: 'msg_' + msg, type: 'step-start' } });
const finish = (msg, reason, tokens, cost) => out('step_finish', { part: { id: 'prt_f' + msg, sessionID: sid, messageID: 'msg_' + msg, type: 'step-finish', reason, cost, tokens } });
if (mode === 'hang') {
  step('1');
  fs.writeFileSync(process.env.FAKE_OC_PID, String(process.pid));
  setInterval(() => {}, 1000);
  return;
}
if (mode === 'error') {
  step('1');
  out('error', { error: { type: 'provider.auth', message: 'This model is not available in your country', status: 403 } });
  process.exit(1);
}
if (mode === 'signin') {
  out('error', { error: { type: 'provider.auth', message: 'Invalid API key', status: 401 } });
  process.exit(1);
}
if (mode === 'late-error') {
  // The real run of 5 Dec 2026: refused attempts, then the answer, then the first attempt's error.
  step('1'); step('2');
  out('text', { part: { id: 'prt_t', sessionID: sid, messageID: 'msg_2', type: 'text', text: 'ok', time: { start: now, end: now } } });
  finish('2', 'stop', { input: 37266, output: 2, reasoning: 0, cache: { read: 1280, write: 0 } }, 0);
  out('error', { error: { type: 'provider.auth', message: 'This model is not available in your country', status: 403 } });
  process.exit(1);
}
step('1');
process.stdout.write('not json at all\\n');
out('text', { part: { id: 'prt_t1', sessionID: sid, messageID: 'msg_1', type: 'text', text: 'I will write the file.', time: { start: now, end: now } } });
out('tool_use', { part: { partID: 'prt_w', sessionID: sid, messageID: 'msg_1', type: 'tool', id: 'call_write_1', tool: 'write', state: { status: 'completed', input: { path: 'hello.txt', content: 'hi' }, output: 'Wrote hello.txt', title: 'write', metadata: {}, time: { start: now, end: now } } } });
out('tool_use', { part: { partID: 'prt_b', sessionID: sid, messageID: 'msg_1', type: 'tool', id: 'call_shell_1', tool: 'shell', state: { status: 'error', input: { command: 'false', workdir: '.' }, error: 'exit code 1', metadata: {}, time: { start: now, end: now } } } });
finish('1', 'tool-calls', { input: 1000, output: 50, reasoning: 10, cache: { read: 4000, write: 200 } }, 0.0012);
step('2');
out('reasoning', { part: { id: 'prt_r', sessionID: sid, messageID: 'msg_2', type: 'reasoning', text: 'Done, now summarize.' } });
out('text', { part: { id: 'prt_t2', sessionID: sid, messageID: 'msg_2', type: 'text', text: 'Created hello.txt.', time: { start: now, end: now } } });
finish('2', 'stop', { input: 300, output: 20, reasoning: 0, cache: { read: 5200, write: 0 } }, 0.0003);
process.exit(0);
`, { mode: 0o755 });
process.env.FAKE_OC_LOG = LOG;

function calls() {
  try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; }
}
function resetCalls() { try { fs.unlinkSync(LOG); } catch (_) {} }

// The fake is a real process; spawnImpl only runs it on this Node (and keeps
// Akron's real-binary side effects, such as the warm-hint file, out of the test).
const spawnFake = (bin, args, opts) => spawn(process.execPath, [bin, ...args], opts);
const provider = (model = 'opencode/anthropic/claude-sonnet-5-5') => ({ oauthProvider: 'opencode:opencode-cli', transport: 'cli', cliKind: 'opencode', cliMode: true, model });
const turn = (extra = {}) => {
  const events = [];
  const deltas = [];
  const p = cliRunner.runCliTurn({
    provider: provider(),
    messages: [{ role: 'system', content: 'You are Akron.' }, { role: 'user', content: 'write hello.txt' }],
    cwd: CWD,
    resolveBin: async () => FAKE,
    spawnImpl: spawnFake,
    emit: (e) => events.push(e),
    onDelta: (d, thinking) => deltas.push({ d, thinking }),
    ...extra,
  });
  return { p, events, deltas };
};

// ---------------------------------------------------------------- pure pieces

test('model ids: opencode/<provider>/<model> in Akron, provider/model on the wire', () => {
  assert.equal(oc.akronModelId('anthropic/claude-sonnet-5-5'), 'opencode/anthropic/claude-sonnet-5-5');
  assert.equal(oc.wireModel('opencode/anthropic/claude-sonnet-5-5'), 'anthropic/claude-sonnet-5-5');
  // OpenCode's own provider is called "opencode": its ids keep one slash after the cut.
  assert.equal(oc.wireModel('opencode/opencode/tinsel-alpha-free'), 'opencode/tinsel-alpha-free');
  assert.equal(oc.wireModel(oc.akronModelId('opencode-go/glm-5.3')), 'opencode-go/glm-5.3');
  assert.equal(oc.wireModel('opencode/default'), '', 'the default row sends no --model');
  assert.equal(oc.wireModel('claude-sonnet-5-5'), '', 'a bare id is not an OpenCode model');
  assert.ok(oc.isOpencodeModel('opencode/nvidia/moonshotai/kimi-k3.1-pro'));
  assert.ok(oc.isOpencodeModel('opencode/default'));
  assert.ok(!oc.isOpencodeModel('opencode/tinsel'));
  assert.equal(cliRunner.providerKind({ oauthProvider: 'opencode:opencode-cli' }), 'opencode');
  assert.equal(cliRunner.providerKind({ cliId: 'opencode' }), 'opencode');
  assert.equal(cliRunner.providerKind({ model: 'opencode/anthropic/claude-x', transport: 'cli' }), 'opencode');
  assert.equal(cliRunner.providerKind({ model: 'opencode/anthropic/claude-x' }), '', 'a model id alone does not pick a CLI');
});

test('`opencode models` → picker rows, the default row first; noise skipped', () => {
  const rows = oc.parseModels('\u001b[90mINFO starting\u001b[0m\nanthropic/claude-sonnet-5-5\nopencode/tinsel-alpha-free\nnvidia/moonshotai/kimi-k3.1-pro\nanthropic/claude-sonnet-5-5\nError: something\n');
  assert.deepEqual(rows.map((r) => r.id), ['opencode/default', 'opencode/anthropic/claude-sonnet-5-5', 'opencode/opencode/tinsel-alpha-free', 'opencode/nvidia/moonshotai/kimi-k3.1-pro']);
  assert.equal(rows[1].label, 'claude-sonnet-5-5 (anthropic)');
  assert.equal(rows[1].cliModel, 'anthropic/claude-sonnet-5-5');
  assert.equal(rows[2].free, true);
  assert.equal(rows[3].group, 'nvidia');
  assert.deepEqual(oc.parseModels(''), []);
  assert.deepEqual(oc.parseModels('Error: no providers configured'), []);
});

test('`opencode auth list --format json`: signed in = a connected provider; never reads keys', () => {
  const json = JSON.stringify([
    { id: 'nvidia', name: 'Nvidia', connections: [{ type: 'credential', id: 'cred_1', label: 'Nvidia', method: 'key' }] },
    { id: 'openai', name: 'OpenAI', connections: [] },
    { id: 'opencode', name: 'OpenCode', connections: [{ type: 'environment', name: 'OPENCODE_API_KEY' }] },
  ]);
  assert.deepEqual(oc.parseAuthList(json), { loggedIn: true, providers: ['nvidia', 'opencode'] });
  assert.deepEqual(oc.parseAuthList('[]'), { loggedIn: false, providers: [] });
  assert.deepEqual(oc.parseAuthList('No authenticated integrations'), { loggedIn: false, providers: [] });
  assert.equal(oc.parseAuthList('GhostMetal   GhostMetal   stored\nNvidia  Nvidia  environment').loggedIn, true);
});

test('arguments: JSON run on a private server, model, permissions, session, prompt after --', () => {
  const a = oc.buildArgs({ prompt: '-rf everything', systemPrompt: 'Be brief.', model: 'opencode/anthropic/claude-sonnet-5-5', permissions: 'auto' });
  assert.deepEqual(a.slice(0, 4), ['run', '--format', 'json', '--standalone']);
  assert.deepEqual(a.slice(a.indexOf('--model'), a.indexOf('--model') + 2), ['--model', 'anthropic/claude-sonnet-5-5']);
  assert.ok(a.includes('--auto'));
  assert.ok(!a.includes('--agent'), 'a new session keeps the user\'s default agent');
  assert.equal(a[a.length - 2], '--');
  assert.equal(a[a.length - 1], '<system_instructions>\nBe brief.\n</system_instructions>\n\n-rf everything');

  const plan = oc.buildArgs({ prompt: 'x', permissions: 'plan' });
  assert.deepEqual(plan.slice(plan.indexOf('--agent'), plan.indexOf('--agent') + 2), ['--agent', 'plan']);
  assert.ok(!plan.includes('--auto'), 'Plan never auto-approves');
  const ask = oc.buildArgs({ prompt: 'x', permissions: 'ask' });
  assert.ok(!ask.includes('--auto') && !ask.includes('--agent'), 'Ask keeps OpenCode\'s own rules');
  assert.ok(oc.buildArgs({ prompt: 'x', permissions: 'bypass' }).includes('--auto'));
  assert.ok(!oc.buildArgs({ prompt: 'x', model: 'opencode/default' }).includes('--model'));
  assert.ok(!oc.buildArgs({ prompt: 'x', model: 'opencode/a/b', omitModel: true }).includes('--model'));

  const resumed = oc.buildArgs({ prompt: 'next', permissions: 'auto', sessionId: SID });
  assert.deepEqual(resumed.slice(resumed.indexOf('--session'), resumed.indexOf('--session') + 2), ['--session', SID]);
  assert.deepEqual(resumed.slice(resumed.indexOf('--agent'), resumed.indexOf('--agent') + 2), ['--agent', 'build'], 'a resumed session leaves Plan');
  assert.ok(!oc.buildArgs({ prompt: 'x', sessionId: 'ses_$(rm -rf)' }).includes('--session'), 'only real session ids pass');

  // Through cli-runner's own builder.
  const viaRunner = cliRunner.buildCliInvocation('opencode', provider('opencode/opencode/tinsel-alpha-free'), 'hi', '', { permissions: 'plan', resumeSessionId: SID });
  assert.ok(viaRunner.includes('opencode/tinsel-alpha-free') && viaRunner.includes('plan') && viaRunner.includes(SID));
});

test('a turn OpenCode priced at $0 (free or unpriced model) still reports cost_usd 0, so Akron does not guess a list price', () => {
  const events = [];
  const state = { streamedText: '', seenToolIds: new Set(), model: 'm' };
  oc.parseEvent({ timestamp: 1, sessionID: SID, type: 'step_finish', part: { reason: 'stop', cost: 0, tokens: { input: 10707000, output: 50000, reasoning: 0, cache: { read: 0, write: 0 } } } }, state, (e) => events.push(e), () => {});
  assert.strictEqual(state.usage.cost_usd, 0);
  assert.ok(Object.prototype.hasOwnProperty.call(state.usage, 'cost_usd'));
});

test('a prompt too long for the command line goes to stdin, not a file OpenCode would need permission to read', () => {
  const big = 'x'.repeat(600 * 1024);
  const fitted = fitCliArgs({ kind: 'opencode', bin: '/usr/bin/opencode', args: oc.buildArgs({ prompt: big, permissions: 'ask' }), platform: 'darwin' });
  assert.equal(fitted.stdin.length, big.length);
  assert.ok(!fitted.args.includes('--') && !fitted.args.some((a) => a.length > 1000));
  assert.deepEqual(fitted.files, []);
});

test('event parsing: text, thinking, tools with Akron names and args, usage with cache and cost', () => {
  const events = [];
  const deltas = [];
  const state = { streamedText: '', seenToolIds: new Set(), model: 'm' };
  const feed = (o) => oc.parseEvent({ timestamp: 1, sessionID: SID, ...o }, state, (e) => events.push(e), (d, t) => deltas.push([d, t]));
  assert.equal(feed({ type: 'step_start', part: { messageID: 'msg_1', type: 'step-start' } }), true);
  feed({ type: 'text', part: { id: 'p1', messageID: 'msg_1', text: 'Reading.' } });
  feed({ type: 'tool_use', part: { id: 'call_e', tool: 'edit', state: { status: 'completed', input: { path: 'a.js', oldString: 'a', newString: 'b' }, output: 'ok' } } });
  feed({ type: 'tool_use', part: { id: 'call_r', tool: 'read', state: { status: 'completed', input: { path: 'a.js' }, output: { lines: 3 } } } });
  feed({ type: 'step_finish', part: { reason: 'tool-calls', cost: 0.5, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 100, write: 20 } } } });
  feed({ type: 'text', part: { id: 'p2', messageID: 'msg_2', text: 'Done.' } });
  feed({ type: 'step_finish', part: { reason: 'stop', cost: 0.25, tokens: { input: 3, output: 2, reasoning: 0, cache: { read: 130, write: 0 } } } });
  assert.equal(state.sessionId, SID);
  assert.equal(state.streamedText, 'Reading.\n\nDone.');
  const edit = events.find((e) => e.type === 'tool_use' && e.id === 'call_e');
  assert.equal(edit.name, 'Edit');
  assert.equal(edit.args.file_path, 'a.js');
  assert.equal(edit.args.old_string, 'a');
  assert.equal(edit.args.new_string, 'b');
  assert.ok(events.some((e) => e.type === 'file_edit' && e.path === 'a.js' && e.tool === 'Edit'));
  assert.deepEqual(events.find((e) => e.type === 'toolResult' && e.id === 'call_r'), { type: 'toolResult', id: 'call_r', name: 'Read', result: '{"lines":3}', isError: false });
  assert.deepEqual(state.usage, {
    input_tokens: 13,
    output_tokens: 7,
    cache_read_input_tokens: 230,
    cache_creation_input_tokens: 20,
    reasoning_tokens: 1,
    total_tokens: 271,
    context_tokens: 133,
    calls: 2,
    cost_usd: 0.75,
  });
  const live = events.filter((e) => e.type === 'cli_live_usage');
  assert.equal(live.length, 2);
  assert.equal(live[1].usage.context_tokens, 133);
  assert.equal(feed({ type: 'something_new', part: {} }), false, 'unknown types are left to the caller');
  assert.equal(oc.parseEvent({ type: 'text', foo: 1 }, state, () => {}, () => {}), false, 'not an OpenCode line');
});

// ---------------------------------------------------------------- a whole turn on the fake binary

test('runCliTurn: an OpenCode turn streams text, tools and usage from the fake binary', async () => {
  resetCalls();
  const { p, events, deltas } = turn({ permissions: 'auto' });
  const res = await p;
  const [call] = calls();
  assert.equal(call.args[0], 'run');
  assert.ok(call.args.includes('--format') && call.args.includes('--standalone') && call.args.includes('--auto'));
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'anthropic/claude-sonnet-5-5');
  assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(CWD), 'OpenCode runs in the chat\'s folder');
  assert.equal(call.env.auto, '1', 'OpenCode never updates itself under Akron');
  assert.match(call.args[call.args.length - 1], /You are Akron\.[\s\S]*write hello\.txt$/);

  assert.equal(res.content, 'I will write the file.\n\nCreated hello.txt.', 'a stray non-JSON line is not part of the answer');
  assert.equal(res.cliHandledTools, true);
  assert.deepEqual(res.cliEditedFiles, [path.join(CWD, 'hello.txt')], 'the Write counts as an edited file');
  const tools = events.filter((e) => e.type === 'tool_use');
  assert.deepEqual(tools.map((t) => [t.name, t.id]), [['Write', 'call_write_1'], ['Bash', 'call_shell_1']]);
  assert.equal(tools[1].args.command, 'false');
  const results = events.filter((e) => e.type === 'toolResult');
  assert.deepEqual(results.map((r) => [r.name, r.isError, r.result]), [['Write', false, 'Wrote hello.txt'], ['Bash', true, 'exit code 1']]);
  assert.ok(deltas.some((d) => d.thinking && /summarize/.test(d.d)), 'reasoning arrives as thinking');
  assert.equal(res.usage.total_tokens, 1000 + 50 + 10 + 4000 + 200 + 300 + 20 + 5200);
  assert.equal(res.usage.context_tokens, 5500);
  assert.equal(res.usage.cost_usd, 0.0015);
  const done = events.find((e) => e.type === 'done_usage');
  assert.ok(done && done.usage.calls === 2);
});

test('runCliTurn: the next turn continues the OpenCode session and sends only the new message', async () => {
  resetCalls();
  const conv = 'conv-resume-1';
  const m1 = [{ role: 'system', content: 'You are Akron.' }, { role: 'user', content: 'write hello.txt please' }];
  const r1 = await turn({ conversationId: conv, messages: m1 }).p;
  const first = calls()[0];
  assert.ok(!first.args.includes('--session'), 'the first turn starts a session');
  const saved = JSON.parse(fs.readFileSync(oc.sessionsFile(), 'utf8')).entries[conv];
  assert.equal(saved.sessionId, SID);

  const m2 = [...m1, { role: 'assistant', content: r1.content }, { role: 'user', content: 'now add a second line' }];
  await turn({ conversationId: conv, messages: m2, permissions: 'auto' }).p;
  const second = calls()[1];
  assert.equal(second.args[second.args.indexOf('--session') + 1], SID);
  assert.equal(second.args[second.args.length - 1], 'now add a second line', 'no history, no system block again');
  assert.equal(second.args[second.args.indexOf('--agent') + 1], 'build');

  // An edited earlier message: OpenCode's session no longer matches, so a new one starts with everything.
  const edited = [m2[0], { role: 'user', content: 'write goodbye.txt instead' }, m2[2], m2[3]];
  await turn({ conversationId: conv, messages: edited }).p;
  const third = calls()[2];
  assert.ok(!third.args.includes('--session'));
  assert.match(third.args[third.args.length - 1], /Previous conversation context:[\s\S]*goodbye\.txt[\s\S]*Current request:\nnow add a second line/);

  // Another folder: a new session too.
  const other = path.join(SCRATCH, 'other');
  fs.mkdirSync(other, { recursive: true });
  const m3 = [...edited, { role: 'assistant', content: 'done' }, { role: 'user', content: 'and here?' }];
  assert.equal(oc.planResume(conv, { cwd: other, incoming: require('../electron/cli-session-history').flattenConvo(m3) }).reason, 'folder_changed');
});

test('runCliTurn: OpenCode\'s error line fails the turn with its message; a 401 asks for sign-in', async () => {
  resetCalls();
  process.env.FAKE_OC_MODE = 'error';
  try {
    await assert.rejects(turn().p, (e) => {
      assert.match(e.message, /not available in your country \(403\)/);
      assert.notEqual(e.code, 'provider_needs_signin', 'a region refusal is not a sign-in problem');
      return true;
    });
    process.env.FAKE_OC_MODE = 'signin';
    await assert.rejects(turn({ provider: provider('opencode/default') }).p, (e) => {
      assert.equal(e.code, 'provider_needs_signin');
      assert.equal(e.status, 401);
      return true;
    });
  } finally { delete process.env.FAKE_OC_MODE; }
});

test('runCliTurn: an answer that finished stands when OpenCode reports an earlier attempt\'s error after it', async () => {
  process.env.FAKE_OC_MODE = 'late-error';
  try {
    const { p, events } = turn();
    const res = await p;
    assert.equal(res.content, 'ok');
    assert.ok(events.some((e) => e.type === 'notice' && /after the answer finished/.test(e.text)));
  } finally { delete process.env.FAKE_OC_MODE; }
});

test('runCliTurn: a failed turn on a continued session forgets it, so the next turn starts fresh', async () => {
  const conv = 'conv-fail-1';
  const m1 = [{ role: 'user', content: 'first question here' }];
  const r1 = await turn({ conversationId: conv, messages: m1 }).p;
  const m2 = [...m1, { role: 'assistant', content: r1.content }, { role: 'user', content: 'second question' }];
  process.env.FAKE_OC_MODE = 'error';
  try {
    resetCalls();
    await assert.rejects(turn({ conversationId: conv, messages: m2 }).p);
    // The resumed attempt, then the retry without a model (the CLI refused the model).
    assert.ok(calls().every((c) => c.args.includes('--session')));
  } finally { delete process.env.FAKE_OC_MODE; }
  const entries = JSON.parse(fs.readFileSync(oc.sessionsFile(), 'utf8')).entries;
  assert.equal(entries[conv], undefined);
});

test('Stop: aborting the turn kills the OpenCode process', async () => {
  process.env.FAKE_OC_MODE = 'hang';
  const pidFile = path.join(SCRATCH, 'hang.pid');
  process.env.FAKE_OC_PID = pidFile;
  try {
    const ac = new AbortController();
    const { p } = turn({ signal: ac.signal });
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    ac.abort();
    await assert.rejects(p, (e) => e.name === 'AbortError');
    let alive = true;
    for (let i = 0; i < 200 && alive; i++) {
      try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch (_) { alive = false; }
    }
    assert.equal(alive, false, 'the fake opencode is gone');
  } finally { delete process.env.FAKE_OC_MODE; delete process.env.FAKE_OC_PID; }
});

// ---------------------------------------------------------------- models in the picker

test('probeCliModels(opencode): runs `opencode models --standalone` once, then answers from the cache', async () => {
  oc.clearModelsCache();
  resetCalls();
  const first = await cliRunner.probeCliModels('opencode', FAKE);
  assert.deepEqual(first.map((m) => m.id), ['opencode/default', 'opencode/anthropic/claude-sonnet-5-5', 'opencode/opencode/tinsel-alpha-free', 'opencode/nvidia/moonshotai/kimi-k3.1-pro']);
  assert.deepEqual(calls().map((c) => c.args), [['models', '--standalone']]);
  const again = await cliRunner.probeCliModels('opencode', FAKE);
  assert.equal(again.length, 4);
  assert.equal(calls().length, 1, 'the second call never starts OpenCode');
  assert.ok(fs.existsSync(oc.modelsCacheFile()), 'kept across restarts in AUTOBOT_HOME');

  // A stale list answers at once and refreshes in the background.
  const staleAt = Date.now() + 11 * 60 * 1000;
  const stale = await oc.listModels(FAKE, { now: staleAt });
  assert.equal(stale.length, 4);
  for (let i = 0; i < 100 && calls().length < 2; i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls().length, 2);
  // No binary: nothing, and no throw.
  assert.deepEqual(await cliRunner.probeCliModels('opencode', ''), []);
});

test('provider registry: OpenCode is a CLI family with the default row, signed in by `opencode auth list`', async () => {
  const po = require('../electron/provider-oauth');
  const p = po.provider('opencode');
  assert.equal(p.kind, 'cli');
  assert.equal(p.transport, 'cli');
  assert.deepEqual(p.models.map((m) => m.id), ['opencode/default']);
  assert.equal(po.provider('opencode-cli').id, 'opencode');
  const seen = [];
  const execCli = async (bin, args) => {
    seen.push(args.join(' '));
    return { ok: true, stdout: JSON.stringify([{ id: 'nvidia', name: 'Nvidia', connections: [{ type: 'credential', id: 'c', label: 'Nvidia', method: 'key' }] }]), stderr: '' };
  };
  const st = await po.probeCliAuthStatus('opencode', { execCli, resolveBin: async () => FAKE });
  assert.equal(st.loggedIn, true);
  assert.equal(st.label, 'OpenCode (nvidia)');
  assert.deepEqual(seen, ['auth list --format json --standalone']);
  const out = await po.probeCliAuthStatus('opencode', { execCli: async () => ({ ok: true, stdout: '[]', stderr: '' }), resolveBin: async () => FAKE, listOpenCodeModels: async () => [] });
  assert.equal(out.loggedIn, false);
  // Hand round 5 Dec 20:26: no stored credential, but OpenCode lists models (its free ones and the
  // providers in its opencode.json): it is ready, with no Sign in button.
  const cfg = await po.probeCliAuthStatus('opencode', { execCli: async () => ({ ok: true, stdout: '[]', stderr: '' }), resolveBin: async () => FAKE, listOpenCodeModels: async () => [{ id: 'opencode/mock/mock-frontier' }, { id: 'opencode/opencode/big-pickle' }] });
  assert.equal(cfg.loggedIn, true);
  assert.equal(cfg.label, 'OpenCode (free models and its configured providers)');
  const broken = await po.probeCliAuthStatus('opencode', { execCli: async () => ({ ok: true, stdout: '[]', stderr: '' }), resolveBin: async () => FAKE, listOpenCodeModels: async () => { throw new Error('boom'); } });
  assert.equal(broken.loggedIn, false, 'a failing model list never reads as signed in');
});

test('Sync CLIs reads OpenCode\'s model list afresh (hand round 5 Dec 20:25)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-oauth-models.js'), 'utf8');
  const h = src.slice(src.indexOf("ipcMain.handle('autobot:providerImport'"));
  assert.match(h.slice(0, 900), /require\('\.\.\/opencode-cli'\)\.clearModelsCache\(\)/);
});
