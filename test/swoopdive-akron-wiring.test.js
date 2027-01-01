'use strict';
require('./helpers/seal-home');
// SwoopDive in Akron: the overlay guide layer (electron/computer-hud.js), the IPC ops (electron/ipc/ipc-swoopdive.js)
// and the /swoopdive chat entry. The agent itself is the swoopdive/ package; this test covers Akron's wiring of it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeLive, fakeWatcher } = require('./helpers/fake-live');

const ROOT = path.join(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
function fakeTree(nodes, app = { name: 'Fake', bundleId: 'com.fake', pid: 42 }, extra = {}) {
  return { ok: true, snap: 's' + Math.random().toString(36).slice(2, 6), app, focusedWindow: 'Main', inspected: nodes.length, elapsedMs: 1,
    nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Main', x: 0, y: 0, w: 800, h: 600 }, ...nodes.map((n, k) => ({ i: k + 1, p: 0, d: 1, actions: ['Press'], enabled: true, ...n }))], ...extra };
}
const IDLE = { userInput: false, mouseIdleMs: 99999, keyIdleMs: 99999, clickIdleMs: 99999 };
function fakeMonitor() {
  const subs = new Set();
  let lastAt = 0; let lastKind = ''; let ready = true;
  const m = {
    started: 0, stopped: 0,
    start() { m.started++; return true; }, stop() { m.stopped++; },
    on(fn) { subs.add(fn); return () => subs.delete(fn); },
    inputSince: (t) => lastAt > t, lastInputAt: () => lastAt,
    status: () => ({ running: true, ready, lastInputAt: lastAt, lastKind, count: 0, error: '' }),
    input(kind) { lastAt = Date.now(); lastKind = kind; for (const f of subs) f({ type: 'input', kind, at: lastAt }); },
    esc2() { lastAt = Date.now(); for (const f of subs) f({ type: 'stop', why: 'esc2', at: lastAt }); },
    setReady(v) { ready = v; },
  };
  return m;
}

// ---- 16. the overlay guide, the IPC ops and the chat entry
test('hud + ipc + chat: the guide layer draws circles, arrows and a step card; steer / interrupt / live ops exist; /swoopdive is a slash command without App.jsx', async () => {
  const hud = read('electron/computer-hud.js');
  assert.ok(/window\.__akronSetGuide = \(g\) =>/.test(hud));
  assert.ok(/id="guide"/.test(hud) && /id="card"/.test(hud) && /marker-end/.test(hud));
  assert.ok(/async function showGuide\(/.test(hud) && /function clearGuide\(\)/.test(hud));
  assert.ok(/showGuide, clearGuide,/.test(hud), 'exported');
  assert.ok(/__akronSetGuide && window\.__akronSetGuide\(null\)/.test(hud), 'clearMarks clears the guide too');
  const ipc = require('../electron/ipc/ipc-swoopdive');
  assert.deepStrictEqual(ipc.liveKeysFromSettings({ provider: { baseURL: 'https://api.openai.com/v1', apiKey: 'sk-a' }, providers: [{ baseURL: 'https://generativelanguage.googleapis.com/', apiKey: 'g-b' }, { baseURL: 'https://my.qwen.example/v1', apiKey: 'q' }] }), { openai: 'sk-a', gemini: 'g-b' });
  assert.deepStrictEqual(ipc.liveKeysFromSettings({ provider: { baseURL: 'https://my.qwen.example/v1', apiKey: 'q' } }), {}, 'a custom endpoint is not a realtime provider');
  const handlers = new Map();
  const dir = tmp('dd4-ipc-');
  const events = [];
  const live = fakeLive([], { any: false });
  const mon = fakeMonitor();
  ipc.register({
    ipcMain: { handle: (c, f) => handlers.set(c, f) }, store: { getFeatures: () => ({ deepdive: true }), getSettings: () => ({ deepdiveSpeed: 'fast' }) }, broadcast: (e) => events.push(e),
    createNative: () => ({ status: () => ({}), tree: async () => fakeTree([{ role: 'AXButton', title: 'OK', x: 1, y: 1, w: 9, h: 9 }]), node: async () => ({ ok: true }), activity: async () => IDLE }),
    journalDir: dir, grantsFile: path.join(dir, 'g.json'), platform: 'darwin', hud: { onStop: () => {} }, confirm: async () => true, audit: () => {}, listAudit: () => [],
    model: { decide: async () => ({ verdict: 'allow' }), hasFast: () => false, stats: () => ({}) },
    monitor: mon, watcher: fakeWatcher(), web: null, judge: null, live, tiny: null, openApp: async () => {},
  });
  const call = (op, p) => handlers.get('autobot:swoopdive')({}, op, p || {});
  let st = await call('status');
  assert.deepStrictEqual(st.speeds, ['deliberate', 'balanced', 'fast']);
  assert.strictEqual(st.live.any, false);
  assert.strictEqual((await call('steer', { text: 'wait' })).code, 'no_run');
  assert.strictEqual((await call('interrupt', {})).code, 'no_run');
  assert.strictEqual((await call('live', {})).ok, true);
  const r = await call('run', { task: 'x' });
  assert.deepStrictEqual([r.ok, r.code], [false, 'no_live']);
  assert.match(r.error, /OpenAI|Gemini/);
  assert.strictEqual(live.opened, 0, 'no key: nothing else runs in its place');
  // With a key: the live loop runs, drive mode by default.
  live.available = () => ({ any: true });
  assert.strictEqual((await call('status')).live.any, true);
  assert.strictEqual((await call('run', { task: 'x' })).ok, true);
  for (let i = 0; i < 100 && !live.texts.length; i++) await new Promise((rr) => setTimeout(rr, 5));
  st = await call('status');
  assert.deepStrictEqual([st.loop.running, st.loop.mode, st.loop.live], [true, 'drive', true]);
  assert.match(live.texts[0], /^Task: x/);
  assert.deepStrictEqual((await call('steer', { text: 'carry on' })).action, 'note');
  assert.ok(live.texts.some((t) => /The user says: carry on/.test(t)));
  assert.deepStrictEqual(await call('interrupt', { why: 'you spoke' }), { ok: true, interrupted: true });
  await call('stop', {});
  for (let i = 0; i < 100 && (await call('status')).loop.running; i++) await new Promise((rr) => setTimeout(rr, 5));
  for (let i = 0; i < 100 && !mon.stopped; i++) await new Promise((rr) => setTimeout(rr, 5));
  assert.strictEqual(mon.started, 1, 'the monitor ran for the run');
  assert.ok(mon.stopped >= 1, 'and was stopped after it');
  assert.ok(events.some((e) => e.kind === 'live' && e.streaming === false), 'the stream was closed');
  fs.rmSync(dir, { recursive: true, force: true });
  // The chat entry.
  const cmds = require('../electron/commands');
  const entry = (cmds.BUILTIN || []).find((c) => c.name === 'swoopdive');
  assert.ok(entry && /SwoopDive/.test(entry.description));
  const listed = cmds.listSlashActions({ cwd: ROOT }).find((c) => c.name === 'swoopdive');
  assert.ok(listed && listed.takesArgs === true, 'listed for the slash menu with arguments');
  const slash = read('src/hooks/slashCommands.jsx');
  assert.ok(/case 'swoopdive': \{/.test(slash));
  assert.ok(/dd\('run', \{ task: taskText, mode \}/.test(slash));
  assert.ok(!/swoopdive/i.test(read('src/App.jsx')), 'App.jsx knows nothing about it');
  const panel = read('src/components/swoopdive/SwoopDivePanel.jsx');
  for (const s of ['data-testid="swoopdive-needs-key"', 'data-testid="swoopdive-listen"', 'data-testid="swoopdive-steer"', 'Speak replies']) assert.ok(panel.includes(s), s);
  const hook = read('src/hooks/useSwoopDiveListen.js');
  assert.ok(/BARGE_IN_OPTS/.test(hook) && /onInterrupt/.test(hook) && /transcribeSamples/.test(hook));
  assert.ok(!/MediaRecorder|fs\.|writeFile/.test(hook), 'nothing is recorded to disk');
});

test('sync: every source file of the macOS helper that is built comes from SwoopDive, not only the first one', () => {
  const root = path.join(__dirname, '..'); const build = fs.readFileSync(path.join(root, 'scripts', 'build-computer-helper.sh'), 'utf8'); const named = [...new Set([...build.matchAll(/native\/computer-helper\/(\w+\.swift)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(fs.readdirSync(path.join(root, 'native', 'computer-helper')).filter((f) => f.endsWith('.swift')).sort(), named, 'built and there are the same files'); assert.ok(named.length > 4);
  const sync = fs.readFileSync(path.join(root, 'scripts', 'sync-swoopdive.sh'), 'utf8'); assert.match(sync, /cp "\$FROM"\/native\/computer-helper-mac\/\*\.swift "\$TO\/\.\.\/native\/computer-helper\/"/);
  assert.match(fs.readFileSync(path.join(root, 'native', 'computer-helper', 'Line.swift'), 'utf8'), /mics/, 'the helper knows the question for the microphones that the engine asks');
});
