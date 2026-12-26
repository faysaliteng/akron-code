'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 38: one long-lived `codex app-server` thread per conversation instead of `codex exec`
// per turn; only the new message goes to the thread; a saved thread resumes after a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-as-'));
process.env.AUTOBOT_HOME = home;
const cas = require('../electron/codex-app-server');
const FAKE = path.join(__dirname, 'fixtures', 'fake-codex-app-server.js');
const LOG = path.join(home, 'calls.jsonl');
const spawnFake = (bin, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, env: { ...process.env, FAKE_CODEX_LOG: LOG } });
const calls = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// The fake app server writes its log line as it handles a request, which can land just after the
// turn resolves when the whole suite runs at once (seen 4 Dec): wait for the lines a check needs.
async function callsWhen(ok, ms = 3000) {
  const end = Date.now() + ms;
  let c = calls();
  while (!ok(c) && Date.now() < end) { await new Promise((r) => setTimeout(r, 25)); c = calls(); }
  return c;
}
test.after(() => { cas.disposeAll('test'); fs.rmSync(home, { recursive: true, force: true }); });

const base = { bin: '/fake/codex', env: process.env, cwd: home, provider: { model: 'gpt-5.6-luna' }, permissions: 'auto', spawnImpl: spawnFake };

test('first turn starts a thread with the instructions and the conversation; the next turn sends only the new message', async () => {
  const events = [];
  const m1 = [{ role: 'system', content: 'You are Akron.' }, { role: 'user', content: 'Create a.txt' }];
  const r1 = await cas.runTurn({ ...base, convId: 'c1', messages: m1, systemPrompt: 'You are Akron.', prompt: 'USER: Create a.txt', emit: (e) => events.push(e) });
  assert.equal(r1.content, 'Got: USER: Create a.txt');
  assert.deepEqual(r1.usage, { input_tokens: 20, output_tokens: 7, cache_read_input_tokens: 80, total_tokens: 107, context_tokens: 100 });
  assert.deepEqual(r1.cliEditedFiles, [path.join(home, 'a.txt')]);
  assert.equal(r1.codexThread.how, 'new');
  assert.ok(events.some((e) => e.type === 'tool_use' && e.name === 'Bash' && e.args.command === 'ls'));
  assert.ok(events.some((e) => e.type === 'toolResult' && e.result === 'a.txt' && !e.isError));
  assert.ok(events.some((e) => e.type === 'file_edit' && e.path === path.join(home, 'a.txt')));
  // Item 92 F15: every step the chat should draw comes as a 'tool' event, Codex's edits and Akron tools too.
  for (const [name, id] of [['Bash', 'c1'], ['Edit', 'f1'], ['mcp__akron__ext_browser', 'exec-m1']]) {
    assert.ok(events.some((e) => e.type === 'tool' && e.name === name && e.id === id), `a step row for ${name}`);
  }
  assert.deepEqual(events.find((e) => e.type === 'tool' && e.name === 'Edit').args, { files: ['a.txt'], file_path: 'a.txt' });
  assert.deepEqual(events.find((e) => e.type === 'tool' && e.id === 'exec-m1').args, { action: 'open_tab', url: 'https://docs.python.org' });
  assert.ok(events.some((e) => e.type === 'toolResult' && e.id === 'exec-m1' && /Opened tab 7/.test(e.result)));
  const start = calls().find((c) => c.method === 'thread/start');
  assert.equal(start.params.developerInstructions, 'You are Akron.');
  assert.equal(start.params.approvalPolicy, 'never');
  assert.equal(start.params.sandbox, 'workspace-write');
  assert.equal(start.params.model, 'gpt-5.6-luna');

  const m2 = [...m1, { role: 'assistant', content: r1.content }, { role: 'user', content: 'Now add b.txt' }];
  const r2 = await cas.runTurn({ ...base, convId: 'c1', messages: m2, systemPrompt: 'You are Akron.', prompt: 'whole history again' });
  assert.equal(r2.codexThread.how, 'live');
  const turns = calls().filter((c) => c.method === 'turn/start');
  assert.equal(turns.length, 2);
  assert.equal(turns[1].params.input[0].text, 'Now add b.txt', 'only the new message');
  assert.equal(new Set(calls().map((c) => c.pid)).size, 1, 'the same process');
  assert.equal(cas.stats().size, 1);
});

