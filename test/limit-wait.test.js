'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 37: every plan at its limit -> the chat offers to continue when the
// first one resets (electron/limit-wait.js, src/utils/limitWait.js,
// src/components/chat/LimitWaitBar.jsx).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const wait = require('../electron/limit-wait');
const gate = require('../electron/provider-gate');

test('resetAt: the soonest reset among dead and cooling rows; nothing known -> 0', () => {
  gate.reset();
  const a = { model: 'claude-opus-5-5', oauthProvider: 'claude:a', transport: 'cli' };
  const b = { model: 'gemini-4-carbon-high', oauthProvider: 'antigravity:b', transport: 'cli' };
  const now = Date.now();
  gate.markAccountDead(a, 'weekly limit', 3 * 3600 * 1000);
  gate.markAccountDead(b, 'five-hour limit', 40 * 60000);
  const at = wait.resetAt([a, b], gate, now);
  assert.ok(Math.abs(at - (now + 40 * 60000)) < 5000, `soonest is the 40-minute one, got ${(at - now) / 60000} min`);
  gate.reset();
  assert.strictEqual(wait.resetAt([a, b], gate, now), 0, 'no limit known');
  gate.markAccountDead(a, 'far away', 30 * 24 * 3600 * 1000);
  assert.strictEqual(wait.resetAt([a], gate, now), 0, 'more than a week away is not offered');
  gate.reset();
});

test('event: a plain sentence with the clock time and how long', () => {
  const now = new Date(2026, 11, 2, 13, 42).getTime();
  const ev = wait.event(new Date(2026, 11, 2, 14, 20).getTime(), now);
  assert.strictEqual(ev.type, 'limit-wait');
  assert.strictEqual(ev.text, 'Every plan in this turn is at its limit until 14:20 (in 38 min).');
  assert.match(wait.event(new Date(2026, 11, 4, 9, 5).getTime(), now).text, /until \w{3} 09:05 \(in \d+ h\)/);
  assert.strictEqual(wait.event(now - 1, now), null);
});

test('chat side: offer, schedule, due once when the chat is idle', async () => {
  const lw = await import(path.join(__dirname, '..', 'src', 'utils', 'limitWait.js'));
  let m = lw.addOffer({}, { type: 'limit-wait', convId: 'c1', untilMs: 1000, text: 'x' });
  // Hunt 59: the sentence is written in the renderer in the UI's language (offerText), not copied from
  // the main process's hand-built 24-hour clock.
  assert.deepStrictEqual(m, { c1: { untilMs: 1000, text: lw.offerText(1000), scheduled: false } });
  assert.notStrictEqual(m.c1.text, 'x');
  assert.deepStrictEqual(lw.due(m, 2000), [], 'an offer that was not accepted never sends');
  m = lw.schedule(m, 'c1');
  assert.deepStrictEqual(lw.due(m, 500), [], 'not before the reset');
  assert.deepStrictEqual(lw.due(m, 2000, (id) => id === 'c1'), [], 'not while the chat is busy');
  assert.deepStrictEqual(lw.due(m, 2000, () => false), ['c1']);
  assert.deepStrictEqual(lw.drop(m, 'c1'), {});
  assert.strictEqual(lw.addOffer(m, { type: 'limit-wait', untilMs: 5 }), m, 'no chat id: ignored');
  assert.match(lw.CONTINUE_TEXT, /^Continue where you stopped/);
});

test('wired: the failover loop emits it, App schedules and sends it, the bar offers both choices', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const llm = read('electron', 'llm.js');
  assert.strictEqual((llm.match(/const ev = w\.event\(w\.resetAt\(list, gate\)\); if \(ev\) emit\(ev\);/g) || []).length, 2, 'both give-up paths');
  assert.match(read('electron', 'provider-gate.js'), /function deadUntilOf\(p\)/);
  const app = read('src', 'App.jsx');
  assert.match(app, /evt\.type === 'limit-wait'\) setLimitWait\(\(m\) => addLimitOffer\(m, evt\)\)/);
  assert.match(app, /for \(const id of ids\) send\(CONTINUE_TEXT, \[\], id\);/);
  assert.match(app, /<LimitWaitBar entry=\{activeId \? limitWait\[activeId\] : null\}/);
  const bar = read('src', 'components', 'chat', 'LimitWaitBar.jsx');
  assert.match(bar, /Continue at \{at\}/);
  assert.match(bar, /'Cancel' : 'Not now'/);
});

test('plan usage: windows from Claude Code\'s own rate-limit event, newest per account', async () => {
  const pu = require('../electron/plan-usage');
  pu._reset();
  const now = 1796000000000;
  const info = { status: 'allowed', resetsAt: 1796220000, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.24, resetsAt: 1796220000, status: 'allowed' }, seven_day: { utilization: 0.61, resetsAt: 1796317200, status: 'allowed' } } };
  const e = pu.record('claude:me', info, { now });
  assert.deepStrictEqual(e.windows.map((w) => [w.name, w.used]), [['weekly', 0.61], ['5-hour', 0.24]]);
  assert.strictEqual(e.windows[1].resetAtMs, 1796220000 * 1000);
  pu.record('claude:me', { ...info, unifiedWindows: { five_hour: { utilization: 0.3, resetsAt: 1796220000 } } }, { now: now + 1 });
  assert.strictEqual(pu.list(now + 2).length, 1, 'one row per account');
  assert.strictEqual(pu.list(now + 2)[0].windows[0].used, 0.3);
  assert.strictEqual(pu.list(1796220000 * 1000 + 1)[0].windows[0].status, 'reset', 'a passed reset shows as reset');
  assert.strictEqual(pu.record('', info), null);
  const card = await import(path.join(__dirname, '..', 'src', 'components', 'chat', 'PlanUsageCard.jsx')).catch(() => null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /require\('\.\/plan-usage'\)\.record\(state\.account, info\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'EnvPanelView.jsx'), 'utf8'), /<PlanUsageCard refreshKey=/);
  void card;
  pu._reset();
});

test('plan usage line: the day is named when the reset is not today', async () => {
  const fs2 = require('fs');
  const src = fs2.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'PlanUsageCard.jsx'), 'utf8');
  // The component file imports React; test the pure line builder by evaluating it in isolation.
  const body = src.slice(src.indexOf('export function usageLine'), src.indexOf('export function PlanUsageCard')).replace('export function', 'function');
  const usageLine = new Function(`${body}; return usageLine;`)();
  const now = new Date(2026, 11, 2, 18, 48).getTime();
  assert.strictEqual(usageLine({ name: '5-hour', used: 0.34, resetAtMs: new Date(2026, 11, 2, 21, 0).getTime(), status: 'allowed' }, now), '5-hour · 34% used · resets 21:00');
  assert.strictEqual(usageLine({ name: 'weekly', used: 0.51, resetAtMs: new Date(2026, 11, 3, 18, 0).getTime(), status: 'allowed' }, now), 'weekly · 51% used · resets Thu 18:00');
  assert.strictEqual(usageLine({ name: 'weekly', used: 1, resetAtMs: 0, status: 'rejected' }, now), 'weekly · at its limit');
});
