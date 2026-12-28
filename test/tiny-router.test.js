'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Tiny's router and its gate (plan items 8 and 78c; owner, 3 Dec 11:30: "train akron
// tiny with 200 cases"). Only the shipped hand-checked cases are used; ~/.autobot is never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const tr = require('../electron/tiny-router');
const adv = require('../electron/tiny-advice');
const mem = require('../electron/tiny-memory');

const cases = mem.seedCases();

test('200 hand-checked cases cover every plan', () => {
  assert.equal(cases.length, 200);
  const by = {};
  for (const c of cases) by[c.plan] = (by[c.plan] || 0) + 1;
  for (const p of tr.PLANS) assert.ok(by[p] >= 15, `${p}: ${by[p]}`);
  assert.equal(new Set(cases.map((c) => c.text)).size, 200, 'no duplicates');
});

test('training is deterministic, and the sliced version gives the same model', async () => {
  const ex = cases.map((c) => ({ text: c.text, plan: c.plan }));
  const a = tr.train(ex);
  const b = await tr.trainAsync(ex);
  for (const t of ['hi', 'migrate the data layer to Prisma', 'build a full-stack app with a React frontend and a Go backend']) {
    assert.deepEqual(tr.predict(a, t), tr.predict(b, t));
  }
});

test('on cases it never saw (10-fold) Tiny alone beats the rules, and every change the gate lets through is right', () => {
  const { rulesPlan } = require('../scripts/tiny/eval-cases-lib');
  const oof = tr.crossValidate(cases, { folds: 10 });
  let tinyOk = 0; let rulesOk = 0; let finalOk = 0; let changed = 0; let wrong = 0;
  cases.forEach((c, i) => {
    const r = rulesPlan(c.text);
    const d = adv.advise({ plan: r, reason: '' }, c.text, { swarmOn: true, guess: oof[i], env: {} });
    if (oof[i].plan === c.plan) tinyOk++;
    if (r === c.plan) rulesOk++;
    if (d.plan === c.plan) finalOk++;
    if (d.tiny && d.tiny.acted) { changed++; if (d.plan !== c.plan) wrong++; }
  });
  assert.ok(tinyOk > rulesOk, `tiny ${tinyOk} vs rules ${rulesOk}`);
  assert.ok(finalOk >= rulesOk + 20, `rules + Tiny ${finalOk} vs rules ${rulesOk}`);
  assert.ok(changed >= 20, `changed ${changed}`);
  assert.equal(wrong, 0, 'a change Tiny makes is right');
});

test('held-out requests (written after tuning): better than the rules, no wrong change', () => {
  const { rulesPlan } = require('../scripts/tiny/eval-cases-lib');
  const hold = fs.readFileSync(path.join(ROOT, 'evals', 'tiny', 'holdout.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const model = tr.train(cases.map((c) => ({ text: c.text, plan: c.plan })));
  let rulesOk = 0; let finalOk = 0; let wrong = 0;
  for (const h of hold) {
    const r = rulesPlan(h.text);
    const d = adv.advise({ plan: r, reason: '' }, h.text, { swarmOn: true, guess: tr.predict(model, h.text), env: {} });
    if (r === h.plan) rulesOk++;
    if (d.plan === h.plan) finalOk++;
    if (d.tiny && d.tiny.acted && d.plan !== h.plan) wrong++;
  }
  assert.ok(finalOk >= rulesOk + 10, `rules ${rulesOk}, with Tiny ${finalOk} of ${hold.length}`);
  assert.equal(wrong, 0);
});

test('the gate: what Tiny may and may not change', () => {
  const sure = (plan, p = 0.99) => ({ plan, p });
  // Never touches a team, a reasoning model or the rules' small talk.
  assert.equal(adv.mayChange('team', sure('solo'), { text: 'x', swarmOn: true }), false);
  assert.equal(adv.mayChange('solo-strong', sure('solo-small'), { text: 'x' }), false);
  assert.equal(adv.mayChange('chat', sure('solo-small'), { text: 'what can you do?' }), false);
  // Up needs UP, down needs DOWN.
  assert.equal(adv.mayChange('solo-small', sure('solo', adv.UP), { text: 'migrate the db' }), true);
  assert.equal(adv.mayChange('solo-small', sure('solo', adv.UP - 0.01), { text: 'migrate the db' }), false);
  assert.equal(adv.mayChange('solo', sure('solo-small', adv.DOWN - 0.01), { text: 'what is a closure?' }), false);
  assert.equal(adv.mayChange('solo', sure('solo-small', adv.DOWN), { text: 'what is a closure?' }), true);
  // Small talk only for a short message without an action word.
  assert.equal(adv.mayChange('solo-small', sure('chat'), { text: 'cheers mate' }), true);
  assert.equal(adv.mayChange('solo-small', sure('chat'), { text: 'run npm install' }), false);
  assert.equal(adv.mayChange('solo-small', sure('chat'), { text: 'ok now please look at all the failing builds again' }), false);
  // A team only with Swarm on, very sure, and none of the rules' one-job signs.
  assert.equal(adv.mayChange('solo', sure('team'), { text: 'build an iOS app and its API', swarmOn: false }), false);
  assert.equal(adv.mayChange('solo', sure('team'), { text: 'build an iOS app and its API', swarmOn: true }), true);
  assert.equal(adv.mayChange('solo', sure('team'), { text: 'make a single-page landing page with a form', swarmOn: true }), false);
  assert.equal(adv.mayChange('solo', sure('team'), { text: 'fix the failing tests in the api and the app', swarmOn: true }), false);
});

test('advise changes the plan with a reason, can be switched off, and always reports its guess', () => {
  const d = adv.advise({ plan: 'solo-small', tier: 'fast', thinking: 'low', profile: 'coder', team: false, reason: 'r' }, 'migrate the data layer to Prisma', { guess: { plan: 'solo', p: 0.95 }, env: {} });
  assert.equal(d.plan, 'solo');
  assert.equal(d.tier, 'coder');
  assert.equal(d.tiny.acted, true);
  assert.equal(d.tiny.rulesPlan, 'solo-small');
  assert.match(d.reason, /^Akron Tiny: requests like this one did best with a coding model \(95% sure; the rules said a fast model\)$/);
  const off = adv.advise({ plan: 'solo-small', reason: 'r' }, 'x', { guess: { plan: 'solo', p: 0.99 }, env: { AKRON_TINY_ACT: '0' } });
  assert.equal(off.plan, 'solo-small');
  assert.equal(off.tiny, undefined);
  const kept = adv.advise({ plan: 'solo', reason: 'r' }, 'x', { guess: { plan: 'solo', p: 0.6 }, env: {} });
  assert.deepEqual(kept.tiny, { plan: 'solo', p: 0.6, acted: false });
  assert.equal(adv.advise({ plan: 'solo', reason: 'r' }, 'x', { guess: null, env: {} }).tiny, undefined, 'no model yet: the rules decide alone');
});

test('wired into the dispatcher and recorded with each turn', () => {
  const loop = fs.readFileSync(path.join(ROOT, 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /dispatchPlan = require\('\.\/tiny-advice'\)\.advise\(dispatchPlan, requestText, \{ swarmOn: opts\.swarm === true && !continued \}\)/);
  assert.match(loop, /if \(!opts\.bestOfN && String\(opts\.permissionMode \|\| opts\.permissions \|\| 'auto'\) !== 'plan'\)/, 'not in best-of-N or plan mode');
  // Every plan routes per message (19 Dec 2026), so the Tiny router's pick is recorded on every plan.
  assert.match(loop, /\.\.\.\(dispatchPlan\.tiny \? \{ tiny: dispatchPlan\.tiny \} : \{\}\)/);
  assert.doesNotMatch(loop, /freeSolo/);
  const data = require('../electron/tiny-dataset');
  const os = require('node:os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tiny-rec-'));
  const old = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  try {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'tiny-dataset.js'), 'utf8');
    assert.match(src, /evt\.type === 'dispatch' && evt\.plan/);
    assert.match(src, /\.\.\.\(st\.dispatch \? \{ dispatch: st\.dispatch \} : \{\}\)/);
    assert.equal(typeof data.turnRecorder, 'function');
  } finally {
    if (old === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = old;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the model trains in the background: no guess until it is ready, then a guess', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tiny-router.js'), 'utf8');
  assert.match(src, /await new Promise\(\(resolve\) => setImmediate\(resolve\)\)/);
  assert.match(src, /function predictNow\(text\) \{\n  try \{ const m = current\(\); return m \? predict\(m, text\) : null; \}/);
});

// Hand test round 18 (3 Dec): the Plan row said "one strong reasoning model" while Haiku answered.
test('the plan is the Auto router\'s floor, and a raised role drops the model the classifier named', async () => {
  const tr = require('../electron/task-router');
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'task-router.js'), 'utf8');
  assert.match(src, /reason: rs\.reason, reasoning: true, model: '' \};/);
  assert.match(src, /if \(floorRole === 'coder' \|\| floorRole === 'planner'\) \{/);
  const loop = fs.readFileSync(path.join(ROOT, 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /floorRole = pre\.plan === 'solo-strong' \? 'planner' : \(pre\.plan === 'solo' \? 'coder' : ''\);/);
  assert.match(loop, /if \(\(Number\(opts\.depth\) \|\| 0\) === 0 && !opts\.workerTurn && !opts\.bestOfN\) \{/, 'no use of depth before it is declared');
  // End to end through classifyAndSelect with a classifier that names a fast model.
  const roster = [
    { oauthProvider: 'claude', model: 'claude-haiku-5-5', role: 'fast' },
    { oauthProvider: 'claude', model: 'claude-sonnet-5-5', role: 'coder' },
    { oauthProvider: 'claude', model: 'claude-opus-5-5', role: 'planner' },
  ];
  const run = (text, floorRole) => tr.classifyAndSelect({
    messages: [{ role: 'user', content: text }],
    provider: { routingMode: 'auto' },
    orchestrator: { enabled: true, providers: roster },
    // Only this roster: no account another test left in the shared test home (a Grok CLI account
    // made this pick grok-4.5 for the proof, 5 Dec).
    oauthAccounts: [],
    autoRouterConfig: { enabled: false },
    callClassifier: async () => ({ content: JSON.stringify({ tier: 'small', role: 'fast', model: 'claude-haiku-5-5', complexity: 1 }) }),
    floorRole,
    timeoutMs: 300,
  });
  const a = await run('add a reset button to the form', 'coder');
  assert.notEqual(a.chosen.model, 'claude-haiku-5-5', 'one coding model never runs on the fast model');
  const b = await run('prove that the product of two odd numbers is odd', '');
  assert.equal(b.chosen.model, 'claude-opus-5-5', 'a proof runs on the strong model');
});

// Round 9b (3 Dec): with Swarm on, "what does app.js do?" was planned for a fast model but ran on
// Opus (the Swarm lift to the Supervisor tier), 128K tokens.
test('with Swarm on, only a turn planned as a team is lifted to the Supervisor tier', async () => {
  const tr = require('../electron/task-router');
  const roster = { all: [
    { oauthProvider: 'claude', model: 'claude-haiku-5-5', role: 'fast' },
    { oauthProvider: 'claude', model: 'claude-sonnet-5-5', role: 'coder' },
    { oauthProvider: 'claude', model: 'claude-opus-5-5', role: 'planner' },
  ] };
  const loop = fs.readFileSync(path.join(ROOT, 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /plannedPlan = pre\.plan \|\| '';/);
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'task-router.js'), 'utf8');
  assert.match(src, /\(!plannedPlan \|\| plannedPlan === 'team'\)/);
  const pick = (plannedPlan) => tr.classifyAndSelect({
    messages: [{ role: 'user', content: 'add a reset button to the form and wire it to the three inputs' }],
    // Its own signed-in account: without one the selector listed this Mac's real accounts, so the test
    // passed here and failed on a clean CI machine (3 Dec, v1.7.42 release build).
    oauthAccounts: [{ id: 'claude', provider: 'claude', account: 'test' }],
    provider: { routingMode: 'auto' }, swarm: true, plannedPlan, autoRouterConfig: { enabled: false }, timeoutMs: 300,
    callClassifier: async () => ({ content: JSON.stringify({ tier: 'heavy', role: 'coder', complexity: 3 }) }),
    orchestrator: { enabled: true, providers: roster.all },
  });
  assert.equal((await pick('team')).chosen.model, 'claude-opus-5-5', 'a team turn: the Supervisor tier');
  assert.notEqual((await pick('solo')).chosen.model, 'claude-opus-5-5', 'one coding model: not lifted');
});

// 26 Dec 2026: "Wipe it, please." reached the AI without any tools, because Tiny was 92% sure that it was small talk.
test('a short order never loses its tools, however sure Tiny is that it is small talk', () => {
  const g = { plan: 'chat', p: 0.99 };
  const orders = ['Wipe it, please.', 'publish it', 'try again please', 'send it', 'undo that please', 'bigger please', 'darker', 'one more time', 'use swarm', 'continue', 'finish it', 'ship it', 'download it', 'click enter', 'clean up', 'also for windows', 'great, now publish it', 'thanks, send it to Bob', 'nice, one more', 'hello world page please', 'mach es weg', 'lösche es bitte', 'nochmal bitte', 'corrige-le', 'envíalo', 'recommence', 'इसे ठीक करो', 'এটা ঠিক করো', 'أصلحه', '修复它'];
  assert.deepEqual(orders.filter((text) => adv.mayChange('solo', g, { text })), []);
  const talk = ['cheers mate', 'good morning', 'Thank you so much!', 'nice one', 'lol', 'see you tomorrow', 'who are you?', 'have a nice day', 'love it', 'well done', 'hello, how are you today?', 'danke dir', 'Guten Morgen!', 'merci beaucoup', 'buenas noches', 'धन्यवाद', 'ধন্যবাদ', 'شكرا', '谢谢'];
  assert.deepEqual(talk.filter((text) => !adv.mayChange('solo', g, { text })), []);
});