test('after the process is gone, the saved thread resumes with only the new message', async () => {
  const before = calls().length;
  const threadId = calls().find((c) => c.method === 'thread/start').params && JSON.parse(fs.readFileSync(cas.threadsFile(), 'utf8')).c1.threadId;
  cas.dispose('c1', 'restart');
  const hist = [{ role: 'user', content: 'Create a.txt' }, { role: 'assistant', content: 'Got: USER: Create a.txt' }, { role: 'user', content: 'Now add b.txt' }, { role: 'assistant', content: 'Got: Now add b.txt' }];
  const events = [];
  const r = await cas.runTurn({ ...base, convId: 'c1', messages: [...hist, { role: 'user', content: 'And c.txt' }], prompt: 'whole history', emit: (e) => events.push(e) });
  assert.equal(r.codexThread.how, 'resumed');
  const after = calls().slice(before);
  const resume = after.find((c) => c.method === 'thread/resume');
  assert.equal(resume.params.threadId, threadId);
  assert.equal(after.find((c) => c.method === 'turn/start').params.input[0].text, 'And c.txt');
  assert.ok(!after.some((c) => c.method === 'thread/start'));
  assert.ok(events.some((e) => e.type === 'notice' && /Resumed this chat's Codex thread/.test(e.text)));
});

test('another model or permission mode starts a fresh thread; plan mode is read-only', async () => {
  const before = calls().length;
  const r = await cas.runTurn({ ...base, convId: 'c1', permissions: 'plan', messages: [{ role: 'user', content: 'Look only' }], prompt: 'Look only' });
  assert.equal(r.codexThread.how, 'new');
  const st = calls().slice(before).find((c) => c.method === 'thread/start');
  assert.equal(st.params.sandbox, 'read-only');
  assert.equal(cas.sandboxFor('bypass'), 'danger-full-access');
});

test('the model list comes from Codex itself (the built-in list went stale)', async () => {
  const list = await cas.listModels({ bin: '/fake/codex', spawnImpl: spawnFake });
  assert.deepEqual(list, [{ id: 'gpt-6-luna', label: 'GPT-6-Luna', thinking: true, thinkingLevels: ['low', 'high'], recommended: true }], 'hidden models left out');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8'), /if \(id === 'chatgpt' \|\| id === 'codex'\) \{\n\s+if \(!bin\) return \[\];\n\s+try \{\n\s+return await require\('\.\/codex-app-server'\)\.listModels/);
});

test('a binary that cannot start falls back to codex exec', async () => {
  await assert.rejects(
    cas.runTurn({ ...base, convId: 'c9', messages: [{ role: 'user', content: 'x' }], prompt: 'x', spawnImpl: (b, a, o) => spawn(process.execPath, ['-e', 'process.exit(3)'], o) }),
    (e) => e.fallbackToExec === true,
  );
});

test('wired into runCliTurn for conversation turns, closed with the conversation and on quit', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /return await require\('\.\/codex-app-server'\)\.runTurn\(\{ convId: conversationId/);
  assert.match(src, /if \(!e \|\| !e\.fallbackToExec\) throw e;/);
  assert.match(src, /\(!workerTurn \|\| workerTurn === 'solo'\)/, 'ordinary coding turns (solo) use the thread; planner and team workers do not');
  assert.match(src, /codexClosed = require\('\.\/codex-app-server'\)\.dispose\(id, reason\)/);
  assert.match(src, /require\('\.\/codex-app-server'\)\.disposeAll\(reason\)/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'electron', 'codex-app-server.js'), 'utf8').replace(/^\/\/.*$/gm, ''), /startup-sign-out/);
});

