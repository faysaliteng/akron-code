'use strict';
require('./helpers/seal-home');
process.env.AKRON_SWOOPDIVE_STEPS = '1'; // the ordinary loop with one call for each step; the quick way has its own file (swoopdive-drive.test.js)
// The SwoopDive button at the message box: a chat with it on works through SwoopDive's steps and through nothing else,
// driven by the chat's own model. No real screen, no network, no model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const chat = require('../electron/swoopdive-chat');
const tool = require('../electron/swoopdive-tool');
const bridge = require('../electron/tool-bridge');
const T = require('../electron/tools');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const CLAUDE = { transport: 'anthropic', oauthProvider: 'claude:1', model: 'claude-sonnet-5-6' };
const ZCODE = { transport: 'cli', cliMode: true, cliId: 'zcode', model: 'glm-5.3' };
const CODEX = { transport: 'codex', oauthProvider: 'chatgpt:1', model: 'gpt-5.5' };
const KEYED = { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.5' };

function app({ screen = 'granted', trusted = true, platform = 'darwin', packaged = true, flag = true, badge = undefined, shellProcess = undefined } = {}) {
  const handlers = new Map(); const log = []; const events = [];
  const state = { screen, trusted, flag };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-button-'));
  const ws = require('../electron/window-security');
  const keep = [ws.isTrustedRendererEvent, ws.isAllowedIpcSender];
  ws.isTrustedRendererEvent = () => true; ws.isAllowedIpcSender = () => true;
  let end = null; const runs = []; const stops = [];
  const hud = { stopped: [], sessions: [], setSession: (s) => { hud.sessions.push(s); log.push(s.active ? 'sign on' : 'sign off'); }, onStop: (f) => { hud.stopped.push(f); return () => {}; }, withSuspendedShortcut: async (f) => { log.push('esc aside'); await f(); log.push('esc back'); } };
  require('../electron/ipc/ipc-swoopdive').register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, platform, journalDir: dir, grantsFile: path.join(dir, 'g.json'), warmOnStart: false, audit: () => {}, hud, ...(badge ? { badge } : {}),
    electron: { app: { isPackaged: packaged, shellProcess }, systemPreferences: { isTrustedAccessibilityClient: () => { log.push('ask accessibility'); return false; } }, desktopCapturer: { getSources: async () => { log.push('ask screen'); return []; } }, shell: { openExternal: async (u) => { log.push('open ' + u.split('?')[1]); } } },
    execFile: (bin, args, o, cb) => { log.push([bin, ...args].join(' ')); cb(null); },
    computer: { claimInput: () => { if (!state.held) log.push('claim'); state.held = true; return { ok: true }; }, releaseInput: () => { state.held = false; log.push('release'); }, setEnabled: () => {} },
    computeruse: { status: () => ({ grant: 'none' }), satisfies: () => false, probePermissions: () => ({}), screenRecordingStatus: () => state.screen, accessibilityTrusted: () => state.trusted },
    pendingComputerUseRef: { waiters: new Map() }, broadcast: (...a) => events.push(a[a.length - 1]), store: { getFeatures: () => ({ deepdive: state.flag }), getSettings: () => ({}) },
    createNative: () => ({ ping: async () => ({ ok: true }), key: async (a) => { log.push('key ' + a.combo); } }),
    createStepAgent: (o) => ({
      run: (r) => { runs.push({ ...r, opts: o }); return new Promise((res) => { end = (e) => res({ status: 'done', message: 'ok', actions: 1, ms: 10, ...e }); }); },
      stop: (why) => { stops.push(why); if (end) end({ status: 'stopped', message: 'Stopped.' }); return true; }, close: async () => {}, status: () => ({ running: false }),
    }),
  });
  const op = (name, p) => handlers.get('autobot:swoopdive')({}, name, p);
  return { op, log, events, runs, stops, state, hud, end: (e) => end(e), done: async () => { await tool.endSteps(); tool.setService(null); [ws.isTrustedRendererEvent, ws.isAllowedIpcSender] = keep; fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('only a chat with its button on is changed, and never a sub-agent or a worker', async () => {
  const h = app();
  try {
    assert.equal(chat.applies({ convId: 'c1' }), false);
    assert.equal((await h.op('only', { convId: 'c1', on: true })).on, true);
    assert.equal(chat.applies({ convId: 'c1' }), true);
    for (const o of [{ convId: 'c2' }, { convId: 'c1', depth: 1 }, { convId: 'c1', workerTurn: true }, { convId: 'c1', _chunked: true }, {}]) assert.equal(chat.applies(o), false, JSON.stringify(o));
    assert.equal((await h.op('only', { convId: 'c1' })).on, true, 'asking changes nothing');
    assert.equal((await h.op('only', { convId: 'c1', on: false })).on, false);
    assert.equal(chat.applies({ convId: 'c1' }), false);
  } finally { await h.done(); }
});

test('the turn has SwoopDive\'s steps and nothing else', async () => {
  const h = app();
  try {
    const t = chat.turn({ convId: 'c1', provider: CLAUDE, swarm: true, bestOfN: 3, extraTools: [{ name: 'mcp__x__y' }], approveTool: async () => false, delegationOrchestrator: { enabled: true, providers: [CODEX, CLAUDE] } });
    assert.ok(t.opts, t.say);
    assert.deepEqual([...t.opts.toolAllow].sort(), [...tool.STEP_NAMES].sort());
    assert.deepEqual([t.opts.swarm, t.opts.bestOfN, t.opts.extraTools, t.opts.workerTurn, t.opts.nativeReplies], [false, null, [], 'swoopdive', false]);
    assert.deepEqual(t.opts.delegationOrchestrator.providers, [CLAUDE], 'a rescue model has no other hands either: Codex would have its shell in this loop');
    assert.equal(await t.opts.approveTool(tool.STEP_NAMES[0]), true, 'the button is the permission');
    assert.equal(await t.opts.approveTool('run_shell'), false, 'and for nothing else');
    assert.match(chat.turn({ provider: CLAUDE, permissionMode: 'plan' }).say, /Plan/);
  } finally { await h.done(); }
});

test('the model: a picked one stays if it can drive, Auto takes the best that can, and none says so', async () => {
  const h = app();
  try {
    assert.equal(chat.turn({ provider: CLAUDE }).opts.provider.model, 'claude-sonnet-5-6');
    assert.equal(chat.turn({ provider: KEYED }).opts.provider.model, 'gpt-5.5');
    assert.equal(chat.turn({ provider: CODEX }).opts.provider.model, 'gpt-5.5', 'Codex drives over its interface for programs, its own shell off');
    assert.match(chat.turn({ provider: { transport: 'cli', cliMode: true, cliId: 'zcode', model: 'glm-5.3' } }).say, /glm-5\.3.*cannot drive it/, 'an agent that cannot be held to SwoopDive alone');
    assert.match(chat.turn({ provider: { cliMode: true, transport: 'cli', oauthProvider: 'antigravity', cliId: 'antigravity-cli', model: 'gemini-3.8-flash' } }).say, /Google does not allow/);
    assert.equal(chat.turn({ provider: { baseURL: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: 'k' } }).opts.provider.model, 'deepseek-chat', 'a model without eyes gets the screen in words');
    assert.equal(chat.canDrive({ baseURL: 'x', model: 'moonshotai/kimi-k2.5' }), true);
    const order = ['gpt-5-mini', 'claude-haiku-5-5', 'gpt-5.5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6'].sort((a, b) => chat.rank(a) - chat.rank(b));
    assert.deepEqual(order, ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-opus-5-6', 'gpt-5.5', 'claude-haiku-5-5', 'gpt-5-mini']);
  } finally { await h.done(); }
});

test('without the macOS permission the answer says so, no model is asked, and the card opens', async () => {
  const h = app({ screen: 'denied' });
  try {
    const seen = [];
    const out = await chat.runTurn({ messages: [{ role: 'user', content: 'open Notes' }], provider: CLAUDE, emit: (e) => seen.push(e.type) }, async () => { throw new Error('a model was asked'); });
    assert.match(out[1].content, /Screen & System Audio Recording/);
    assert.deepEqual(seen, ['model', 'delta', 'usage', 'done']);
    const ev = h.events.find((e) => e && e.kind === 'needs_permission');
    assert.deepEqual(ev.missing, ['screen']);
  } finally { await h.done(); }
});

test('a chat that does not use SwoopDive is left alone: listing the tools (also while a person types) opens no card and asks macOS nothing', async () => {
  const h = app({ screen: 'denied', trusted: false });
  try {
    const before = h.events.length;
    const steps = require('../electron/swoopdive-tool').STEP_NAMES; assert.ok([...steps].length);
    for (const n of steps) assert.equal(require('../electron/tool-bridge').ALLOW(n), false, n);
    assert.deepEqual(h.events.slice(before).filter((e) => e && e.kind === 'needs_permission'), []);
  } finally { await h.done(); }
});

test('Allow clears the old entry of Akron Code once, makes macOS ask, and opens the page', async () => {
  const h = app({ screen: 'denied', trusted: false });
  try {
    const r = await h.op('allow', { which: 'accessibility' });
    assert.deepEqual([r.ok, r.missing], [true, ['accessibility', 'screen']]);
    assert.deepEqual(h.log, ['/usr/bin/tccutil reset Accessibility com.akronbot.app', 'ask accessibility', 'open Privacy_Accessibility']);
    h.log.length = 0;
    await h.op('allow', { which: 'accessibility' });
    assert.deepEqual(h.log, ['ask accessibility', 'open Privacy_Accessibility'], 'a second press takes nothing away');
    h.state.trusted = true; h.log.length = 0;
    await h.op('allow', { which: 'accessibility' });
    assert.deepEqual(h.log, [], 'a switch that counts is left alone');
    await h.op('allow', { which: 'screen' });
    assert.equal(h.log[0], '/usr/bin/tccutil reset ScreenCapture com.akronbot.app');
    const ask = h.log.findIndex((l) => /^\/usr\/bin\/osascript .*bindFunction\('CGRequestScreenCaptureAccess'.*\$\.CGRequestScreenCaptureAccess\(\)/.test(l)); const page = h.log.findIndex((l) => /open Privacy_ScreenCapture/.test(l));
    assert.ok(ask > 0 && page > ask, `macOS is asked to put the app into its list before the page opens: ${h.log.join(' | ')}`);
    for (const which of ['All', '__proto__', '', undefined, 'accessibility; ls']) assert.equal((await h.op('allow', { which })).ok, false);
  } finally { await h.done(); }
  const dev = app({ screen: 'denied', trusted: false, packaged: false });
  try { await dev.op('allow', { which: 'accessibility' }); await dev.op('allow', { which: 'screen' }); assert.ok(!dev.log.some((l) => /tccutil|osascript/.test(l)), 'a build that is not packaged is not Akron Code\'s entry'); } finally { await dev.done(); }
  const win = app({ trusted: false, platform: 'win32' });
  try { assert.equal((await win.op('allow', { which: 'accessibility' })).ok, false); assert.deepEqual((await win.op('only', {})).missing, []); } finally { await win.done(); }
});

test('the program that has Akron\'s windows is the one left out of the picture: in the Rust version that is not the back end\'s own process', async () => {
  const seen = async (o) => { const h = app(o); try { chat.set('c1', true); const p = tool.executeStep(tool.STEP_NAMES[0], { task: 'look' }, { convId: 'c1' }); await new Promise((r) => setTimeout(r, 20)); const { excludeBundle, ownPid } = h.runs[0].opts; h.end(); await p; return [excludeBundle, ownPid]; } finally { chat.set('c1', false); await h.done(); } };
  assert.deepEqual(await seen({ shellProcess: { pid: 4711, bundle: 'com.akronbot.tauri' } }), ['com.akronbot.tauri', 4711]);
  assert.deepEqual(await seen({}), ['com.akronbot.app', process.pid]);
});

test('an order that the user ends with their own "stop": the model of the chat and that of an agent\'s job are told so', async () => {
  const h = app(); const NEVER = /“stop” goes straight to your hands and ends the job/; const ORDER = 'press Next again and again until I say stop';
  try {
    chat.set('c1', true); const heard = []; const turn = (content) => chat.runTurn({ convId: 'c1', provider: CLAUDE, messages: [{ role: 'user', content }] }, async (o) => { heard.push(o.hookContext); return []; });
    await turn(ORDER); await turn('press Next twice'); assert.match(heard[0], NEVER); assert.doesNotMatch(heard[1], NEVER); chat.set('c1', false);
    const runAgent = async (o) => { heard.push(o.hookContext); return [...o.messages, { role: 'assistant', content: 'It is running.' }]; };
    await tool.execute({ task: 'Press Next on the page' }, { convId: 'c9', userWords: ORDER, runAgent, provider: CLAUDE, cwd: os.tmpdir() }); assert.match(heard[2], NEVER, 'also when only the user said it and not the agent');
  } finally { chat.set('c1', false); await h.done(); }
});

test('a job: the user\'s own words, the sign for the whole of it, the mouse claimed and given back, and it ends with the turn', async () => {
  const h = app();
  try {
    chat.set('c1', true);
    let first;
    await chat.runTurn({ convId: 'c1', provider: CLAUDE, messages: [{ role: 'user', content: 'pay the bill' }] }, async () => {
      assert.equal(chat.userWords('c1'), 'pay the bill'); assert.equal(chat.userWords('c2'), '', 'another chat has its own');
      first = tool.executeStep(tool.STEP_NAMES[0], { task: 'Open the bank and pay' }, { convId: 'c1' });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(h.runs[0].words, 'pay the bill'); assert.equal(h.runs[0].task, 'Open the bank and pay');
      assert.equal(h.runs[0].opts.excludeBundle, 'com.akronbot.app', 'Akron\'s own window is not in the picture');
      assert.deepEqual(h.log, ['claim', 'sign on']);
      return [];
    });
    await first;
    assert.equal(h.stops.length, 1, 'the turn ended with the job open');
    assert.deepEqual(h.log, ['claim', 'sign on', 'release', 'sign off']);
    assert.equal(chat.userWords('c1'), '');
    const again = tool.executeStep(tool.STEP_NAMES[0], { task: 'again' }, { convId: 'c1' });
    await new Promise((r) => setTimeout(r, 20)); h.end({ status: 'done', message: 'Saved.' });
    assert.match((await again).content, /Job ended \(done\): Saved/);
  } finally { chat.set('c1', false); await h.done(); }
});

test('another chat can neither step in a running job nor end it', async () => {
  const h = app();
  try {
    chat.set('c1', true); chat.set('c2', true);
    const first = tool.executeStep(tool.STEP_NAMES[0], { task: 'long' }, { convId: 'c1' });
    await new Promise((r) => setTimeout(r, 20));
    const r = await tool.executeStep(tool.STEP_NAMES[0], { task: 'other' }, { convId: 'c2' });
    assert.equal(r.isError, true); assert.match(r.content, /another chat/);
    await tool.endSteps('c2'); await h.op('only', { convId: 'c2', on: false }); await h.op('only', { convId: 'c3', on: false });
    assert.deepEqual([h.runs.length, h.stops.length], [1, 0], 'opening or finishing another chat leaves the job alone');
    await h.op('only', { convId: 'c1', on: false });
    assert.equal(h.stops.length, 1, 'switching its own chat off ends it');
    await first;
  } finally { chat.set('c1', false); chat.set('c2', false); await h.done(); }
});

test('the agent starts SwoopDive by itself: the chat\'s model drives with the steps alone, the button shows it, and the answer comes back', async () => {
  const h = app();
  try {
    let got; const names = [];
    const runAgent = async (o) => {
      got = o; names.push(h.events.filter((e) => e && e.kind === 'agent').map((e) => [e.convId, e.on]));
      assert.equal(chat.applies(o), false, 'not wrapped a second time');
      assert.equal(chat.userWords(o.convId), 'add it up in Calculator');
      const p = tool.executeStep(tool.STEP_NAMES[0], { task: o.messages[0].content }, { convId: o.convId, signal: o.signal });
      await new Promise((r) => setTimeout(r, 20)); assert.equal(h.runs.length, 1); h.end({ status: 'done', message: 'ok' }); await p;
      return [...o.messages, { role: 'assistant', content: 'The display shows 1,701.' }];
    };
    const out = await tool.execute({ task: 'Compute 63 x 27', app: 'Calculator' }, { convId: 'c9', userWords: 'add it up in Calculator', runAgent, provider: CLAUDE, cwd: os.tmpdir() });
    assert.match(out, /claude-sonnet-5-6\): The display shows 1,701\./);
    assert.deepEqual([[...got.toolAllow].sort(), got.workerTurn, got.swarm, got.extraTools, got.depth, got.provider.model], [[...tool.STEP_NAMES].sort(), 'swoopdive', false, [], 1, 'claude-sonnet-5-6']);
    assert.match(got.messages[0].content, /Compute 63 x 27\n\nStart in Calculator\./);
    assert.deepEqual(names[0], [['c9', true]]);
    assert.deepEqual(h.events.filter((e) => e && e.kind === 'agent').map((e) => e.on), [true, false]);
    assert.equal(chat.allows(got.convId), false, 'its steps end with it');
    assert.equal(chat.isOn('c9'), false, 'the button stays as the user left it');
  } finally { await h.done(); }
});

test('an agent\'s job: another model takes it where the chat\'s cannot, a stop is told, and one runs at a time', async () => {
  const h = app();
  try {
    const seen = []; const say = (text) => async (o) => { seen.push(o.provider.model); return [{ role: 'assistant', content: text }]; };
    const pool = { enabled: true, providers: [{ baseURL: 'https://api.anthropic.com/v1', apiKey: 'test-key', model: 'claude-sonnet-5-6', enabled: true }] };
    assert.match(await tool.execute({ task: 'x' }, { runAgent: say('Saved.'), provider: ZCODE, orchestrator: pool }), /Saved\./);
    assert.deepEqual(seen, ['claude-sonnet-5-6'], 'ZCode cannot be held to SwoopDive');
    const cli = { enabled: true, providers: [{ enabled: true, transport: 'anthropic', cliId: 'claude-code', cliKind: 'claude', cliMode: true, model: 'claude-opus-5-6' }] };
    assert.match(await tool.execute({ task: 'x' }, { runAgent: say('Done.'), provider: ZCODE, orchestrator: cli }), /Done\./);
    assert.equal(seen.pop(), 'claude-opus-5-6', 'Claude Code without an account in Akron counts too');
    // The whole way, as the bridge calls it: runTool hands on the chat, its runner and the user's words.
    let job; const T = require('../electron/tools');
    const viaBridge = await T.runTool(tool.NAME, { task: 'x' }, { ...require('../electron/bridge-turn').toolContext({ convId: 'c7', provider: CLAUDE, permissionMode: 'auto', messages: [{ role: 'user', content: 'pay it' }], runAgent: async (o) => { job = [o.convId, o.provider.model, chat.userWords(o.convId)]; return [{ role: 'assistant', content: 'Paid.' }]; } }, os.tmpdir()), cwd: os.tmpdir(), forceLocal: true, viaBridge: true });
    assert.match(String(viaBridge.content || viaBridge), /Paid\./);
    assert.match(job[0], /^c7~swoopdive-/); assert.deepEqual(job.slice(1), ['claude-sonnet-5-6', 'pay it']);
    const ac = new AbortController();
    const stopped = tool.execute({ task: 'x' }, { signal: ac.signal, provider: CLAUDE, runAgent: (o) => new Promise((_, no) => { o.signal.addEventListener('abort', () => no(new Error('aborted'))); }) });
    await new Promise((r) => setTimeout(r, 5));
    const second = await tool.execute({ task: 'y' }, { provider: CLAUDE, runAgent: say('no') });
    assert.match(second.content, /already working on another job/);
    ac.abort();
    assert.match((await stopped).content, /user stopped SwoopDive: do not start it again/);
    const failed = await tool.execute({ task: 'x' }, { provider: CLAUDE, runAgent: async (o) => { o.emit({ type: 'error', message: 'usage limit' }); return []; } });
    assert.match(failed.content, /did not finish the job: usage limit/);
  } finally { await h.done(); }
  const off = app({ screen: 'denied' });
  try { const r = await tool.execute({ task: 'x' }, { provider: CLAUDE, runAgent: async () => { throw new Error('a model was asked'); } }); assert.match(r.content, /Screen & System Audio Recording/); } finally { await off.done(); }
});

test('Stop in the chat, on the sign or with Esc ends the job, and the model is told not to start again', async () => {
  const h = app();
  try {
    chat.set('c1', true);
    for (const how of ['chat', 'sign', 'panel']) {
      const ac = new AbortController();
      const p = tool.executeStep(tool.STEP_NAMES[0], { task: 'x' }, { convId: 'c1', signal: ac.signal });
      await new Promise((r) => setTimeout(r, 20));
      if (how === 'chat') ac.abort(); else if (how === 'sign') h.hud.stopped.forEach((f) => f()); else await h.op('stop', {});
      const r = await p;
      assert.equal(r.isError, true, how); assert.match(r.content, /The user stopped it: do not start it again/, how);
    }
    const gone = new AbortController(); gone.abort();
    assert.equal((await tool.executeStep(tool.STEP_NAMES[0], { task: 'x' }, { convId: 'c1', signal: gone.signal })).isError, true);
    assert.equal(h.runs.length, 3);
  } finally { chat.set('c1', false); await h.done(); }
});

test('the steps are never listed for, or run by, a chat without the button', async () => {
  const h = app();
  try {
    const names = (g) => bridge.bridgeTools(T.toolDefinitions, g).map((d) => d.name).filter((n) => tool.isStep(n));
    assert.equal(names(['swoopdive']).length, tool.STEP_NAMES.length);
    assert.deepEqual(bridge.bridgeTools(T.toolDefinitions, ['swoopdive']).filter((d) => !tool.isStep(d.name)), [], 'nothing else is in that group');
    assert.deepEqual([names(['computer']), names(undefined), names(['all'])], [[], [], []]);
    const r = await tool.executeStep(tool.STEP_NAMES[0], { task: 'x' }, { convId: 'other' });
    assert.equal(r.isError, true); assert.match(r.content, /not switched on for this chat/);
    assert.equal(h.runs.length, 0);
    for (const n of tool.STEP_NAMES) assert.equal(T.isMutatingTool(n), true, n);
  } finally { await h.done(); }
  assert.match(read('electron/agent-loop.js'), /isStep\(name\) && opts\.workerTurn !== 'swoopdive'\) return false/);
});

test('Claude Code gets no tool of its own for such a turn, and no server but Akron\'s', () => {
  const { buildCliInvocation } = require('../electron/cli-runner');
  const src = read('electron/cli-runner.js');
  const args = (o) => { const r = buildCliInvocation('claude', { model: 'claude-sonnet-5-6' }, 'x', 'S', { permissions: 'auto', workerTurn: 'swoopdive', ...o }); return r.args || r; };
  const a = args({}); const i = a.indexOf('--tools');
  assert.ok(i > 0, a.join(' ')); assert.equal(a[i + 1], '');
  const b = args({ hasPictures: true }); assert.equal(b[b.indexOf('--tools') + 1], 'Read');
  assert.equal((src.match(/workerTurn === 'swoopdive' \? writeIsolatedMcpConfigFile\(swoopdiveServers/g) || []).length, 2);
  const s = chat.systemPrompt();
  assert.match(s, /only by using the person's computer/); assert.match(s, /swoopdive_start/);
  assert.equal(require('../electron/llm').workerSystemPrompt ? require('../electron/llm').workerSystemPrompt('FULL', '/', 'swoopdive').includes('FULL') : false, false);
});

test('the window: a draft\'s choice goes to the chat it becomes, before the run, and to no other', async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '../src/utils/swoopdiveChat.js')).href);
  const store = new Map(); const ls = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  m.rememberSwoopDive(ls, 'a', true); m.rememberSwoopDive(ls, 'a', true); m.rememberSwoopDive(ls, 'b', true); m.rememberSwoopDive(ls, 'a', false);
  assert.deepEqual(m.readSwoopDiveChats(ls), ['b']);
  assert.deepEqual([m.swoopdiveOnFor(ls, 'b'), m.swoopdiveOnFor(ls, 'a'), m.swoopdiveOnFor(ls, null)], [true, false, false]);
  store.set(m.SWOOPDIVE_CHATS_KEY, '{bad'); assert.deepEqual(m.readSwoopDiveChats(ls), []);
  const win = new EventTarget(); const d = m.createSwoopDiveDraft(); const saved = [];
  m.wireSwoopDiveDraft(win, d, (id, on) => saved.push([id, on]));
  const made = (convId) => { const e = new Event('akron:draft-chat-created'); e.detail = { convId }; win.dispatchEvent(e); };
  made('n0'); d.set(true); made('n1'); assert.deepEqual(saved, [['n1', true]], 'in the same tick'); made('n2'); assert.equal(saved.length, 1);
  d.set(true); win.dispatchEvent(new Event('akron:new-chat')); made('n3'); assert.equal(saved.length, 1);
  const bar = read('src/components/chat/InputBarView.jsx');
  assert.match(bar, /<SwoopDivePill convId=\{convId\}/);
  assert.ok(bar.indexOf('{!narrow && divePill}') > bar.indexOf('swarm-label'), 'beside Swarm');
  assert.ok(bar.indexOf('{narrow ? divePill : wandPart}') > bar.indexOf('add-context-btn'), 'in a narrow window beside "+", so it can be seen at every width');
});

