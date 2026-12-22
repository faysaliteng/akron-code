'use strict';
require('./helpers/seal-home');
// Hunt 61, area "work": automations, swarm, runtimes, remote, browser bot and the phone app.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `akron-h61-${n}-`));

test('scheduler: a one-time trigger beside a weekly one or a webhook does not end the automation, and is not lost by an earlier run', async () => {
  const { createScheduler } = require('../electron/scheduler');
  const s = createScheduler({ dataDir: tmp('sched') });
  s.start(async () => 'done', () => {});
  try {
    const soon = Date.now() + 3600 * 1000;
    const hook = { type: 'webhook', token: 'a'.repeat(24), source: 'generic' };
    const a = s.create({ name: 'a', prompt: 'p', triggers: [{ type: 'schedule', cadence: 'once', fireAt: Date.now() - 1000 }, { type: 'schedule', cadence: 'weekly', dayOfWeek: 1, time: '09:00' }] }).task;
    const b = s.create({ name: 'b', prompt: 'p', triggers: [{ type: 'schedule', cadence: 'once', fireAt: Date.now() - 1000 }, hook] }).task;
    const c = s.create({ name: 'c', prompt: 'p', triggers: [{ type: 'schedule', cadence: 'weekly', dayOfWeek: (new Date().getDay() + 3) % 7, time: '09:00' }, { type: 'schedule', cadence: 'once', fireAt: soon }] }).task;
    const d = s.create({ name: 'd', prompt: 'p', cadence: 'once', fireAt: Date.now() - 1000 }).task;
    await s.tick();
    await s.runNow(c.id);
    const get = (id) => s.list().find((t) => t.id === id);
    assert.equal(get(a.id).enabled, true);
    assert.ok(get(a.id).nextRunAt > Date.now(), 'the weekly run is next');
    assert.equal(get(a.id).runCount, 1);
    assert.equal(get(b.id).enabled, true, 'the webhook keeps working');
    assert.equal(get(b.id).nextRunAt, null);
    assert.equal(get(c.id).nextRunAt, soon, 'the one-time run is still planned');
    assert.equal(get(d.id).enabled, false, 'a plain one-time task ends');
    await s.tick();
    assert.equal(get(a.id).runCount, 1);
  } finally { s.stop(); }
});

test('scheduler: a new time from the agent keeps the webhook and file watch of the automation', () => {
  const { createScheduler } = require('../electron/scheduler');
  const s = createScheduler({ dataDir: tmp('sched2') });
  const t = s.create({ name: 'a', prompt: 'p', triggers: [{ type: 'webhook', token: 'b'.repeat(24), source: 'generic' }, { type: 'schedule', cadence: 'daily', time: '09:00' }, { type: 'watch', watchGlob: '*.js' }] }).task;
  const r = s.update(t.id, { time: '10:00' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.task.triggers.map((x) => x.type).sort(), ['schedule', 'watch', 'webhook']);
  assert.equal(r.task.triggers.find((x) => x.type === 'schedule').time, '10:00');
  assert.equal(r.task.triggers.find((x) => x.type === 'webhook').token, 'b'.repeat(24));
  assert.equal(new Set(r.task.triggers.map((x) => x.id)).size, 3);
});

test('chat sync: a chat with more messages than one request holds, a huge message and the title all arrive', async () => {
  const se = require('../electron/sync-engine');
  const store = require('../electron/sync-store').createSyncStore({ dataDir: tmp('sync') });
  const groupKey = require('crypto').randomBytes(32);
  const request = async (method, p, body) => {
    const u = new URL(p, 'http://x');
    const log = /^\/v1\/sync\/logs\/([a-f0-9]+)$/.exec(u.pathname);
    if (method === 'POST') { assert.ok(JSON.stringify(body).length < 16 * 1024 * 1024); return store.append(log[1], body.events, 'a'); }
    if (log) return { ok: true, events: store.read(log[1], Number(u.searchParams.get('after'))) };
    return { ok: true, ...store.changes(Number(u.searchParams.get('since'))) };
  };
  const messages = Array.from({ length: 450 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: i === 7 ? 'é'.repeat(200000) : 'text ' + i, ts: 1000 + i }));
  const chat = { id: 'c1', title: 'Long chat', createdAt: 1, updatedAt: 2000, messages };
  const a = se.createSyncEngine({ request, keys: { deviceId: 'a', groupKey }, state: {}, local: { listChanged: async (since) => (since < 2000 ? [chat] : []), get: async () => chat, upsert: async () => ({ ok: true }) }, now: () => 5000 });
  await a.pushLocal();
  let got = null;
  let fail = true;
  const b = se.createSyncEngine({ request, keys: { deviceId: 'b', groupKey }, state: {}, local: { listChanged: async () => [], get: async () => got, upsert: async (c) => { if (fail) return { ok: false, failed: true }; got = c; return { ok: true }; } } });
  await b.pullRemote();
  assert.equal(got, null);
  fail = false; // the save works again: nothing was skipped meanwhile
  await b.pullRemote();
  assert.ok(got, 'the chat arrives on the pass after a failed save');
  assert.equal(got.messages.length, 450);
  assert.equal(got.title, 'Long chat');
  assert.ok(got.messages[7].content.length > 50000);
  assert.equal((await a.pushLocal()), 0);
});

test('organisation sync: two passes at once add a shared automation once, and one deleted here comes back with its next version', async () => {
  const { createScheduler } = require('../electron/scheduler');
  const scheduler = createScheduler({ dataDir: tmp('org') });
  const items = [{ id: 1, version: 1, kind: 'automation', slug: 'daily', name: 'Daily', prompt: 'look', schedule: '0 9 * * 1' }];
  const deps = { scheduler, plugins: {}, fetchShared: async () => { await new Promise((r) => setTimeout(r, 5)); return { org: { id: 7, name: 'O' }, items }; } };
  const orgSync = require('../electron/org-sync');
  await Promise.all([orgSync.sync(deps, { force: true }), orgSync.sync(deps, { force: true })]);
  assert.deepEqual(scheduler.list().map((t) => t.id), ['org-daily']);
  scheduler.remove('org-daily');
  items[0] = { ...items[0], version: 2, prompt: 'look again' };
  const r = await orgSync.sync(deps, { force: true });
  assert.deepEqual(r.errors, []);
  assert.equal(scheduler.list()[0].prompt, 'look again');
  assert.equal(scheduler.list()[0].enabled, false);
});

