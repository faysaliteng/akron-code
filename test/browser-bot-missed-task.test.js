'use strict';
require('./helpers/seal-home');
// Browser Bot: a one-time task that came due while the browser was closed was dropped without a word, because the sync
// at start cleared the alarm that was about to fire. It runs when the browser opens soon after, else it says "missed".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const BOT = path.join(__dirname, '..', 'resources', 'akron-browser-bot');
const HOUR = 3600000;

function at(ms) {
  const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
  return { specificDate: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, specificTime: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

async function load(t, { schedules, alarms }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-sched-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const d of ['background', 'shared']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  // The wait before "missed" is shortened; everything else is the shipped file.
  const src = fs.readFileSync(path.join(BOT, 'background', 'scheduler.js'), 'utf8');
  assert.match(src, /const SETTLE_MS = 5000;/);
  fs.writeFileSync(path.join(dir, 'background', 'scheduler.js'), src.replace('const SETTLE_MS = 5000;', 'const SETTLE_MS = 60;'));
  fs.copyFileSync(path.join(BOT, 'shared', 'schedules.js'), path.join(dir, 'shared', 'schedules.js'));
  const state = { schedules, alarms: new Map(alarms.map((a) => [a.name, a])), ran: [], hold: null };
  globalThis.__bot = state;
  fs.writeFileSync(path.join(dir, 'background', 'storage.js'), 'const b=globalThis.__bot;export const getSchedules=async()=>b.schedules;export const saveSchedules=async(l)=>{b.schedules=l;};export const getSettings=async()=>({soundOnComplete:false});');
  fs.writeFileSync(path.join(dir, 'background', 'run-task.js'), 'const b=globalThis.__bot;export async function runTask(x){b.ran.push(x.text);if(b.hold)await b.hold;return{conversation:[{role:"assistant",content:"done"}]};}');
  fs.writeFileSync(path.join(dir, 'background', 'brand-guard.js'), 'export async function assertBrandIntact(){}');
  fs.writeFileSync(path.join(dir, 'background', 'offscreen-host.js'), 'export function playChime(){}');
  globalThis.chrome = {
    alarms: { getAll: async () => [...state.alarms.values()], create: (name, o) => { state.alarms.set(name, { name, scheduledTime: o.when, periodInMinutes: o.periodInMinutes }); }, clear: async (n) => state.alarms.delete(n) },
    tabs: { create: async () => ({ id: 1 }), get: async () => ({ status: 'complete' }), remove: async () => {} },
    runtime: { getPlatformInfo: async () => ({}), getURL: (u) => u }, notifications: { create() {} },
  };
  t.after(() => { delete globalThis.chrome; delete globalThis.__bot; });
  const mod = await import(pathToFileURL(path.join(dir, 'background', 'scheduler.js')).href);
  return { mod, state };
}
const once = (ms, more = {}) => ({ id: 'a', enabled: true, repeatType: 'once', prompt: 'go', ...at(ms), ...more });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('an alarm that waits to fire is kept, and its task runs', async (t) => {
  const { mod, state } = await load(t, { schedules: [once(Date.now() - 2 * HOUR)], alarms: [{ name: 'autobot_sched_a', scheduledTime: Date.now() - 2 * HOUR }] });
  await mod.syncAlarms();
  assert.ok(state.alarms.has('autobot_sched_a'), 'the alarm was cleared before it could fire');
  await mod.runScheduledTask('a');
  assert.deepStrictEqual(state.ran, ['go']);
  assert.strictEqual(state.schedules[0].lastStatus, 'ok');
  assert.strictEqual(state.schedules[0].enabled, false);
});

test('an alarm that is firing right now is not called missed', async (t) => {
  const { mod, state } = await load(t, { schedules: [once(Date.now() - HOUR)], alarms: [] });
  let go; state.hold = new Promise((r) => { go = r; });
  await mod.syncAlarms(); // the worker starts because the alarm fired: the alarm is gone from the list already
  const run = mod.runScheduledTask('a');
  await wait(700);
  assert.strictEqual(state.schedules[0].enabled, true);
  assert.strictEqual(await mod.runScheduledTask('a'), null, 'a second run started beside the first');
  go(); await run; await wait(120);
  assert.deepStrictEqual(state.ran, ['go']);
  assert.strictEqual(state.schedules[0].lastStatus, 'ok');
});

test('a task with no alarm whose time has passed says so', async (t) => {
  const { mod, state } = await load(t, { schedules: [once(Date.now() - HOUR)], alarms: [] });
  await mod.syncAlarms(); await wait(150);
  assert.deepStrictEqual(state.ran, []);
  assert.strictEqual(state.schedules[0].lastStatus, 'missed');
  assert.strictEqual(state.schedules[0].enabled, false);
});

test('days later it does not run by surprise; "Run now" still does', async (t) => {
  const { mod, state } = await load(t, { schedules: [once(Date.now() - 50 * HOUR)], alarms: [] });
  await mod.runScheduledTask('a');
  assert.deepStrictEqual(state.ran, []);
  assert.strictEqual(state.schedules[0].lastStatus, 'missed');
  await mod.runScheduledTask('a', { manual: true });
  assert.deepStrictEqual(state.ran, ['go']);
});

test('a coming one-time task and an interval task are armed as before', async (t) => {
  const { mod, state } = await load(t, { schedules: [once(Date.now() + 5 * HOUR), { id: 'b', enabled: true, everyMinutes: 30, prompt: 'x' }], alarms: [{ name: 'autobot_sched_old' }] });
  await mod.syncAlarms(); await wait(120);
  assert.deepStrictEqual([...state.alarms.keys()].sort(), ['autobot_sched_a', 'autobot_sched_b']);
  assert.strictEqual(state.schedules[0].lastStatus, undefined);
});
