'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 25 Dec 2026: the programs that run a chat (Codex, Claude Code, Kimi Code, Gemini CLI) replaced by made-up ones that
// answer badly. Each test fails without its repair.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt67-'));
process.env.AUTOBOT_HOME = home;
process.env.AKRON_ISOLATE_RUNTIMES = '1';
const LOG = path.join(home, 'calls.jsonl');
const cli = require('../electron/cli-runner');
const cas = require('../electron/codex-app-server');
const notices = require('../electron/cli-notices');
const errors = require('../electron/cli-errors');
const newest = require('../electron/codex-newest');
const FAKE = path.join(__dirname, 'fixtures', 'fake-codex-moods.js');
test.after(() => { cli.disposeAllCliSessions(); fs.rmSync(home, { recursive: true, force: true }); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (_) { return []; } };
const spawnMood = (mood) => (bin, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, env: { ...process.env, FAKE_CODEX_LOG: LOG, FAKE_CODEX_MOOD: mood } });
let chats = 0;
/** One Codex turn through runCliTurn; with `chat` on the app-server, without it on `codex exec`. */
async function codexTurn(mood, { chat = `h67-${++chats}`, model = 'gpt-old', text = 'hello', messages, signal, more = {} } = {}) {
  const events = [];
  let shown = '';
  try { fs.unlinkSync(LOG); } catch (_) {}
  const out = { events };
  try {
    out.res = await cli.runCliTurn({
      provider: { cliMode: true, cliKind: 'chatgpt', model }, messages: messages || [{ role: 'user', content: text }], cwd: home,
      resolveBin: () => FAKE, spawnImpl: spawnMood(mood), forceWarmPool: Boolean(chat), conversationId: chat, signal,
      emit: (e) => events.push(e), onDelta: (t, thinking) => { if (!thinking) shown += t; }, ...more,
    });
  } catch (e) { out.err = e; }
  out.shown = shown;
  out.notices = events.filter((e) => e.type === 'notice').map((e) => e.text);
  out.steps = events.filter((e) => e.type === 'tool');
  return out;
}
/** One turn of a program that only prints: `lines` (objects or raw text) on its stdout. */
async function printed(kind, lines, { code = 0, stderr = '' } = {}) {
  const events = [];
  let shown = '';
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { write() {}, end() {}, on() {} }, kill() {}, pid: 0 });
  setImmediate(() => {
    for (const l of lines) child.stdout.emit('data', Buffer.from((typeof l === 'string' ? l : JSON.stringify(l)) + '\n'));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    setImmediate(() => child.emit('close', code));
  });
  const out = { events };
  try {
    out.res = await cli.runCliTurn({ provider: { cliMode: true, cliKind: kind, model: 'm' }, messages: [{ role: 'user', content: 'hello' }], cwd: home, resolveBin: () => '/opt/fake/program', spawnImpl: () => child, emit: (e) => events.push(e), onDelta: (t, th) => { if (!th) shown += t; } });
  } catch (e) { out.err = e; }
  out.shown = shown;
  return out;
}

