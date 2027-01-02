'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A subscription that hits its limit must never stop the work: the notice stays
// out of the chat, the whole account is skipped at once, another account takes
// over, and a busy CLI is not mistaken for a stuck one.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { EventEmitter } = require('node:events');

// Failover writes to the debug log and CLI turns write the akron-bg helper:
// keep both out of the real ~/.autobot.
process.env.AUTOBOT_HOME = require('node:fs').mkdtempSync(require('node:path').join(os.tmpdir(), 'akron-failover-test-'));
test.after(() => { try { require('node:fs').rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); } catch (_) {} });

const notices = require('../electron/cli-notices');
const { createCliWatchdog, limitsFor, timeoutMessage } = require('../electron/cli-watchdog');
const cliRunner = require('../electron/cli-runner');
const gate = require('../electron/provider-gate');
const llm = require('../electron/llm');

const WEEKLY = "You've hit your weekly limit · resets Dec 3 at 6pm (Europe/Warsaw)";
// Tue 1 Dec 2026, 18:53 in Warsaw (UTC+1).
const NOW = Date.UTC(2026, 11, 1, 17, 53, 0);

function fakeChild(lines, { code = 0, stderr = '', hang = false, gapMs = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.resume = () => {};
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
  (async () => {
    await new Promise((r) => setImmediate(r));
    for (const l of lines) {
      if (child.killed) return;
      child.stdout.emit('data', Buffer.from(l + '\n'));
      if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
    }
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    if (!hang) setImmediate(() => child.emit('close', code));
  })();
  return child;
}

const claudeProvider = { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-opus-5-5' };
const baseTurn = {
  provider: claudeProvider,
  messages: [{ role: 'user', content: 'continue' }],
  cwd: os.tmpdir(),
  resolveBin: async () => '/opt/fake/claude',
};

// ---------------------------------------------------------------- notices

test('a limit notice is recognised with its scope and reset time', () => {
  const n = notices.classify(WEEKLY, { now: NOW });
  assert.equal(n.kind, 'limit');
  assert.equal(n.scope, 'account');
  assert.equal(n.window, 'weekly');
  assert.equal(new Date(n.resetAtMs).toISOString(), '2026-12-03T17:00:00.000Z'); // 6pm Warsaw

  const opus = notices.classify("You've hit your Opus limit · resets 9pm (Europe/Warsaw)", { now: NOW });
  assert.equal(opus.scope, 'family');
  assert.equal(opus.family, 'opus');
  assert.equal(new Date(opus.resetAtMs).toISOString(), '2026-12-01T20:00:00.000Z');

  assert.equal(notices.classify('5-hour limit reached ∙ resets 3am (Europe/Warsaw)', { now: NOW }).window, 'session');
  assert.equal(notices.classify("You've hit your usage limit for this model").scope, 'family');
  assert.equal(notices.classify("There's an issue with the selected model (claude-x). It may not exist or you may not have access to it. Run --model to pick a different model.").kind, 'model');
});

test('an answer that merely mentions limits is not a notice', () => {
  assert.equal(notices.classify('Here is the plan for the booking system.'), null);
  const long = 'The rate limiter rejects a client when ' + 'x'.repeat(500) + " You've hit your weekly limit";
  assert.equal(notices.classify(long), null);
});

test('reset times: relative, weekday, tomorrow rollover', () => {
  assert.equal(notices.parseResetMs('Try again in 3 days 4 hours', NOW) - NOW, 3 * 86400000 + 4 * 3600000);
  assert.equal(notices.parseResetMs('Individual quota reached. Resets in 2h 15m', NOW) - NOW, 2 * 3600000 + 15 * 60000);
  // 11am Warsaw has passed today (it is 18:53), so "resets 11am" is tomorrow.
  assert.equal(new Date(notices.parseResetMs('resets 11am (Europe/Warsaw)', NOW)).toISOString(), '2026-12-02T10:00:00.000Z');
  // Thursday from a Tuesday.
  assert.equal(new Date(notices.parseResetMs('Weekly limit reached ∙ resets Thu 6pm (Europe/Warsaw)', NOW)).toISOString(), '2026-12-03T17:00:00.000Z');
  assert.equal(notices.parseResetMs('no time here', NOW), 0);
});

test('rate_limit_event: weekly and session windows are account-wide, a model window is not', () => {
  const at = Math.floor(NOW / 1000) + 3600;
  assert.equal(notices.fromRateLimitEvent({ status: 'allowed', rateLimitType: 'five_hour' }, NOW), null);
  assert.equal(notices.fromRateLimitEvent({ status: 'allowed_warning', rateLimitType: 'seven_day' }, NOW), null);
  const week = notices.fromRateLimitEvent({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: at }, NOW);
  assert.deepEqual([week.scope, week.window, week.resetAtMs], ['account', 'weekly', at * 1000]);
  assert.equal(notices.fromRateLimitEvent({ status: 'rejected', rateLimitType: 'seven_day_opus' }, NOW).scope, 'family');
});

// ---------------------------------------------------------------- watchdog

function clock() {
  let t = 1000;
  return { now: () => t, tick: (ms) => { t += ms; } };
}

test('watchdog: a CLI that never answers is stopped at the first-event limit, not after five minutes', () => {
  const c = clock();
  const wd = createCliWatchdog({ now: c.now, limits: limitsFor(0, {}) });
  wd.raw(); // start-up banner bytes prove nothing
  c.tick(149000);
  assert.equal(wd.check(), null);
  c.tick(2000);
  assert.deepEqual(wd.check(), { reason: 'first-event', ms: 150000 });
});

test('watchdog: a CLI that keeps working is left alone well past the old 300 s cap', () => {
  const c = clock();
  const wd = createCliWatchdog({ now: c.now, limits: limitsFor(0, {}) });
  for (let i = 0; i < 40; i++) { c.tick(60000); wd.model(); assert.equal(wd.check(), null); } // 40 minutes of steady output
  c.tick(239000);
  assert.equal(wd.check(), null);
  c.tick(2000);
  assert.equal(wd.check().reason, 'idle');
});

test('watchdog: a running tool gets the long clock, and the short one returns when it ends', () => {
  const c = clock();
  const wd = createCliWatchdog({ now: c.now, limits: limitsFor(0, {}) });
  wd.toolStart('t1'); // npm install
  c.tick(10 * 60000);
  assert.equal(wd.check(), null);
  wd.toolEnd('t1');
  c.tick(241000);
  assert.equal(wd.check().reason, 'idle');

  const wd2 = createCliWatchdog({ now: c.now, limits: limitsFor(0, {}) });
  wd2.toolStart('t2');
  c.tick(20 * 60000 + 1);
  assert.equal(wd2.check().reason, 'tool-idle');
});

test('watchdog: a caller cap stays a hard limit and caps the soft clocks', () => {
  const l = limitsFor(5000, {});
  assert.deepEqual([l.absoluteMs, l.firstEventMs, l.idleMs, l.explicit], [5000, 5000, 5000, true]);
  assert.equal(limitsFor(0, { AKRON_CLI_IDLE_MS: '9000' }).idleMs, 9000);
  assert.match(timeoutMessage('claude', { reason: 'absolute', ms: 300000 }), /^claude CLI timed out after 300s$/);
  assert.match(timeoutMessage('antigravity', { reason: 'first-event', ms: 150000 }), /timed out: no answer in 150s/);
});

// ---------------------------------------------------------------- CLI runner

test('runCliTurn: the weekly-limit notice never reaches the chat and is a subscription-limit error', async () => {
  let text = '';
  const events = [];
  const resetsAt = Math.floor(Date.now() / 1000) + 2 * 86400;
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }),
    JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt } }),
    JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: WEEKLY }] }, error: 'rate_limit' }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: WEEKLY }),
  ];
  await assert.rejects(
    cliRunner.runCliTurn({ ...baseTurn, onDelta: (t, th) => { if (!th) text += t; }, emit: (e) => events.push(e), spawnImpl: () => fakeChild(lines) }),
    (e) => e.subscriptionLimit === true && e.limitScope === 'account' && e.status === 429 && e.resetAtMs === resetsAt * 1000 && /weekly limit reached/i.test(e.message),
  );
  assert.equal(text, '', 'the notice must not be streamed as the answer');
  assert.ok(!events.some((e) => e.type === 'text'), 'no text event either');
});

