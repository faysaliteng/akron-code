'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-user-stop (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// 2 Dec 2026: during a team run the owner typed "stop and give e what you got"
// and "i said stop now". Both showed in the chat and reached nobody: the team
// kept working. Messages sent while a team works now reach the team.
const test = require('node:test');
const assert = require('node:assert/strict');
const swarm = require('../electron/swarm');
const { createPauseController } = require('../electron/llm-helpers');

test('stop requests are recognised; ordinary notes are not', () => {
  for (const t of ['stop', 'stop and give e what you got', 'i said stop now', 'enough, wrap it up', 'give me what you have']) assert.equal(swarm.isUserStop(t), true, t);
  for (const t of ['also check the 2^30 case', 'use Python for the experiment', 'nonstop testing is fine']) assert.equal(swarm.isUserStop(t), false, t);
});

test('the pause controller tells listeners about each note the user sends', () => {
  const pc = createPauseController();
  const heard = [];
  const off = pc.onSteer((n) => heard.push(n));
  pc.resume('first');
  off();
  pc.resume('second');
  assert.deepEqual(heard, ['first']);
  assert.deepEqual(pc.drainSteering(), ['first', 'second'], 'the main loop still gets every note');
});

test('"stop" mid-run ends the workers and the Supervisor answers from what is done', async () => {
  const steer = createPauseController();
  const prompts = [];
  let workersStarted = 0;
  const run = swarm.swarm('Attack an open problem from three angles', {
    provider: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-model' },
    concurrency: 3,
    monitor: false,
    retryFailed: false,
    steer,
    emit: () => {},
    tasks: [
      { id: 't1', title: 'angle-one', tier: 'heavy', prompt: 'one' },
      { id: 't2', title: 'angle-two', tier: 'heavy', prompt: 'two' },
      { id: 't3', title: 'angle-three', tier: 'heavy', prompt: 'three' },
    ],
    runAgent: async (opts) => {
      const last = String(opts.messages[opts.messages.length - 1].content || '');
      prompts.push(last);
      if (/SUPERVISOR \(lead\)/.test(last)) return [...opts.messages, { role: 'assistant', content: 'Final answer from partial results.' }];
      workersStarted += 1;
      // A worker thinking for a very long time: it only ends when aborted.
      await new Promise((resolve) => {
        if (opts.signal && opts.signal.aborted) return resolve();
        if (opts.signal) opts.signal.addEventListener('abort', resolve, { once: true });
        setTimeout(resolve, 20000);
      });
      return [...opts.messages, { role: 'assistant', content: 'partial: lemma 1 checked' }];
    },
  });
  for (let i = 0; i < 50 && workersStarted < 3; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(workersStarted, 3);
  steer.resume('please also try the 2^30 case'); // an ordinary note: goes to the board
  steer.resume('stop and give e what you got');
  const t0 = Date.now();
  const res = await run;
  assert.ok(Date.now() - t0 < 5000, 'the workers stopped at once, not after their 20 s');
  const merge = prompts.find((p) => /SUPERVISOR \(lead\)/.test(p));
  assert.ok(merge, 'the Supervisor still wrote an answer');
  assert.match(merge, /THE USER SAID WHILE THE TEAM WORKED[\s\S]*- please also try the 2\^30 case\n- stop and give e what you got/);
  assert.match(merge, /The user asked to stop now\. Do not start new work/);
  assert.match(res.answer, /Final answer from partial results\.[\s\S]*stopped early: stopped by you/);
});

test('"stop" while the Supervisor is still planning ends the run at once; no worker starts', async () => {
  const steer = createPauseController();
  let planning = false;
  let workers = 0;
  const run = swarm.swarm('Build a big thing with many parts', {
    provider: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-model' },
    monitor: false,
    retryFailed: false,
    steer,
    emit: () => {},
    runAgent: async (opts) => {
      const last = String(opts.messages[opts.messages.length - 1].content || '');
      if (/Decompose the user's goal/.test(last)) {
        planning = true;
        await new Promise((resolve) => {
          if (opts.signal && opts.signal.aborted) return resolve();
          if (opts.signal) opts.signal.addEventListener('abort', resolve, { once: true });
          setTimeout(resolve, 20000);
        });
        throw new Error('aborted');
      }
      workers += 1;
      return [...opts.messages, { role: 'assistant', content: 'worker output' }];
    },
  });
  for (let i = 0; i < 100 && !planning; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(planning, true, 'the Supervisor was planning');
  const t0 = Date.now();
  steer.resume('stop');
  const res = await run;
  assert.ok(Date.now() - t0 < 3000, 'stopped at once');
  assert.equal(workers, 0, 'no worker started');
  assert.match(res.answer, /^Stopped before the team started/);
});
