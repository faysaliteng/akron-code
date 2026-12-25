'use strict';
require('./helpers/seal-home');
// Owner, 7 Dec 2026: "what is the update?" sent mid-work got no answer ("but at least it suppose to reply
// right?"; "any model i choose even orcastrator or swarm mode i should get answer in the middle of work").
// Akron answers every note at once itself, in every mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createBusyReply, isStatusQuestion, stepLabel } = require('../electron/busy-reply');

const agyCmd = 'DIR="/srv/models/Qwen4/UD-IQ2_S"\nF1="q-00001.gguf"\n\ncurl -L -C - --fail \\\n  -o "$DIR/$F1" "https://h/$F1" &\nwait';
const mk = () => { const sent = []; let t = 1000; const b = createBusyReply({ emit: (e) => sent.push(e), now: () => t }); return { b, sent, tick: (ms) => { t += ms; } }; };

test('status questions are recognised; instructions are not', () => {
  for (const q of ['what is the update?', 'status?', 'any progress', 'how long left?', 'are you stuck?', "what's happening", 'what is the team doing?', '?']) assert.ok(isStatusQuestion(q), q);
  for (const q of ['use the 4-bit file instead', 'also add a README', '']) assert.ok(!isStatusQuestion(q), q);
});

test('the step label skips VAR=value lines and names the real command', () => {
  assert.equal(stepLabel('run_command', { CommandLine: agyCmd }), 'running `curl -L -C - --fail`');
  assert.equal(stepLabel('Read', { file_path: 'src/a.js' }), 'Read src/a.js');
});

test('a CLI model in one long step (the owner\'s agy download): status, growth, latest sentence, when it reads', () => {
  const { b, sent, tick } = mk();
  b.see({ type: 'delta', text: 'Downloading both files in parallel.\n' });
  b.see({ type: 'tool', id: 'a', name: 'Read', args: { file_path: 'x' } });
  b.see({ type: 'toolResult', id: 'a' });
  b.see({ type: 'tool', id: 'c', name: 'run_command', args: { CommandLine: agyCmd } });
  tick(37 * 60000 + 5000);
  b.see({ type: 'toolStream', id: 'c', phase: 'quiet', note: 'No output for 37m · UD-IQ2_S 6.70 GB, +3.9 MB/s' });
  const text = b.reply('what is the update?');
  assert.match(text, /^Working on: running `curl -L -C - --fail`, for 37m 5s\. Right now: UD-IQ2_S 6\.70 GB, \+3\.9 MB\/s\./);
  assert.match(text, /Latest from the agent: "Downloading both files in parallel\."/);
  assert.match(text, /1 step done so far\./);
  assert.match(text, /runs the whole job in one go, so it reads your note when the job ends; press Stop/);
  assert.deepEqual(sent, [{ type: 'busyReply', text }]);
  assert.match(b.reply('use the 4-bit file'), /^Working on: .* Got your note\. This model runs the whole job/);
});

test('a short step gets an answer too, and Akron\'s own loop reads it at its next step', () => {
  const { b, tick } = mk();
  b.see({ type: 'tool', id: 'k', name: 'Bash', args: {}, mode: 'auto' });
  b.see({ type: 'tool', id: 'k', name: 'Bash', args: { command: 'npm test' }, mode: 'auto' });
  tick(3000);
  const text = b.reply('status?');
  assert.match(text, /^Working on: running `npm test`, for 3s\./, 'the command arrives after the step starts (Claude Code): named, not "Bash"');
  assert.match(text, /The agent reads your note at its next step\.$/);
  b.see({ type: 'toolResult', id: 'k' });
  tick(2000);
  assert.match(b.reply('status?'), /^Working, 5s into this turn\. 1 step done so far\./, 'between steps: still an answer');
  b.see({ type: 'done' });
  assert.equal(b.reply('status?'), '', 'the turn ended: the agent answers itself');
});