test('runCliTurn: the notice alone (no rate_limit_event, exit 0) is still an error, with the reset parsed from the text', async () => {
  let text = '';
  const lines = [
    JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: WEEKLY }] } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: WEEKLY }),
  ];
  await assert.rejects(
    cliRunner.runCliTurn({ ...baseTurn, onDelta: (t) => { text += t; }, spawnImpl: () => fakeChild(lines) }),
    (e) => e.subscriptionLimit === true && e.limitScope === 'account',
  );
  assert.equal(text, '');
});

test('runCliTurn: a refused model is an error, not the answer', async () => {
  let text = '';
  const msg = "There's an issue with the selected model (claude-sonnet-4-5-20250929). It may not exist or you may not have access to it. Run --model to pick a different model.";
  const lines = [
    JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: msg }] } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: msg }),
  ];
  await assert.rejects(
    cliRunner.runCliTurn({ ...baseTurn, onDelta: (t) => { text += t; }, spawnImpl: () => fakeChild(lines) }),
    (e) => /issue with the selected model/.test(e.message) && !e.subscriptionLimit,
  );
  assert.equal(text, '');
});

test('runCliTurn: a normal answer is untouched', async () => {
  let text = '';
  const lines = [
    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'All 83 tests pass.' }] } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'All 83 tests pass.' }),
  ];
  const res = await cliRunner.runCliTurn({ ...baseTurn, onDelta: (t) => { text += t; }, spawnImpl: () => fakeChild(lines) });
  assert.equal(res.content, 'All 83 tests pass.');
  assert.equal(text, 'All 83 tests pass.');
});

test('runCliTurn: a silent CLI is stopped by the first-event clock and keeps the timeout shape failover expects', async () => {
  process.env.AKRON_CLI_FIRST_EVENT_MS = '120';
  // The watchdog timer is unref'ed (a real CLI process keeps the app alive); with a
  // fake child nothing else does, so hold the event loop open for this test.
  const keepAlive = setInterval(() => {}, 50);
  try {
    const t0 = Date.now();
    await assert.rejects(
      cliRunner.runCliTurn({ ...baseTurn, spawnImpl: () => fakeChild([JSON.stringify({ type: 'system', subtype: 'init' })], { hang: true }) }),
      (e) => e.isTimeout === true && e.transient === true && e.timeoutReason === 'first-event' && /timed out/.test(e.message),
    );
    assert.ok(Date.now() - t0 < 3000);
  } finally {
    clearInterval(keepAlive);
    delete process.env.AKRON_CLI_FIRST_EVENT_MS;
  }
});

test('runCliTurn: steady output outlives a short idle clock', async () => {
  process.env.AKRON_CLI_IDLE_MS = '150';
  process.env.AKRON_CLI_FIRST_EVENT_MS = '150';
  try {
    const lines = [];
    for (let i = 0; i < 8; i++) lines.push(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } }));
    lines.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'xxxxxxxx' }));
    const res = await cliRunner.runCliTurn({ ...baseTurn, spawnImpl: () => fakeChild(lines, { gapMs: 70 }) }); // 560 ms in total
    assert.equal(res.content, 'xxxxxxxx');
  } finally {
    delete process.env.AKRON_CLI_IDLE_MS;
    delete process.env.AKRON_CLI_FIRST_EVENT_MS;
  }
});

// ---------------------------------------------------------------- failover

test.beforeEach(() => gate.reset());

function limitError() {
  const e = new Error('Claude weekly limit reached — resets in 2 days');
  e.status = 429; e.transient = true; e.subscriptionLimit = true; e.limitScope = 'account'; e.human = true;
  e.retryAfterMs = 2 * 86400000;
  return e;
}

test('gate: a spent account takes all of its models out at once, other accounts stay usable', () => {
  const opus = { oauthProvider: 'claude:me', model: 'claude-opus-5-5' };
  const fable = { oauthProvider: 'claude:me', model: 'claude-fable-5-2' };
  const gemini = { oauthProvider: 'antigravity:agy', model: 'gemini-4-carbon-high' };
  gate.markAccountDead(opus, 'weekly limit reached', 30 * 60000);
  assert.equal(gate.usable(opus), false);
  assert.equal(gate.usable(fable), false);
  assert.equal(gate.usable(gemini), true);
});

