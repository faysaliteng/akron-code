'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-stop-resume (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Roadmap Phase 6: the user stops one worker (its worktree and transcript are
// kept) and resumes it; a whole stopped swarm is resumed from its saved state
// (finished work kept, only unfinished workers run). No model: runAgent is a stub.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-swarm-state-'));
process.env.AKRON_SWARM_STATE_DIR = STATE_DIR; // saved state goes to a temp folder
const swarm = require('../electron/swarm');
const swarmState = require('../electron/swarm-state');
const swarmControl = require('../electron/swarm-control');
const swarmRouting = require('../electron/swarm-routing');

const PROVIDER = { model: 'mock-model', baseURL: 'https://x.example/v1', apiKey: 'k' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(15); } // eslint-disable-line no-await-in-loop
  throw new Error('timed out waiting');
}

function repo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sr-')));
  const git = (args, cwd = root) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  return { root, git };
}

// Resolves when the signal aborts: like the real agent loop, the call then throws.
const untilAborted = (signal) => new Promise((_, reject) => {
  if (signal.aborted) return reject(new Error('aborted'));
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
});

const subtask = (text) => (/YOUR SUBTASK \([^)]*\): (.+)/.exec(text) || [])[1] || '';

test('transcript recorder keeps the worker\'s text, tool calls and written files', () => {
  const r = swarmState.transcriptRecorder();
  r.see({ type: 'delta', text: 'Writing the parser' });
  r.see({ type: 'tool', name: 'Write', args: { file_path: 'src/parse.js', content: 'x' } });
  r.see({ type: 'toolResult', name: 'Write', result: 'wrote 1 line' });
  const t = r.text();
  assert.match(t, /ASSISTANT: Writing the parser/);
  assert.match(t, /TOOL Write\(.*src\/parse\.js/);
  assert.match(t, /→ wrote 1 line/);
  assert.deepEqual(r.touched(), ['src/parse.js']);
  assert.match(swarmState.resumeBriefing({ transcript: t, worktree: { branch: 'swm-x' } }), /YOU ARE RESUMING[\s\S]*branch swm-x[\s\S]*TOOL Write/);
});

test('stop one worker from the board, then resume it in the same run: its worktree and transcript carry over', async () => {
  const { root } = repo();
  let release;
  const quickGate = new Promise((r) => { release = r; });
  const calls = [];
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    const name = subtask(text);
    if (!name) return [{ role: 'assistant', content: 'ok' }];
    calls.push({ name, text, cwd: o.cwd });
    if (name === 'slow part') {
      if (/YOU ARE RESUMING/.test(text)) {
        assert.ok(fs.existsSync(path.join(o.cwd, 'part1.txt')), 'the kept worktree has the first part');
        fs.writeFileSync(path.join(o.cwd, 'part2.txt'), 'two\n');
        return [{ role: 'assistant', content: 'finished\nREPORT\nFiles: part1.txt, part2.txt\nChecks: none\nBlockers: none' }];
      }
      o.emit({ type: 'delta', text: 'Writing part one of two' });
      o.emit({ type: 'tool', name: 'Write', args: { file_path: 'part1.txt' } });
      fs.writeFileSync(path.join(o.cwd, 'part1.txt'), 'one\n');
      o.emit({ type: 'toolResult', name: 'Write', result: 'ok' });
      await untilAborted(o.signal);
    }
    await quickGate; // the other worker keeps the run in its dispatch phase
    fs.writeFileSync(path.join(o.cwd, 'quick.txt'), 'q\n');
    return [{ role: 'assistant', content: 'quick done' }];
  };
  const run = swarm.swarm('two parts', {
    runAgent, cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false,
    worktreeIsolation: 'worktree', concurrency: 2, provider: PROVIDER, emit: () => {},
    tasks: [
      { id: 't1', title: 'slow part', prompt: 'write part 1 and 2', isolation: 'worktree' },
      { id: 't2', title: 'quick part', prompt: 'write quick', isolation: 'worktree' },
    ],
  });
  await until(() => calls.some((c) => c.name === 'slow part') && fs.existsSync(path.join(calls.find((c) => c.name === 'slow part').cwd, 'part1.txt')));
  const runId = swarmRouting.state().runs.find((r) => r.goal === 'two parts' && r.status === 'running').id;
  assert.ok(swarmControl.isLive(runId));
  const stop = await swarmControl.control(runId, 't1', 'stop');
  assert.equal(stop.ok, true, JSON.stringify(stop));
  const paused = await until(() => { const r = swarmRouting.state().runs.find((x) => x.id === runId); const t = r && r.tasks.find((x) => x.id === 't1'); return t && t.status === 'paused' ? t : null; });
  assert.ok(paused.resumable, 'marked resumable on the board');
  const firstCwd = calls.find((c) => c.name === 'slow part').cwd;
  assert.ok(fs.existsSync(path.join(firstCwd, 'part1.txt')), 'its worktree is kept');
  const saved = swarmState.load(runId);
  assert.equal(saved.results.t1.status, 'paused');
  assert.ok(saved.results.t1.worktree && saved.results.t1.worktree.branch, 'its branch is kept');
  assert.match(saved.results.t1.transcript, /Writing part one of two[\s\S]*TOOL Write/);

  const resumed = await swarmControl.control(runId, 't1', 'resume');
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  await until(() => calls.filter((c) => c.name === 'slow part').length === 2);
  const second = calls.filter((c) => c.name === 'slow part')[1];
  assert.match(second.text, /YOU ARE RESUMING[\s\S]*Writing part one of two/);
  assert.equal(second.cwd, firstCwd, 'the same worktree');
  release();
  const out = await run;
  assert.equal(out.results.find((r) => r.id === 't1').status, 'done');
  for (const f of ['part1.txt', 'part2.txt', 'quick.txt']) assert.ok(fs.existsSync(path.join(root, f)), `${f} merged into the project`);
  assert.equal(swarmControl.isLive(runId), false, 'unregistered at the end');
  assert.equal(swarmState.load(runId), null, 'a finished run leaves no state to resume');
});

