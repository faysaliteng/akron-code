'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Five `akron -p` faults from the 5 Dec 2026 showcase runs:
//  1. `--model auto` on a fresh data folder said "No signed-in OAuth account…" although claude, codex
//     and agy were signed in (`--mode auto` worked): a named "model" of auto skipped the account fallback.
//  2. A Claude Code child killed mid-turn (by a signal, or exiting non-zero before its result event)
//     ended the turn "successfully" with a mid-work last message: ok: true.
//  3. A stopped run could not be resumed with --continue: the conversation was saved only at the end.
//  4. Cache-write tokens were lost from the summed usage of long Claude-route runs.
//  5. verify_ui and the in-app browser tools were offered over the bridge in the CLI, which has no window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

function quiet(fn) {
  const w = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = () => true; process.stderr.write = () => true;
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = w; process.stderr.write = e; });
}

// ------------------------------------------------------------------ 1. --model auto

const ACCOUNTS = [
  { id: 'claude:me', providerId: 'claude', signedIn: true, models: [{ id: 'claude-opus-5-5' }] },
  { id: 'chatgpt:me', providerId: 'chatgpt', signedIn: true, models: [{ id: 'gpt-5-4' }] },
  { id: 'antigravity:me', providerId: 'antigravity', signedIn: true, models: [{ id: 'gemini-4-carbon-high' }] },
];

async function withAccounts(fn) {
  const oauth = require('../electron/provider-oauth');
  const saved = { statusAll: oauth.statusAll, resolve: oauth.resolve, fetch: global.fetch };
  oauth.statusAll = async () => ACCOUNTS;
  oauth.resolve = async (id) => ({ transport: 'cli', cliMode: true, cliKind: String(id).split(':')[0], account: 'me', models: [] });
  global.fetch = async () => { throw new Error('no ollama in tests'); };
  try {
    return await fn(require('../electron/provider-hydrate'));
  } finally {
    oauth.statusAll = saved.statusAll;
    oauth.resolve = saved.resolve;
    global.fetch = saved.fetch;
  }
}

test('--model auto starts from a signed-in account, exactly like --mode auto', async () => {
  await withAccounts(async (h) => {
    const byModel = await h.resolveRuntimeForTurn({ modelOverride: 'auto', settingsOverride: {}, orchOverride: null });
    const byMode = await h.resolveRuntimeForTurn({ modeOverride: 'auto', settingsOverride: {}, orchOverride: null });
    assert.equal(byModel.provider.oauthProvider, 'claude:me', JSON.stringify(byModel.provider));
    assert.equal(byModel.provider.routingMode, 'auto');
    assert.equal(byModel.provider.oauthProvider, byMode.provider.oauthProvider);
    assert.equal(byModel.provider.model, byMode.provider.model);
    assert.equal(byModel.provider.cliMode, true);
    const orch = await h.resolveRuntimeForTurn({ modelOverride: 'Orchestrator', settingsOverride: {}, orchOverride: null });
    assert.equal(orch.provider.oauthProvider, 'claude:me');
    assert.equal(orch.provider.routingMode, 'orchestrator');
  });
});

test('a named model no account lists runs on the signed-in account of its family', async () => {
  await withAccounts(async (h) => {
    const listed = await h.resolveRuntimeForTurn({ modelOverride: 'gpt-5-4', settingsOverride: {} });
    assert.equal(listed.provider.oauthProvider, 'chatgpt:me');
    const alias = await h.resolveRuntimeForTurn({ modelOverride: 'gemini-9-pro', settingsOverride: {} });
    assert.equal(alias.provider.oauthProvider, 'antigravity:me');
    assert.equal(alias.provider.model, 'gemini-9-pro');
    const opus = await h.resolveRuntimeForTurn({ modelOverride: 'opus', settingsOverride: {} });
    assert.equal(opus.provider.oauthProvider, 'claude:me');
    // A configured API-key provider still owns a model it does not list.
    const keyed = await h.resolveRuntimeForTurn({ modelOverride: 'claude-x', settingsOverride: { provider: { baseURL: 'https://api.example.test/v1', apiKey: 'test-key', model: 'm' } } });
    assert.equal(keyed.provider.oauthProvider, undefined);
    assert.equal(keyed.provider.baseURL, 'https://api.example.test/v1');
  });
  const h = require('../electron/provider-hydrate');
  assert.equal(h.accountForModelFamily('llama-3', ACCOUNTS), null, 'an unknown family is not guessed');
});

// ------------------------------------------------------------------ 2. a child stopped mid-turn