test('through the bridge: a step of a chat with the button on runs without a card; another chat\'s is refused', async () => {
  const h = app();
  const cards = [];
  try {
    chat.set('c1', true);
    const mk = (convId) => ({ toolDefinitions: T.toolDefinitions, groups: ['swoopdive'], conv: convId, convId, runTool: T.runTool, allowComputer: () => false });
    const ask = async (n) => { cards.push(n); return false; };
    for (const id of ['c1', 'c2']) bridge.bindApprover('k-' + id, ask, os.tmpdir(), { convId: id, permissionMode: 'ask' });
    const say = async (id, name, args) => { let out; const r = await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { ...mk(id), send: (m) => { out = m; } }); return (r || out).result; };
    const p = say('c1', tool.STEP_NAMES[0], { task: 'Open Notes' });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(h.runs.length, 1); h.end({ status: 'done', message: 'Open.' });
    assert.match((await p).content[0].text, /Job ended \(done\): Open/);
    const no = await say('c2', tool.STEP_NAMES[0], { task: 'x' });
    assert.equal(no.isError, true); assert.match(no.content[0].text, /not switched on/);
    assert.deepEqual([h.runs.length, cards], [1, []]);
  } finally { for (const id of ['c1', 'c2']) bridge.unbindApprover('k-' + id); chat.set('c1', false); await h.done(); }
});