test('failover: one limit error skips every Claude row and the next account answers', async (t) => {
  const tried = [];
  const rows = [
    { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-opus-5-5' },
    { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-fable-5-2' },
    { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-sonnet-5-5' },
    { oauthProvider: 'antigravity:agy', cliMode: true, transport: 'cli', model: 'gemini-4-carbon-high' },
  ];
  t.mock.method(cliRunner, 'runCliTurn', async ({ provider }) => {
    tried.push(provider.model);
    if (/^claude/.test(provider.model)) throw limitError();
    return { role: 'assistant', content: 'done by gemini', tool_calls: [], finish_reason: 'stop', model: provider.model, usage: {} };
  });
  let idx = 0;
  const events = [];
  const out = await llm.chatWithFailover({
    list: rows.map((r) => llm.normalizeProvider(r)),
    getIndex: () => idx, setIndex: (i) => { idx = i; },
    messages: [{ role: 'user', content: 'continue' }],
    emit: (e) => events.push(e),
  });
  assert.equal(out.content, 'done by gemini');
  assert.deepEqual(tried, ['claude-opus-5-5', 'gemini-4-carbon-high'], 'the other Claude models are not tried');
  assert.ok(events.some((e) => e.type === 'orchestrator' && /gemini/.test(e.to)));
});

test('failover: a single model that hangs hands the turn to another account instead of failing the reply', async (t) => {
  const tried = [];
  t.mock.method(cliRunner, 'runCliTurn', async ({ provider }) => {
    tried.push(provider.model);
    if (/^gemini/.test(provider.model)) {
      const e = new Error('antigravity CLI timed out: no output for 240s');
      e.transient = true; e.isTimeout = true;
      throw e;
    }
    return { role: 'assistant', content: 'finished by grok', tool_calls: [], finish_reason: 'stop', model: provider.model, usage: {} };
  });
  let idx = 0;
  const out = await llm.chatWithFailover({
    list: [llm.normalizeProvider({ oauthProvider: 'antigravity:agy', cliMode: true, transport: 'cli', model: 'gemini-4-carbon-high' })],
    rescue: [llm.normalizeProvider({ oauthProvider: 'grok:me', cliMode: true, transport: 'cli', model: 'grok-4-fast' })],
    getIndex: () => idx, setIndex: (i) => { idx = i; },
    messages: [{ role: 'user', content: 'continue' }],
    emit: () => {},
  });
  assert.equal(out.content, 'finished by grok');
  assert.deepEqual(tried, ['gemini-4-carbon-high', 'grok-4-fast']);
});

test('failover: the model that takes over is told what the stopped CLI had already done', async (t) => {
  const seen = [];
  t.mock.method(cliRunner, 'runCliTurn', async ({ provider, messages }) => {
    seen.push({ model: provider.model, messages });
    if (/^gemini/.test(provider.model)) {
      const e = new Error('antigravity CLI timed out: no output for 240s');
      e.transient = true; e.isTimeout = true;
      e.cliProgress = { tools: 44, lastTools: ['run_command', 'write_file'], files: ['/w/akron-queue/src/db.js', '/w/akron-queue/server.js'] };
      throw e;
    }
    return { role: 'assistant', content: 'finished', tool_calls: [], finish_reason: 'stop', model: provider.model, usage: {} };
  });
  let idx = 0;
  await llm.chatWithFailover({
    list: [llm.normalizeProvider({ oauthProvider: 'antigravity:agy', cliMode: true, transport: 'cli', model: 'gemini-4-carbon-high' })],
    rescue: [llm.normalizeProvider({ oauthProvider: 'grok:me', cliMode: true, transport: 'cli', model: 'grok-4-fast' })],
    getIndex: () => idx, setIndex: (i) => { idx = i; },
    messages: [{ role: 'user', content: 'build it' }],
    cwd: '/w/akron-queue',
    emit: () => {},
  });
  const last = seen[1].messages[seen[1].messages.length - 1];
  assert.equal(last.role, 'user');
  assert.match(last.content, /Handoff: gemini-4-carbon-high was working on this task and stopped/);
  assert.match(last.content, /already run 44 tool calls \(last: run_command, write_file\)/);
  assert.match(last.content, /- src\/db\.js\n- server\.js/);
  assert.match(last.content, /Do not start over/);
});

test('follow-up context: a stopped Swarm run tells the next model what is done and what is left', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const esbuild = require('esbuild');
  const raw = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'teamSummary.js'), 'utf8');
  const mod = { exports: {} };
  new Function('module', 'exports', esbuild.transformSync(raw, { loader: 'js', format: 'cjs' }).code)(mod, mod.exports);
  const out = mod.exports.summarizeTeam([
    { role: 'supervisor', name: 'Supervisor', status: 'done' },
    { title: 'Core server, DB schema, auth', status: 'done', model: 'gemini-4-argon-high', result: 'Created src/db.js and src/auth/*' },
    { title: 'Staff frontend pages', status: 'stopped', model: 'deepseek-flash' },
    { title: 'Demo seed script and README', status: 'queued' },
  ]);
  assert.match(out, /Core server, DB schema, auth — DONE \(gemini-4-argon-high\): Created src\/db\.js/);
  assert.match(out, /Staff frontend pages — STOPPED before finishing/);
  assert.match(out, /Demo seed script and README — NOT STARTED/);
  assert.match(out, /2 tasks are not finished/);
  assert.ok(!/Supervisor/.test(out));
  assert.equal(mod.exports.summarizeTeam([]), '');

  // Send now no longer stops the run at all: the message goes into the running
  // turn (see send-now-injects.test.js), deferred one tick so React state settles.
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /if \(targetRun && targetRun\.streaming\) \{[\s\S]{0,900}setTimeout\(\(\) => sendRef\.current\(theirs\(target\.text, target\), \[\], cid, \{ steer: true \}\), 0\)/);
  assert.match(app, /historyReplaced && Array\.isArray\(currentMessages\) \? currentMessages : c\.messages/);
});

// ---------------------------------------------------------------- akron-bg