test('Swarm / orchestrator: every team member and what it is doing', () => {
  const { b, tick } = mk();
  b.see({ type: 'subagent', id: 'supervisor', name: 'Supervisor', status: 'running', role: 'supervisor' });
  b.see({ type: 'subagent', id: 'w1', name: 'Builder', status: 'running', role: 'worker', jobRole: 'backend' });
  b.see({ type: 'subagent', id: 'w2', name: 'Tester', status: 'queued', role: 'worker' });
  b.see({ type: 'subagent', id: 'w3', name: 'Docs', status: 'done', role: 'worker' });
  b.see({ type: 'tool', id: 't1', name: 'Bash', args: { command: 'npm test' }, subagent: 'Builder', agentId: 'w1' });
  tick(65000);
  const text = b.reply('what is the team doing?');
  assert.match(text, /Team: Supervisor \(supervisor\): running; Builder \(backend\): running `npm test` \(1m 5s\); Tester: queued\./);
  assert.ok(!/Docs/.test(text), 'a finished member is left out');
  assert.match(text, /The team hears your note now; the Supervisor takes it at its next step\.$/);
});

test('every steer path answers, and the chat shows the answer', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const main = read('electron', 'main.js');
  assert.match(main, /runEntry\.busy = require\('\.\/busy-reply'\)\.createBusyReply\(/);
  assert.match(main, /if \(runEntry\.busy\) runEntry\.busy\.see\(evt\);/);
  assert.match(main, /if \(note && entry\.busy\) \{ try \{ entry\.busy\.reply\(note\); \} catch \(_\) \{\} \}/);
  const steer = read('electron', 'ipc', 'ipc-steer.js');
  assert.equal((steer.match(/entry\.busy\.reply\(note(, \{ member: true \})?\)/g) || []).length, 2, 'the chat agent and a single team member');
  const hook = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(hook, /case 'busyReply':/);
  assert.match(hook, /> \*\*Akron:\*\* /);
});

// Owner, 7 Dec 2026: "i typed update? you check and confirm that the whole system is enterprise level and
// user friendly. same like calude app. so user will not think like anything stuck".
test('a message sent with plain Enter (queued) is answered at once and says it is queued', () => {
  const { b, tick } = mk();
  b.see({ type: 'tool', id: 'c1', name: 'Bash', args: { command: 'npm run build' } });
  tick(30000);
  const t = b.reply('also add a README', { queued: true });
  assert.match(t, /^Working on: running `npm run build`, for 30s\./);
  assert.match(t, /Got your message\. It is queued and starts as its own turn when this job ends \(Cmd\/Ctrl\+Enter tells the agent now instead\)\.$/);
});

test('before the first step the reply follows the run\'s model, not a guess', () => {
  let t = 1000;
  const own = createBusyReply({ emit: () => {}, now: () => t, cliHint: () => false });
  assert.match(own.reply('update?'), /Working, 0s into this turn\. The agent reads your note at its next step\.$/);
  const cli = createBusyReply({ emit: () => {}, now: () => t, cliHint: () => true });
  assert.match(cli.reply('update?'), /This model runs the whole job in one go/);
  const unknown = createBusyReply({ emit: () => {}, now: () => t });
  assert.match(unknown.reply('update?'), /This model runs the whole job in one go/);
});

test('while SwoopDive works in the turn, a note is in its job at once, and the chat says so', () => {
  let on = true; const out = []; const b = createBusyReply({ emit: (e) => out.push(e.text), now: () => 1000, cliHint: () => true, run: { pauseCtrl: { heardNow: () => on } } });
  assert.equal(b.reply('sorry, on Saturday, not on Friday'), 'Got it. SwoopDive takes this into the job now.'); assert.equal(out.length, 1);
  assert.match(b.reply('update?'), /SwoopDive hears you while it works\.$/, 'a question about the state still gets the state');
  assert.match(b.reply('also add a README', { queued: true }), /It is queued and starts as its own turn/, 'a queued message is not in the job');
  assert.doesNotMatch(b.reply('use tabs', { member: true }), /SwoopDive/, 'a note to one team member does not go to SwoopDive');
  on = false; assert.match(b.reply('and then?'), /This model runs the whole job in one go/, 'after the job the old answer is the true one');
});

