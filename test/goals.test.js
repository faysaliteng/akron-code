'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 27, part 2: a chat's goal keeps going after each turn until it is proven done; it pauses
// when the user stops, when a turn fails, or after three continuations in a row with no work.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const load = () => import('../src/utils/goals.js');

test('a goal continues while work is done, and the idle brake stops a spinning one', async () => {
  const G = await load();
  let g = G.startGoal('Make every test in test/ pass', 1);
  assert.deepEqual([g.status, g.continuations, g.idleStreak], ['active', 0, 0]);
  let r = G.afterTurn(g, { status: 'done', toolCount: 4, text: 'Fixed two tests.' }, { now: 2 });
  assert.deepEqual([r.action, r.goal.continuations, r.goal.idleStreak], ['continue', 1, 0]);
  g = r.goal;
  for (const [i, want] of [[1, 'continue'], [2, 'continue'], [3, 'pause']]) {
    r = G.afterTurn(g, { status: 'done', toolCount: 0, text: 'Thinking about it.' });
    assert.equal(r.action, want, `idle turn ${i}`);
    g = r.goal;
  }
  assert.deepEqual([g.status, g.reason], ['paused', '3 continuations in a row did no work']);
  // Work in between resets the streak.
  let h = G.startGoal('x');
  h = G.afterTurn(h, { status: 'done', toolCount: 0 }).goal;
  h = G.afterTurn(h, { status: 'done', toolCount: 0 }).goal;
  h = G.afterTurn(h, { status: 'done', toolCount: 2 }).goal;
  assert.equal(h.idleStreak, 0);
  assert.equal(G.afterTurn(h, { status: 'done', toolCount: 0 }).action, 'continue');
});

test('done, stopped, failed, the limit, and a goal that is not active', async () => {
  const G = await load();
  const g = G.startGoal('Ship the release notes');
  assert.equal(G.afterTurn(g, { status: 'done', toolCount: 1, text: 'GOAL COMPLETE: notes in CHANGELOG.md, tests 12/12' }).action, 'complete');
  assert.equal(G.afterTurn(g, { status: 'done', toolCount: 1, text: 'Checked.\n\n**GOAL COMPLETE** — evidence below' }).action, 'complete');
  assert.equal(G.afterTurn(g, { status: 'done', toolCount: 1, text: 'The goal complete check is next.' }).action, 'continue', 'only a line that starts with it counts');
  const stopped = G.afterTurn(g, { status: 'cancelled' });
  assert.deepEqual([stopped.action, stopped.goal.status, stopped.goal.reason], ['pause', 'paused', 'stopped by you']);
  assert.equal(G.afterTurn(g, { status: 'error' }).goal.reason, 'the last turn failed');
  const full = { ...g, continuations: G.MAX_CONTINUATIONS };
  assert.equal(G.afterTurn(full, { status: 'done', toolCount: 3 }).action, 'pause');
  assert.equal(G.afterTurn({ ...g, status: 'paused' }, { status: 'done', toolCount: 3 }).action, 'none');
  assert.equal(G.startGoal('   '), null);
});

test('the prompts keep the whole objective and ask for proof', async () => {
  const G = await load();
  const g = { ...G.startGoal('Add dark mode to the settings page'), continuations: 2 };
  const first = G.goalPrompt(g, { first: true });
  assert.match(first, /^Goal: Add dark mode to the settings page\n/);
  const next = G.goalPrompt(g);
  assert.match(next, /^↻ Goal, continuation 2 of 25: Add dark mode to the settings page\n/);
  for (const p of [first, next]) {
    assert.match(p, /do not redefine success as a smaller or easier task/);
    assert.match(p, /uncertain or indirect evidence means not done/);
    assert.match(p, /start your reply with "GOAL COMPLETE:" and list the evidence/);
  }
  assert.equal(G.goalLabel({ status: 'paused', reason: 'stopped by you' }), 'Goal · paused (stopped by you)');
});

test('wired: turn ends reach the goal; /goal pause, resume, clear; the chip', () => {
  const hook = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(hook, /reportTurnEnd\(\{ convId: targetConv, runId: evt\.runId, status: 'done', toolCount: snapTools\.length, text:/);
  assert.match(hook, /reportTurnEnd\(\{ convId: targetConv, runId: evt\.runId, status: 'cancelled'/);
  assert.match(hook, /reportTurnEnd\(\{ convId: targetConv, runId: evt\.runId, status: 'error'/);
  const app = read('src', 'App.jsx');
  assert.match(app, /onTurnEnd: onGoalTurnEnd,/);
  assert.match(app, /const r = afterTurn\(conv\.goal, \{ status, toolCount, text \}\);/);
  assert.match(app, /\(run && run\.streaming\)\) return; \/\/ a queued message of yours went first/);
  assert.match(app, /sendRef\.current\(goalPrompt\(cur\.goal\), \[\], convId\);/);
  assert.match(app, /data-testid="goal-chip"/);
  const slash = read('src', 'hooks', 'slashCommands.jsx');
  assert.match(slash, /if \(sub === 'pause' \|\| sub === 'resume' \|\| sub === 'clear'\)/);
  assert.match(slash, /const g = startGoal\(argText\);\n\s+setChatGoal\(g\);/);
  assert.match(slash, /if \(!streaming\) send\(goalPrompt\(g, \{ first: true \}\), undefined, undefined, \{ goal: g \}\);/, 'hand test 03:23: in a new chat there was no chat id yet, so the goal was lost');
  assert.match(app, /const goalPatch = opts && opts\.goal \? \{ goal: opts\.goal \} : \{\};/);
  assert.match(app, /messages: \[userMsg\], ts: Date\.now\(\), \.\.\.goalPatch \}, \.\.\.cs\]/);
  assert.ok(!slash.includes('[AUTONOMOUS GOAL MODE]'), 'the one-shot message is gone');
});