test('an Escape that SwoopDive presses itself reaches the app and does not stop the run', async () => {
  // Found in a test copy: clearing Calculator with Escape ended the job with "Stopped (hud)".
  const h = app();
  try {
    chat.set('c1', true);
    const p = tool.executeStep(tool.STEP_NAMES[0], { task: 'x' }, { convId: 'c1' });
    await new Promise((r) => setTimeout(r, 20));
    const native = h.runs[0].opts.native; h.log.length = 0;
    await native.key({ combo: 'escape' }); await native.key({ combo: 'return' });
    assert.deepEqual(h.log, ['esc aside', 'key escape', 'esc back', 'key return']);
    h.end({}); await p;
  } finally { chat.set('c1', false); await h.done(); }
});

test('the chat names a step by what it does, not by the tool\'s name', async () => {
  const src = read('src/utils/appHelpers.jsx');
  const { swoopdiveStep: fn } = await import(pathToFileURL(path.join(__dirname, '../src/utils/handWords.js')).href);
  assert.equal(fn({ task: 'Work out 63 times 27' }), 'Work out 63 times 27');
  assert.equal(fn({ steps: [{ action: 'click', target: 'View menu' }, { action: 'type', text: '63*27\n' }, null] }), 'clicks View menu · types “63*27”');
  assert.equal(fn({ steps: [{ action: 'click', name: 'Sign in' }, { action: 'type', text: 'hunter2', given: true }, { action: 'type', text: 'x', password: 'saved' }] }), 'clicks Sign in · types the password', 'a password is never written into the chat');
  assert.equal(fn({ action: 'look' }), 'looks at the screen'); assert.equal(fn({}), ''); assert.equal(fn({ steps: 'x' }), '');
  assert.match(src, /mcp__akron__\)\?mcp__computer__/);
});