test('teammates: workers cut off by closing the app free their places at the next start', () => {
  const T = require('../electron/teammates');
  const W = require('../electron/teammate-work');
  const t = T.create({ name: 'Cass' }).teammate;
  const it = W.addItem(t.id, { title: 'Job' }).item;
  for (const id of ['wk-aaa1', 'wk-aaa2', 'wk-aaa3']) W.workerUpdate(t.id, it.n, { workerId: id, state: 'running', branch: 'b/' + id });
  W.workerUpdate(t.id, it.n, { workerId: 'wk-aaa3', state: 'done' });
  assert.equal(W.summary(t.id).working, 2);
  assert.equal(W.stopLeftoverWorkers(), 2);
  assert.equal(W.summary(t.id).working, 0);
  const ws = W.getItem(t.id, it.n).workers;
  assert.deepEqual(ws.map((w) => w.state).sort(), ['done', 'stopped', 'stopped']);
  assert.equal(ws.find((w) => w.state === 'stopped').branch.startsWith('b/wk-'), true);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8'), /stopLeftoverWorkers\(\)/);
});

/* ---------------------------- Akron Browser Bot ---------------------------- */
const botMod = (rel) => import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'resources', 'akron-browser-bot', rel)).href);

test('Browser Bot: punctuation keys type their character, and select-all works on a Mac', async () => {
  const sent = [];
  globalThis.chrome = {
    runtime: { lastError: null, getPlatformInfo: async () => ({ os: 'mac' }) },
    debugger: { sendCommand: (_t, method, params, cb) => { sent.push(params); cb({}); } },
  };
  try {
    const cdp = await botMod('background/cdp.js');
    const down = async (combo) => { sent.length = 0; await cdp.keyCombo(1, combo); return sent[0]; };
    // 46 is Delete, 35 End, 39 the right arrow: never the key code of a character.
    assert.equal((await down('.')).windowsVirtualKeyCode, 190);
    assert.equal((await down('#')).windowsVirtualKeyCode, 51);
    assert.equal((await down("'")).windowsVirtualKeyCode, 222);
    assert.equal((await down('+')).text, '+');
    const zoom = await down('ctrl++');
    assert.deepEqual([zoom.key, zoom.modifiers], ['+', 2]);
    assert.deepEqual((await down('ctrl+a')).commands, ['selectAll']);
    assert.deepEqual((await down('cmd+shift+z')).commands, ['redo']);
    assert.equal((await down('a')).commands, undefined);
    assert.equal((await down('alt+a')).commands, undefined);
  } finally { delete globalThis.chrome; }
});

test('Browser Bot: a provider failure in the middle of a streamed answer is a failure, not the end of the task', async () => {
  const { createProvider } = await botMod('background/providers.js');
  const realFetch = globalThis.fetch;
  const run = async (type, events) => {
    globalThis.fetch = async () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200 });
    try { return await createProvider({ type, apiKey: 'k', baseUrl: 'http://127.0.0.1:1' }).chatStream({ messages: [{ role: 'user', content: 'hi' }], tools: [], system: 's', model: 'm' }); } finally { globalThis.fetch = realFetch; }
  };
  await assert.rejects(run('anthropic', [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'I will now' } }, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]), (e) => e.status === 529);
  await assert.rejects(run('openai-compatible', [{ choices: [{ delta: { content: 'I will now' } }] }, { error: { message: 'Rate limit reached. Please try again in 7s' } }]), (e) => e.status === 429 && e.retryAfterMs === 7000);
  await assert.rejects(run('gemini', [{ error: { code: 503, message: 'The model is overloaded' } }]), (e) => e.status === 503);
  const ok = await run('openai-compatible', [{ error: null, choices: [{ delta: { content: 'done' } }] }]);
  assert.equal(ok.text, 'done');
});

test('Browser Bot: a long chat read back after a restart still starts with what the user asked', async () => {
  const saved = {};
  globalThis.chrome = { storage: { local: { set: async (o) => Object.assign(saved, o), get: async (k) => ({ [k]: saved[k] }) } } };
  try {
    const S = await botMod('background/storage.js');
    const chat = [{ role: 'user', content: 'old question' }, { role: 'assistant', content: 'old answer' }, { role: 'user', content: 'collect the prices' }];
    for (let i = 0; i < 40; i++) chat.push({ role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 'click', args: {} }] }, { role: 'tool', toolCallId: `c${i}`, name: 'click', content: 'ok' });
    await S.saveSessionConversation('t1', chat);
    const back = await S.getSessionConversation('t1');
    assert.equal(back.length, 60);
    assert.equal(back[0].content, 'collect the prices');
    assert.equal(back[59].toolCallId, 'c39');
    await S.saveSessionConversation('t2', chat.slice(0, 5));
    assert.equal((await S.getSessionConversation('t2')).length, 5);
  } finally { delete globalThis.chrome; }
});

test('swarm: a note about a Stop or Cancel button does not end the team; a real stop still does', () => {
  const { isUserStop } = require('../electron/swarm');
  for (const t of ['the Stop button must be red', 'cancel the request on timeout', "don't stop the music when the window closes", 'no more than 3 columns', 'stop using Tailwind', 'also add a cancel endpoint and return 409', 'the timer has to stop at zero']) assert.equal(isUserStop(t), false, t);
  for (const t of ['STOP', 'stop!!', 'please stop now', 'ok stop the team', 'Stop, I will do it myself', 'this takes too long, stop', "that's enough", 'can you stop everything', 'i want you to stop', 'cancel', 'wrap up now', 'stop because it is too expensive'.replace('it is', "it's"), 'give me whatever you have']) assert.equal(isUserStop(t), true, t);
});