test('plain-Enter "update?" is answered and not queued; the chat shows the question and the answer', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const steer = read('electron', 'ipc', 'ipc-steer.js');
  assert.match(steer, /ipcMain\.handle\('autobot:busyNote'/);
  assert.match(steer, /entry\.send\(\{ type: 'statusAsk', text \}\)/);
  assert.match(steer, /entry\.busy\.reply\(text, status \? \{ answerOnly: true \} : \{ queued: true \}\)/);
  assert.match(read('electron', 'main.js'), /createBusyReply\(\{ emit: \(e\) => send\(e\), provider: \(\) => provider, run: runEntry \}\)/);
  assert.match(read('electron', 'preload.js'), /busyNote: \(runId, note\) => ipcRenderer\.invoke\('autobot:busyNote', runId, note\)/);
  const app = read('src', 'App.jsx');
  assert.match(app, /if \(await answeredWhileBusy\(targetRun, text, atts\)\) return;/);
  assert.match(read('src', 'utils', 'taskNotify.js'), /r = await api\.busyNote\(run\.runId, text\)/);
  const hook = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(hook, /case 'statusAsk':/);
  assert.match(hook, /case 'status':/);
});

test('retry waits and compaction show on the activity line, for Akron and Claude Code', () => {
  const cliRunner = require('../electron/cli-runner');
  const evts = [];
  const state = {};
  cliRunner.parseNdjsonEvent({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 8000, error_status: 429, error: 'rate_limit' }, state, (e) => evts.push(e), () => {}, () => {});
  cliRunner.parseNdjsonEvent({ type: 'system', subtype: 'status', status: 'compacting' }, state, (e) => evts.push(e), () => {}, () => {});
  assert.equal(evts[0].type, 'status');
  assert.equal(evts[0].phase, 'retry');
  assert.match(evts[0].text, /^rate limited — waiting 8s before retrying \(try 2 of 10\)$/);
  assert.ok(evts[0].untilMs > Date.now());
  assert.equal(evts[1].phase, 'summarizing');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  assert.match(read('electron', 'llm.js'), /emit\(\{ type: 'status', phase: 'retry', text: line, untilMs: Date\.now\(\) \+ wait \}\)/);
  const hook = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.equal((hook.match(/wait: null/g) || []).length, 3, 'text, thinking and a new step clear the wait line');
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(views, /label = w\.phase === 'retry' \? 'Waiting to retry…' : w\.phase === 'summarizing' \? 'Compacting…' : 'Waiting…';/);
  assert.match(views, /retrying in \$\{left\}s/);
});

test('answeredWhileBusy: a status question is answered and not queued; others queue; idle chats skip it', async () => {
  const { answeredWhileBusy } = await import('../src/utils/taskNotify.js');
  const calls = [];
  const api = { busyNote: async (runId, text) => { calls.push([runId, text]); return { ok: true, status: /update/.test(text) }; } };
  const run = { streaming: true, runId: 'r1' };
  assert.equal(await answeredWhileBusy(run, 'update?', [], api), true);
  assert.equal(await answeredWhileBusy(run, 'also add a README', [], api), false, 'queued, with an instant reply');
  assert.equal(await answeredWhileBusy(run, 'update?', [{ name: 'a.png' }], api), false, 'a file is never dropped: it queues');
  assert.equal(await answeredWhileBusy({ streaming: false, runId: 'r1' }, 'update?', [], api), false);
  assert.equal(await answeredWhileBusy(run, 'update?', [], { busyNote: async () => { throw new Error('gone'); } }), false, 'a failed call queues');
  assert.deepEqual(calls, [['r1', 'update?'], ['r1', 'also add a README'], ['r1', 'update?']]);
});

test('a plain-Enter status question is answered without claiming the agent will read it', () => {
  const { b, tick } = mk();
  b.see({ type: 'tool', id: 'c1', name: 'run_command', args: { CommandLine: 'sleep 90' } });
  tick(12000);
  const t = b.reply('update?', { answerOnly: true });
  assert.equal(t, 'Working on: running `sleep 90`, for 12s.');
});