test('a stopped swarm is resumed from its saved state: finished work kept, only the unfinished worker runs', async () => {
  const { root } = repo();
  const ac = new AbortController();
  const first = [];
  const run1 = swarm.swarm('build it', {
    runAgent: async (o) => {
      const text = String(o.messages[o.messages.length - 1].content || '');
      const name = subtask(text);
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      first.push(name);
      if (name === 'finish fast') { fs.writeFileSync(path.join(o.cwd, 'done1.txt'), 'd\n'); return [{ role: 'assistant', content: 'fast done' }]; }
      o.emit({ type: 'delta', text: 'Half of the slow job is written' });
      fs.writeFileSync(path.join(o.cwd, 'half.txt'), 'h\n');
      await untilAborted(o.signal);
      return [];
    },
    cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false,
    worktreeIsolation: 'worktree', concurrency: 2, provider: PROVIDER, emit: () => {}, signal: ac.signal,
    tasks: [
      { id: 't1', title: 'finish fast', prompt: 'fast', isolation: 'worktree' },
      { id: 't2', title: 'slow job', prompt: 'slow', isolation: 'worktree' },
    ],
  });
  const runId = (await until(() => swarmRouting.state().runs.find((r) => r.goal === 'build it'))).id;
  await until(() => { const s = swarmState.load(runId); return s && s.results.t1 && s.results.t1.status === 'done' && first.includes('slow job'); });
  await sleep(50);
  ac.abort();
  await assert.rejects(run1, /aborted/);
  const saved = swarmState.load(runId);
  assert.equal(saved.status, 'stopped');
  assert.equal(saved.results.t1.status, 'done');
  assert.ok(saved.results.t1.worktree, 'the finished worker\'s unmerged worktree is kept');
  assert.equal(saved.results.t2.status, 'stopped');
  assert.ok(saved.results.t2.resumable && saved.results.t2.worktree && /Half of the slow job/.test(saved.results.t2.transcript));
  assert.ok(!fs.existsSync(path.join(root, 'done1.txt')), 'nothing merged into the project yet');
  const listed = swarmState.list().find((r) => r.id === runId);
  assert.equal(listed.resumable, true);
  assert.deepEqual(listed.unfinished.map((t) => t.id), ['t2']);

  // "After an app restart": a fresh swarm call with only the saved state.
  const second = [];
  const out = await swarm.swarm(saved.goal, {
    resume: saved,
    runAgent: async (o) => {
      const text = String(o.messages[o.messages.length - 1].content || '');
      const name = subtask(text);
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      second.push({ name, text });
      assert.ok(fs.existsSync(path.join(o.cwd, 'half.txt')), 'resumed in the kept worktree');
      fs.writeFileSync(path.join(o.cwd, 'rest.txt'), 'r\n');
      return [{ role: 'assistant', content: 'slow done' }];
    },
    cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false,
    worktreeIsolation: 'worktree', concurrency: 2, provider: PROVIDER, emit: () => {},
  });
  assert.deepEqual(second.map((s) => s.name), ['slow job'], 'the finished worker did not run again');
  assert.match(second[0].text, /YOU ARE RESUMING[\s\S]*Half of the slow job is written/);
  for (const f of ['done1.txt', 'half.txt', 'rest.txt']) assert.ok(fs.existsSync(path.join(root, f)), `${f} is in the project`);
  assert.equal(out.planSource, 'resume');
  assert.ok(out.results.every((r) => r.status === 'done'));
  assert.equal(swarmState.load(runId), null, 'resumed to the end: nothing left to resume');
});

