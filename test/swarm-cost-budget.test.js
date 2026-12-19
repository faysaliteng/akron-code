'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-cost-budget (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Roadmap Phase 6: an optional dollar budget per Swarm run, priced with
// usage-estimator. A warning at 80%; at 100% no new worker starts, with a notice.
const test = require('node:test');
const assert = require('node:assert/strict');
const swarm = require('../electron/swarm');
const swarmCost = require('../electron/swarm-cost');

test('usdLimit and swarmBudget read the dollar limit; 0 or junk is no limit', () => {
  assert.equal(swarmCost.usdLimit('2.505'), 2.505); // not rounded: 0.004 must not become 0 = unlimited
  assert.equal(swarmCost.usdLimit(-1), 0);
  assert.equal(swarmCost.usdLimit('x'), 0);
  assert.deepEqual(swarm.swarmBudget({ tokens: 10, usd: '5' }), { tokens: 10, minutes: 0, usd: 5 });
});

test('callCost prices a call by its model; a model on this computer costs nothing', () => {
  const usage = { prompt_tokens: 1000000, completion_tokens: 0, total_tokens: 1000000 };
  assert.ok(swarmCost.callCost({ model: 'some-model', baseURL: 'https://api.example.com/v1' }, usage) > 0);
  assert.equal(swarmCost.callCost({ model: 'some-model', baseURL: 'http://127.0.0.1:11434/v1' }, usage), 0);
  assert.equal(swarmCost.callCost({ model: 'x' }, null), 0);
});

test('the meter counts running calls live, warns once at 80% and stops once at 100%', () => {
  const warns = []; const limits = [];
  const m = swarmCost.createCostMeter({ limitUsd: 10, onWarn: (i) => warns.push(i), onLimit: (i) => limits.push(i) });
  m.live('a', 3);
  m.live('b', 4);
  assert.equal(m.total(), 7);
  assert.equal(warns.length, 0);
  m.live('a', 4.5); // a call's usage grows while it runs
  assert.equal(m.total(), 8.5);
  assert.equal(warns.length, 1);
  assert.match(warns[0].text, /\$8\.50 of \$10\.00/);
  m.settle('a', 4.5);
  m.settle('b', 6);
  assert.equal(m.total(), 10.5);
  assert.equal(limits.length, 1);
  m.live('c', 1);
  assert.equal(warns.length, 1, 'warned once');
  assert.equal(limits.length, 1, 'limit reached once');
  const none = swarmCost.createCostMeter({ limitUsd: 0, onWarn: () => { throw new Error('no limit, no warning'); } });
  none.live('x', 1e6);
  assert.equal(none.reached, false);
});

test('swarm: the dollar budget warns at 80%, then stops new workers with a clear notice', async () => {
  const ran = [];
  const events = [];
  // claude-sonnet-4-6 is priced at $3 in / $15 out per million tokens: one call
  // of 900k in + 100k out is $4.20.
  const res = await swarm.swarm('Do three independent chores', {
    provider: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'claude-sonnet-4-6' }, // a priced model; an unpriced one is costed at 5x
    concurrency: 1,
    monitor: false,
    critique: false,
    retryFailed: false,
    verifyWorkers: false,
    budget: { usd: 5 },
    emit: (e) => events.push(e),
    tasks: [
      { id: 't1', title: 'chore-one', tier: 'small', prompt: 'one' },
      { id: 't2', title: 'chore-two', tier: 'small', prompt: 'two' },
      { id: 't3', title: 'chore-three', tier: 'small', prompt: 'three' },
    ],
    runAgent: async (opts) => {
      const last = opts.messages[opts.messages.length - 1].content || '';
      const me = (/you are @([^\s)]+)/i.exec(last) || [])[1] || 'supervisor';
      ran.push(me);
      // Usage while the call runs (cumulative), then the final figure.
      if (opts.emit) opts.emit({ type: 'usage', usage: { prompt_tokens: 450000, completion_tokens: 50000, total_tokens: 500000 } });
      if (opts.emit) opts.emit({ type: 'usage', usage: { prompt_tokens: 900000, completion_tokens: 100000, total_tokens: 1000000 } });
      return [...opts.messages, { role: 'assistant', content: `done by ${me}`, usage: { prompt_tokens: 900000, completion_tokens: 100000, total_tokens: 1000000 } }];
    },
  });
  const workers = ran.filter((n) => /chore/.test(n));
  assert.deepEqual(workers, ['chore-one', 'chore-two'], 'the third worker never started');
  const warnAt = events.findIndex((e) => e.type === 'notice' && /Swarm has spent \$4\.20 of \$5\.00: 80% of its dollar budget/.test(e.text));
  const stopAt = events.findIndex((e) => e.type === 'notice' && /dollar budget reached \(\$6\.30 of \$5\.00\)/.test(e.text)); // counted live, mid-call
  assert.ok(warnAt >= 0, 'warned at 80%');
  assert.ok(stopAt > warnAt, 'then stopped at 100%');
  assert.ok(events.some((e) => e.type === 'swarm' && e.phase === 'budget-warn' && e.limitUsd === 5));
  assert.ok(res.results.some((r) => r.status === 'stopped' && /dollar budget reached/.test(r.result)));
  assert.match(res.answer, /stopped early: dollar budget reached/);
  assert.ok(Math.abs(res.costUsd - 8.4) < 1e-6, `run cost ${res.costUsd}`);
});