// ---- which Codex runs --------------------------------------------------------------------------------------
test('Codex: the newer program inside OpenAI\'s VS Code extension runs instead of an old one', async () => {
  const h = path.join(home, 'editor-home');
  const put = (...p) => { const f = path.join(h, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const old = put('bin', exe);
  const ext1 = put('.vscode', 'extensions', 'openai.chatgpt-26.1-x64', 'bin', 'any', exe);
  const ext2 = put('.cursor', 'extensions', 'openai.chatgpt-26.9-x64', 'bin', 'any', exe);
  const broken = put('.vscode', 'extensions', 'openai.chatgpt-27.0-x64', 'bin', 'other-machine', exe);
  put('.vscode', 'extensions', 'someone.else-1', 'bin', 'any', exe);
  const V = { [old]: '0.135.0', [ext1]: '0.170.0', [ext2]: '0.180.0-alpha.5.1', [broken]: '' };
  const pick = (found, v = V) => newest.newestCodex(found, { home: h, version: async (f) => v[f] });
  const found = { kind: 'chatgpt', bin: old, cliId: 'codex', source: 'system' };
  assert.deepEqual(await pick(found), { ...found, bin: ext2, source: 'editor', version: '0.180.0-alpha.5.1' });
  assert.equal((await pick(found, { ...V, [old]: '0.180.0' })).bin, old, 'the finished version is newer than its trial version');
  assert.equal((await pick({ ...found, bin: 'codex', source: 'missing' })).bin, ext2, 'no other Codex on the computer');
  assert.equal((await newest.newestCodex(found, { home: path.join(home, 'none') })).bin, old);
});

test('Codex: every part of Akron that looks for it gets the newest one, other programs are left alone', { skip: process.platform === 'win32' }, async () => {
  const h = path.join(home, 'editor-home-2');
  const put = (v, ...p) => { const f = path.join(h, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `#!/bin/sh\necho "codex-cli ${v}"\n`, { mode: 0o755 }); return f; };
  const old = put('0.135.0', 'bin', 'codex');
  const ext = put('0.180.0', '.vscode', 'extensions', 'openai.chatgpt-26.1-x64', 'bin', 'any', 'codex');
  const r = await cli.resolveCliBinary({ cliKind: 'chatgpt', cliBin: old }, { editorHome: h });
  assert.equal(r.bin, ext);
  assert.equal((await cli.resolveCliBinary({ cliKind: 'grok', cliBin: old }, { editorHome: h })).bin, old);
});

// ---- a model that the plan does not have ------------------------------------------------------------------------
for (const chat of ['h67-refused', '']) {
  test(`Codex ${chat ? 'chat' : 'exec'}: a refused model is said in words and one from Codex's own list answers`, async () => {
    const r = await codexTurn('refuses', { chat, more: chat ? {} : { forceWarmPool: true } });
    assert.equal(r.err, undefined, r.err && r.err.message);
    assert.match(r.res.content, chat ? /^gpt-new answers$/ : /All done\.$/);
    assert.equal(r.res.model, 'gpt-new');
    assert.deepEqual(r.notices.filter((t) => /list answers/.test(t)), ['Codex does not offer "gpt-old" to your account, so GPT-New from Codex\'s own list answers. You can choose it in the model menu.']);
    const moved = r.events.find((e) => e.type === 'provider_rescued');
    assert.deepEqual([moved.from, moved.to], ['gpt-old', 'gpt-new']);
    // The next message does not ask for the refused model again, and says nothing twice.
    const again = await codexTurn('refuses', { chat, more: chat ? {} : { forceWarmPool: true } });
    assert.equal(again.res.model, 'gpt-new');
    assert.ok(!calls().some((c) => c.model === 'gpt-old' || c.exec === 'gpt-old'));
    if (chat) assert.deepEqual(again.notices, []);
  });
}

test('Codex: with no other model in its list the error is a sentence, not JSON', async () => {
  const r = await codexTurn('refuses,one-model', { chat: 'h67-one', more: { resolveBin: () => `${FAKE}?one` } });
  assert.ok(r.err);
  assert.equal(r.err.message, 'Codex does not offer "gpt-old" to your account, and its own list names no other model that answers.');
});

test('Codex: "requires a newer version of Codex" updates it, and a model it knows answers when that did not help', async () => {
  let updates = 0;
  const r = await codexTurn('too-old', { more: { selfHealUpdate: async () => { updates += 1; }, resolveBin: () => `${FAKE}?old` } });
  assert.equal(updates, 1);
  assert.equal(r.res && r.res.model, 'gpt-new', r.err && r.err.message);
  assert.ok(r.notices.some((t) => /^Updating Codex automatically \(this version is too old\)/.test(t)));
  assert.ok(r.notices.some((t) => /^This Codex is too old for "gpt-old", so GPT-New/.test(t)));
});

// ---- limit and sign-in ------------------------------------------------------------------------------------
test('Codex chat: a spent plan and a lost sign-in are known as what they are', async () => {
  const lim = (await codexTurn('limit')).err;
  assert.equal(lim.status, 429);
  assert.equal(lim.subscriptionLimit, true);
  assert.equal(new Date(lim.resetAtMs).getHours() * 60 + new Date(lim.resetAtMs).getMinutes(), 17 * 60 + 5);
  const out = (await codexTurn('signed-out')).err;
  assert.equal(out.status, 401);
  assert.equal(out.code, 'provider_needs_signin');
});

test('the time in Codex\'s limit message is read, today and on another day', () => {
  const now = new Date(2026, 11, 25, 13, 0).getTime();
  assert.equal(notices.parseResetMs('… or try again at 5:05 PM.', now), new Date(2026, 11, 25, 17, 5).getTime());
  assert.equal(notices.parseResetMs('… or try again at Dec 28th, 2026 5:05 PM.', now), new Date(2026, 11, 28, 17, 5).getTime());
  assert.equal(notices.parseResetMs('… or try again at Jan 2nd, 2027 9:00 AM.', now), new Date(2027, 0, 2, 9, 0).getTime());
  assert.equal(notices.parseResetMs('try again later', now), 0);
});

test('an error out of its JSON and without colour codes', () => {
  assert.deepEqual(errors.plainError('\u001b[31mError:\u001b[0m {"status":400,"error":{"message":"No such model"}}'), { text: 'Error: No such model', status: 400 });
  assert.deepEqual(errors.plainError('{"detail":"Not allowed"}'), { text: 'Not allowed', status: 0 });
  assert.deepEqual(errors.plainError('at foo { bar }'), { text: 'at foo { bar }', status: 0 });
});

test('Claude Code: "Please run /login" asks for the sign-in', async () => {
  const r = await printed('claude', [{ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login' }], { code: 1 });
  assert.equal(r.err.code, 'provider_needs_signin');
});

test('Claude Code: an answer paid from extra usage counts, a plain limit still stops', async () => {
  const lines = (over) => [
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600, ...over } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'The answer.' } } },
    { type: 'result', subtype: 'success', result: 'The answer.' },
  ];
  const paid = await printed('claude', lines({ overageStatus: 'allowed', isUsingOverage: true }));
  assert.equal(paid.err, undefined, paid.err && paid.err.message);
  assert.equal(paid.res.content, 'The answer.');
  assert.equal((await printed('claude', lines({ isUsingOverage: false }))).err.status, 429);
});

// ---- what is shown ----------------------------------------------------------------------------------------
test('codex exec: paragraphs, searches, edits and tool results as on the app-server', async () => {
  const r = await codexTurn('', { chat: '', model: 'gpt-side' });
  assert.equal(r.res.content, 'First I look.\n\nAll done.');
  assert.equal(r.shown, r.res.content, 'the screen shows what is saved');
  assert.equal(r.steps.filter((e) => e.name === 'WebSearch').pop().args.query, 'weather in Paris');
  assert.deepEqual(r.steps.find((e) => e.name === 'Edit').args.files, ['a.txt', 'b.txt']);
  assert.deepEqual(r.res.cliEditedFiles.sort(), [path.join(home, 'a.txt'), path.join(home, 'b.txt')]);
  const done = r.events.filter((e) => e.type === 'toolResult');
  assert.deepEqual(done.map((e) => e.id), ['2', '3', '4'], 'every step ends');
  assert.equal(done[2].result, 'hi there');
});

test('codex exec: "Reconnecting…" on the way does not fail a turn that Codex finished', async () => {
  const r = await codexTurn('reconnects', { chat: '', model: 'gpt-side' });
  assert.equal(r.err, undefined, r.err && r.err.message);
  assert.match(r.res.content, /All done\.$/);
});

test('Codex chat: a web search ends and says what was searched', async () => {
  const r = await codexTurn('', { model: 'gpt-side' });
  assert.equal(r.steps.filter((e) => e.name === 'WebSearch').pop().args.query, 'weather in Paris');
  assert.ok(r.events.some((e) => e.type === 'toolResult' && e.name === 'WebSearch'));
});

test('Kimi Code: a step ends with its result, and what follows is a new paragraph', async () => {
  const r = await printed('kimi', [
    { role: 'assistant', content: 'I run it.', tool_calls: [{ type: 'function', id: 'tc1', function: { name: 'WriteFile', arguments: '{"path":"a.txt"}' } }] },
    { role: 'tool', tool_call_id: 'tc1', content: [{ type: 'text', text: 'written' }] },
    { role: 'assistant', content: 'There is a.txt.' },
  ]);
  assert.equal(r.res.content, 'I run it.\n\nThere is a.txt.');
  assert.equal(r.shown, r.res.content);
  const done = r.events.find((e) => e.type === 'toolResult');
  assert.deepEqual([done.id, done.name, done.result], ['tc1', 'WriteFile', 'written']);
});

test('Gemini CLI: its steps have a name and an end, and a warning does not fail the turn', async () => {
  const r = await printed('gemini', [
    { type: 'init', session_id: 'x', model: 'gemini-3' },
    { type: 'tool_use', tool_name: 'run_shell_command', tool_id: 'b1', parameters: { command: 'ls' } },
    { type: 'tool_result', tool_id: 'b1', status: 'success', output: 'a.txt' },
    { type: 'error', severity: 'warning', message: 'Loop detected' },
    { type: 'message', role: 'assistant', content: 'There is a.txt.', delta: true },
    { type: 'result', status: 'success', stats: { input_tokens: 3, output_tokens: 2 } },
  ]);
  assert.equal(r.err, undefined, r.err && r.err.message);
  assert.equal(r.res.content, 'There is a.txt.');
  const step = r.events.find((e) => e.type === 'tool');
  assert.deepEqual([step.id, step.name, step.args.command], ['b1', 'run_shell_command', 'ls']);
  assert.equal(r.events.find((e) => e.type === 'toolResult').result, 'a.txt');
});

test('a foreign line on the output is not part of the answer; alone it is the reason for the failure', async () => {
  const r = await printed('claude', ['npm warn something', { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } }, 'another line', { type: 'result', subtype: 'success', result: 'Hello' }]);
  assert.equal(r.res.content, 'Hello');
  assert.equal(r.shown, 'Hello');
  assert.match((await printed('claude', ['error: unknown option --foo'], { code: 1 })).err.message, /unknown option --foo/);
  assert.equal((await printed('claude', ['Just words'])).res.content, 'Just words');
});

