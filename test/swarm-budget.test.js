'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-budget (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Swarm budget: once the run has spent its token budget no new worker starts; the
// finished work is kept and the reason is reported.
const test = require('node:test');
const assert = require('node:assert');
const swarm = require('../electron/swarm');

test('swarmBudget reads tokens/minutes, 0 or junk = no limit', () => {
  assert.deepStrictEqual(swarm.swarmBudget({ tokens: '50000', minutes: 10 }), { tokens: 50000, minutes: 10, usd: 0 });
  assert.deepStrictEqual(swarm.swarmBudget({ tokens: -5, minutes: 'x' }), { tokens: 0, minutes: 0, usd: 0 });
  assert.deepStrictEqual(swarm.swarmBudget(undefined), { tokens: 0, minutes: 0, usd: 0 });
});

test('the token budget stops new workers and says so', async () => {
  const ran = [];
  const events = [];
  const res = await swarm.swarm('Do three independent chores', {
    provider: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-model' },
    concurrency: 1,
    monitor: false,
    critique: false,
    budget: { tokens: 1500 },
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
      if (opts.emit) opts.emit({ type: 'done', usage: { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000, calls: 1 } });
      return [...opts.messages, { role: 'assistant', content: `done by ${me}` }];
    },
  });
  const workers = ran.filter((n) => /chore/.test(n));
  assert.ok(workers.length < 3, `budget stopped later workers (ran: ${workers.join(', ')})`);
  assert.match(res.answer, /stopped early: token budget reached/i);
  assert.ok(res.results.some((r) => r.status === 'stopped' && /token budget reached/.test(r.result)));
  assert.ok(events.some((e) => e.type === 'notice' && /token budget reached/.test(e.text)));
});