test('swarm: the final review gets the goal it checks against, and "$" in a goal or report stays as written', async () => {
  const swarm = require('../electron/swarm');
  const goal = "Print $' and $& and $$x^2$$ exactly";
  const seen = [];
  await swarm.swarm(goal, {
    provider: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-model' },
    monitor: false, retryFailed: false, assignSkills: false, verifyWorkers: false, emit: () => {},
    runAgent: async (o) => {
      const text = String(o.messages[0].content);
      if (/Decompose the user's goal/.test(text)) { seen.push(['plan', text]); return [{ role: 'assistant', content: '{"subtasks":[{"id":"a","title":"part a","prompt":"do a"},{"id":"b","title":"part b","prompt":"do b"}]}' }]; }
      if (/finished its subtasks/.test(text)) { seen.push(['review', text]); return [{ role: 'assistant', content: 'All done.' }]; }
      return [{ role: 'assistant', content: "Proved $$a$$; run grep $'\\t' file" }];
    },
  });
  const of = (k) => seen.filter((x) => x[0] === k).map((x) => x[1]);
  assert.equal(of('plan').length > 0 && of('plan').every((t) => t.includes(goal)), true);
  assert.equal(of('review').length, 1);
  assert.ok(of('review')[0].includes(`USER GOAL:\n${goal}`));
  assert.ok(of('review')[0].includes("Proved $$a$$; run grep $'\\t' file"));
});

test('swarm board: a message that came in before my own post is still unread for me', async () => {
  const { createBoard, boardTools } = require('../electron/swarm');
  const board = createBoard();
  const me = boardTools(board, 'api');
  board.post({ from: 'ui', text: 'first' });
  assert.match(me.localTools.swarm_read_board({}), /first/);
  board.post({ from: 'ui', text: 'the route is /v2/items' });
  me.localTools.swarm_post_message({ text: 'I start with the tests' });
  assert.match(me.localTools.swarm_read_board({}), /v2\/items/);
  me.localTools.swarm_post_message({ text: 'done' });
  assert.match(me.localTools.swarm_read_board({}), /no new messages/);
});

test('Browser Bot settings: editing a provider keeps its own preset, whatever the "add" list shows', async () => {
  const byId = {};
  const made = [];
  const el = () => {
    const on = {};
    return {
      value: '', textContent: '', className: '', checked: false, dataset: {}, style: {}, on, kids: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(k, f) { on[k] = f; }, append(...k) { this.kids.push(...k); }, appendChild(k) { this.kids.push(k); }, replaceChildren() { this.kids = []; },
      scrollIntoView() {}, focus() {}, querySelectorAll: () => [],
    };
  };
  const store = { autobot_providers: [{ id: 'p1', name: 'My Ollama', type: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', apiKey: '', models: ['m1'], presetKey: 'ollama' }] };
  const had = ['document', 'chrome', 'window', 'location'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const def = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  def('document', { getElementById: (id) => (byId[id] = byId[id] || el()), createElement: () => { const e = el(); made.push(e); return e; }, querySelectorAll: () => [] });
  def('window', { addEventListener() {} });
  def('location', { hash: '' });
  def('chrome', {
    runtime: { getManifest: () => ({ version: '1' }), sendMessage: async () => ({}), getURL: (x) => x },
    storage: { onChanged: { addListener() {} }, local: { get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : Object.fromEntries((Array.isArray(k) ? k : Object.keys(k || {})).map((x) => [x, store[x]]))), set: async (o) => { Object.assign(store, JSON.parse(JSON.stringify(o))); } } },
  });
  try {
    await botMod('options/options.js');
    for (let i = 0; i < 100 && !byId['provider-form']?.on.submit; i++) await new Promise((r) => setTimeout(r, 10));
    byId['preset-select'].value = 'freellmapi'; // the "add a provider" list, left on a preset that needs a key
    made.find((e) => e.textContent === 'Edit').on.click();
    byId['f-name'].value = 'Ollama at home';
    await byId['provider-form'].on.submit({ preventDefault() {} });
    const p = store.autobot_providers[0];
    assert.deepEqual([p.name, p.presetKey, Boolean(p.requiresKey)], ['Ollama at home', 'ollama', false]);
  } finally {
    for (const [k, d] of had) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
});

test('swarm: resuming a worker that hung goes on from the files it had already written', async () => {
  const { execFileSync } = require('child_process');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h61-resume-')));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  const oldDir = process.env.AKRON_SWARM_STATE_DIR;
  process.env.AKRON_SWARM_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h61-state-'));
  try {
    const swarm = require('../electron/swarm');
    const swarmState = require('../electron/swarm-state');
    const seen = [];
    const base = {
      cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, emit: () => {},
      worktreeIsolation: 'worktree', concurrency: 1, provider: { model: 'mock-model', baseURL: 'https://x.example/v1', apiKey: 'k' },
    };
    const first = await swarm.swarm('two halves', {
      ...base, workerTimeoutMs: 1000,
      tasks: [{ id: 't1', title: 'both halves', prompt: 'write both halves', isolation: 'worktree' }],
      runAgent: async (o) => {
        fs.writeFileSync(path.join(o.cwd, 'half1.txt'), 'one\n');
        await new Promise((resolve) => {
          const keep = setTimeout(resolve, 10000);
          o.signal.addEventListener('abort', () => { clearTimeout(keep); resolve(); }, { once: true });
        });
        throw new Error('aborted');
      },
    });
    assert.deepEqual(first.resumable, ['t1']);
    await swarm.swarm('two halves', {
      ...base, resume: swarmState.load(first.stateId),
      runAgent: async (o) => {
        if (!/YOUR SUBTASK/.test(String(o.messages[o.messages.length - 1].content))) return [{ role: 'assistant', content: 'ok' }];
        seen.push(fs.existsSync(path.join(o.cwd, 'half1.txt')));
        fs.writeFileSync(path.join(o.cwd, 'half2.txt'), 'two\n');
        return [{ role: 'assistant', content: 'finished' }];
      },
    });
    assert.deepEqual(seen, [true], 'the resumed worker has the first half');
    assert.ok(fs.existsSync(path.join(root, 'half1.txt')) && fs.existsSync(path.join(root, 'half2.txt')), 'both halves reached the project');
    assert.equal(git('branch', '--list', 'swm-*').trim(), '', 'its branch is merged, none is left over');
  } finally {
    if (oldDir === undefined) delete process.env.AKRON_SWARM_STATE_DIR; else process.env.AKRON_SWARM_STATE_DIR = oldDir;
  }
});

test('akron mcp install: tables after ours stay, the file keeps its rights and its link', () => {
  const { run, tomlWithout } = require('../packages/akron-cli/src/install');
  const home = tmp('cli');
  fs.mkdirSync(path.join(home, '.codex'));
  const real = path.join(home, 'dotfiles.toml');
  const file = path.join(home, '.codex', 'config.toml');
  const rest = '[[hooks.start]]\ncommand = "x"\n\n[mcp_servers.other] # mine\ncommand = "y"\n\n[projects."/a[1]"]\ntrust = "yes"\n';
  fs.writeFileSync(real, `model = "m"\n\n[mcp_servers.akron]\ncommand = "old"\nargs = []\n\n[mcp_servers.akron.env]\nA = "1"\n\n${rest}`, { mode: 0o600 });
  if (process.platform === 'win32') fs.copyFileSync(real, file); else fs.symlinkSync(real, file);
  assert.equal(tomlWithout(fs.readFileSync(file, 'utf8')), `model = "m"\n\n${rest}`);
  assert.equal(run(['codex'], { home }).results[0].ok, true);
  assert.ok(fs.readFileSync(file, 'utf8').startsWith(`model = "m"\n\n${rest}`));
  assert.equal(run(['codex'], { home, uninstall: true }).results[0].ok, true);
  assert.equal(fs.readFileSync(file, 'utf8'), `model = "m"\n\n${rest}`);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(real).mode & 0o777, 0o600, 'a file with keys stays private');
    assert.ok(fs.lstatSync(file).isSymbolicLink(), 'the link is still a link');
  }
});

test('akron twin: a port in use is an answer, not a crash of the MCP server', async () => {
  const { createMcpHandler } = require('../packages/akron-cli/src/mcp');
  const busy = require('http').createServer(() => {});
  await new Promise((r) => busy.listen(0, '127.0.0.1', r));
  const h = createMcpHandler();
  const start = (args) => h.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'twin_start', arguments: args } });
  try {
    const bad = await start({ port: busy.address().port });
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /in use/);
    const good = await start({});
    assert.ok(!good.result.isError, 'it starts on a free port afterwards');
  } finally { busy.close(); await h.stop(); }
});