// ---- Stop, and the message after it -----------------------------------------------------------------------
test('Codex chat: Stop counts at once while Codex hangs at its start', async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const t0 = Date.now();
  const r = await codexTurn('hangs-at-start', { model: 'gpt-side', signal: ac.signal });
  assert.equal(r.err.name, 'AbortError');
  assert.ok(Date.now() - t0 < 10000, 'not after the 30 s that a start may take');
  assert.deepEqual(r.notices, [], 'nothing about codex exec');
});

test('Codex chat: a stopped turn that ends late does not break the next message\'s answer', async () => {
  const ac = new AbortController();
  const first = codexTurn('stubborn', { chat: 'h67-stop', model: 'gpt-side', text: 'SLOW', signal: ac.signal });
  const end = Date.now() + 15000;
  while (!calls().some((c) => c.method === 'turn/start') && Date.now() < end) await sleep(50);
  await sleep(200);
  ac.abort();
  await sleep(50);
  const second = await codexTurn('', { chat: 'h67-stop', model: 'gpt-side', messages: [{ role: 'user', content: 'SLOW' }, { role: 'assistant', content: 'tick' }, { role: 'user', content: 'LATER' }] });
  assert.equal((await first).err.name, 'AbortError');
  assert.equal(second.err, undefined, second.err && second.err.message);
  assert.match(second.res.content, / 55 $/);
  assert.equal(cas.stats().entries.filter((e) => e.convId === 'h67-stop').length, 1);
});