test('akron-bg: a server started through it survives the caller killing its process group', { skip: process.platform === 'win32' }, async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const http = require('node:http');
  const { execFileSync, spawnSync } = require('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bg-'));
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  const bg = require('../electron/bg-runner');
  try {
    const helper = bg.ensureHelper();
    assert.ok(helper && fs.statSync(helper).mode & 0o111, 'helper is executable');
    const port = await new Promise((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    fs.writeFileSync(path.join(home, 's.js'), `require('http').createServer((q,s)=>s.end('alive')).listen(${port},'127.0.0.1',()=>console.log('up'))`);
    const env = { ...process.env, AKRON_BG_DIR: bg.stateDir(), PATH: bg.binDir() + path.delimiter + process.env.PATH };
    // What a CLI's shell tool does: run the command in its own group, then kill the group.
    const sim = `my $p=fork(); if(!$p){ setpgrp(0,0); exec('sh','-c','akron-bg start web -- ${process.execPath} s.js'); } waitpid($p,0); kill('-KILL',$p);`;
    spawnSync('perl', ['-e', sim], { cwd: home, env, encoding: 'utf8' });
    const get = () => new Promise((resolve) => { const rq = http.get({ host: '127.0.0.1', port, timeout: 1500 }, (rs) => { let b = ''; rs.on('data', (c) => { b += c; }); rs.on('end', () => resolve(b)); }); rq.on('error', () => resolve('')); rq.on('timeout', () => { rq.destroy(); resolve(''); }); });
    assert.equal(await get(), 'alive', 'still serving after the group was killed');
    assert.deepEqual(bg.list().map((j) => j.name), ['web']);
    assert.match(execFileSync(helper, ['start', 'web', '--', process.execPath, 's.js'], { cwd: home, env, encoding: 'utf8' }), /already running: web/);
    assert.deepEqual(bg.stopAll(), ['web']);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await get(), '', 'stopped when Akron quits');
    assert.deepEqual(bg.list(), []);
  } finally {
    try { bg.stopAll(); } catch (_) {}
    if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('akron-bg: CLI turns are told about it and get it on PATH', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = require('../electron/bg-runner');
  assert.match(bg.GUIDANCE, /akron-bg start <name> -- <command>/);
  assert.match(bg.GUIDANCE, /never as a file:\/\/ path/);
  const llmSrc = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llmSrc, /<background_processes>\\n\$\{require\('\.\/bg-runner'\)\.GUIDANCE\}/);
  const runnerSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(runnerSrc, /env\.AKRON_BG_DIR = bg\.stateDir\(\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8'), /require\('\.\/bg-runner'\)\.stopAll\(\)/);
});

// ---------------------------------------------------------------- live work updates

test('live updates: each agent and the whole run are described in plain words', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const esbuild = require('esbuild');
  const raw = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'liveStatus.js'), 'utf8');
  const mod = { exports: {} };
  new Function('module', 'exports', esbuild.transformSync(raw, { loader: 'js', format: 'cjs' }).code)(mod, mod.exports);
  const { toolPhrase, describeNow, reduceProgress, swarmHeadline, lastSentence } = mod.exports;

  assert.equal(toolPhrase('read_file', '/Users/x/akron-queue/src/lib/time.js'), 'Reading lib/time.js');
  assert.equal(toolPhrase('run_command', 'npm test'), 'Running npm test');
  assert.equal(toolPhrase('Edit', 'public/js/staff.js'), 'Editing js/staff.js');
  assert.equal(toolPhrase('TodoWrite', ''), 'Working'); // its own list is nothing to tell (24 Dec 2026)
  assert.equal(toolPhrase('Bash', ''), 'Running a command');
  // The tail of a JSON plan is not a sentence to show.
  assert.equal(lastSentence('the check you ran.","owns":["/tmp/t/fib.txt"]}],"synthesis":"Confirm both files exist'), '');
  assert.equal(lastSentence('The seed script now works. I am starting the server and checking the key pages.'), 'I am starting the server and checking the key pages.');

  // The Supervisor while it plans: thinking, then reading, then writing the plan.
  let p = reduceProgress(null, { type: 'thinking', text: 'x'.repeat(2300) });
  assert.equal(describeNow(p, 'running'), 'Thinking · 2.3k characters');
  p = reduceProgress(p, { type: 'tool', id: 't1', name: 'Read', args: { file_path: '/w/akron-queue/package.json' } });
  assert.equal(describeNow(p, 'running'), 'Reading akron-queue/package.json');
  p = reduceProgress(p, { type: 'toolResult', id: 't1' });
  p = reduceProgress(p, { type: 'delta', text: '{"tasks":[' });
  assert.equal(describeNow(p, 'running'), 'Writing · 10 characters');

  assert.deepEqual(swarmHeadline({ phase: 'planning', supervisor: { progress: p } }, []), { label: 'Supervisor is planning the work', target: 'Writing · 10 characters' });
  const team = [
    { name: 'Scheduling engine', status: 'running', startedAt: 1, progress: { log: [{ kind: 'tool', name: 'run_command', arg: 'npm test', at: 50 }] } },
    { name: 'Reports service', status: 'running', startedAt: 2, progress: { log: [{ kind: 'tool', name: 'Edit', arg: 'src/services/reports.js', at: 90 }] } },
    { name: 'Core server', status: 'done' },
    { name: 'Seed script', status: 'queued' },
  ];
  const h = swarmHeadline({ phase: 'dispatch', supervisor: {} }, team);
  assert.equal(h.label, '2 agents working');
  assert.equal(h.target, 'Reports service: Editing services/reports.js', 'shows the agent that acted last');
  assert.equal(describeNow(null, 'queued'), 'Waiting to start');
  assert.equal(swarmHeadline(null, team), null);

  const views = require('./helpers/split-src').readSplit('src/components/chat/WorkspaceViews.jsx');
  // Item 81 F30 added waitingOk (the call waiting on the Allow card).
  assert.match(views, /<RunActivity live=\{live\} thinking=\{thinking\} startedAt=\{runStartedAt\} swarmInfo=\{swarmInfo\} subAgents=\{subAgents\} waitingOk=\{waitingOk\} \/>/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8'), /progress: reduceProgress\(r\.swarmInfo\.supervisor\.progress, evt\)/);
});

test('live updates: the activity feed gets one plain line per event', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const esbuild = require('esbuild');
  const raw = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'liveStatus.js'), 'utf8');
  const mod = { exports: {} };
  new Function('module', 'exports', esbuild.transformSync(raw, { loader: 'js', format: 'cjs' }).code)(mod, mod.exports);
  const { feedLine, pushFeed } = mod.exports;
  assert.equal(feedLine({ type: 'swarm', phase: 'planned', tasks: [1, 2, 3, 4, 5, 6] }), 'Plan ready: 6 tasks');
  assert.equal(feedLine({ type: 'subagent', name: 'Reports service', status: 'started', model: 'claude-sonnet-4-6' }), 'Reports service started on claude-sonnet-4-6');
  assert.equal(feedLine({ type: 'subagent', name: 'Reports service', status: 'done', ms: 239535 }), 'Reports service finished in 4m 00s');
  assert.equal(feedLine({ type: 'subagent', name: 'Seed script', status: 'error', reason: 'tests failed' }), 'Seed script failed: tests failed');
  assert.equal(feedLine({ type: 'subagent', id: 'supervisor', role: 'supervisor', status: 'started' }), '');
  assert.equal(feedLine({ type: 'orchestrator', from: 'claude-opus-5-5', to: 'gemini-4-argon-high', reason: 'Claude weekly limit reached — resets in 2 days' }, 'Core server'),
    'Core server: switched from claude-opus-5-5 to gemini-4-argon-high — Claude weekly limit reached — resets in 2 days');
  assert.equal(feedLine({ type: 'delta', text: 'x' }), '');

  let info = { phase: 'planning' };
  info = pushFeed(info, 'Plan ready: 6 tasks', 1000);
  info = pushFeed(info, 'Plan ready: 6 tasks', 1001); // an immediate repeat is dropped
  info = pushFeed(info, 'Core server started on gemini-4-argon-high', 1500);
  assert.deepEqual(info.feed.map((f) => f.text), ['Plan ready: 6 tasks', 'Core server started on gemini-4-argon-high']);
  assert.equal(pushFeed(null, 'x'), null);
  const views = require('./helpers/split-src').readSplit('src/components/chat/WorkspaceViews.jsx');
  assert.match(views, /className="mc-feed" role="log" aria-live="polite"/);
});

