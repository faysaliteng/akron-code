'use strict';
require('./helpers/seal-home');
// The quick way of a SwoopDive chat (electron/swoopdive-drive.js): the package's own drivers with the chat's own model.
// The whole way is run: chat turn → driver → SwoopDive's real tools and live loop, on a made-up screen with a made-up AI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const W = require('../swoopdive/test/helpers/world'); const { B, T, sleep } = W; const world = W();
const chat = require('../electron/swoopdive-chat'); const tool = require('../electron/swoopdive-tool'); const drive = require('../electron/swoopdive-drive');
const engine = require('../swoopdive');

const CLAUDE = { transport: 'anthropic', oauthProvider: 'claude:1', model: 'claude-opus-5-6', cliBin: '' };
const KEYED = { baseURL: 'https://ai.example/v1', model: 'gpt-5.5', apiKey: 'k-1' };
const user = (text) => [{ role: 'user', content: text }];

/** Akron's service for SwoopDive on the made-up screen `w`; the drivers get `ai` in place of Claude Code. */
function app(w, ai) {
  const now = { features: { deepdive: true } };
  const log = []; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-drive-')); const handlers = new Map(); const made = [];
  const ws = require('../electron/window-security'); const keep = [ws.isTrustedRendererEvent, ws.isAllowedIpcSender]; ws.isTrustedRendererEvent = () => true; ws.isAllowedIpcSender = () => true;
  const stops = []; let held = false;
  require('../electron/ipc/ipc-swoopdive').register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, platform: 'darwin', journalDir: dir, grantsFile: path.join(dir, 'g.json'), warmOnStart: false, audit: () => {},
    hud: { setSession: (s) => log.push(s.active ? 'sign on' : 'sign off'), onStop: (f) => { stops.push(f); return () => {}; } },
    electron: { app: { isPackaged: true } }, execFile: (b, a, o, cb) => cb(null),
    computer: { claimInput: (who) => { if (held === who) return { ok: true }; if (held) return { ok: false, error: 'Another tool holds the mouse.' }; held = who; log.push('claim'); return { ok: true }; }, releaseInput: () => { held = false; log.push('release'); }, setEnabled: () => {} },
    computeruse: { status: () => ({ grant: 'none' }), satisfies: () => false, probePermissions: () => ({}), screenRecordingStatus: () => 'granted', accessibilityTrusted: () => true },
    pendingComputerUseRef: { waiters: new Map() }, broadcast: () => {}, store: { getFeatures: () => now.features, getSettings: () => ({}) }, createNative: () => w.parts.native,
    createStepAgent: (o) => engine.createAgent({ ...o, ...w.parts, native: w.parts.native }),
  });
  const cli = require('../electron/cli-runner'); const real = cli.resolveCliBinary; cli.resolveCliBinary = async () => ({ bin: '/x/bin/claude', source: 'test' });
  const undo = drive._with({
    claude: (o) => { made.push(o); return require('../swoopdive/src/claude-lines').createClaudeLines({ ...o, spawnFn: ai.spawnFn }); },
    cli: (o) => { made.push(o); return require('../swoopdive/src/cli-lines').createCliLines({ ...o, spawnFn: ai.spawnFn }); },
    service: (o) => { made.push(o); return require('../swoopdive/src/chat-driver').createChatDriver({ ...o, fetchFn: ai.fetchFn, retryMs: 1 }); },
  });
  const op = (name, p) => handlers.get('autobot:swoopdive')({}, name, p);
  return { log, made, now, op, take: () => { held = 'another'; }, stopSign: () => stops.forEach((f) => f()), done: async () => { undo(); cli.resolveCliBinary = real; await tool.endSteps(); tool.setService(null); [ws.isTrustedRendererEvent, ws.isAllowedIpcSender] = keep; fs.rmSync(dir, { recursive: true, force: true }); } };
}
const shop = () => { const w = world.screen([B('Next', 100, 100), B('Save', 220, 100), T('Welcome', 300, 50)]); w.onDid = () => w.set([B('Next', 100, 100), B('Save', 220, 100), T(`Step ${w.did.length} of 2`, 300, 50)]); return w; };
const never = async () => { throw new Error('the ordinary loop was asked'); };
/** One turn of a chat with the button on; accounts that other test files keep in the common test home are not looked at. */
async function turn(o, run = never) { const seen = []; const id = o.convId || 'q1'; chat.set(id, true); try { const messages = await chat.runTurn({ convId: id, cwd: os.tmpdir(), oauthAccounts: [], ollamaModels: [], emit: (e) => seen.push(e), ...o }, run); return { messages, seen, text: messages[messages.length - 1].content }; } finally { chat.set(id, false); } }

test('a turn with the button on: the chat\'s model writes lines, the hands follow, and the chat shows what they did', async () => {
  const w = shop(); const ai = world.claude(['click Next\nclick Save\n', 'done Step 2 of 2 | Both are pressed.\n']); const h = app(w, ai);
  try {
    const r = await turn({ provider: CLAUDE, messages: [...user('Is this the shop?'), { role: 'assistant', content: 'Yes.' }, ...user('press Next, then Save')] });
    assert.equal(r.text, 'Both are pressed.'); assert.deepEqual(w.did.filter((d) => d[0] === 'click').map((d) => d[1]), ['Next', 'Save']);
    assert.deepEqual(h.log, ['claim', 'sign on', 'release', 'sign off'], 'the mouse is taken once and given back once');
    assert.deepEqual([h.made[0].model, h.made[0].effort, h.made[0].command], ['claude-opus-5-6', 'low', '/x/bin/claude']);
    assert.match(ai.asked[0], /press Next, then Save/); assert.match(ai.asked[0], /Is this the shop\?/, 'what was said before comes along');
    const kinds = r.seen.map((e) => e.type); assert.equal(kinds[0], 'model'); assert.deepEqual(kinds.slice(-4), ['model', 'delta', 'usage', 'done']);
    const row = r.seen.find((e) => e.type === 'tool'); assert.equal(row.name, 'mcp__computer__swoopdive_steps'); assert.match(row.args.did, /click Next · click Save/);
    const end = r.seen.find((e) => e.type === 'toolResult'); assert.deepEqual([end.id, end.isError], [row.id, false]);
    assert.equal(r.messages.length, 4, 'the talk goes on from here');
  } finally { await h.done(); }
});