// ---- Claude Code: a session that is gone ------------------------------------------------------------------
for (const [how, gone] of [['on stderr', "process.stderr.write('No conversation found with session ID: ' + args[at + 1] + '\\n'); process.exit(1);"],
  ['as a result line', "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID: ' + args[at + 1]], session_id: 'x' }) + '\\n', () => setTimeout(() => process.exit(1), 50)); return;"]]) test(`Claude Code chat: a session that cannot be resumed (${how}) is answered afresh with the whole chat`, async () => {
  const chat = `h67-gone-${how.length}`;
  const seen = path.join(home, `${chat}.jsonl`);
  const fake = path.join(home, `${chat}.js`);
  fs.writeFileSync(fake, `
    const fs = require('fs'); const args = process.argv.slice(2);
    const at = args.indexOf('--resume');
    if (at >= 0) { fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ resume: args[at + 1] }) + '\\n'); ${gone} }
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    let b = '';
    process.stdin.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\\n')) >= 0) { const l = b.slice(0, i); b = b.slice(i + 1); if (!l.trim()) continue;
      const c = JSON.parse(l).message.content; const text = typeof c === 'string' ? c : c.map((p) => p.text || '').join('');
      fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ text }) + '\\n');
      const say = /what number/.test(text) ? 'It was 4817.' : 'Noted, I keep the number in mind.';
      out({ type: 'system', subtype: 'init', session_id: 'sess-gone' });
      out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: say } } });
      out({ type: 'result', subtype: 'success', result: say, session_id: 'sess-gone' }); } });
    process.stdin.on('end', () => process.exit(0));`);
  const turn = async (messages) => {
    const notices = [];
    const res = await cli.runCliTurn({ provider: { transport: 'cli', cliMode: true, cliKind: 'claude', model: 'claude-haiku-5-5' }, messages, cwd: home, permissions: 'auto', conversationId: chat, forceWarmPool: true,
      resolveBin: () => fake, spawnImpl: (bin, args, opts) => spawn(process.execPath, [fake, ...args], opts), emit: (e) => { if (e.type === 'notice') notices.push(e.text); }, onDelta: () => {} });
    return { ...res, notices };
  };
  const first = [{ role: 'user', content: 'Remember the number 4817 for me.' }];
  const a = await turn(first);
  cli.disposeAllCliSessions(); // Akron was closed and opened again
  const b = await turn([...first, { role: 'assistant', content: a.content }, { role: 'user', content: 'what number was it?' }]);
  assert.equal(b.content, 'It was 4817.');
  const rows = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.resume || 'new'), ['new', 'sess-gone', 'new'], 'resumed once, then afresh');
  assert.match(rows[2].text, /4817[^]*what number was it/, 'with everything said before');
  assert.deepEqual(b.notices.filter((n) => /only your new message/.test(n)), [], 'nothing untrue about what was sent');
});