test('mind map: it is rebuilt only when its content or theme changes, not on every parent render', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'MindMapView.jsx'), 'utf8');
  assert.match(src, /\}, \[markdown, theme\]\);/, 'the map effect depends on content and theme only');
  assert.ok(!/\[markdown, theme, cwd, onOpenFile\]/.test(src), 'an inline onOpenFile must not rebuild the map');
  assert.match(src, /onOpenFileRef\.current = onOpenFile;/);
  assert.match(src, /resolveUnderCwd\(cwdRef\.current, hit\.rel\)/);
});

// ---------------------------------------------------------------- limit ledger

test('limit ledger: a spent account is remembered across a restart, with its reset time, and cleared when it answers', () => {
  const fs = require('node:fs');
  const ledger = require('../electron/limit-ledger');
  ledger._resetForTests();
  try { fs.rmSync(ledger.file(), { force: true }); } catch (_) {}
  gate.reset();
  const opus = { oauthProvider: 'claude:me', model: 'claude-opus-5-5' };
  const fable = { oauthProvider: 'claude:me', model: 'claude-fable-5-2' };
  const gemini = { oauthProvider: 'antigravity:agy', model: 'gemini-4-carbon-high' };
  const t0 = Date.now();
  const reset = t0 + 2 * 86400000;
  ledger.record(opus, { why: 'Claude weekly limit reached', scope: 'account', resetAtMs: reset }, t0);
  assert.equal(JSON.parse(fs.readFileSync(ledger.file(), 'utf8'))['bill|claude:me'].resetAtMs, reset);
  assert.equal(ledger.list(t0)[0].why, 'Claude weekly limit reached');

  // "Restart": memory is gone, the file is not.
  gate.reset();
  ledger._resetForTests();
  assert.equal(gate.usable(fable), true);
  assert.equal(ledger.restore(t0 + 5 * 60000), 1);
  assert.equal(gate.usable(opus), false, 'still set aside after the restart');
  assert.equal(gate.usable(fable), false, 'every model on that account');
  assert.equal(gate.usable(gemini), true);
  assert.match(gate.deadReason(fable), /weekly limit/);

  // Held until the reset, but never more than 30 minutes without a fresh check.
  assert.equal(ledger.holdMs({ resetAtMs: reset, checkedAt: t0 }, t0 + 10 * 60000), 20 * 60000);
  assert.equal(ledger.holdMs({ resetAtMs: t0 + 5 * 60000, checkedAt: t0 }, t0), 5 * 60000);
  assert.equal(ledger.holdMs({ resetAtMs: reset, checkedAt: t0 }, t0 + 31 * 60000), 0);

  // The account answers again (an upgrade, or the reset passed): the entry goes.
  assert.equal(ledger.clear(opus), true);
  assert.deepEqual(ledger.list(), []);

  // An entry whose reset has passed is dropped on restore.
  ledger.record(opus, { why: 'x', scope: 'account', resetAtMs: t0 + 1000 }, t0);
  gate.reset();
  ledger._resetForTests();
  assert.equal(ledger.restore(t0 + 5000), 0);
  assert.equal(gate.usable(opus), true);
  assert.deepEqual(ledger.list(t0 + 5000), []);
});

test('queue by default, inject on request: Enter while a run works queues; Cmd/Ctrl+Enter or Send now goes into the running turn', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  // Owner, 2 Dec 19:30: a message sent while the agent works is queued (answered as its own
  // turn). Paused runs, Cmd/Ctrl+Enter (opts.steer) and Send now go into the running turn.
  assert.match(app, /targetRun\.streaming && \(targetRun\.paused \|\| \(!forceImmediate && opts && opts\.steer && !atts\.length\)\) && text && targetRun\.runId/);
  const bar = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  assert.match(bar, /if \(toSwoopDive \|\| \(streaming && \(e\.metaKey \|\| e\.ctrlKey\)\)\) send\(undefined, undefined, undefined, \{ steer: true \}\);/);
  const stream = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8');
  assert.match(stream, /\*\*You, while it was working:\*\*/);

  // The engine: a note pushed while the run is NOT paused is delivered at the next step, and the run is not stopped.
  const ctl = llm.createPauseController();
  assert.equal(ctl.isPaused(), false);
  ctl.resume('use Asia/Dhaka for the clock');
  assert.equal(ctl.isPaused(), false);
  await ctl.waitIfPaused(null); // resolves at once: nothing was paused
  assert.deepEqual(ctl.drainSteering(), ['use Asia/Dhaka for the clock']);
  assert.deepEqual(ctl.drainSteering(), []);
  const llmSrc = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llmSrc, /The user wrote this while you were working\. Reply to it first in one or two sentences/);
  // A note that arrives after the turn's last step is answered before the run ends.
  assert.match(llmSrc, /const late = pauseCtrl\.drainSteering\(\);[\s\S]{0,500}pushContinuationUserMsg\(`\$\{STEER_PREFIX\}\\n\$\{joinedLate\}`\);\s+continue;/);
});

test('workspace follows the folder the prompt names, so the IDE shows the real work', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const workspace = require('../electron/workspace');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron ws '));
  const proj = path.join(root, 'Akron Bot', 'akron-queue');
  fs.mkdirSync(proj, { recursive: true });
  const real = fs.realpathSync(proj);
  const same = (a, b) => assert.equal(fs.realpathSync(a), b);
  try {
    same(workspace.folderNamedIn(`Work in the folder ${proj} (create everything there, cd into it for every command).\n\nBuild "Akron Queue"…`), real);
    same(workspace.folderNamedIn(`Work in the folder ${proj} (cd into it for every command). Do not ask me questions`), real);
    same(workspace.folderNamedIn(`Please continue in ${proj}. Fix the reports page.`), real);
    same(workspace.folderNamedIn(`Work in the folder ${proj}. Use your shell tool to run these five commands one after another, each as its own separate command: sleep 6 && echo step1 ; sleep 6 && echo step2 . Then reply with one line.`), real);
    same(workspace.folderNamedIn(`Working in "${proj}" today`), real);
    assert.equal(workspace.folderNamedIn(`The bug is described in ${proj}/README.md, have a look`), '', 'a path merely mentioned is not a workspace');
    assert.equal(workspace.folderNamedIn('Work in the folder /definitely/not/a/real/folder please'), '', 'outside the home folder, a missing folder is not created');
    // A new folder in the home folder, named as the place to work, is the workspace from the start.
    const fresh = path.join(os.homedir(), 'akron-test-not-there-' + process.pid);
    assert.equal(workspace.folderNamedIn(`Work in the folder ~/${path.basename(fresh)}. Build "Akron Clinic", a complete app`), fresh);
    // Never a sentence fragment as the name, and an existing folder with spaces still wins.
    assert.equal(workspace.folderNamedIn(`Work in the folder ~/${path.basename(fresh)} and build it`), fresh);
    assert.equal(workspace.folderNamedIn(`Work in ${os.homedir()}`), '', 'never the home folder itself');
    assert.equal(workspace.folderNamedIn('make a small website'), '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8'), /workspace\.folderNamedIn\(lastUserMsg/);
});