test('BugBot: a pull request whose commit cannot be fetched is not answered with a review of the local checkout', async () => {
  const { execFileSync } = require('child_process');
  const { defaultReview } = require('../electron/bugbot-relay');
  const root = tmp('bugbot');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
  const scheduler = require('../electron/scheduler');
  const before = scheduler.getRunner;
  const oldProtocols = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = 'file'; // no network: the fetch is refused at once
  let reviews = 0;
  scheduler.getRunner = () => async () => { reviews += 1; return { output: 'fine' }; };
  try {
    const trigger = { kind: 'comment', repo: 'acme/app', number: 7 };
    const r = await defaultReview({ trigger, payload: { issue: { number: 7, title: 'x' }, comment: { body: '/review' } }, rootDir: root });
    assert.equal(r.ok, false);
    assert.match(r.summary, /could not fetch pull request #7/);
    const p = await defaultReview({ trigger: { ...trigger, kind: 'pr' }, payload: { pull_request: { number: 7, head: { sha: 'a'.repeat(40) } } }, rootDir: root });
    assert.equal(p.ok, false);
    assert.equal(reviews, 0);
    git('update-ref', 'refs/remotes/origin/akron-pr-7', git('rev-parse', 'HEAD'));
    assert.equal((await defaultReview({ trigger, payload: { issue: { number: 7, title: 'x' }, comment: { body: '/review' } }, rootDir: root })).ok, true);
    assert.equal(reviews, 1);
  } finally {
    scheduler.getRunner = before;
    if (oldProtocols === undefined) delete process.env.GIT_ALLOW_PROTOCOL; else process.env.GIT_ALLOW_PROTOCOL = oldProtocols;
  }
});

test('SSH tools: edits keep "$" as written, grep takes a regular expression, a path and a glob, Read pages and never shows a big file as empty', async () => {
  const { EventEmitter } = require('node:events');
  const { spawnSync } = require('child_process');
  const dir = fs.realpathSync(tmp('ssh'));
  const files = {};
  const sftp = {
    on() {},
    realpath: (p, cb) => cb(null, dir),
    lstat: (p, cb) => cb(new Error('none')),
    stat: (p, cb) => (files[p] ? cb(null, { size: files[p].fakeSize || files[p].length, mtime: 1, isFile: () => true }) : cb(new Error('none'))),
    readFile: (p, cb) => cb(null, files[p]),
    writeFile: (p, c, enc, cb) => { files[p] = Buffer.from(c); cb(null); },
    unlink: (p, cb) => { delete files[p]; cb(null); },
    rename: (a, b, cb) => { files[b] = files[a]; delete files[a]; cb(null); },
  };
  let answer = null;
  class Client extends EventEmitter {
    connect() { setImmediate(() => this.emit('ready')); }
    end() {}
    sftp(cb) { cb(null, sftp); }
    exec(cmd, cb) { const st = new EventEmitter(); st.stderr = new EventEmitter(); st.close = () => {}; setImmediate(() => { cb(null, st); answer(cmd, st); }); }
  }
  const ssh2 = require('ssh2');
  const cached = require.cache[require.resolve('ssh2')];
  const old = { file: process.env.AUTOBOT_ENVIRONMENTS_FILE, sock: process.env.SSH_AUTH_SOCK };
  process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(dir, 'environments.json');
  process.env.SSH_AUTH_SOCK = path.join(dir, 'no-agent.sock');
  cached.exports = { ...ssh2, Client };
  const env = require('../electron/environments');
  try {
    env.saveSshProfile({ id: 'h61', name: 'h61', host: 'h61.test', username: 'dev', authMethod: 'agent' });
    env.setActive({ kind: 'ssh', id: 'h61', cwd: dir });
    const run = (name, args) => env.runActiveTool(name, args);
    const f = path.posix.join(dir, 'a.sh');
    files[f] = Buffer.from('x=PID\ny=PID2\n');
    assert.match(await run('edit_file', { path: f, old_string: 'x=PID', new_string: "x=$$ $& $'" }), /Edited/);
    assert.equal(files[f].toString(), "x=$$ $& $'\ny=PID2\n");
    assert.match(await run('multi_edit', { path: f, edits: [{ old_string: 'y=PID2', new_string: 'y=$$' }] }), /Edited/);
    assert.equal(files[f].toString(), "x=$$ $& $'\ny=$$\n");
    assert.match(await run('edit_file', { path: f, old_string: '$$', new_string: 'z' }), /occurs 2 times/);
    assert.equal((await run('read_file', { path: f, offset: 2, limit: 1 })).trim(), '2\ty=$$');
    files[f] = Object.assign(Buffer.from('big'), { fakeSize: 3 * 1024 * 1024 });
    assert.match(await run('read_file', { path: f }), /^Error: .*too large/);

    // A character split over two packets.
    const bytes = Buffer.from('grün\n');
    answer = (cmd, st) => { st.emit('data', bytes.subarray(0, 3)); st.emit('data', bytes.subarray(3)); st.emit('close', 0); };
    assert.equal(await run('bash', { command: 'x' }), 'grün');

    if (process.platform !== 'win32' && spawnSync('python3', ['-c', '1']).status === 0) {
      answer = (cmd, st) => { const r = spawnSync('sh', ['-c', cmd]); st.emit('data', r.stdout); st.stderr.emit('data', r.stderr); st.emit('close', r.status); };
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src', 'one.js'), 'const fooBar = 1;\nFOOBAR\n');
      fs.writeFileSync(path.join(dir, 'two.md'), 'foo and Bar\n');
      assert.equal(await run('grep', { pattern: 'foo.*Bar' }), 'two.md:1:foo and Bar\nsrc/one.js:1:const fooBar = 1;');
      assert.equal(await run('grep', { pattern: 'foo.*bar', '-i': true, path: 'src' }), 'one.js:1:const fooBar = 1;\none.js:2:FOOBAR');
      assert.equal(await run('grep', { pattern: 'foo', path: 'src/one.js' }), 'one.js:1:const fooBar = 1;');
      assert.equal(await run('grep', { pattern: 'foo', glob: '**/*.{js,ts}', output_mode: 'files_with_matches' }), 'src/one.js');
      assert.match(await run('grep', { pattern: 'foo(' }), /^Error: bad regular expression/);
    }
  } finally {
    env.setActive({ kind: 'local' });
    env.closeSshPool();
    cached.exports = ssh2;
    for (const [k, v] of [['AUTOBOT_ENVIRONMENTS_FILE', old.file], ['SSH_AUTH_SOCK', old.sock]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('built-in browser: a full-page picture is taken and the pane goes back to its size; Enter submits; a page that does not load says so', async () => {
  const vm = require('vm');
  const browser = require('../electron/browser');
  const log = [];
  let emulated = false;
  const img = (tall) => ({ toPNG: () => Buffer.from('x'), toDataURL: () => 'data:,', getSize: () => ({ width: 10, height: tall ? 5000 : 600 }) });
  const pressed = [];
  const field = { tagName: 'INPUT', type: 'text', dispatchEvent: (e) => { pressed.push(e.type); return field.allow; }, allow: true, form: { elements: [{ type: 'text' }, { type: 'submit', click: () => log.push('submit') }] } };
  const page = {
    document: { activeElement: field, body: { scrollHeight: 5000 }, documentElement: { scrollHeight: 5000 }, querySelector: (s) => { if (s.startsWith('@')) throw new Error('not a selector'); log.push(s); return { scrollBy() {}, scrollTop: 1, scrollLeft: 0 }; } },
    window: { devicePixelRatio: 1 },
    KeyboardEvent: class { constructor(type, o) { Object.assign(this, o, { type }); } },
  };
  let loadError = null;
  const guest = {
    id: 7, isDestroyed: () => false, getType: () => 'webview', on() {}, removeListener() {}, getURL: () => 'https://a.test/', getOwnerBrowserWindow: () => null,
    once: (ev, fn) => { if (ev === 'did-stop-loading') setImmediate(fn); },
    loadURL: async () => { if (loadError) throw Object.assign(new Error(`${loadError} (-105) loading 'x'`), { code: loadError }); },
    executeJavaScript: async (code) => vm.runInNewContext(code, page),
    setVisualZoomLevelLimits: async () => {},
    enableDeviceEmulation: () => { emulated = true; }, disableDeviceEmulation: () => { emulated = false; }, // void, as in Electron
    capturePage: async () => img(emulated),
  };
  const sender = {};
  guest.hostWebContents = sender;
  browser._setWebContentsForTests({ fromId: () => guest });
  try {
    assert.equal(browser.register(7, sender), true);
    const shot = await browser.screenshot(true);
    assert.equal(shot.height, 5000);
    fs.rmSync(shot.path, { force: true });
    assert.equal(emulated, false, 'the pane is back at its own size');

    assert.equal((await browser.press('Enter')).ok, true);
    assert.deepEqual(log.splice(0), ['submit']);
    field.allow = false; // the page handled the key itself
    await browser.press('Enter');
    assert.deepEqual(log.splice(0), []);
    assert.deepEqual(pressed, ['keydown', 'keypress', 'keyup', 'keydown', 'keyup']);

    assert.equal((await browser.scroll('down', 100, '@e5')).ok, true);
    assert.equal((await browser.waitFor('@e5', 300)).found, true);
    assert.deepEqual(log.splice(0), ['[data-akron-ref="@e5"]', '[data-akron-ref="@e5"]']);

    assert.equal((await browser.loadURL('https://a.test/')).ok, true);
    loadError = 'ERR_ABORTED';
    assert.equal((await browser.loadURL('https://a.test/')).ok, true);
    loadError = 'ERR_NAME_NOT_RESOLVED';
    const bad = await browser.loadURL('https://nowhere.test/');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /ERR_NAME_NOT_RESOLVED/);
  } finally { browser.unregister(7); browser._setWebContentsForTests(null); }
});

test('Linear: issues past the first page are old ones too, and one of them that changes later starts no run', async () => {
  const { createLinearClient } = require('../electron/linear-api');
  const la = require('../electron/linear-agent');
  const me = '11111111-1111-4111-8111-111111111111';
  const team = { id: '22222222-2222-4222-8222-222222222222', key: 'ENG', name: 'Eng' };
  const issue = (n) => ({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, identifier: `ENG-${n}`, title: `Issue ${n}`, state: { id: 's', name: 'Todo', type: 'unstarted' }, team, comments: { nodes: [] } });
  let all = Array.from({ length: 120 }, (_, i) => issue(i + 1));
  const fetchImpl = async (_url, init) => {
    const { variables: v } = JSON.parse(init.body);
    const from = Number(v.after || 0);
    const end = from + v.first;
    return { ok: true, status: 200, json: async () => ({ data: { issues: { nodes: all.slice(from, end), pageInfo: { hasNextPage: end < all.length, endCursor: String(end) } } } }) };
  };
  const client = createLinearClient({ apiKey: 'lin_api_test', fetchImpl });
  assert.equal((await client.assignedIssues(me)).length, 120);

  const dataDir = tmp('linear');
  try {
    const cfg = la.normalize({ enabled: true, apiKey: 'lin_api_' + 'x'.repeat(30), akronUserId: me, akronUserName: 'Akron', repos: [{ teamKey: 'ENG', cwd: dataDir }] });
    const started = [];
    const agent = la.createLinearAgent({
      dataDir, getConfig: () => cfg, clientFor: () => ({ ...client, createComment: async () => ({}) }), progressEveryMs: 0,
      getRunner: () => async () => ({ output: 'done' }), netAllowed: () => true,
      gitOps: { prepare: async (cwd, o) => { started.push(o.branch); return { cwd, isGit: false, worktree: false, root: cwd }; }, finish: async () => ({ commits: 0 }), openPr: async () => ({ ok: false }), cleanup: async () => ({ kept: false }) },
    });
    // The state an older version left: a baseline of the 50 newest only.
    const assigned = Object.fromEntries(all.slice(0, 50).map((i) => [i.id, { identifier: i.identifier, status: 'baseline' }]));
    fs.writeFileSync(path.join(dataDir, la.STATE_FILE), JSON.stringify({ assigned, baselineDone: true, userId: me }));
    assert.deepEqual((await agent.pollOnce({ force: true })).started, [], 'the old issues past the 50th are not new');
    all = [all[99], ...all.slice(0, 99), ...all.slice(100)]; // issue 100 was edited: now the newest
    assert.deepEqual((await agent.pollOnce({ force: true })).started, []);
    all = [issue(500), ...all];
    assert.deepEqual((await agent.pollOnce({ force: true })).started, ['ENG-500'], 'a really new one starts');
    await agent.idle();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('CyberHunt: in a turn of very many steps the newest steps are sent, not the oldest', () => {
  const cy = require('../electron/cyberhunt');
  const m = [{ role: 'system', content: 's' }, { role: 'user', content: 'go' }];
  for (let i = 0; i < 150; i++) m.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, function: { name: 'x', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `c${i}`, content: `r${i}` });
  const out = cy.toProxyMessages(m, { tools: true });
  assert.ok(out.length <= cy.LIMITS.messages);
  assert.deepEqual(out.slice(0, 3).map((x) => x.role), ['system', 'user', 'assistant']);
  assert.equal(out[out.length - 1].content, 'r149');
  out.forEach((x, i) => { if (x.role === 'tool') assert.equal(out[i - 1].tool_calls[0].id, x.tool_call_id); });
});

test('WSL: a character split over two chunks of output stays whole', { skip: process.platform === 'win32' }, async () => {
  const wsl = require('../electron/wsl-env');
  const dir = tmp('wsl');
  const exe = path.join(dir, 'fake-wsl.sh');
  fs.writeFileSync(exe, "#!/bin/sh\nprintf '\\303'; sleep 0.3; printf '\\251\\n'\n", { mode: 0o755 });
  wsl._setProbe({ exePath: () => exe });
  try { assert.equal((await wsl.runIn('Ubuntu', '/x', 'ls')).stdout, '\u00e9\n'); } finally { wsl._setProbe(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('browser skills: names in other scripts are their own files, and a replay stops when its page does not open', async () => {
  const bs = require('../electron/browser-skills');
  const dir = tmp('bskills');
  try {
    bs.saveSkill({ name: '\u30ed\u30b0\u30a4\u30f3', steps: [] }, dir);
    bs.saveSkill({ name: '\u6ce8\u6587', steps: [] }, dir);
    assert.equal(bs.listSkills(dir).length, 2);
    assert.equal(bs.loadSkill('\u6ce8\u6587', dir).name, '\u6ce8\u6587');
    fs.writeFileSync(path.join(dir, 'caf.md'), bs.serializeBrowserSkill({ name: 'caf\u00e9', steps: [] })); // as older versions named it
    assert.equal(bs.loadSkill('caf\u00e9', dir).slug, 'caf');
    assert.equal(bs.loadSkill('../../x', dir), null);
    const clicked = [];
    const driver = { navigate: async (u) => (u.includes('bad') ? { ok: false, error: 'blocked' } : { ok: true }), click: async (s) => { clicked.push(s); return { ok: true, found: true }; } };
    const click = { action: 'click', selector: '#pay' };
    const a = await bs.replaySkill({ name: 'a', startUrl: 'https://bad.test', steps: [click] }, driver, { persist: false });
    const b = await bs.replaySkill({ name: 'b', steps: [{ action: 'navigate', url: 'https://bad.test' }, click] }, driver, { persist: false });
    assert.deepEqual([a.ok, a.error, b.ok, b.failedAtStep, clicked.length], [false, 'blocked', false, 0, 0]);
    assert.equal((await bs.replaySkill({ name: 'c', startUrl: 'https://good.test', steps: [click] }, driver, { persist: false })).ok, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('blind tester: a file that was renamed is not still there under its old name', async () => {
  const dir = tmp('blind');
  const git = (...a) => require('child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', ...a], { cwd: dir });
  try {
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'old.js'), 'const a = 1;\n'.repeat(9));
    git('add', '.'); git('commit', '-qm', 'x'); git('mv', 'old.js', 'new.js');
    const box = await require('../electron/blind-tester').makeSandbox(dir);
    try { assert.deepEqual(fs.readdirSync(box.root).filter((n) => n.endsWith('.js')), ['new.js']); } finally { await box.cleanup(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dev container: variables in workspaceFolder are filled in (as the official Compose templates write it), and output keeps its characters', async () => {
  const dc = require('../electron/devcontainer');
  const folder = path.join(os.tmpdir(), 'my-proj');
  const cfg = dc.normalizeConfig({ dockerComposeFile: 'docker-compose.yml', service: 'app', workspaceFolder: '/workspaces/${localWorkspaceFolderBasename}', remoteEnv: { ROOT: '${containerWorkspaceFolder}/x' } }, { folder, configPath: path.join(folder, '.devcontainer', 'devcontainer.json') });
  assert.equal(cfg.workspaceFolder, '/workspaces/my-proj');
  assert.equal(cfg.remoteEnv.ROOT, '/workspaces/my-proj/x');
  const seen = [];
  const r = await dc.defaultRun(process.execPath, ['-e', 'process.stdout.write(Buffer.from([0xc3]));setTimeout(()=>process.stdout.write(Buffer.from([0xa9])),300)'], { onData: (s) => seen.push(s) });
  assert.equal(r.stdout, '\u00e9');
  assert.equal(seen.join(''), '\u00e9');
});

test('Google Drive: a busy Google does not end the sign-in, and a file that was cut says so', async () => {
  const dir = tmp('gdrive');
  const before = process.env.AUTOBOT_GDRIVE_FILE;
  process.env.AUTOBOT_GDRIVE_FILE = path.join(dir, 'gdrive.json');
  const gdrive = require('../electron/gdrive');
  const box = new Map();
  const store = { get: (k) => box.get(k) || null, set: (k, v) => box.set(k, v), del: (k) => box.delete(k) };
  const answer = (status, j) => ({ ok: status < 400, status, json: async () => { if (j === undefined) throw new Error('not JSON'); return j; }, text: async () => '' });
  try {
    fs.writeFileSync(process.env.AUTOBOT_GDRIVE_FILE, JSON.stringify({ connected: true, mode: 'oauth' }));
    box.set('gdrive:oauth_tokens', JSON.stringify({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1000 }));
    for (const res of [answer(503), answer(429, {}), answer(200)]) {
      await assert.rejects(gdrive.searchFiles('x', {}, null, async () => res, store), /Try again/);
      assert.equal(gdrive.status().connected, true);
    }
    await assert.rejects(gdrive.searchFiles('x', {}, null, async () => answer(400, { error: 'invalid_grant' }), store), /sign-in expired/);
    assert.equal(gdrive.status().connected, false);

    gdrive.connectLocalFolder(dir);
    fs.writeFileSync(path.join(dir, 'big.txt'), 'a'.repeat(300 * 1024));
    fs.writeFileSync(path.join(dir, 'small.txt'), 'hello');
    assert.match(await gdrive.callTool('read_file', { fileId: 'big.txt' }), /\[Cut here: only the first 256 KB/);
    assert.ok(!/Cut here/.test(await gdrive.callTool('read_file', { fileId: 'small.txt' })));
  } finally {
    if (before === undefined) delete process.env.AUTOBOT_GDRIVE_FILE; else process.env.AUTOBOT_GDRIVE_FILE = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phone page: a slow answer for one chat is not drawn over the chat opened after it, nor over the list', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  const body = src.slice(src.indexOf('const ANSWER_WAITS'), src.indexOf('function setRunning')).replace(/^export /gm, '');
  const page = { title: 'Akron', drawn: [], toasts: [] };
  const state = { view: 'chats', convId: null, live: null, perms: new Map(), asks: new Map() };
  const waiting = {};
  const stubs = {
    $: (id) => (id === 'title' ? { set textContent(v) { page.title = v; } } : { hidden: true, set innerHTML(v) { page.drawn = []; }, appendChild(x) { page.drawn.push(x); } }),
    state, show: (v) => { state.view = v; }, showSetting: () => {}, toast: (m) => page.toasts.push(m), toolRow: () => 'tool', renderMsg: (m) => m.text,
    request: (op, p) => (op === 'open' ? new Promise((ok, no) => { waiting[p.convId] = { ok, no }; }) : Promise.resolve({})),
    setRunning: () => {}, refreshSetLabel: () => {}, showPerm: () => {}, showAsk: () => {}, scrollDown: () => {}, drawChats: () => {}, dropPerm: () => {}, dropAsk: () => {},
  };
  // eslint-disable-next-line no-new-func
  const { openChat } = new Function(...Object.keys(stubs), `${body}\nreturn { openChat };`)(...Object.values(stubs));
  const copy = (t) => ({ title: t, running: false, messages: [{ role: 'user', text: `asked in ${t}` }] });
  const a = openChat('a'); const b = openChat('b');
  waiting.b.ok(copy('B')); await b;
  waiting.a.ok(copy('A')); await a;
  assert.equal(page.title, 'B');
  assert.deepEqual(page.drawn, ['asked in B']);
  const c = openChat('c'); state.convId = null; state.view = 'chats'; page.title = 'Akron'; // Back
  waiting.c.no(new Error('timed out')); await c;
  assert.equal(page.title, 'Akron');
  assert.deepEqual(page.toasts, []);
});

test('phone page: a message still on its way is drawn in its own chat only, and what is typed meanwhile stays', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  const from = src.indexOf("$('composer').onsubmit = ");
  const body = src.slice(from, src.indexOf("$('stopBtn').onclick", from));
  const els = { composer: {}, input: { value: ' first ' }, sendBtn: {}, msgs: { rows: [], insertBefore(x) { this.rows.push(x); } } };
  const state = { convId: 'a', live: null };
  let sent = null; let done = null;
  const stubs = {
    $: (id) => els[id], state, MESSAGE_MAX: 20000, TOO_LONG: '', toast: () => {}, sendRid: () => 'r', renderMsg: (m) => m.text, document: { querySelector: () => null },
    request: (op, p) => { sent = p; return new Promise((ok) => { done = ok; }); }, autoGrow: () => {}, setRunning: () => {}, scrollDown: () => {}, showCount: () => ({ over: false }),
  };
  // eslint-disable-next-line no-new-func
  new Function(...Object.keys(stubs), body)(...Object.values(stubs));
  const submit = () => els.composer.onsubmit({ preventDefault() {} });
  let p = submit(); done({}); await p;
  assert.deepEqual(els.msgs.rows, ['first']);
  assert.equal(els.input.value, '');
  els.input.value = 'second'; p = submit();
  state.convId = 'b'; els.input.value = 'for b';
  done({}); await p;
  assert.equal(sent.convId, 'a');
  assert.deepEqual(els.msgs.rows, ['first'], 'not drawn in chat b');
  assert.equal(els.input.value, 'for b');
});

test('Browser Bot panel: Enter that picks a word in an input method does not send', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'resources', 'akron-browser-bot', 'sidepanel', 'sidepanel.js'), 'utf8');
  const from = src.indexOf('inputEl.addEventListener("keydown"');
  const body = src.slice(from, src.indexOf('function hideSlashMenu', from));
  let on = null; let sends = 0;
  // eslint-disable-next-line no-new-func
  new Function('inputEl', 'send', 'hideSlashMenu', body)({ addEventListener: (_n, fn) => { on = fn; } }, () => { sends += 1; }, () => {});
  const key = (o) => on({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, preventDefault() {}, ...o });
  key({ isComposing: true, keyCode: 229 }); key({ keyCode: 229 }); key({ shiftKey: true });
  assert.equal(sends, 0);
  key({});
  assert.equal(sends, 1);
});

test('extension host: texts of an extension, tabs by match pattern, and files open to <all_urls>', async () => {
  const dir = tmp('exthost');
  const browser = require('../electron/browser');
  const listTabs = browser.listTabs;
  browser.listTabs = () => ({ tabs: [{ id: 1, url: 'https://example.com/a/b?q=1', title: 't', active: true }], activeId: 1 });
  try {
    const id = 'a'.repeat(32);
    const ext = path.join(dir, 'extensions', id);
    fs.mkdirSync(path.join(ext, '_locales', 'en'), { recursive: true });
    fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ name: 'n', version: '1', manifest_version: 3, default_locale: 'en', permissions: ['tabs'], web_accessible_resources: [{ resources: ['a.js'], matches: ['<all_urls>'] }] }));
    fs.writeFileSync(path.join(ext, 'a.js'), '1');
    fs.writeFileSync(path.join(ext, '_locales', 'en', 'messages.json'), JSON.stringify({ plain: { message: 'Plain' }, hi: { message: 'Hello $WHO$, $1', placeholders: { who: { content: '$2' } } } }));
    const host = require('../electron/extensionhost').createExtensionHost({ dataDir: dir });
    const ask = async (api, args) => (await host.invoke(api, args, { extensionId: id })).value;
    assert.equal(await ask('i18n.getMessage', ['plain']), 'Plain');
    assert.equal(await ask('i18n.getMessage', ['hi', ['one', 'two']]), 'Hello two, one');
    const found = async (url) => (await ask('tabs.query', [{ url }])).length;
    assert.deepEqual([await found('https://example.com/*'), await found('*://*.example.com/*'), await found(['<all_urls>']), await found('https://other.com/*')], [1, 1, 1, 0]);
    const page = (initiatorUrl) => host.servePage({ url: `chrome-extension://${id}/a.js`, initiatorUrl }).ok;
    assert.equal(page('https://site.test/x'), true);
    assert.equal(page('data:text/html,x'), false);
  } finally {
    browser.listTabs = listTabs;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