// ---- a program that says nothing, and OpenCode ---------------------------------------------------------------
test('a program that ends without a word is said to have done so, not shown as an empty answer', async () => {
  for (const kind of ['claude', 'grok', 'opencode', 'cursor']) assert.match(String((await printed(kind, [])).err), /ended without an answer/, kind);
  const thought = await printed('opencode', [{ type: 'step_start', sessionID: 'ses_abcdef12', part: {} }, { type: 'reasoning', sessionID: 'ses_abcdef12', part: { text: 'Hm' } }]);
  assert.match(String(thought.err), /OpenCode ended without an answer/);
  const did = await printed('opencode', [{ type: 'tool_use', sessionID: 'ses_abcdef12', part: { id: 'p1', tool: 'write', state: { status: 'completed', input: { path: '/x/a.txt' }, output: 'ok' } } }, { type: 'step_finish', sessionID: 'ses_abcdef12', part: { reason: 'stop' } }]);
  assert.equal(did.err, undefined, 'work without words is a finished turn');
});

test('OpenCode chat: a session deleted in OpenCode is answered afresh with the whole chat', async () => {
  const oc = require('../electron/opencode-cli');
  const old = [{ role: 'user', content: 'Remember the number 4817 for me.' }, { role: 'assistant', content: 'Noted, I keep it in mind.' }];
  oc.recordSession('h67-oc', { sessionId: 'ses_deleted12', cwd: home, history: old });
  const runs = [];
  const spawnImpl = (bin, args) => {
    runs.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { write() {}, end() {}, on() {} }, kill() {}, pid: 0 });
    setImmediate(() => {
      if (args.includes('--session')) { child.stderr.emit('data', Buffer.from('\u001b[91m\u001b[1mError: \u001b[0mSession not found\n')); child.emit('close', 1); return; }
      for (const l of [{ type: 'text', sessionID: 'ses_fresh1234', part: { id: 'a', text: 'It was 4817.' } }, { type: 'step_finish', sessionID: 'ses_fresh1234', part: { reason: 'stop' } }]) child.stdout.emit('data', Buffer.from(JSON.stringify(l) + '\n'));
      child.emit('close', 0);
    });
    return child;
  };
  const r = await cli.runCliTurn({ provider: { cliMode: true, cliKind: 'opencode', model: 'opencode/default' }, messages: [...old, { role: 'user', content: 'what number was it?' }], cwd: home, conversationId: 'h67-oc', resolveBin: () => '/opt/fake/opencode', spawnImpl, emit: () => {}, onDelta: () => {} });
  assert.equal(r.content, 'It was 4817.');
  assert.equal(runs.length, 2);
  assert.ok(!runs[0].at(-1).includes('4817'), 'the session had it');
  assert.ok(runs[1].at(-1).includes('4817') && !runs[1].includes('--session'), 'afresh, with everything said before');
  assert.equal(oc.planResume('h67-oc', { cwd: home, incoming: [...old, { role: 'user', content: 'what number was it?' }, { role: 'assistant', content: 'It was 4817.' }, { role: 'user', content: 'thanks' }] }).sessionId, 'ses_fresh1234');
});