test('conversations: several can be selected and deleted together, each through the normal delete', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), 'utf8');
  assert.match(src, /const ids = \[\.\.\.selected\];\n\s+for \(const id of ids\) \{ try \{ await onDeleteConv\(id\); \} catch \(_\) \{\} \}/, 'every delete goes through onDeleteConv (compliance gate, stop, queue clean-up)');
  assert.match(src, /if \(!confirmBulk\) \{ setConfirmBulk\(true\); setTypedCount\(''\); return; \}/, 'the first click only asks for confirmation');
  assert.match(src, /if \(selecting \|\| e\.metaKey \|\| e\.ctrlKey \|\| e\.shiftKey\)/, 'modifier-click starts selecting');
  assert.match(src, /data-testid="conv-bulk-delete"/);
  assert.match(src, /<span>Select…<\/span>/);
});

test('a release build drops every remote-debugging switch; a development build keeps them', async () => {
  const dpg = require('../electron/debug-port-guard');
  const mk = (names) => { const set = new Set(names); return { isPackaged: true, commandLine: { hasSwitch: (n) => set.has(n), removeSwitch: (n) => set.delete(n) }, _set: set }; };
  const app = mk(['remote-debugging-port', 'inspect', 'lang']);
  assert.deepEqual(dpg.apply(app), ['remote-debugging-port', 'inspect']);
  assert.deepEqual([...app._set], ['lang'], 'unrelated switches are left alone');
  const dev = mk(['remote-debugging-port']);
  dev.isPackaged = false;
  assert.deepEqual(dpg.apply(dev), []);
  assert.equal(dev._set.has('remote-debugging-port'), true);
  assert.deepEqual(dpg.requested(['/app', '--remote-debugging-port=9333', '--inspect', '--lang=en']), ['remote-debugging-port', 'inspect']);

  // If a port still answers as this app after start-up, the app closes.
  const http = require('node:http');
  const srv = http.createServer((q, s) => s.end(JSON.stringify({ Browser: 'Chrome/1', 'User-Agent': 'Electron Akron Code', webSocketDebuggerUrl: 'ws://x' })));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  let exposed = 0;
  const ok = await dpg.verifyClosed({ isPackaged: true }, ['/app', `--remote-debugging-port=${srv.address().port}`], { onExposed: (p) => { exposed = p; } });
  srv.close();
  assert.equal(ok, false);
  assert.equal(exposed, srv.address() ? srv.address().port : exposed);
  assert.equal(await dpg.verifyClosed({ isPackaged: true }, ['/app']), true, 'nothing to check without the flag');
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'main.js'), 'utf8'), /dpg\.apply\(app\); app\.once\('ready', \(\) => \{ dpg\.verifyClosed\(app, process\.argv\)/);
});

test('auto-compact: a Claude CLI session compacts natively at 60% (item 45; owner 12 Dec: Akron\'s own loop too)', async () => {
  let env = null;
  const lines = [JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })];
  await cliRunner.runCliTurn({ ...baseTurn, spawnImpl: (bin, args, opts) => { env = opts.env; return fakeChild(lines); } });
  assert.equal(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '60');
  assert.equal(require('../electron/compaction-archive').CLI_COMPACT_RATIO, 0.6);
  assert.equal(require('../electron/context-pipeline').AUTO_COMPACT_TRIGGER_RATIO, 0.6);
  // A value the user set themselves is respected.
  process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '75';
  try {
    await cliRunner.runCliTurn({ ...baseTurn, spawnImpl: (bin, args, opts) => { env = opts.env; return fakeChild(lines); } });
    assert.equal(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '75');
  } finally { delete process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE; }
});

// ---------------------------------------------------------------- lean turns

test('lean turn: the first "hi" of a chat sends a few lines, no tools, and keeps who is answering', () => {
  const big = 'x'.repeat(40000) + '\n\n<runtime_identity>\nAgent identity: Akron Code\nActive model on this turn: claude-haiku-5-5\n</runtime_identity>';
  const first = [{ role: 'system', content: big }, { role: 'user', content: 'hi' }];
  assert.equal(llm.isLeanEligible(first, true), true);
  const lean = llm.leanMessages(first);
  assert.ok(lean[0].content.length < 700, 'a few lines, not 40,000 characters');
  assert.match(lean[0].content, /^You are Akron Code/);
  assert.match(lean[0].content, /Active model on this turn: claude-haiku-5-5/);
  assert.equal(lean[1].content, 'hi');
  assert.equal(first[0].content.length, big.length, 'the original messages are not changed');

  // Not lean: a non-trivial prompt, or any message after the first reply.
  assert.equal(llm.isLeanEligible(first, false), false);
  assert.equal(llm.isLeanEligible([...first, { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'thanks' }], true), false);
  assert.equal(llm.isLeanEligible([{ role: 'system', content: big }, { role: 'user', content: [{ type: 'image_url' }] }], true), false);
});

