'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The chat agent's own way to start SwoopDive (electron/swoopdive-tool.js): offered only where it can run, gated as
// full-control Computer Use, answers when the job has ended, stops with the chat, and never takes the task's words
// (a model wrote them) as the user's yes to a payment. No real screen, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tool = require('../electron/swoopdive-tool');
const T = require('../electron/tools');

function register({ computerUse = true, flag = true, key = true, run = async () => ({ status: 'done', message: 'Saved.', actions: 3, ms: 1200 }), platform = 'darwin' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-chat-'));
  const cards = []; const claims = [];
  const api = require('../electron/ipc/ipc-swoopdive').register({
    ipcMain: { handle() {} }, store: { getFeatures: () => ({ deepdive: flag, computerUse }), getSettings: () => ({}) }, broadcast: () => {}, journalDir: dir, grantsFile: path.join(dir, 'g.json'), platform,
    computer: { setEnabled() {}, claimInput: (o) => { claims.push('+' + o); return { ok: true }; }, releaseInput: (o) => { claims.push('-' + o); return { ok: true }; } },
    computeruse: { status: () => ({ grant: 'none' }), satisfies: () => { cards.push('grant'); return false; } }, pendingComputerUseRef: { waiters: new Map() },
    createNative: () => ({ status: () => ({}), ping: async () => ({}), watchStart: async () => ({}), tree: async () => ({ nodes: [] }), node: async () => ({}), clickAt: async () => ({}) }), hud: { onStop() {}, setSession() {} }, confirm: async () => false, audit: () => {},
    model: {}, judge: null, monitor: null, watcher: { isOn: () => false, info: () => null }, live: { backend: 'fake', available: () => ({ any: key }), open: async () => { throw new Error('not used'); } }, warmOnStart: false,
  });
  const seen = [];
  const a = api.getAgent();
  a.run = async (o) => { seen.push(o); return run(o, a); };
  return { dir, cards, claims, seen, agent: a, done: () => { tool.setService(null); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('one definition, wired to the gated executor, at the full-control tier', () => {
  const defs = T.toolDefinitions.filter((d) => d.name === tool.NAME);
  assert.equal(defs.length, 1);
  assert.deepEqual(defs[0].parameters.required, ['task']);
  assert.equal(T.executorsByTool[tool.NAME], 'computer_swoopdive_run');
  assert.equal(T.isMutatingTool(tool.NAME), true);
  const { computerTierFor } = require('../electron/bridge-approval');
  assert.equal(computerTierFor(tool.NAME, {}).tier, 'full_control');
});

test('offered to a model and to a CLI only while it is on, on a platform with a helper, with or without a live key', () => {
  const bridge = require('../electron/tool-bridge');
  const listed = () => bridge.bridgeTools(T.toolDefinitions, ['computer']).some((d) => d.name === tool.NAME);
  tool.setService(null);
  assert.deepEqual([tool.offered(), listed()], [false, false], 'no app: no tool');
  for (const [o, want] of [[{}, true], [{ flag: false }, false], [{ key: false }, true], [{ computerUse: false }, false], [{ platform: 'sunos' }, false]]) {
    let h; try { h = register(o); } catch (e) { if (o.platform) { tool.setService(null); continue; } throw e; }
    assert.deepEqual([tool.offered(), listed()], [want, want], JSON.stringify(o));
    h.done();
  }
  const loop = fs.readFileSync(path.join(__dirname, '../electron/agent-loop.js'), 'utf8');
  assert.match(loop, /name === 'mcp__computer__swoopdive' && !require\('\.\/swoopdive-tool'\)\.offered\(\)\) return false/);
});

test('a job: no second card, the answer is how it ended, the mouse is claimed and given back', async () => {
  const h = register();
  const r = await tool.execute({ task: ' Save the note ', app: 'Notes', maxMinutes: 99 }, { userWords: 'save my note' });
  assert.equal(r, 'SwoopDive ended (done): Saved. [3 actions, 1.2 s]');
  assert.deepEqual([h.seen[0].task, h.seen[0].app, h.seen[0].words, h.seen[0].maxMs, h.seen[0].mode], ['Save the note', 'Notes', 'save my note', 600000, 'drive']);
  assert.equal(h.cards.length, 0, 'the tool gate asked already');
  await new Promise((s) => setTimeout(s, 5));
  assert.deepEqual(h.claims, ['+swoopdive', '-swoopdive']);
  h.done();
});

test('a job that did not end well is an error to the model, and a stopped one is not started again', async () => {
  let h = register({ run: async () => ({ status: 'handover', message: 'A password field.', actions: 1, ms: 10 }) });
  let r = await tool.execute({ task: 'x' }, {});
  assert.deepEqual([r.isError, /handover\): A password field/.test(r.content)], [true, true]);
  h.done();
  h = register({ run: async () => { throw new Error('socket closed'); } });
  r = await tool.execute({ task: 'x' }, {});
  assert.deepEqual([r.isError, /failed\): socket closed/.test(r.content)], [true, true]);
  h.done();
  assert.equal((await tool.execute({ task: 'x' }, {})).isError, true, 'no app window');
});

test('Stop in the chat stops the run', async () => {
  let end; const stops = [];
  const h = register({ run: () => new Promise((s) => { end = s; }) });
  h.agent.stop = (why) => { stops.push(why); end({ status: 'stopped', message: 'Stopped.', ms: 5 }); return true; };
  const ac = new AbortController();
  const p = tool.execute({ task: 'x' }, { signal: ac.signal });
  await new Promise((s) => setTimeout(s, 60));
  ac.abort();
  const r = await p;
  assert.deepEqual(stops, ['user']);
  assert.match(r.content, /The user stopped it: do not start it again/);
  const late = await tool.execute({ task: 'x' }, { signal: ac.signal });
  assert.equal(late.isError, true, 'a chat that was stopped already starts nothing');
  h.done();
});

test('the chat gives the user\'s own words, and never a sub-agent\'s prompt', () => {
  const loop = fs.readFileSync(path.join(__dirname, '../electron/agent-loop.js'), 'utf8');
  assert.match(loop, /userWords: depth === 0 \? ownWords : ''/);
  assert.match(loop, /const ownWords = require\('\.\/user-words'\)\.userWordsOnly\(/, 'without the note that carries the last turn\'s tool results');
  const live = fs.readFileSync(path.join(__dirname, '../swoopdive/src/live-loop.js'), 'utf8');
  assert.match(live, /needs\(verdict, cmd, r\.words\b/);
});

test('a request that needs the screen is known as one, in every language of the app; coding talk is not', () => {
  const bridge = require('../electron/tool-bridge');
  for (const s of ['Use the computer: work out 63 times 27 in Calculator.', 'open DaVinci Resolve and cut the clip', 'swoopdive: tidy my notes', 'take over my mac and rename the files in Finder', 'open the Notes app', 'use Spotify to play jazz',
    'usa mi ordenador para abrir la calculadora', 'utilise mon ordinateur', 'benutze meinen Computer', 'আমার কম্পিউটার ব্যবহার করো', 'मेरे कंप्यूटर पर खोलो', '使用我的电脑打开计算器', 'استخدم حاسوبي']) {
    assert.equal(tool.wantsComputer(s), true, s);
    assert.ok(bridge.bridgeGroupsFor(s).includes('computer'), s);
    assert.equal(bridge.promptWantsBridge(s), true, s);
  }
  for (const s of ['build a calculator app in React', 'fix the login bug', 'write a Slack bot', 'use Slack API to post a message', 'explain finder patterns in QR codes', 'what does main.js do?', 'a deep dive into closures', '']) assert.equal(tool.wantsComputer(s), false, s);
});

test('the live model is the user\'s choice: the key they chose, its own model id, and a hint instead of a silent switch when its account is empty', () => {
  const host = require('../electron/swoopdive-host');
  const pick = (settings, keys) => { const r = host.realtimeFor({ settings, keychain: (s) => keys[s] || '' }); return r && [r.backend, r.model, r.has]; };
  const both = { openai: 'a', gemini: 'b' };
  assert.equal(pick({}, both)[0], 'openai');
  assert.equal(pick({ deepdiveLiveBackend: 'gemini' }, both)[0], 'gemini');
  assert.deepEqual(pick({}, both)[2], { openai: true, gemini: true });
  assert.equal(pick({ deepdiveLiveModel: 'gpt-realtime-x' }, both)[1], 'gpt-realtime-x');
  assert.doesNotMatch(pick({ deepdiveLiveBackend: 'gemini', deepdiveLiveModel: 'gpt-realtime-x' }, both)[1], /gpt/, 'the other company never gets this id');
  assert.equal(pick({}, { gemini: 'b' })[0], 'gemini');
  assert.equal(pick({}, {}), null);
  const end = { status: 'failed', backend: 'openai', message: 'You have no credits remaining.' };
  assert.match(host.withKeyHint(end, { openai: true, gemini: true }).message, /You also have a Gemini key: choose Gemini/);
  assert.equal(host.withKeyHint(end, { openai: true }), end);
  const other = { status: 'done', message: 'The page shows 3 credits.' };
  assert.equal(host.withKeyHint(other, { gemini: true }), other);
});

test('the user\'s hand on the mouse is no stop: the time they have it is not the job\'s, and the agent is told to go on', async () => {
  const chat = require('../electron/swoopdive-chat'); const was = process.env.AKRON_SWOOPDIVE_STEPS; process.env.AKRON_SWOOPDIVE_STEPS = '1'; chat._minute(300); // a "minute" of 0.3 seconds: long enough for a busy computer to keep up
  let hand = 0; const rest = (ms) => new Promise((r) => setTimeout(r, ms));
  tool.setService({ ready: () => true, busy: () => false, stepsUnavailable: () => '', announce() {}, endSteps: async () => {}, handTime: () => hand });
  const provider = { id: 'p', model: 'claude-sonnet-5-6', transport: 'anthropic', apiKey: 'x', enabled: true }; const job = (work, more = {}) => chat.runJob({ task: 'x', provider, runAgent: work, ...more });
  const until = (ms) => async ({ signal, messages }) => { const end = Date.now() + ms; while (Date.now() < end && !signal.aborted) await rest(10); return signal.aborted ? messages : [...messages, { role: 'assistant', content: 'It is saved.' }]; };
  try {
    hand = 0; const held = job(until(1000), { maxMinutes: 2 }); await rest(60); hand = 1500; const a = await held; assert.equal(a.ok, true, a.text);
    hand = 0; const b = await job(until(4000), { maxMinutes: 2 }); assert.deepEqual([b.ok, /longer than its time/.test(b.text)], [false, true], 'without their hand the time the agent gave holds');
    hand = 0; const long = job(until(30000)); await rest(50); hand = 60000; const c = await long; assert.equal(c.ok, false); assert.match(c.text, /not finished; the user had the mouse or keyboard for 60 s/); assert.match(c.text, /Nobody stopped it.*call swoopdive again now with what is still left/); assert.doesNotMatch(c.text, /do not start it again/);
    const d = job(until(5000)); await rest(50); assert.equal(chat.stopJobs(), true); assert.match((await d).text, /The user stopped SwoopDive: do not start it again unless they ask/, 'the Stop button stays a stop');
    assert.match(chat.systemPrompt(), /reaching for the mouse or keyboard is no stop[\s\S]*never end the job, give up or ask whether to go on/);
  } finally { chat._minute(60000); tool.setService(null); if (was === undefined) delete process.env.AKRON_SWOOPDIVE_STEPS; else process.env.AKRON_SWOOPDIVE_STEPS = was; }
});