// ---- Copilot ------------------------------------------------------------------------------------------------
test('Copilot: a step ends with its result, each message is a paragraph, a message without pieces is not lost, a helper\'s words are not the answer', async () => {
  const e = (type, data) => ({ type, data });
  const r = await printed('copilot', [
    e('assistant.message_delta', { messageId: 'm1', deltaContent: 'I look ' }), e('assistant.message_delta', { messageId: 'm1', deltaContent: 'at it.' }),
    e('assistant.message', { messageId: 'm1', content: 'I look at it.', toolRequests: [{ toolCallId: 't1', name: 'view', arguments: { path: '/x/a.txt' } }, { toolCallId: 't2', name: 'bash', arguments: { command: 'nope' } }] }),
    e('tool.execution_complete', { toolCallId: 't1', success: true, result: { content: 'hello', detailedContent: 'diff' } }),
    e('tool.execution_complete', { toolCallId: 't2', success: false, error: { message: 'nope: not found' } }),
    e('assistant.message', { messageId: 's1', parentToolCallId: 't9', content: 'A helper speaks.', toolRequests: [] }),
    e('assistant.message', { messageId: 'm2', content: 'It says hello.', toolRequests: [] }),
  ]);
  assert.equal(r.err, undefined, r.err && r.err.message);
  assert.equal(r.res.content, 'I look at it.\n\nIt says hello.');
  assert.equal(r.shown, r.res.content);
  assert.deepEqual(r.events.filter((x) => x.type === 'toolResult').map((x) => [x.id, x.name, x.result, x.isError]), [['t1', 'view', 'hello', false], ['t2', 'bash', 'nope: not found', true]]);
  assert.match(String((await printed('copilot', [e('session.error', { errorType: 'quota', message: 'You have no premium requests left' })], { code: 1 })).err), /no premium requests left/);
});

test('Copilot kept ready (ACP): paragraphs and tool results as text', async () => {
  const bin = path.join(home, 'fake-copilot');
  fs.writeFileSync(bin, `#!/usr/bin/env node
    const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
    const up = (update) => out({ method: 'session/update', params: { sessionId: 's', update } });
    const say = (text) => up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const q = JSON.parse(l);
      if (q.method === 'initialize') out({ id: q.id, result: { protocolVersion: 1 } });
      if (q.method === 'session/new') out({ id: q.id, result: { sessionId: 's' } });
      if (q.method === 'session/prompt') { say('I look '); say('at it.'); up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read a.txt', rawInput: {} });
        up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { content: 'hello' } });
        up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }] });
        say('It says hello.'); out({ id: q.id, result: { stopReason: 'end_turn' } }); } });`, { mode: 0o755 });
  const provider = { id: 'copilot', kind: 'cli', model: 'copilot-auto' };
  const runtimes = { resolve: async () => ({ bin, source: 'installed' }) };
  const warm = await cli.warmCliWorker(provider, { cwd: home, forceWarmPool: true, runtimes });
  await warm.acpReadyPromise;
  const events = [];
  const res = await cli.runCliTurn({ provider, messages: [{ role: 'user', content: 'look' }], cwd: home, forceWarmPool: true, runtimes, emit: (x) => events.push(x), onDelta: () => {} });
  await sleep(50);
  cli.clearWarmCliPool();
  assert.equal(res.content, 'I look at it.\n\nIt says hello.');
  assert.deepEqual(events.filter((x) => x.type === 'toolResult').map((x) => x.result), ['hello', 'hi']);
});