test('lean turn: Claude gets --system-prompt and no built-in tools; a normal turn keeps --append-system-prompt', async () => {
  let args = null;
  const lines = [JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hi!' })];
  const messages = [{ role: 'system', content: 'You are Akron Code. Reply briefly.' }, { role: 'user', content: 'hi' }];
  await cliRunner.runCliTurn({ ...baseTurn, messages, singleTurn: true, fastTurn: true, leanTurn: true, conversationId: 'conv-1', spawnImpl: (bin, a) => { args = a; return fakeChild(lines); } });
  assert.equal(args[args.indexOf('--system-prompt') + 1], 'You are Akron Code. Reply briefly.');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(!args.includes('--append-system-prompt'));
  // No MCP servers either: connectors and bridge tools are not attached to a greeting.
  const mcpFile = args[args.indexOf('--mcp-config') + 1];
  assert.deepEqual(JSON.parse(require('node:fs').readFileSync(mcpFile, 'utf8')), { mcpServers: {} });
  await cliRunner.runCliTurn({ ...baseTurn, messages, spawnImpl: (bin, a) => { args = a; return fakeChild(lines); } });
  assert.ok(args.includes('--append-system-prompt') && !args.includes('--tools'));
});

// ---------------------------------------------------------------- cost and speed

test('built-in reply: a bare greeting or thanks costs zero tokens; anything more goes to a model', async () => {
  assert.match(llm.nativeReply('hi'), /^Hi! I'm Akron Code/);
  assert.match(llm.nativeReply('Hello!'), /Akron Code/);
  assert.match(llm.nativeReply('thanks'), /welcome/);
  assert.match(llm.nativeReply('হাই'), /Akron Code/);
  assert.equal(llm.nativeReply('hi, can you fix the login bug?'), '');
  assert.equal(llm.nativeReply('what is a closure?'), '');

  // Through the agent: no provider is called at all.
  let called = 0;
  const events = [];
  const out = await llm.runAgent({
    provider: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'never-called' },
    messages: [{ role: 'user', content: 'hi' }],
    cwd: os.tmpdir(), maxSteps: 2, useMemory: false,
    emit: (e) => { events.push(e); if (e.type === 'orchestrator') called += 1; },
  });
  const last = out[out.length - 1];
  assert.equal(last.role, 'assistant');
  assert.match(last.content, /^Hi! I'm Akron Code/);
  const done = events.find((e) => e.type === 'done');
  assert.equal(done.usage.total_tokens, 0);
  assert.equal(called, 0);
});

test('lean prompt is under 100 tokens and greetings go to the cheapest row first', () => {
  const full = 'x'.repeat(30000) + '\n<runtime_identity>\nAgent identity: Akron Code\nActive model on this turn: deepseek-chat\nActive provider / transport: OpenAI-compatible endpoint (https://api.deepseek.com/v1)\nRouting state: auto\n</runtime_identity>';
  const lean = llm.leanSystemPrompt(full);
  assert.ok(lean.length / 4 < 100, `about ${Math.round(lean.length / 4)} tokens`);
  assert.match(lean, /Active model on this turn: deepseek-chat/);
  const order = llm.leanProviderOrder([
    { oauthProvider: 'antigravity:agy', cliMode: true, transport: 'cli', model: 'gemini-4-hydrogen-xhigh' },
    { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-opus-5-5' },
    { baseURL: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat' },
    { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' },
  ]).map((p) => p.model);
  assert.deepEqual(order, ['deepseek-chat', 'claude-haiku-5-5', 'claude-opus-5-5', 'gemini-4-hydrogen-xhigh']);
});

test('prompt diet: the persona roster, project memory and tool list are sized, not dumped', () => {
  const defs = Array.from({ length: 300 }, (_, i) => ({ name: `persona-${i}`, description: 'A very detailed persona description. '.repeat(8) }));
  const roster = llm.subagentRoster(defs, false);
  assert.ok(roster.length < 5000, `roster is ${roster.length} characters`);
  assert.match(roster, /^- persona-0: /);
  assert.match(roster, /Also available by name: persona-14, /);
  assert.match(roster, /and \d+ more\.$/);
  assert.equal(llm.subagentRoster(defs.slice(0, 3), false).split('\n').length, 3);

  const mem = '# Memory: /x/AGENTS.md\n' + 'Always do the thing.\n'.repeat(2000);
  const capped = llm.capProjectMemory(mem);
  assert.ok(capped.length < 10400);
  assert.match(capped, /more characters of standing instructions are not shown here/);
  assert.equal(llm.capProjectMemory('short'), 'short');

  const mk = (n) => ({ type: 'function', function: { name: n, description: 'd', parameters: {} } });
  const diet = llm.dietTools(['Bash', 'Swarm', 'list_skills', 'memory_add', 'mcp__workspace__bash', 'plugins__install', 'CronCreate', 'PushNotification', 'mcp__computer__click'].map(mk));
  assert.deepEqual(diet.tools.map((t) => t.function.name), ['Bash', 'Swarm', 'list_skills', 'memory_add', 'mcp__computer__click'], 'duplicates and housekeeping tools are not advertised');
  assert.deepEqual(diet.dropped, ['mcp__workspace__bash', 'plugins__install', 'CronCreate', 'PushNotification']);
  assert.deepEqual(llm.dietTools([mk('CronCreate')], new Set(['CronCreate'])).tools.length, 1, 'a tool the caller asked for by name stays');
  assert.equal(llm.toolCapFor({ baseURL: 'https://x', maxTools: 20 }), 20);
});

test('cost guard: a worker is stopped at its ceiling and a run gets a default budget', () => {
  const guard = require('../electron/cost-guard');
  assert.equal(guard.overWorker(2999999, {}), null);
  assert.match(guard.overWorker(3000000, {}), /cost guard: this agent used 3,000,000 tokens \(limit 3,000,000\) and was stopped/);
  assert.equal(guard.overWorker(50000000, { AKRON_WORKER_TOKEN_CAP: '0' }), null, '0 switches the limit off');
  assert.match(guard.overWorker(600, { AKRON_WORKER_TOKEN_CAP: '500' }), /limit 500/);
  assert.equal(guard.runBudgetTokens(0, {}), 12000000);
  assert.equal(guard.runBudgetTokens(50000, {}), 50000, 'a budget the user set wins');
  const swarmSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(swarmSrc, /require\('\.\/cost-guard'\)\.overWorker\(tu\.tokens\.total\)/);
  assert.match(swarmSrc, /budget\.tokens = require\('\.\/cost-guard'\)\.runBudgetTokens\(budget\.tokens\)/);
});

test('small talk takes the cheap path; anything that asks for work does not', () => {
  const swarm = require('../electron/swarm');
  for (const t of ['hi', 'how are you today?', 'what can you do?', 'which model are you?', 'good morning, how is it going', 'thanks a lot', 'ok cool', 'hello there, how are you?']) {
    assert.equal(swarm.isTrivialConversationalPrompt(t), true, t);
  }
  for (const t of ['what is a closure in javascript?', 'fix the login bug', 'how are you going to fix the bug', 'what can you do about the failing build', 'great, now add tests', 'ok run it']) {
    assert.equal(swarm.isTrivialConversationalPrompt(t), false, t);
  }
});

test('helper calls are lean, and none is made after a short reply', async (t) => {
  // chatOnce without tools: fast + lean all the way to the CLI runner.
  let seen = null;
  t.mock.method(cliRunner, 'runCliTurn', async (o) => { seen = o; return { role: 'assistant', content: 'SUMMARY: done', tool_calls: [], finish_reason: 'stop', model: o.provider.model, usage: {} }; });
  await llm.chatOnce({ provider: { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' }, messages: [{ role: 'system', content: 'Summarise.' }, { role: 'user', content: 'x' }] });
  assert.equal(seen.leanTurn, true);
  assert.equal(seen.fastTurn, true);
  assert.equal(seen.singleTurn, true);

  const fs = require('node:fs');
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  assert.match(src, /const worthIt = Boolean\(last && \(didWork \|\| String\(last\.content \|\| ''\)\.length >= 400/);
  assert.match(src, /!last\.error && worthIt \? last\.id : ''/);
});

test('token counts are the real ones: cached tokens are counted, not replaced by an estimate', async () => {
  const lines = [JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hi!', usage: { input_tokens: 2, cache_creation_input_tokens: 120, cache_read_input_tokens: 534, output_tokens: 12 } })];
  const out = await cliRunner.runCliTurn({ ...baseTurn, spawnImpl: () => fakeChild(lines) });
  assert.equal(out.usage.input_tokens, 2);
  assert.equal(out.usage.cache_read_input_tokens, 534);
  assert.equal(out.usage.total_tokens, 668);
  const norm = require('../electron/usage-estimator').normalizeCallUsage(out.usage, [{ role: 'system', content: 'short' }, { role: 'user', content: 'hi' }], null, { content: 'Hi!' });
  assert.equal(norm.prompt_tokens, 656, 'what was really sent: 2 + 120 + 534');
});

test('one-shot helpers without tools reach a CLI lean; explicit choices and tool calls are kept (1.7.38)', async (t) => {
  const seen = [];
  t.mock.method(cliRunner, 'runCliTurn', async (o) => { seen.push(o); return { role: 'assistant', content: 'ok', tool_calls: [], finish_reason: 'stop', model: o.provider.model, usage: {} }; });
  const prov = { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-sonnet-5-5' };
  const msgs = [{ role: 'system', content: 'Review this diff.' }, { role: 'user', content: 'diff --git a b' }];
  const call = (extra) => llm.chatWithFailover({ list: [llm.normalizeProvider(prov)], getIndex: () => 0, setIndex: () => {}, messages: msgs, emit: () => {}, ...extra });
  const prev = process.env.AKRON_DISABLE_LEAN_TURNS;
  delete process.env.AKRON_DISABLE_LEAN_TURNS;
  try {
    await call({ tools: undefined, cliSingleTurn: true }); // second-model review, commit message
    await call({});                                         // inline AI, prompt enhance
    await call({ leanTurn: false, tools: undefined });     // the main loop says no
    await call({ tools: [{ type: 'function', function: { name: 'Read', parameters: {} } }] });
    await call({ tools: undefined, workerTurn: true });
  } finally { if (prev !== undefined) process.env.AKRON_DISABLE_LEAN_TURNS = prev; }
  assert.deepStrictEqual(seen.map((o) => o.leanTurn), [true, true, false, false, false]);
  const llmSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(llmSrc, /if \(opts\.localModel === true && opts\.leanTurn === true && !\(Array\.isArray\(opts\.tools\) && opts\.tools\.length\)\)/, 'only what its caller calls small talk goes to Akron Tiny');
});

test('a prompt over 400 KB goes to Claude Code through stdin, not the command line (item 44)', async () => {
  const big = 'x'.repeat(cliRunner.LONG_PROMPT_BYTES + 10);
  let seenArgs = null;
  let seenOpts = null;
  let written = '';
  const lines = [JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } })];
  await cliRunner.runCliTurn({ ...baseTurn, messages: [{ role: 'user', content: big }], spawnImpl: (bin, a, o) => {
    seenArgs = a; seenOpts = o;
    const c = fakeChild(lines);
    c.stdin = { on: () => {}, end: (t) => { written = String(t); } };
    return c;
  } });
  assert.strictEqual(seenArgs[0], '-p');
  assert.ok(!seenArgs.some((a) => typeof a === 'string' && a.length > cliRunner.LONG_PROMPT_BYTES), 'not on the command line');
  assert.strictEqual(seenOpts.stdio[0], 'pipe');
  assert.ok(written.includes(big.slice(0, 1000)) && written.length >= big.length, 'the prompt went to stdin');
  // A normal prompt stays on the command line.
  let small = null;
  await cliRunner.runCliTurn({ ...baseTurn, spawnImpl: (bin, a, o) => { small = { a, o }; return fakeChild(lines); } });
  assert.strictEqual(small.o.stdio[0], 'ignore');
  assert.ok(small.a.includes('continue') || small.a.some((x) => String(x).includes('continue')));
});

test('live CLI sessions: up to 6 for 60 idle minutes, 2 on a Mac under 8 GB (item 38)', () => {
  assert.strictEqual(cliRunner.CLI_SESSION_TTL_MS, 60 * 60 * 1000);
  assert.strictEqual(cliRunner.cliSessionMax(24 * 1024 ** 3), 6);
  assert.strictEqual(cliRunner.cliSessionMax(4 * 1024 ** 3), 2);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /const sessionCap = cliSessionMax\(\);\n  while \(_cliSessions\.size >= sessionCap\) \{/);
});

test('item 45: when Claude Code compacts the session, the earlier turns are saved word for word and the person is told', async () => {
  const fsx = require('node:fs');
  const pathx = require('node:path');
  const events = [];
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 141200 } }),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 98000 } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }),
  ];
  const messages = [
    { role: 'user', content: 'Refactor the parser into three files' },
    { role: 'assistant', content: 'Split parser.js into lexer.js, ast.js and parse.js.' },
    { role: 'user', content: 'now add tests' },
  ];
  process.env.AKRON_DISABLE_CLI_SESSIONS = '1';
  try {
    await cliRunner.runCliTurn({ ...baseTurn, messages, conversationId: 'conv-45', emit: (e) => events.push(e), spawnImpl: () => fakeChild(lines) });
  } finally { delete process.env.AKRON_DISABLE_CLI_SESSIONS; }
  const seg = pathx.join(process.env.AUTOBOT_HOME, 'transcripts', 'conv-45', 'compaction', 'segment_001.md');
  assert.ok(fsx.existsSync(seg));
  const text = fsx.readFileSync(seg, 'utf8');
  assert.match(text, /Refactor the parser into three files[\s\S]*Split parser\.js into lexer\.js/);
  assert.doesNotMatch(text, /now add tests/, 'the new message is not part of the compacted turns');
  assert.ok(events.some((e) => e.type === 'notice' && /Claude Code compacted this chat's session 2 times \(it held up to 141K tokens\)\. The earlier turns are saved word for word in .*segment_001\.md/.test(e.text)));
  // The next turn on the chat's live session carries the note once.
  const src = fsx.readFileSync(pathx.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /if \(session\) session\.compactNote = archiveMod\.cliCompactionNote\('Claude Code', file, !!\(seg && seg\.cut\)\);/);
  assert.match(src, /const note = s\.compactNote \|\| '';\n\s+s\.compactNote = '';/);
});