test('a worker stopped before it starts waits for Resume; the run is saved as stopped', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const started = [];
  const run = swarm.swarm('queue test', {
    runAgent: async (o) => {
      const name = subtask(String(o.messages[o.messages.length - 1].content || ''));
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      started.push(name);
      await gate;
      return [{ role: 'assistant', content: name + ' done' }];
    },
    critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, worktreeIsolation: 'off', concurrency: 1, provider: PROVIDER, emit: () => {},
    tasks: [{ id: 't1', title: 'first', prompt: 'a' }, { id: 't2', title: 'second', prompt: 'b' }],
  });
  await until(() => started.includes('first'));
  const runId = swarmRouting.state().runs.find((r) => r.goal === 'queue test').id;
  const r = await swarmControl.control(runId, 'second', 'stop'); // by worker name
  assert.equal(r.ok, true, JSON.stringify(r));
  release();
  const out = await run;
  assert.deepEqual(started, ['first'], 'the stopped worker never started');
  assert.equal(out.results.find((x) => x.id === 't2').status, 'paused');
  assert.deepEqual(out.resumable, ['t2']);
  assert.equal(swarmState.load(runId).status, 'stopped');
});

test('IPC: list shows resumable saved runs; resume-run launches the saved swarm; discard forgets it', async () => {
  const handlers = {};
  require('../electron/ipc/ipc-swarm-control')({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    BrowserWindow: { getAllWindows: () => [] },
    store: { getSettings: () => ({}) }, runAgent: async () => [], hydrateProvider: async (p) => p,
  });
  const h = handlers['autobot:swarmControl'];
  swarmState.save({ id: 'sw-saved-1', goal: 'saved goal', status: 'running', tasks: [{ id: 't1', title: 'one', prompt: 'p' }, { id: 't2', title: 'two', prompt: 'q' }], results: { t1: { status: 'done', result: 'ok' } } });
  const list = await h(null, { action: 'list' });
  const row = list.runs.find((x) => x.id === 'sw-saved-1');
  assert.equal(row.resumable, true, 'saved as running but not live: cut off, so resumable');
  assert.deepEqual(row.unfinished.map((t) => t.id), ['t2']);
  let launched = null;
  swarmControl.setLauncher(async (state, o) => { launched = { state, o }; return { answer: 'resumed answer' }; });
  const res = await h(null, { action: 'resume', runId: 'sw-gone', stateId: 'sw-saved-1', taskId: 't2' });
  assert.equal(res.ok, true, JSON.stringify(res));
  await until(() => launched);
  assert.equal(launched.state.goal, 'saved goal');
  assert.deepEqual(launched.o.onlyTasks, ['t2']);
  assert.ok(launched.o.signal && typeof launched.o.signal.aborted === 'boolean');
  swarmControl.setLauncher(null);
  await sleep(50); // the launched resume has ended
  const gone = await h(null, { action: 'discard', stateId: 'sw-saved-1' });
  assert.equal(gone.ok, true, JSON.stringify(gone));
  assert.equal(swarmState.load('sw-saved-1'), null);
  const none = await h(null, { action: 'resume-run', stateId: 'sw-saved-1' });
  assert.equal(none.ok, false);
});

test.after(() => { try { fs.rmSync(STATE_DIR, { recursive: true, force: true }); } catch (_) {} });