// ---- the end of a turn ----------------------------------------------------------------------------------------
test('only the user\'s Stop reads as stopped; a dropped connection or a crash is an error with its reason', () => {
  const on = new AbortController(); on.abort();
  const off = new AbortController().signal;
  assert.equal(errors.wasStopped(new Error('LLM 502'), on.signal), true);
  assert.equal(errors.wasStopped(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }), off), true);
  assert.equal(errors.wasStopped(new Error('aborted'), off), true);
  for (const m of ['read ECONNABORTED', 'The Grok CLI process stopped before finishing (exit code 134): Aborted (core dumped)', 'The operation was aborted due to timeout', '']) assert.equal(errors.wasStopped(new Error(m), off), false, m);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8'), /const aborted = require\('\.\/cli-errors'\)\.wasStopped\(e, ac\.signal\);/);
});

// ---- models with a key (agent-loop.js) ------------------------------------------------------------------------
async function keyTurn(chunks) {
  const http = require('node:http');
  const srv = http.createServer((q, res) => { q.resume(); q.on('end', () => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [content, finish] of chunks) res.write(`data: ${JSON.stringify({ id: 'x', choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: finish || null }] })}\n\n`); res.end('data: [DONE]\n\n'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const notices = [];
  let shown = '';
  try {
    const rows = await require('../electron/llm').runAgent({ provider: { id: 'p', name: 'Local', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'test-key', model: 'made-up-1' }, messages: [{ role: 'user', content: 'Explain in one line what this project folder is for' }], cwd: home, turnStart: true, maxSteps: 3, permissionMode: 'auto', approveTool: async () => true, emit: (e) => { if (e.type === 'delta') shown += e.text; if (e.type === 'notice') notices.push(e.text); } });
    return { answer: rows.at(-1).content, shown, notices };
  } finally { srv.closeAllConnections(); srv.close(); }
}
test('a model with a key: an empty or filtered reply is said in a sentence, never an empty answer', async () => {
  const empty = await keyTurn([['', 'stop']]);
  assert.equal(empty.answer, 'made-up-1 sent back an empty reply. Send the message again, or choose another model.');
  assert.equal(empty.shown, empty.answer, 'the chat and the saved reply say the same');
  assert.match((await keyTurn([['', 'content_filter']])).answer, /content filter stopped made-up-1 before it wrote anything/);
  const half = await keyTurn([['The first half', ''], ['', 'content_filter']]);
  assert.equal(half.answer, 'The first half');
  assert.ok(half.notices.some((n) => /content filter stopped made-up-1 here/.test(n)));
  const fine = await keyTurn([['All good.', 'stop']]);
  assert.deepEqual([fine.answer, fine.notices.filter((n) => /filter|empty/.test(n))], ['All good.', []]);
});

test('a reply that is dropped within seconds each time is not explained with a limit of 60 seconds', () => {
  const { giveUpError } = require('../electron/reply-cut');
  const p = { baseURL: 'https://api.example.com/v1' };
  assert.match(giveUpError({ replyCut: { elapsedMs: 200 } }, p, 0).message, /^api\.example\.com closed the connection 4 times before the reply was finished\./);
  assert.match(giveUpError({ replyCut: { elapsedMs: 61000 } }, p, 0).message, /ends every reply after about 61 seconds/);
  assert.match(giveUpError({ replyCut: { elapsedMs: 200 } }, p, 60).message, /ends every reply after about 60 seconds/);
});