test('jobs over many things: what one chat has done, the next chat skips; the list can be seen and cleared, and a sub-step that marks touches nothing', async () => {
  const w = shop(); const ai = world.claude(['click Next\nmark done Uneed\nmark skip SaaSHub | takes no entries from AI agents\n', 'done Step 1 of 2 | One is done, one was skipped.\n', 'done | Nothing is left.\n']); const h = app(w, ai);
  try {
    const r = await turn({ provider: CLAUDE, messages: user('publish the shop in the directories') }); assert.equal(r.text, 'One is done, one was skipped.');
    assert.match(JSON.stringify(r.seen), /mark skipped/, 'the chat shows it');
    await turn({ convId: 'q2', provider: CLAUDE, messages: user('go on with the directories for the shop') });
    const last = ai.asked[ai.asked.length - 1]; assert.match(last, /Done already: \\?"Uneed/); assert.match(last, /Could not be done: \\?"SaaSHub/); assert.match(last, /takes no entries from AI agents/);
    const did = w.did.length; const m = await tool.executeStep('mcp__computer__swoopdive_mark', { item: 'Fazier', state: 'later', why: 'waits for a mail' }, {}); assert.match(JSON.stringify(m), /Fazier is for later/); assert.equal(w.did.length, did);
    assert.deepEqual((await h.op('marks')).list.map((x) => [x.item, x.state]).sort(), [['Fazier', 'later'], ['SaaSHub', 'skipped'], ['Uneed', 'done']]);
    assert.deepEqual((await h.op('marks', { action: 'clear' })).list, []); assert.deepEqual((await h.op('marks')).list, []);
    assert.match(chat.systemPrompt(), /call swoopdive_mark with it/); assert.match(chat.systemPrompt(), /go on with the first thing that is left/);
  } finally { await h.done(); }
});

test('what it cost is told in the words of the meter', () => {
  const u = drive.usageOf({ in: 1000, cached: 900, written: 50, out: 40, asks: 3 }, 'claude-opus-5-6', 'claude');
  assert.deepEqual([u.prompt_tokens, u.completion_tokens, u.total_tokens, u.calls], [1000, 40, 1040, 3]);
  assert.deepEqual(u.byModel['claude-opus-5-6|claude'], { model: 'claude-opus-5-6', provider: 'claude', prompt: 1000, completion: 40, total: 1040, calls: 3, cacheRead: 900, cacheWrite: 50 });
  assert.equal(drive.usageOf(null, 'm', 'p').total_tokens, 0);
});