test('item 45: a thread at 70% of its window is compacted by Codex between turns; the turns are saved and the model told where', async () => {
  const spawnFull = (bin, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, env: { ...process.env, FAKE_CODEX_LOG: LOG, FAKE_CODEX_WINDOW: '1000' } });
  const b = { ...base, spawnImpl: spawnFull };
  const before = calls().length;
  const m1 = [{ role: 'user', content: 'Read everything FILL' }];
  const r1 = await cas.runTurn({ ...b, convId: 'c45', messages: m1, prompt: 'Read everything FILL' });
  assert.equal(r1.codexThread.how, 'new');
  // The compaction starts right after the turn (750 of 1,000 tokens), without waiting for the next message.
  const live = cas._sessions.get('c45');
  assert.ok(live.compacting, 'compacting between turns');
  const seg = path.join(home, 'transcripts', 'c45', 'compaction', 'segment_001.md');
  assert.ok(fs.existsSync(seg), 'the turns so far are saved word for word');
  assert.match(fs.readFileSync(seg, 'utf8'), /Read everything FILL[\s\S]*Got: /);
  const events = [];
  const m2 = [...m1, { role: 'assistant', content: r1.content }, { role: 'user', content: 'Now the summary' }];
  const r2 = await cas.runTurn({ ...b, convId: 'c45', messages: m2, prompt: 'whole', emit: (e) => events.push(e) });
  assert.equal(r2.codexThread.how, 'live', 'the same thread after compaction');
  const after = (await callsWhen((c) => c.slice(before).filter((x) => x.method === 'turn/start').length >= 2)).slice(before);
  assert.equal(after.filter((c) => c.method === 'thread/compact/start').length, 1);
  const order = after.map((c) => c.method).filter((m) => m === 'thread/compact/start' || m === 'turn/start');
  assert.deepEqual(order, ['turn/start', 'thread/compact/start', 'turn/start'], 'compaction finished before the next turn');
  const sent = after.filter((c) => c.method === 'turn/start')[1].params.input[0].text;
  assert.match(sent, /^<note>Codex compacted this chat's earlier turns[\s\S]*segment_001\.md[\s\S]*<\/note>\n\nNow the summary$/);
  assert.ok(events.some((e) => e.type === 'notice' && /Codex compacted this chat's thread between turns \(it held 75% of the model's window\)/.test(e.text)));
  // Told once: the third turn carries no note. A thread under 70% is not compacted.
  const r3 = await cas.runTurn({ ...b, convId: 'c45', messages: [...m2, { role: 'assistant', content: r2.content }, { role: 'user', content: 'ok' }], prompt: 'x' });
  assert.equal(r3.codexThread.how, 'live');
  const all = (await callsWhen((c) => c.slice(before).filter((x) => x.method === 'turn/start').length >= 3)).slice(before);
  assert.equal(all.filter((c) => c.method === 'turn/start')[2].params.input[0].text, 'ok');
  assert.equal(all.filter((c) => c.method === 'thread/compact/start').length, 1);
});

test('item 45: the newest message\'s pictures go to the thread as local images', async () => {
  const before = calls().length;
  await cas.runTurn({ ...base, convId: 'c46', messages: [{ role: 'user', content: 'look [Image: /tmp/x.png]' }], prompt: 'look [Image: /tmp/x.png]', images: ['/tmp/x.png'] });
  const ts = calls().slice(before).find((c) => c.method === 'turn/start');
  assert.deepEqual(ts.params.input.slice(1), [{ type: 'localImage', path: '/tmp/x.png' }]);
});

test('a Codex process killed mid-turn fails the turn instead of hanging or succeeding', async () => {
  const r = cas.runTurn({ ...base, convId: 'c-die', messages: [{ role: 'user', content: 'DIE now' }], prompt: 'DIE now' });
  await assert.rejects(r, (e) => {
    assert.match(e.message, /The Codex process stopped before finishing \(signal SIGKILL\)/);
    assert.equal(e.cliStopped.signal, 'SIGKILL');
    assert.equal(e.partialReply, 'Working on it');
    return true;
  });
  assert.ok(!cas.stats().entries.some((x) => x.convId === 'c-die'), 'the dead session is gone');
});
