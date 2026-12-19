'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('hunt42-swarm (needs the protected core)', { skip: why }, () => {}); return; } }
// Hunt 42 swarm fixes: budgets stop running workers, partial finish state, helper ids on resume,
// unique plan ids, retry shares the stop flags. No model: runAgent is a stub.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.AKRON_SWARM_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h42-state-'));
const swarm = require('../electron/swarm');
const swarmControl = require('../electron/swarm-control');
const swarmRouting = require('../electron/swarm-routing');

const PROVIDER = { model: 'mock-model', baseURL: 'https://x.example/v1', apiKey: 'k' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(15); } // eslint-disable-line no-await-in-loop
  throw new Error('timed out waiting');
}
const untilAborted = (signal, ms = 6000) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(new Error('aborted'));
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  setTimeout(() => resolve('never aborted'), ms);
});
const subtask = (text) => (/YOUR SUBTASK \([^)]*\): (.+)/.exec(text) || [])[1] || '';
const base = { critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, worktreeIsolation: 'off', provider: PROVIDER, emit: () => {} };

test('a token budget aborts the running workers, from live usage events', async () => {
  const outcomes = [];
  let startedN = 0;
  const t0 = Date.now();
  const out = await swarm.swarm('budget live', {
    ...base, concurrency: 3, budget: { tokens: 1000 },
    tasks: [1, 2, 3].map((n) => ({ id: 't' + n, title: 'w' + n, prompt: 'p' + n })),
    runAgent: async (o) => {
      const name = subtask(String(o.messages[o.messages.length - 1].content || ''));
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      startedN++;
      await until(() => startedN === 3); // all three run before any usage appears
      if (name === 'w1') o.emit({ type: 'usage', usage: { prompt_tokens: 600, completion_tokens: 600, total_tokens: 1200 } });
      const r = await untilAborted(o.signal).catch(() => 'aborted');
      outcomes.push(r);
      return [{ role: 'assistant', content: 'partial' }];
    },
  });
  assert.deepEqual(outcomes, ['aborted', 'aborted', 'aborted'], 'every running worker was aborted');
  assert.ok(Date.now() - t0 < 5000);
  assert.match(out.budgetStop || '', /token budget/);
  assert.ok(out.usage.total_tokens === 1200, 'live usage is counted once, not twice: ' + out.usage.total_tokens);
});

test('a run with a user-stopped worker finishes as partial on the board, not done', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const started = [];
  const run = swarm.swarm('hunt42 partial', {
    ...base, concurrency: 2,
    tasks: [{ id: 't1', title: 'slow one', prompt: 'a' }, { id: 't2', title: 'quick one', prompt: 'b' }],
    runAgent: async (o) => {
      const name = subtask(String(o.messages[o.messages.length - 1].content || ''));
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      started.push(name);
      if (name === 'slow one') await untilAborted(o.signal);
      await gate;
      return [{ role: 'assistant', content: name + ' done' }];
    },
  });
  await until(() => started.length === 2);
  const runId = swarmRouting.state().runs.find((r) => r.goal === 'hunt42 partial').id;
  assert.equal((await swarmControl.control(runId, 't1', 'stop')).ok, true);
  await until(() => { const r = swarmRouting.state().runs.find((x) => x.id === runId); const t = r.tasks.find((x) => x.id === 't1'); return t && t.status === 'paused'; });
  release();
  await run;
  assert.equal(swarmRouting.state().runs.find((x) => x.id === runId).status, 'partial');
});

test('normalizePlan makes task ids unique', () => {
  const p = swarm.normalizePlan({ subtasks: [
    { id: 'backend', title: 'a', prompt: 'a' }, { id: 'backend', title: 'b', prompt: 'b' }, { id: 'backend', title: 'c', prompt: 'c' },
    { id: 't2', title: 'd', prompt: 'd' }, 'plain string task',
  ] }, { maxTasks: 10 });
  const ids = p.subtasks.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, ids.join(','));
  assert.deepEqual(ids.slice(0, 3), ['backend', 'backend-2', 'backend-3']);
  const q = swarm.normalizePlan({ subtasks: [{ id: 't2', title: 'x', prompt: 'x' }, 'second default'] }, { maxTasks: 10 });
  assert.deepEqual(q.subtasks.map((t) => t.id), ['t2', 't2-2']);
});

test('a resumed swarm numbers new helpers after the saved ones', async () => {
  const saved = {
    id: 'h42-resume', goal: 'helpers on resume', status: 'stopped', synthesis: '',
    tasks: [
      { id: 't1', title: 'main job', prompt: 'main', tier: 'heavy' },
      { id: 'h1', title: 'old helper', prompt: 'old', tier: 'heavy', addedBy: 'main-job' },
    ],
    results: { h1: { status: 'done', result: 'OLD HELPER RESULT', model: 'm', ms: 1, round: 1 } },
  };
  let added = '';
  const out = await swarm.swarm(saved.goal, {
    ...base, concurrency: 2, resume: saved,
    runAgent: async (o) => {
      const name = subtask(String(o.messages[o.messages.length - 1].content || ''));
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      if (name === 'main job') {
        added = await o.localTools.swarm_add_worker({ prompt: 'new helper work', title: 'new helper' });
        return [{ role: 'assistant', content: 'main done' }];
      }
      return [{ role: 'assistant', content: 'NEW HELPER RESULT' }];
    },
  });
  const ids = out.results.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, ids.join(',') + ' | ' + added);
  assert.ok(ids.includes('h2'), ids.join(',') + ' | ' + added);
  assert.equal(out.results.find((r) => r.id === 'h1').result, 'OLD HELPER RESULT', 'the saved helper result is untouched');
});

test('a Stop during the retry attempt is reported as paused, not stopped', async () => {
  let calls = 0;
  const run = swarm.swarm('hunt42 retry stop', {
    ...base, retryFailed: true, concurrency: 1,
    tasks: [{ id: 't1', title: 'flaky job', prompt: 'a' }],
    runAgent: async (o) => {
      const name = subtask(String(o.messages[o.messages.length - 1].content || ''));
      if (!name) return [{ role: 'assistant', content: 'ok' }];
      calls++;
      if (calls === 1) throw new Error('boom: model failed');
      await untilAborted(o.signal);
      return [];
    },
  });
  await until(() => calls >= 2);
  const runId = swarmRouting.state().runs.find((r) => r.goal === 'hunt42 retry stop').id;
  assert.equal((await swarmControl.control(runId, 't1', 'stop')).ok, true);
  const out = await run;
  assert.equal(out.results.find((r) => r.id === 't1').status, 'paused');
});