test('the sign is SwoopDive\'s own, with its wave pointer, for the whole job; Akron\'s older pill stays away and Escape stays with the apps', async () => {
  for (const platform of ['darwin', 'win32']) {
    const said = [];
    const badge = { show: (t) => said.push('sign ' + t), pointer: () => said.push('pointer'), click: (x, y) => said.push(`wave ${x},${y}`), move: (x, y) => said.push(`move ${x},${y}`), pulse() {}, dim: () => said.push('pale'), done: () => said.push('done'), hide: () => said.push('hide'), pid: async () => 77 };
    const h = app({ badge, platform });
    try {
      await h.op('only', { convId: 'c1', on: true });
      const p = tool.executeStep(tool.STEP_NAMES[0], { task: 'x' }, { convId: 'c1' });
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(h.hud.sessions[0], { active: true, bareEscape: false, ownSign: true });
      const { hud, emit } = h.runs[0].opts;
      hud.label('SwoopDive'); hud.cursor({ x: 10, y: 20, ripple: true }); emit({ type: 'swoopdive', kind: 'paused' }); emit({ type: 'swoopdive', kind: 'resumed' });
      assert.equal(await hud.pid(), 77, 'left out of the pictures');
      emit({ type: 'swoopdive', kind: 'ended', status: 'done' }); hud.clear();
      h.end({ status: 'done', message: 'ok' }); await p;
      assert.deepEqual(said, ['sign Press Esc twice to stop', 'pointer', 'wave 10,20', 'sign Paused. Let go of mouse and keyboard, and I go on', 'pale', 'sign Press Esc twice to stop', 'pointer', 'done']);
      assert.ok(h.events.some((e) => e && e.kind === 'paused'), 'the window hears it too');
    } finally { await h.done(); }
  }
  const hud = require('../electron/computer-hud'); let heard = '';
  const off = hud.onActivity((l) => { heard = l; });
  try { hud.setSession({ active: true, bareEscape: false, ownSign: true }); assert.equal(await hud.showAction({ label: 'Click' }), true); assert.equal(heard, 'Click'); } finally { hud.setSession({ active: false }); if (typeof off === 'function') off(); }
});