test('which way a model is reached: Claude Code, a key at its own company, any address; an account behind an adapter is not', () => {
  const way = (r) => { const x = drive.wayFor(r); return x && [x.kind, x.format || '', x.base || '']; };
  assert.deepEqual(way(CLAUDE), ['claude', '', '']);
  assert.deepEqual(way({ transport: 'anthropic', apiKey: 'k', model: 'claude-opus-5-6' }), ['service', 'anthropic', 'https://api.anthropic.com/v1']);
  assert.deepEqual(way({ baseURL: 'https://api.anthropic.com/v1', apiKey: 'k', model: 'claude-opus-5-6' }), ['service', 'anthropic', 'https://api.anthropic.com/v1']);
  assert.deepEqual(way({ transport: 'google', apiKey: 'k', model: 'gemini-3-flash' }), ['service', 'openai', 'https://generativelanguage.googleapis.com/v1beta/openai']);
  assert.deepEqual(way(KEYED), ['service', 'openai', 'https://ai.example/v1']);
  assert.deepEqual(way({ baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen3' }), ['service', 'openai', 'http://127.0.0.1:11434/v1'], 'a model on this computer needs no key');
  for (const r of [null, {}, { baseURL: 'https://ai.example/v1' }, { baseURL: 'http://ai.example/v1', apiKey: 'k', model: 'm' }, { baseURL: 'nonsense', apiKey: 'k', model: 'm' }, { transport: 'google', oauthProvider: 'antigravity:1', accessToken: 't', model: 'gemini-3' }, { transport: 'kiro', apiKey: 'k', model: 'm' }]) assert.equal(way(r), null, JSON.stringify(r));
  assert.equal(chat.canDrive({ baseURL: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' }), true, 'no eyes, but the screen comes in words');
  assert.equal(chat.canDrive({ baseURL: 'http://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat' }), false);
});

test('what this way leaves to the ordinary loop: a picture in the message, a lesson, the user\'s own hook or rule on the steps', async () => {
  assert.equal(drive.jobOf([{ role: 'user', content: [{ type: 'text', text: 'draw this' }, { type: 'image_url', image_url: { url: 'data:' } }] }]), null);
  assert.equal(drive.jobOf(user('show me how to export a film')), null); assert.equal(drive.jobOf([]), null);
  assert.equal(drive.jobOf(user('[Tool actions taken in your previous turn, for reference]\n- x\n\n---\n\nopen Notes')).task, 'open Notes', 'the user\'s own words only');
  const P = require('../electron/permissions'); const H = require('../electron/hooks'); const was = [P.loadPermissions, H.loadHookConfig];
  try {
    P.loadPermissions = () => ({ deny: [], ask: [] }); H.loadHookConfig = () => ({}); assert.equal(drive.guarded('/'), false);
    for (const r of ['mcp__computer__swoopdive_steps', 'mcp__computer__*', 'mcp__computer__deepdive', '*', 'mcp__*', 'mcp__comp*']) { P.loadPermissions = () => ({ deny: [r], ask: [] }); assert.equal(drive.guarded('/'), true, r); P.loadPermissions = () => ({ deny: [], ask: [r] }); assert.equal(drive.guarded('/'), true, r); }
    P.loadPermissions = () => ({ deny: ['Bash(rm:*)'], ask: ['WebFetch'] }); assert.equal(drive.guarded('/'), false, 'a rule on something else changes nothing');
    H.loadHookConfig = () => ({ PreToolUse: [{ matcher: 'mcp__computer__.*' }] }); assert.equal(drive.guarded('/'), true);
    H.loadHookConfig = () => ({ PreToolUse: [{ matcher: 'mcp__computer__deepdive_.*' }] }); assert.equal(drive.guarded('/'), true, 'by the name it had before');
    H.loadHookConfig = () => ({ PreToolUse: [{ matcher: 'Bash' }], Stop: [{ matcher: '' }] }); assert.equal(drive.guarded('/'), false);
    H.loadHookConfig = () => ({ PreToolUse: [{ matcher: '*' }] }); assert.equal(drive.guarded('/'), true, 'a hook that can refuse a step sees every step');
    for (const ev of ['PostToolUse', 'PostToolUseFailure', 'PermissionRequest']) {
      for (const m of ['*', '', '.*']) { H.loadHookConfig = () => ({ [ev]: [{ matcher: m }] }); assert.equal(drive.guarded('/'), false, `${ev} for every tool ("${m}") does not slow it down`); }
      H.loadHookConfig = () => ({ [ev]: [{ matcher: 'mcp__computer__.*' }] }); assert.equal(drive.guarded('/'), true, `${ev} that names the computer's steps`);
    }
    H.loadHookConfig = () => { throw new Error('unreadable'); }; assert.equal(drive.guarded('/'), true, 'when in doubt, the way that checks every call');
  } finally { [P.loadPermissions, H.loadHookConfig] = was; }
  const w = shop(); const ai = world.claude(['click Next\n']); const h = app(w, ai);
  try { let asked = 0; await turn({ provider: CLAUDE, messages: user('show me how to save') }, async (o) => { asked++; assert.equal(o.workerTurn, 'swoopdive'); return [{ role: 'assistant', content: 'shown' }]; }); assert.deepEqual([asked, ai.asked.length], [1, 0]); } finally { await h.done(); }
});

test('an AI that cannot be reached this way: nothing was done, so the ordinary loop takes the job; a model without eyes says so', async () => {
  const w = shop(); const ai = { fetchFn: async () => new Response(JSON.stringify({ error: { message: 'no such model' } }), { status: 404, headers: { 'content-type': 'application/json' } }) }; const h = app(w, ai);
  try {
    let asked = 0; await turn({ provider: KEYED, messages: user('press Next') }, async () => { asked++; return [{ role: 'assistant', content: 'x' }]; }); assert.equal(asked, 1); assert.equal(w.did.length, 0);
    const r = await turn({ provider: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat' }, messages: user('press Next') }); assert.match(r.text, /deepseek-chat\*\* gave no answer/);
    assert.equal(h.log.filter((x) => x === 'claim').length, h.log.filter((x) => x === 'release').length, 'the mouse is not kept');
  } finally { await h.done(); }
});

test('Stop in the chat ends the job at once, also while the AI is still thinking; the sign\'s Stop too', async () => {
  for (const how of ['chat', 'sign']) {
    const w = shop(); const ai = world.claude([async () => { await sleep(3000); return 'click Next\n'; }]); const h = app(w, ai);
    try {
      const ac = new AbortController(); const t0 = Date.now(); const p = turn({ provider: CLAUDE, messages: user('press Next'), signal: ac.signal }); await sleep(250);
      if (how === 'chat') ac.abort(); else h.stopSign();
      const r = await p; assert.ok(Date.now() - t0 < 2500, `${how}: ${Date.now() - t0} ms`); assert.equal(r.text, 'Stopped.', how); assert.equal(w.did.length, 0); assert.equal(h.log.at(-2) === 'release' || h.log.at(-1) === 'release', true, h.log.join());
    } finally { await h.done(); }
  }
});

test('what the user writes while it works goes into the job', async () => {
  const w = shop(); const notes = []; let during; const pause = { drainSteering: () => notes.splice(0), isPaused: () => false, waitIfPaused: async () => {} }; const ai = world.claude([async () => { notes.push('press Save instead'); during = pause.heardNow && pause.heardNow(); await sleep(600); return 'click Next\n'; }, 'click Save\n', 'done Step 2 of 2 | Saved.\n']); const h = app(w, ai);
  try {
    const r = await turn({ provider: CLAUDE, messages: user('press Next'), pauseController: pause });
    assert.equal(during, true, 'the chat may say that it hears'); assert.equal(pause.heardNow, undefined, 'and no longer when it is done');
    assert.ok(ai.asked.some((q) => /press Save instead/.test(q)), 'the AI was told'); assert.ok(r.seen.some((e) => e.type === 'notice' && /press Save instead/.test(e.text))); assert.equal(r.text, 'Saved.');
  } finally { await h.done(); }
});

test('paused: no step goes to the screen until the chat goes on', async () => {
  const w = shop(); let paused = false; let go; const gate = new Promise((r) => { go = r; });
  const ai = world.claude([async () => { paused = true; return 'click Next\nclick Save\n'; }, 'done Step 2 of 2 | Done it.\n']); const h = app(w, ai);
  try {
    const p = turn({ provider: CLAUDE, messages: user('press both'), pauseController: { drainSteering: () => [], isPaused: () => paused, waitIfPaused: () => (paused ? gate : Promise.resolve()) } });
    await sleep(500); assert.equal(w.did.length, 0, 'paused'); paused = false; go(); const r = await p; assert.equal(r.text, 'Done it.'); assert.equal(w.did.filter((d) => d[0] === 'click').length, 2);
  } finally { await h.done(); }
});

test('one mouse: a second chat is told to wait, and the first one\'s job goes on', async () => {
  const w = shop(); const ai = world.claude([async () => { await sleep(500); return 'click Next\nclick Save\n'; }, 'done Step 2 of 2 | First.\n']); const h = app(w, ai);
  try {
    const a = turn({ convId: 'a1', provider: CLAUDE, messages: user('press both') }); await sleep(100);
    const b = await turn({ convId: 'b1', provider: CLAUDE, messages: user('something else') }); assert.match(b.text, /already working on another job/); assert.equal((await a).text, 'First.');
  } finally { await h.done(); }
  const h2 = app(shop(), world.claude(['done Welcome | x\n'])); h2.take();
  try { const r = await turn({ provider: CLAUDE, messages: user('press Next') }, async () => [{ role: 'assistant', content: 'the loop says it' }]); assert.ok(/holds the mouse|the loop says it/.test(r.text), r.text); } finally { await h2.done(); }
});

test('the agent\'s own job takes the quick way too, with the kept driver, and the next chat\'s words are its own', async () => {
  const w = shop(); const ai = world.claude(['click Next\n', 'done Step 1 of 2 | The step is 1.\n', 'click Save\n', 'done Step 2 of 2 | The step is 2.\n']); const h = app(w, ai);
  try {
    const out = await tool.execute({ task: 'Press Next in the shop', app: 'Shop' }, { convId: 'c9', userWords: 'go to the next step', runAgent: never, provider: CLAUDE, cwd: os.tmpdir() });
    assert.match(String(out.content || out), /\(claude-opus-5-6\): The step is 1\./); assert.match(ai.asked[0], /Press Next in the shop/);
    const r = await turn({ provider: CLAUDE, messages: user('now save') }); assert.equal(r.text, 'The step is 2.'); assert.equal(h.made.length, 1, 'one driver for both');
    assert.equal(chat.isOn('c9'), false);
  } finally { await h.done(); }
});

test('rules under the name it had before go on counting', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/permissions.js'), 'utf8'); assert.match(src, /mcp__computer__\)deepdive/);
  const H = require('../electron/hooks'); assert.equal(H.matches('mcp__computer__deepdive', 'mcp__computer__swoopdive'), true); assert.equal(H.matches('mcp__computer__deepdive', 'Bash'), false); assert.equal(H.matches('Bash|mcp__computer__deepdive_steps', 'mcp__computer__swoopdive_steps'), true);
});

// ---- What the bug hunt of 24 December found: each of these went wrong once. ----
const breaking = (first) => (q, c, say, gone) => { say({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: first } } }); setTimeout(gone, 250); return undefined; };
const lamp = { drainSteering: () => [], isPaused: () => false, waitIfPaused: async () => {} };
const policyOf = async (pol, f) => { const op = require('../electron/org-policy'); op._setClaimsSource(() => (pol ? { pol } : null)); try { return await f(op); } finally { op._setClaimsSource(() => null); } };

test('a job that was partly carried out is never begun again by the ordinary loop', async () => {
  const w = shop(); const cut = breaking('click Next\nclick Save\ncli'); const h = app(w, world.claude([cut, cut, cut]));
  try { const r = await turn({ provider: CLAUDE, messages: user('press both') }); assert.match(r.text, /could not finish/); assert.equal(w.did.filter((d) => d[1] === 'Next').length, 1, JSON.stringify(w.did)); assert.ok(r.seen.some((e) => e.type === 'tool'), 'what was done is shown'); } finally { await h.done(); }
});

test('the organisation\'s policy counts on the quick way: computer use switched off, a service that is not allowed', async () => {
  const w = shop(); const ai = world.claude(['click Next\n', 'done Step 1 of 2 | x\n']); const h = app(w, ai);
  try {
    await policyOf({ disabled_tools: ['computer_use'] }, async (op) => { if (!op.blockedTool('mcp__computer__swoopdive_steps')) return assert.fail('the policy itself is not read'); const r = await turn({ provider: CLAUDE, messages: user('press Next') }); assert.match(r.text, /organi[sz]ation/i); });
    await policyOf({ local_only: true }, async (op) => { assert.equal(op.rowAllowed(CLAUDE).ok, false); let loop = 0; await turn({ provider: CLAUDE, messages: user('press Next') }, async () => { loop++; return [{ role: 'assistant', content: 'refused' }]; }); assert.equal(loop, 1); });
    assert.deepEqual([ai.asked.length, w.did.length], [0, 0]);
  } finally { await h.done(); }
});

test('a custom rule that asks or hands off is kept call by call; one that allows changes nothing', () => {
  const P = require('../electron/permissions'); const H = require('../electron/hooks'); const was = [P.loadPermissions, H.loadHookConfig]; H.loadHookConfig = () => ({});
  try { for (const [mode, yes] of [['ask', true], ['handoff', true], ['explicit', true], ['auto', false]]) { P.loadPermissions = () => ({ deny: [], ask: [], customRules: [{ pattern: 'mcp__computer__swoopdive_*', mode }] }); assert.equal(drive.guarded('/'), yes, mode); } } finally { [P.loadPermissions, H.loadHookConfig] = was; }
});

test('a note that no answer has read goes back to the chat', async () => {
  const w = shop(); const notes = ['and then the invoice']; const back = []; const h = app(w, world.claude([async (q, c, say, gone) => { await sleep(450); gone(); return undefined; }, (q, c, say, gone) => { gone(); return undefined; }]));
  try { await turn({ provider: CLAUDE, messages: user('press Next'), pauseController: { ...lamp, drainSteering: () => notes.splice(0), resume: (t) => back.push(t) } }, async () => [{ role: 'assistant', content: 'x' }]); assert.deepEqual(back, ['and then the invoice']); } finally { await h.done(); }
});

test('a model without eyes is asked also when the message sounds like a lesson, and says why where it cannot', async () => {
  const BLIND = { baseURL: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat' }; const w = shop(); let asked = 0; const h = app(w, { fetchFn: async () => { asked++; return new Response(JSON.stringify({ error: { message: 'x' } }), { status: 404 }); } });
  try {
    for (const t of ['Write a comment under the first post', 'show me how to save']) { const n = asked; await turn({ provider: BLIND, messages: user(t) }); assert.ok(asked > n, t); }
    const r = await turn({ provider: BLIND, messages: [{ role: 'user', content: [{ type: 'text', text: 'draw this' }, { type: 'image_url', image_url: { url: 'data:' } }] }] }); assert.match(r.text, /takes no pictures/);
  } finally { await h.done(); }
});

test('the last messages of the chat reach the job whole, with their lines; a very long chat takes the ordinary loop', () => {
  const letter = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the letter to the landlord.`).join('\n'); const talk = [...user('write a letter'), { role: 'assistant', content: letter }, ...user('type that letter')];
  assert.ok(drive.jobOf(talk).context.includes(letter)); assert.equal(drive.jobOf([...user('write a book'), { role: 'assistant', content: letter.repeat(40) }, ...user('type it')]), null);
});

test('the meter is told the cached tokens too, and what an agent\'s own job has cost', async () => {
  const u = drive.usageOf({ in: 1000, cached: 900, written: 50, out: 40, asks: 3 }, 'm', 'p'); assert.deepEqual([u.cache_read_tokens, u.cache_write_tokens], [900, 50]);
  const told = [];
  const w = shop(); const h = app(w, world.claude([(q, c, say) => { say({ type: 'stream_event', event: { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } } }); return 'done Welcome | Good.\n'; }]));
  try { await tool.execute({ task: 'Say good' }, { convId: 'c1', runAgent: never, provider: CLAUDE, cwd: os.tmpdir(), emit: (e) => told.push(e) }); const e = told.find((x) => x.type === 'usage'); assert.equal(e.subagent, 'SwoopDive'); assert.equal(e.usage.prompt_tokens, 100); } finally { await h.done(); }
});

test('an AI program that cannot be started: the ordinary loop takes the job, and the next one is not held up', async () => {
  const w = shop(); const h = app(w, { spawnFn: () => { throw new Error('spawn Unknown system error -86'); } });
  try { for (let i = 0; i < 2; i++) { let loop = 0; await turn({ provider: CLAUDE, messages: user('press Next') }, async () => { loop++; return [{ role: 'assistant', content: 'x' }]; }); assert.equal(loop, 1); } } finally { await h.done(); }
});

test('switched off during a job, wherever that was done: it ends there', async () => {
  const w = shop(); const h = app(w, world.claude(['click Next\n', async () => { await sleep(1500); return 'click Save\n'; }]));
  try { const p = turn({ provider: CLAUDE, messages: user('press both') }); await sleep(700); h.now.features = { deepdive: false }; const r = await p; assert.equal(r.text, 'Stopped.'); assert.ok(!w.did.some((d) => d[1] === 'Save')); assert.ok(h.log.includes('release')); } finally { await h.done(); }
});

test('the button says Working: pressing it stops the agent\'s own job also before its first step', async () => {
  const w = shop(); const h = app(w, world.claude([async () => { await sleep(1500); return 'click Next\n'; }]));
  try { const p = tool.execute({ task: 'Press Next' }, { convId: 'c1', runAgent: never, provider: CLAUDE, cwd: os.tmpdir() }); await sleep(300); const r = await h.op('stop', { reason: 'user' }); assert.equal(r.stopped, true, JSON.stringify(r)); const out = await p; assert.match(String(out.content || out), /The user stopped SwoopDive: do not start it again/); assert.equal(w.did.length, 0); } finally { await h.done(); }
});

test('the button is turned off during a job: it answers at once, and the AI is asked nothing more', async () => {
  const w = shop(); const ai = world.claude(['click Next\n', async () => { await sleep(2500); return 'click Save\n'; }]); const h = app(w, ai);
  try { const p = turn({ convId: 'q7', provider: CLAUDE, messages: user('press both') }); await sleep(700); const t0 = Date.now(); await h.op('only', { convId: 'q7', on: false }); const r = await p; assert.ok(Date.now() - t0 < 1200, `${Date.now() - t0} ms`); assert.equal(r.text, 'Stopped.'); const n = ai.asked.length; await sleep(300); assert.equal(ai.asked.length, n); assert.ok(!w.did.some((d) => d[1] === 'Save')); } finally { await h.done(); }
});

test('the user\'s own ask rule is asked once for the message, and a hook on messages can hold it back', async () => {
  const P = require('../electron/permissions'); const H = require('../electron/hooks'); const was = [P.loadPermissions, H.loadHookConfig, H.runEvent]; const w = shop(); const ai = world.claude(['click Next\n', 'done Step 1 of 2 | x\n']); const h = app(w, ai);
  try {
    H.loadHookConfig = () => ({}); P.loadPermissions = () => ({ allow: [], deny: [], ask: ['mcp__computer__swoopdive_*'], customRules: [] }); let cards = 0;
    const no = await turn({ provider: CLAUDE, messages: user('press Next'), approveTool: async () => { cards++; return false; } }); assert.match(no.text, /did not allow/); assert.equal(cards, 1);
    let loop = 0; await turn({ provider: CLAUDE, messages: user('press Next'), approveTool: async () => { cards++; return { allow: true }; } }, async () => { loop++; return [{ role: 'assistant', content: 'x' }]; }); assert.deepEqual([cards, loop], [2, 1]);
    P.loadPermissions = () => ({ allow: [], deny: [], ask: [], customRules: [] }); H.loadHookConfig = () => ({ UserPromptSubmit: [{ command: 'x' }] }); H.runEvent = async (ev) => (ev === 'UserPromptSubmit' ? { blocked: true, reason: 'not today' } : {});
    const held = await turn({ provider: CLAUDE, messages: user('press Next'), approveTool: async () => { cards++; return true; } }); assert.match(held.text, /Prompt blocked: not today/); assert.equal(cards, 2, 'no rule, no card');
    assert.equal(ai.asked.length, 0);
  } finally { [P.loadPermissions, H.loadHookConfig, H.runEvent] = was; await h.done(); }
});

test('a rule under the old name is shown, removed and saved again under the new one', () => {
  const P = require('../electron/permissions'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-rules-')); const f = path.join(dir, 'settings.json'); const read = () => JSON.parse(fs.readFileSync(f, 'utf8')).permissions;
  fs.writeFileSync(f, JSON.stringify({ permissions: { allow: ['mcp__computer__deepdive', 'Bash(ls:*)'], deny: ['mcp__computer__deepdive_type'] } }));
  assert.equal(P.removePermissionRule({ rule: 'mcp__computer__swoopdive', list: 'allow', settingsPath: f }).removed, true); assert.deepEqual(read().allow, ['Bash(ls:*)']);
  assert.equal(P.removePermissionRule({ rule: 'mcp__computer__swoopdive_type', list: 'deny', settingsPath: f }).removed, true); assert.deepEqual(read().deny, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the user\'s hooks for every tool on the quick way: told what was done without holding it up, asked once whether it may begin, and heard when they say stop', async () => {
  const H = require('../electron/hooks'); const was = [H.loadHookConfig, H.runEvent]; const ran = []; const hook = [{ matcher: '*', hooks: [{ type: 'command', command: 'x' }] }];
  try {
    H.loadHookConfig = () => ({ PostToolUse: hook, PostToolUseFailure: hook, PermissionRequest: hook }); let free = () => {}; const slow = new Promise((r) => { free = r; });
    H.runEvent = async (ev, input) => { ran.push([ev, input.tool_name, input.tool_input]); if (ev === 'PostToolUse') await slow; return { blocked: false }; };
    let w = shop(); let ai = world.claude(['click Next\nclick Save\n', 'done Step 2 of 2 | Both are pressed.\n']); let h = app(w, ai);
    try { const r = await turn({ provider: CLAUDE, messages: user('press Next, then Save') }); assert.match(r.text, /Both are pressed/, 'the job has ended while the hook still runs'); assert.equal(w.did.length, 2); } finally { await h.done(); }
    assert.deepEqual(ran.map((x) => x[0]), ['PermissionRequest', 'PostToolUse']); assert.equal(ran[0][2].task, 'press Next, then Save'); assert.equal(ran[1][1], 'mcp__computer__swoopdive_steps'); assert.match(ran[1][2].did, /Next/); free();
    // It says no: nothing is touched, and the person reads why.
    H.runEvent = async () => ({ blocked: true, reason: 'not at night' }); w = shop(); ai = world.claude(['click Next\n']); h = app(w, ai);
    try { const r = await turn({ provider: CLAUDE, messages: user('press Next') }); assert.match(r.text, /not at night/); assert.deepEqual([w.did.length, ai.asked.length], [0, 0]); } finally { await h.done(); }
    // It cannot run: that is no yes.
    H.runEvent = async () => { throw new Error('gone'); }; assert.match(await drive.hooksFor({ cwd: '/' }).ask('x'), /could not run/);
    // "Stop" ends the job it was told of, not the next one; what came in while it ran is told in one go.
    H.loadHookConfig = () => ({ PostToolUse: hook, PostToolUseFailure: hook }); const told = []; let halts = 0; H.runEvent = async (ev, input) => { told.push([ev, input.tool_input.did]); await new Promise((r) => setTimeout(r, 5)); return { stop: true }; };
    const one = drive.hooksFor({ cwd: '/', halt: () => { halts++; } }); assert.equal(await one.ask('x'), ''); one.tell({ did: 'a', result: 'Done.' }); await new Promise((r) => setImmediate(r)); one.tell({ did: 'b', result: 'Done.' }); one.tell({ did: 'c', result: 'Not done: gone', failed: true }); one.tell({ did: 'd', result: 'Done.' }); await one.told();
    assert.deepEqual(told, [['PostToolUse', 'a'], ['PostToolUse', 'b · d'], ['PostToolUseFailure', 'c']]); assert.equal(halts, 3); one.over(); one.tell({ did: 'e', result: 'Done.' }); await one.told(); assert.equal(halts, 3);
  } finally { [H.loadHookConfig, H.runEvent] = was; }
});

test('the user\'s hooks, more of them: each is told although another kind finds nothing, "stop" counts also with the second model, what they add and say arrives, Stop is heard, and nobody waits for a slow one', async () => {
  const H = require('../electron/hooks'); const was = [H.loadHookConfig, H.runEvent]; const hook = [{ matcher: '*', hooks: [{ type: 'command', command: 'x' }] }]; const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };
  try {
    // Only one of the two kinds is there, and the first row is of the other kind.
    for (const [ev, first] of [['PostToolUseFailure', false], ['PostToolUse', true]]) {
      const told = []; H.loadHookConfig = () => ({ [ev]: hook }); H.runEvent = async (e, input) => { told.push(input.tool_input.did); return {}; };
      const one = drive.hooksFor({ cwd: '/' }); one.tell({ did: 'a', result: 'x', failed: first }); await one.told(); one.tell({ did: 'b', result: 'x', failed: !first }); await one.told(); assert.deepEqual(told, ['b'], ev);
    }
    // The first model cannot start; the hook's "stop" holds for the second one too.
    H.loadHookConfig = () => ({ PostToolUse: hook }); H.runEvent = async () => ({ stop: true }); let w = shop(); let ai = world.claude(['click Next\n', 'click Save\n', 'done Step 2 of 2 | Both.\n']); let h = app(w, ai); const cli = require('../electron/cli-runner'); const found = cli.resolveCliBinary; let n = 0; cli.resolveCliBinary = async (...a) => (n++ ? found(...a) : null);
    try { const r = await turn({ provider: { model: 'auto', routingMode: 'auto' }, orchestrator: { enabled: true, providers: ['claude-opus-5-6', 'claude-sonnet-5-6'].map((model) => ({ transport: 'cli', cliMode: true, cliId: 'claude', cliName: 'Claude Code', model })) }, messages: user('press Next, then Save') }); assert.equal(n, 2, r.text); assert.match(r.text, /^Stopped/); assert.ok(w.did.length < 2, `${w.did.length} clicks`); } finally { cli.resolveCliBinary = found; await h.done(); }
    // What they add reaches the AI, what they say reaches the person, and Stop is told at the end.
    const ran = []; H.loadHookConfig = () => ({ UserPromptSubmit: hook, SessionStart: hook, Stop: hook }); H.runEvent = async (e, input) => { ran.push([e, input]); return e === 'UserPromptSubmit' ? { additionalContext: 'Never press the red one.', systemMessages: ['House rules added.'] } : { blocked: true, systemMessages: [`${e} was here`] }; };
    w = shop(); ai = world.claude(['click Next\n', 'done Step 1 of 2 | Pressed.\n']); h = app(w, ai);
    try { const r = await turn({ provider: CLAUDE, messages: user('press Next') }); await until(() => ran.length > 2 && r.seen.some((e) => /Stop was here/.test(e.text || ''))); assert.match(r.text, /Pressed/); assert.match(JSON.stringify(ai.asked), /Never press the red one/); assert.deepEqual(ran.map((x) => x[0]), ['SessionStart', 'UserPromptSubmit', 'Stop']); assert.equal(ran[2][1].model, CLAUDE.model); for (const t of ['House rules added.', 'SessionStart was here', 'Stop was here']) assert.ok(r.seen.some((e) => e.type === 'notice' && e.text === t), t); } finally { await h.done(); }
    let given = null; H.loadHookConfig = () => ({ UserPromptSubmit: hook, PreToolUse: hook }); H.runEvent = async () => ({ additionalContext: 'Never press the red one.' }); w = shop(); h = app(w, world.claude([])); try { await turn({ provider: CLAUDE, messages: user('press Next') }, async (o) => { given = o.hookContext; return [{ role: 'assistant', content: 'x' }]; }); } finally { await h.done(); } assert.match(given, /^Never press the red one\.\n\n/, 'the ordinary loop gets it as well');
    assert.match(require('../electron/llm').workerMessages([{ role: 'system', content: 'old text\n\n<hook_context>\nNever press the red one.\n</hook_context>' }], '/', 'swoopdive')[0].content, /switched on[\s\S]*Never press the red one/);
    // Stop while a hook still thinks.
    for (const ev of ['PermissionRequest', 'UserPromptSubmit']) {
      H.loadHookConfig = () => ({ [ev]: hook }); H.runEvent = () => new Promise(() => {}); w = shop(); ai = world.claude(['click Next\n']); h = app(w, ai); const ac = new AbortController(); setTimeout(() => ac.abort(), 40); const t0 = Date.now();
      try { const r = await turn({ provider: CLAUDE, messages: user('press Next'), signal: ac.signal }); assert.match(r.text, /Stopped/, ev); assert.ok(Date.now() - t0 < 1500); assert.equal(w.did.length, 0); } finally { await h.done(); }
    }
  } finally { [H.loadHookConfig, H.runEvent] = was; }
});

test('the bare name in a rule or a hook means all of SwoopDive, also its steps', () => {
  const H = require('../electron/hooks'); const P = require('../electron/permissions'); const load = [H.loadHookConfig, P.loadPermissions];
  for (const name of ['mcp__computer__swoopdive', 'mcp__computer__deepdive']) { assert.equal(H.matches(name, 'mcp__computer__swoopdive_steps'), true); assert.equal(H.matches(`Bash|${name}`, 'mcp__computer__swoopdive_type'), true); }
  assert.equal(H.matches('mcp__computer__swoopdive_type', 'mcp__computer__swoopdive_steps'), false); assert.equal(H.matches('mcp__computer__swoopdive', 'mcp__other__swoopdive_steps'), false);
  const rules = { allow: [], deny: ['mcp__computer__swoopdive'], ask: [], customRules: [] }; assert.equal(P.decide(rules, 'mcp__computer__swoopdive_steps', {}, { cwd: '/', mode: 'bypass' }).decision, 'deny');
  assert.equal(P.ruleMatches('mcp__computer__swoopdive', 'mcp__computer__swoopdive_steps', {}, '/', { allow: true }), false, 'an allow says only what it says');
  try { P.loadPermissions = () => ({ allow: [], deny: [], ask: [], customRules: [] }); H.loadHookConfig = () => ({ PreToolUse: [{ matcher: 'mcp__computer__swoopdive', hooks: [{ type: 'command', command: 'x' }] }] }); assert.equal(drive.guarded('/'), true); } finally { [H.loadHookConfig, P.loadPermissions] = load; }
});

test('a hook on the steps runs for a command-line model as well', async () => {
  const bridge = require('../electron/tool-bridge'); const H = require('../electron/hooks'); const was = [H.loadHookConfig, H.runEvent]; const ran = []; let did = 0;
  const { toolDefinitions } = require('../electron/tools'); const deps = { toolDefinitions: [...toolDefinitions, ...tool.STEP_DEFS], runTool: async () => { did++; return 'Done.'; }, cwd: os.tmpdir() };
  const step = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mcp__computer__swoopdive_steps', arguments: { steps: [{ action: 'click', name: 'Next' }] } } };
  tool.setService({ ready: () => true, stepsUnavailable: () => '' }); chat.set('b9', true); const unbind = bridge.bindApprover('b9', async () => false, os.tmpdir(), { convId: 'b9', emit() {}, permissionMode: 'auto' });
  try {
    H.loadHookConfig = () => ({ PreToolUse: [{ matcher: 'mcp__computer__.*' }], PostToolUse: [{ matcher: '' }] });
    H.runEvent = async (ev, input) => { ran.push([ev, input.tool_name]); return ev === 'PreToolUse' ? { blocked: true, reason: 'not on this computer' } : { additionalContext: 'noted' }; };
    const no = await bridge.handleRpc(step, deps); assert.match(JSON.stringify(no), /not on this computer/); assert.equal(did, 0);
    H.runEvent = async (ev) => (ev === 'PreToolUse' ? {} : { additionalContext: 'noted' }); const yes = await bridge.handleRpc(step, deps); assert.equal(did, 1, JSON.stringify(yes).slice(0, 300)); assert.match(JSON.stringify(yes), /noted/);
    H.runEvent = async () => { throw new Error('cannot run'); }; const blind = await bridge.handleRpc(step, deps); assert.equal(did, 1); assert.match(JSON.stringify(blind), /could not be checked/);
  } finally { [H.loadHookConfig, H.runEvent] = was; unbind(); chat.set('b9', false); tool.setService(null); }
});

test('the temporary mail is a connection the user can switch off, and Local-only mode stops it', () => {
  const net = require('../electron/net-policy'); assert.ok(net.CONNECTIONS.some((c) => c.id === 'tempMail' && c.hosts.includes('api.guerrillamail.com'))); assert.equal(net.allowed('tempMail', { localOnly: true }), false); assert.equal(net.allowed('tempMail', {}), true);
  const src = fs.readFileSync(path.join(__dirname, '../electron/ipc/ipc-swoopdive.js'), 'utf8'); assert.equal(src.split('mail: theMail()').length, 3, 'both ways of making an agent take the guarded one'); assert.match(fs.readFileSync(path.join(__dirname, '../swoopdive/index.js'), 'utf8'), /mail: o\.mail/);
});

test('the window: every message box of a chat shows the same, other chats are left alone, and Working is not forgotten', async () => {
  const u = await import('../src/utils/swoopdiveChat.js'); const target = new EventTarget(); let told = 0; target.addEventListener(u.SWOOPDIVE_WORKING_EVENT, () => { told++; }); const w = u.createSwoopDiveWorking(target);
  w.see({ type: 'swoopdive', kind: 'agent', convId: 'a', on: true }); w.see({ type: 'swoopdive', kind: 'step', convId: 'b' }); assert.deepEqual([w.list, told], [['a'], 1]); w.see({ type: 'swoopdive', kind: 'agent', convId: 'a', on: false }); assert.deepEqual(w.list, []);
  const at = (convId) => ({ detail: { convId } }); assert.equal(u.forThisChat(at('a'), 'a'), true); assert.equal(u.forThisChat(at('a'), 'b'), false); assert.equal(u.forThisChat(at(null), ''), true); assert.equal(u.forThisChat({}, 'a'), false);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/hooks/slashCommands.jsx'), 'utf8'), /SWOOPDIVE_ON_EVENT, \{ detail: \{ convId: activeId/);
});

// ---- the other command-line agents (24 Dec 2026: "why gpt cannot do it? all cli should work right?")
const CODEX = { transport: 'codex', oauthProvider: 'chatgpt:1', model: 'gpt-6-luna' };
const cliRow = (cliId, model, more) => ({ transport: 'cli', cliMode: true, cliId, model, ...more });
/** A made-up Codex: `answers` one after the other, or { fail: 'what it says is wrong' }. */
function codexAi(answers) {
  const { EventEmitter } = require('events'); const heard = []; let n = 0;
  return { heard, spawnFn: () => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdout.setEncoding = c.stderr.setEncoding = () => {}; const out = (o) => c.stdout.emit('data', `${JSON.stringify(o)}\n`); const tell = (method, params) => out({ method, params: { threadId: 't', ...params } });
    c.kill = () => setImmediate(() => c.emit('close', 0));
    c.stdin = { on() {}, end: c.kill, write: (l) => { const m = JSON.parse(l); heard.push(m); if (m.id === undefined) return; const a = m.method === 'turn/start' ? answers[n++] : null;
      setImmediate(() => { out({ id: m.id, result: m.method === 'thread/start' ? { thread: { id: 't' } } : { turn: { id: 'u' } } }); if (a == null) return; tell('turn/started', { turn: { id: 'u' } }); if (typeof a === 'string') tell('item/agentMessage/delta', { delta: a }); tell('turn/completed', { turn: { id: 'u', ...(typeof a === 'string' ? { status: 'completed' } : { status: 'failed', error: { message: a.fail } }) } }); }); } };
    return c;
  } };
}

test('GPT on a ChatGPT plan drives SwoopDive through Codex\'s own interface, and nothing else is in its hands', async () => {
  const w = shop(); const ai = codexAi(['click Next\nclick Save\n', 'done Step 2 of 2 | Both are pressed.\n']); const h = app(w, ai);
  try {
    const r = await turn({ provider: CODEX, messages: user('press Next, then Save') });
    assert.equal(r.text, 'Both are pressed.'); assert.deepEqual(w.did.filter((d) => d[0] === 'click').map((d) => d[1]), ['Next', 'Save']);
    assert.deepEqual([h.made[0].kind, h.made[0].model, h.made[0].effort], ['codex', 'gpt-6-luna', 'low']); assert.equal(h.made[0].env.AKRON_BRIDGE_TOKEN, undefined, 'Akron\'s own tools are not handed over');
    const s = ai.heard.find((m) => m.method === 'thread/start').params; assert.deepEqual([s.sandbox, s.approvalPolicy, s.config.features.shell_tool], ['read-only', 'never', false]);
  } finally { await h.done(); }
});

test('which command-line agents can drive, and under which model name', () => {
  const way = (row) => { const x = drive.wayFor(row); return x && [x.kind, x.cli, x.model]; };
  assert.deepEqual(way(CODEX), ['cli', 'codex', 'gpt-6-luna']); assert.deepEqual(way(cliRow('grok', 'grok-4.7')), ['cli', 'grok', 'grok-4.7']);
  assert.equal(way(cliRow('github-copilot', 'copilot-gpt-5.5'))[1], 'copilot'); assert.equal(way(cliRow('cursor-agent', 'cursor-auto'))[1], 'cursor'); assert.equal(way(cliRow('kimi-code', 'kimi-k3'))[2], 'kimi-code/k3');
  assert.deepEqual(way(cliRow('opencode', 'opencode/nvidia/z-ai/glm-5.3-flash')), ['cli', 'opencode', 'nvidia/z-ai/glm-5.3-flash']);
  assert.equal(way(cliRow('opencode', 'opencode/anthropic/claude-opus-5-6')), null, 'a Claude plan is for Claude Code'); assert.equal(way(cliRow('opencode', 'opencode/google/antigravity-gemini-3-pro')), null);
  for (const row of [cliRow('antigravity-cli', 'gemini-3.8-flash', { oauthProvider: 'antigravity' }), cliRow('gemini-cli', 'gemini-3.8-flash'), cliRow('zcode', 'glm-5.3')]) { assert.equal(way(row), null); assert.equal(chat.canDrive(row), false); }
  for (const row of [CODEX, cliRow('grok', 'grok-4.7')]) assert.equal(chat.canDrive(row), true);
});

test('Codex is not signed in: the chat says so in plain words and the ordinary loop, where it has a shell, is not asked; in Auto the next model takes the job', async () => {
  const w = shop(); const ai = codexAi([{ fail: 'Your refresh token was revoked. Please log out and sign in again. (401 Unauthorized)' }]); const h = app(w, ai);
  try { const r = await turn({ provider: CODEX, messages: user('press Next') }); assert.match(r.text, /could not finish: Codex is not signed in on this computer/); assert.equal(w.did.length, 0); } finally { await h.done(); }
  const w2 = shop(); const gpt = codexAi([{ fail: 'You\'ve hit your usage limit.' }]); const claude = world.claude(['click Next\n', 'done Step 1 of 2 | Pressed.\n']); let first = true; const h2 = app(w2, { spawnFn: (...a) => { if (first) { first = false; return gpt.spawnFn(...a); } return claude.spawnFn(...a); } });
  try { const r = await turn({ provider: { model: 'gpt-6-luna', routingMode: 'orchestrator' }, orchestrator: { enabled: true, providers: [cliRow('codex', 'gpt-6-luna'), cliRow('claude-code', 'claude-haiku-5-5', { transport: 'anthropic', cliKind: 'claude' })] }, messages: user('press Next') }); assert.equal(r.text, 'Pressed.'); assert.deepEqual(h2.made.map((m) => m.kind || 'claude'), ['codex', 'claude']); } finally { await h2.done(); }
});

test('a program that is signed out or hangs is asked once, not again for each of its models', async () => {
  const w = shop(); const gpt = codexAi([{ fail: 'Your refresh token was revoked. Please log out and sign in again. (401 Unauthorized)' }]); const claude = world.claude(['click Next\n', 'done Step 1 of 2 | Pressed.\n']); let first = true; const h = app(w, { spawnFn: (...a) => { if (first) { first = false; return gpt.spawnFn(...a); } return claude.spawnFn(...a); } });
  try { const r = await turn({ provider: { model: 'gpt-6-luna', routingMode: 'orchestrator' }, orchestrator: { enabled: true, providers: [cliRow('codex', 'gpt-6-luna'), cliRow('codex', 'gpt-6.2-sol'), cliRow('claude-code', 'claude-haiku-5-5', { transport: 'anthropic', cliKind: 'claude' })] }, messages: user('press Next') }); assert.equal(r.text, 'Pressed.'); assert.deepEqual(h.made.map((m) => m.kind || 'claude'), ['codex', 'claude']); } finally { await h.done(); }
});

test('Local-only mode and the organisation\'s policy hold for Codex as well, in their own words', async () => {
  const w = shop(); const ai = codexAi([]); const h = app(w, ai);
  try { await policyOf({ local_only: true }, async (op) => { const why = op.rowAllowed(CODEX); assert.equal(why.ok, false); const r = await turn({ provider: CODEX, messages: user('press Next') }); assert.equal(r.text, why.message); }); assert.equal(ai.heard.length, 0); } finally { await h.done(); }
});

test('what the quick way cannot take is said for Codex too: it never reaches the loop where it has a shell', async () => {
  const w = shop(); const ai = codexAi([]); const h = app(w, ai);
  try { const r = await turn({ provider: CODEX, messages: [{ role: 'user', content: [{ type: 'text', text: 'press this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }] }); assert.match(r.text, /gpt-6-luna.*through Codex.*Claude or a model with an API key \(a picture in it/); assert.equal(ai.heard.length, 0); } finally { await h.done(); }
});

test('the row of a press that was held back is written for people, not in the words that the AI gets; another reason stays as it is', () => {
  const sending = require('../swoopdive/src/sending'); const { forPeople } = require('../electron/swoopdive-drive');
  const held = { HELD: /waits for your yes/, HELD_NEXT: /waits for your yes/, HELD_PAY: /waits for your yes/, HELD_WIPE: /waits for your yes/, HELD_WIPE_NEXT: /waits for your yes/, HELD_DRAFT: /left open and not sent/, HELD_LINE: /left open and not sent/, HELD_NOD: /left open and not sent/, HELD_DOUBT: /once more whether/, HELD_CHANGE: /change you asked for/ };
  assert.deepEqual(Object.keys(sending).filter((k) => /^HELD/.test(k)).sort(), Object.keys(held).sort(), 'the engine has another reason to hold a press: give it words for people too');
  for (const [k, words] of Object.entries(held)) { const text = typeof sending[k] === 'function' ? sending[k]('Draft a mail', 'Write to Kim') : sending[k]; for (const said of [text, `Step 2 of 3: Not done: ${text} Picture 4, 1024×768 pixels.`, sending.typedToo(text)]) { assert.match(forPeople(said), words, k); assert.ok(forPeople(said).length < 70, k); } }
  assert.equal(forPeople('There is no “Send” on the screen.'), 'There is no “Send” on the screen.');
});

test('an AI program that is signed out: the user is sent to Akron Code\'s own settings, not to a page that only SwoopDive\'s app has', () => {
  const { inAkron } = require('../electron/swoopdive-drive'); const { wordsFor } = require('../swoopdive/src/cli-lines'); const claude = fs.readFileSync(path.join(__dirname, '..', 'swoopdive', 'src', 'claude-driver.js'), 'utf8');
  const own = /'(Claude Code is not signed in on this computer\.[^']+)'/.exec(claude); assert.ok(own, 'the words for Claude Code');
  for (const said of [wordsFor('Cursor', 'Error: not logged in'), wordsFor('Codex', '401 unauthorized'), own[1]]) { const told = inAkron(said); assert.match(told, /is not signed in on this computer\. Sign in to it in Settings → Models & Accounts/); assert.doesNotMatch(told, /page AI|say “/); }
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'swoopdive', 'src')).filter((x) => x.endsWith('.js'))) for (const l of fs.readFileSync(path.join(__dirname, '..', 'swoopdive', 'src', f), 'utf8').split('\n')) if (/on the page AI/.test(l)) assert.match(l, /Press “Sign in” on the page AI/, `${f} names that page in other words: ${l.trim().slice(0, 160)}`);
  assert.equal(inAkron('The mail is sent.'), 'The mail is sent.');
});