function fakeChild(lines, { code = 0, signal = null, stderr = '' } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.resume = () => {};
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null, 'SIGTERM')); };
  (async () => {
    await new Promise((r) => setImmediate(r));
    for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    setImmediate(() => child.emit('close', code, signal));
  })();
  return child;
}
const se = (event) => JSON.stringify({ type: 'stream_event', event });
const MID_WORK = [
  JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }),
  se({ type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 3, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, output_tokens: 1 } } }),
  se({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Now let me run the tests.' } }),
];
const claudeTurn = () => ({
  provider: { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-opus-5-5' },
  messages: [{ role: 'user', content: 'build it' }],
  cwd: os.tmpdir(),
  resolveBin: async () => '/opt/fake/claude',
});

test('a CLI killed by a signal before its end of turn fails the turn', async () => {
  const cli = require('../electron/cli-runner');
  await assert.rejects(
    cli.runCliTurn({ ...claudeTurn(), spawnImpl: () => fakeChild(MID_WORK, { code: null, signal: 'SIGKILL' }) }),
    (e) => {
      assert.match(e.message, /Claude Code process stopped before finishing \(signal SIGKILL\)/);
      assert.equal(e.partialContent, undefined, 'no "the next model finishes it"');
      assert.ok(!e.cliFailover);
      assert.equal(e.cliStopped.signal, 'SIGKILL');
      return true;
    },
  );
});

test('a CLI that exits non-zero before its end of turn fails the turn, even with text', async () => {
  const cli = require('../electron/cli-runner');
  await assert.rejects(
    cli.runCliTurn({ ...claudeTurn(), spawnImpl: () => fakeChild(MID_WORK, { code: 1 }) }),
    /Claude Code process stopped before finishing \(exit code 1\)/,
  );
});

test('a finished turn is still a success, whatever the exit after it', async () => {
  const cli = require('../electron/cli-runner');
  const done = [...MID_WORK, se({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } })];
  const out = await cli.runCliTurn({ ...claudeTurn(), spawnImpl: () => fakeChild(done, { code: null, signal: 'SIGTERM' }) });
  assert.match(out.content, /run the tests/);
  const withResult = [...MID_WORK, JSON.stringify({ type: 'result', subtype: 'success', result: '' })];
  const out2 = await cli.runCliTurn({ ...claudeTurn(), spawnImpl: () => fakeChild(withResult, { code: 1 }) });
  assert.match(out2.content, /run the tests/, 'a result event ends the turn even when the exit code is not 0');
  const ok0 = await cli.runCliTurn({ ...claudeTurn(), spawnImpl: () => fakeChild(MID_WORK, { code: 0 }) });
  assert.match(ok0.content, /run the tests/, 'a clean exit keeps its old meaning');
});

// ------------------------------------------------------------------ 3. --continue after a stop

test('the user message is saved when the turn starts, and a stop saves what exists', async () => {
  const { runAgentCliTurn } = require('../electron/cli');
  const sessionDb = require('../electron/session-db');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-int-'));
  const dbPath = path.join(cwd, 'db.sqlite');
  let seenAtStart = null;
  let exitCode = null;
  const exited = new Promise((resolve) => { exitCode = resolve; });
  const sigintBefore = process.listenerCount('SIGINT');
  const runAgentImpl = async ({ emit, convId }) => {
    const conv = sessionDb.readInboxChats(convId, dbPath).pop().conv; // the CLI saves to the app's inbox, never the database
    seenAtStart = conv && conv.messages;
    emit({ type: 'delta', text: 'Half of the answer' });
    emit({ type: 'tool', id: 't1', name: 'Write', args: { path: 'a.txt' } });
    emit({ type: 'toolResult', id: 't1', result: 'ok' });
    process.emit('SIGINT', 'SIGINT');
    await new Promise((r) => setTimeout(r, 50));
    return [];
  };
  const res = await quiet(() => runAgentCliTurn({ prompt: 'write a.txt', cwd, json: true, permissionMode: 'bypass', sessionDbPath: dbPath, runAgentImpl, exitImpl: (c) => exitCode(c) }));
  assert.equal(await exited, 130);
  assert.ok(Array.isArray(seenAtStart) && seenAtStart.some((m) => m.role === 'user' && m.content === 'write a.txt'), JSON.stringify(seenAtStart));
  assert.equal(res.summary.ok, false);
  assert.equal(res.summary.interrupted, true);
  assert.equal(process.listenerCount('SIGINT'), sigintBefore, 'the handlers leave with the turn');
  // Each inbox file holds what came after the previous save (round 14), so read them together in order.
  const saved = { messages: sessionDb.readInboxChats(res.summary.convId, dbPath).flatMap((f) => f.conv.messages) };
  const last = saved.messages[saved.messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.interrupted, true);
  assert.equal(last.content, 'Half of the answer');
  assert.equal(last.tools.length, 1);
  assert.equal(saved.messages.filter((m) => m.role === 'user').length, 1);

  // --continue picks it up: the earlier question and the partial reply come first.
  let seen = null;
  const res2 = await quiet(() => runAgentCliTurn({
    prompt: 'go on', cwd, json: true, permissionMode: 'bypass', sessionDbPath: dbPath, continueLast: true,
    runAgentImpl: async ({ messages, emit }) => { seen = messages; emit({ type: 'delta', text: 'done' }); return []; },
  }));
  assert.equal(res2.summary.convId, res.summary.convId);
  assert.equal(seen[0].content, 'write a.txt');
  assert.match(seen[1].content, /^Half of the answer/);
  assert.match(seen[1].content, /interrupted/i, 'the model is told the reply was cut off');
  assert.equal(seen[2].content, 'go on');
  const after = await sessionDb.getConversation(res.summary.convId, { dbPath });
  assert.equal(after.messages.length, 4);
  assert.equal(after.messages[3].content, 'done');
});

// ------------------------------------------------------------------ 4. cache-write tokens

test('cache-write tokens are summed per call and kept in the turn usage', () => {
  const cli = require('../electron/cli-runner');
  const st = { usage: cli.cliUsageFrom({ input_tokens: 2, cache_read_input_tokens: 500, output_tokens: 5 }) };
  for (let i = 0; i < 10; i++) {
    cli.noteLiveUsage(st, { type: 'message_start', message: { usage: { input_tokens: 3, cache_read_input_tokens: 20000, cache_creation_input_tokens: 1500, output_tokens: 1 } } }, i === 4 ? 'sub' : '');
    cli.noteLiveUsage(st, { type: 'message_delta', usage: { output_tokens: 100 } }, i === 4 ? 'sub' : '');
  }
  const u = cli.turnUsageOf(st);
  assert.equal(u.cache_creation_input_tokens, 15000);
  assert.equal(u.cache_read_input_tokens, 200000);
  assert.equal(u.input_tokens, 30, 'the uncached tail only, Anthropic style');
  assert.equal(u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens, u.total_tokens);
  // Normalized, the prompt is whole again and the write stays separate; the price counts it once, at the write rate.
  const est = require('../electron/usage-estimator');
  const norm = est.normalizeCallUsage(u);
  assert.equal(norm.prompt_tokens, 215030);
  assert.equal(norm.cache_creation_input_tokens, 15000);
  const hist = require('../electron/usage-history').fromUsage({ ...norm, model: 'claude-opus-5-5' });
  assert.equal(hist.cacheWrite, 15000);
  assert.equal(hist.cacheRead, 200000);
  const p = est.priceFor('claude-opus-5-5');
  const noWrite = require('../electron/usage-history').fromUsage({ ...norm, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' });
  assert.ok(hist.cost > noWrite.cost, 'the write is priced above a plain input token');
  assert.ok(Math.abs((hist.cost - noWrite.cost) - (15000 / 1e6) * p.in * 0.25) < 1e-5, `${hist.cost} vs ${noWrite.cost}`);
});

// ------------------------------------------------------------------ 5. window tools in the CLI bridge

test('the CLI bridge leaves out tools that need the Akron app window', async () => {
  const bridge = require('../electron/tool-bridge');
  const { toolDefinitions } = require('../electron/tools');
  const names = (opts) => bridge.bridgeTools(toolDefinitions, ['ui', 'browser', 'media'], opts).map((t) => t.name);
  assert.ok(names().includes('verify_ui') && names().includes('browser_open'), 'the app keeps them');
  const headless = names({ headless: true });
  assert.ok(!headless.includes('verify_ui'));
  assert.ok(!headless.some((n) => /^browser_/.test(n)), headless.join(','));
  assert.ok(headless.includes('GenerateImage'), 'other tools stay');
  assert.equal(bridge.needsAppWindow('verify_ui'), true);
  assert.equal(bridge.needsAppWindow('browser_click'), true);
  assert.equal(bridge.needsAppWindow('ext_browser'), false);

  let ran = false;
  const deps = { headless: true, toolDefinitions, runTool: async () => { ran = true; return 'x'; } };
  const list = await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, deps);
  assert.ok(!list.result.tools.some((t) => t.name === 'verify_ui'));
  const call = await bridge.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'verify_ui', arguments: { url: 'x' } } }, deps);
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /needs the Akron app window/);
  assert.equal(ran, false);

  const { startCliBridge, stopCliBridge } = require('../electron/cli/cli-bridge');
  const h = await startCliBridge({ cwd: os.tmpdir(), version: 'test' });
  try {
    const st = bridge._state();
    const r = await fetch(st.url + '?groups=ui,browser', { method: 'POST', headers: { authorization: 'Bearer ' + st.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    const j = await r.json();
    assert.ok(!j.result.tools.some((t) => t.name === 'verify_ui' || /^browser_/.test(t.name)), j.result.tools.map((t) => t.name).join(','));
  } finally { stopCliBridge(h); }
});
