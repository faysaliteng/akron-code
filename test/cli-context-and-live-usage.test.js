'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('cli-context-and-live-usage (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Owner, 2 Dec 2026, during the Orbital build: "Almost out of room in this
// conversation, 102% of the window used" when the real context was about 150K
// of Opus 5.5's 1M. A Claude CLI turn is many model calls and its usage is their
// SUM; Akron took that sum as the context. And: "I should see on the right side
// which model is used, the provider and live tokens."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cli = require('../electron/cli-runner');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('a CLI usage record carries the last call as its context, not the sum', () => {
  // The Claude Code alone run of the same brief: 2.14M cache reads in 35 turns.
  const u = cli.cliUsageFrom({
    input_tokens: 40, cache_creation_input_tokens: 140858, cache_read_input_tokens: 2141201, output_tokens: 85374,
    iterations: [{ input_tokens: 2, cache_read_input_tokens: 151360, cache_creation_input_tokens: 464, output_tokens: 1223 }],
  });
  assert.equal(u.context_tokens, 151826);
  assert.equal(u.input_tokens, 40);
  assert.ok(u.total_tokens > 2000000, 'the cost total stays whole');
  assert.equal(cli.cliUsageFrom({ input_tokens: 10 }, 98765).context_tokens, 98765, 'a tracked last-call size wins');
  assert.equal('context_tokens' in cli.cliUsageFrom({ input_tokens: 10 }), false);
});

test('live usage while the CLI works: each call summed, the last top-level call is the context', () => {
  const st = {};
  const start = (inTok, cr, cc, parent) => cli.noteLiveUsage(st, { type: 'message_start', message: { usage: { input_tokens: inTok, cache_read_input_tokens: cr, cache_creation_input_tokens: cc, output_tokens: 1 } } }, parent || '');
  const delta = (out, parent) => cli.noteLiveUsage(st, { type: 'message_delta', usage: { output_tokens: out } }, parent || '');
  let u = start(5, 20000, 3000);
  assert.equal(u.prompt_tokens, 23005);
  assert.equal(u.context_tokens, 23005);
  u = delta(400);
  assert.equal(u.completion_tokens, 400);
  u = start(2, 24000, 500);
  assert.equal(u.prompt_tokens, 23005 + 24502);
  assert.equal(u.completion_tokens, 401, 'the first call kept its 400, the new one starts at 1');
  assert.equal(u.context_tokens, 24502);
  assert.equal(u.cached_prompt_tokens, 44000);
  u = start(100, 0, 0, 'toolu_sub');
  assert.equal(u.context_tokens, 24502, 'a sub-agent call adds tokens but is not the context');
  assert.equal(u.prompt_tokens, 23005 + 24502 + 100);
  assert.equal(st.lastContextTokens, 24502);
  assert.equal(cli.noteLiveUsage(st, { type: 'content_block_delta' }, ''), null);
});

test('the turn total is the sum of every call, not the last call (232K saved for a 13-minute build)', () => {
  const st = { usage: cli.cliUsageFrom({ input_tokens: 2, cache_read_input_tokens: 230786, output_tokens: 1169 }) };
  for (let i = 0; i < 30; i++) {
    cli.noteLiveUsage(st, { type: 'message_start', message: { usage: { input_tokens: 3, cache_read_input_tokens: 40000 + i * 6000, cache_creation_input_tokens: 2000, output_tokens: 1 } } }, '');
    cli.noteLiveUsage(st, { type: 'message_delta', usage: { output_tokens: 2500 } }, '');
  }
  const u = cli.turnUsageOf(st);
  assert.ok(u.total_tokens > 3000000, `summed: ${u.total_tokens}`);
  assert.equal(u.output_tokens, 75000);
  assert.equal(u.cache_read_input_tokens, 30 * 40000 + 6000 * 435);
  assert.equal(u.context_tokens, 3 + 40000 + 29 * 6000 + 2000);
  assert.equal(u.cache_creation_input_tokens, 30 * 2000, 'cache writes are summed too');
  assert.equal(u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens, u.total_tokens);
  // A CLI that did report its own whole total (bigger) keeps it; no live data keeps state.usage.
  assert.equal(cli.turnUsageOf({ usage: { total_tokens: 9e9 }, live: st.live }).total_tokens, 9e9);
  assert.equal(cli.turnUsageOf({ usage: { total_tokens: 5 } }).total_tokens, 5);
  const src = read('electron/cli-runner.js');
  assert.equal((src.match(/usage: state\.usage/g) || []).length, 0, 'every finish path uses turnUsageOf');
});

test('a CLI turn reports how many model calls it made, and the loop adds them up (/usage said "1 call")', () => {
  const st = { usage: cli.cliUsageFrom({ input_tokens: 2, cache_read_input_tokens: 9000, output_tokens: 50 }) };
  for (let i = 0; i < 4; i++) {
    cli.noteLiveUsage(st, { type: 'message_start', message: { usage: { input_tokens: 3, cache_read_input_tokens: 20000, output_tokens: 1 } } }, i === 2 ? 'sub1' : '');
    cli.noteLiveUsage(st, { type: 'message_delta', usage: { output_tokens: 100 } }, i === 2 ? 'sub1' : '');
  }
  assert.equal(cli.turnUsageOf(st).calls, 4, 'sub-agent calls count too');
  assert.equal(cli.turnUsageOf({ usage: { total_tokens: 9e9 }, live: st.live }).calls, 4, 'kept when the CLI total wins');
  assert.equal(cli.turnUsageOf({ usage: { total_tokens: 5 } }).calls, undefined, 'no live data, no invented count');
  const loop = read('electron/agent-loop.js');
  assert.match(loop, /const callCount = Math\.max\(1, Number\(normU\.calls\) \|\| 0\);\s*usageTotals\.calls \+= callCount;/);
  assert.match(loop, /row\.calls \+= callCount;/);
});

test('the stream handler emits live usage and builds the final record with the last-call context', () => {
  const src = read('electron/cli-runner.js');
  assert.match(src, /emitEvt\(\{ type: 'cli_live_usage', usage: liveU, model: state\.model \|\| '' \}\);/);
  assert.match(src, /state\.usage = cliUsageFrom\(ev\.usage, state\.lastContextTokens\);/);
  assert.match(src, /if \(e && e\.type === 'cli_live_usage' && !e\.provider\) e\.provider =/);
});

test('the agent loop uses the CLI context figure and turns live usage into usage events at every depth', () => {
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /usageTotals\.context_tokens = Number\(normU\.context_tokens\) > 0 \? Number\(normU\.context_tokens\) : pin;/);
  assert.match(llm, /emit: \(e\) => \{\n\s+if \(e && e\.type === 'cli_live_usage'\) \{/);
  assert.match(llm, /emit\(\{ type: 'usage', live: true,/);
  // Team workers count up live (2 Dec 2026: cards showed tokens only when a worker finished).
  assert.doesNotMatch(llm, /if \(e && e\.type === 'cli_live_usage'\) return;/, 'live usage is never dropped below the top level');
  // Every consumer of a sub-run's usage keeps the latest figure instead of summing events.
  const swarm = fs.readFileSync(path.join(ROOT, 'electron', 'swarm.js'), 'utf8');
  // 1.8.16: a nested swarm's usage (subrun) is not this call's own spend.
  assert.match(swarm, /if \(evt && evt\.type === 'usage' && evt\.usage && !evt\.subrun\) \{ memberLastUsage = evt\.usage;/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'swarm-routing.js'), 'utf8'), /t\.rounds\[String\(roundKey\)\] = \{/);
  assert.match(read('src/hooks/useAutobotEventStream.js'), /if \(evt\.subagent && evt\.usage\) \{/);
});

test('the right panel shows model, provider, plan, tokens and time; live counts are not saved every second', () => {
  const env = read('src/components/chat/EnvPanelView.jsx');
  for (const id of ['env-now', 'env-now-model', 'env-now-provider', 'env-now-plan', 'env-now-tokens', 'env-now-time']) assert.match(env, new RegExp(`data-testid="${id}"`), id);
  assert.match(env, /\{streaming \? 'Now running' : 'Last run'\}/);
  assert.match(env, /claude: 'Claude subscription · Claude Code CLI'/);
  const app = read('src/App.jsx');
  assert.match(app, /run=\{\{ live: liveForActive, streaming: Boolean\(activeId && streamingConvIds && streamingConvIds\.has\(activeId\)\), startedAt: runStartedAt, swarmInfo: effectiveSwarmInfo, subAgents: effectiveSubAgents \}\}/);
  const hook = read('src/hooks/useAutobotEventStream.js');
  assert.match(hook, /if \(!evt\.live\) recordConvUsage\(targetConv, next\);/);
  assert.match(hook, /provider: evt\.usage\.provider \|\| \(lastRow && lastRow\.provider\) \|\| l\.provider \|\| ''/);
});

test('auto-compaction trusts only fresh context figures; the panel names a provider only when the run reported it', () => {
  const app = read('src/App.jsx');
  assert.match(app, /const used = trustedUsedTokens\(effU\);/);
  assert.match(app, /Math\.max\(trustedUsedTokens\(effUSend\), estimateConvBaselineTokens\(/);
  const helpers = read('src/utils/appHelpers.jsx');
  assert.match(helpers, /export const trustedUsedTokens = \(u\) => \(u && \(Number\(u\.ctx_v\) >= 2 \|\| u\.compacted \|\| u\.lastAutoCompact\) \? usedTokens\(u\) : 0\);/);
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /context_tokens: 0, ctx_v: 2, model: activeServedModel/);
  const env = read('src/components/chat/EnvPanelView.jsx');
  // The provider of the row whose model is shown wins (after a failover the last row can be the attempt that failed).
  assert.match(env, /const sameModelRow = model \? \[\.\.\.rows\]\.reverse\(\)\.find\(\(r\) => r && r\.provider && String\(r\.model \|\| ''\)\.split\('\/'\)\.pop\(\) === model\) : null;/);
  assert.match(env, /const provId = \(sameModelRow && sameModelRow\.provider\) \|\| \(live && live\.provider\) \|\| \(rows\.length \? rows\[rows\.length - 1\]\.provider : ''\) \|\| '';/);
  assert.doesNotMatch(env, /provider && String\(provider\.oauthProvider \|\| ''\)\.split\(':'\)\[0\]\) \|\| ''/);
  // The usage row and the run's provider are the account that answered, not the conversation's own.
  const llmSrc = read('electron/llm.js');
  assert.match(llmSrc, /out\.servedProvider = providerTag\(p\);/);
  const loop = read('electron/agent-loop.js');
  // Hunt 53: only the answering model's call ({ answering: true }) sets the turn's model and provider; a helper's
  // (reviewer, summariser) or a tool's usage is a byModel row only.
  assert.match(loop, /addUsage\(effectiveUsage, stepModel, m && m\.servedProvider, \{ answering: true \}\);/);
  assert.match(loop, /const prov = String\(resolvedProvider \|\| ''\) \|\| String\(provider\.oauthProvider/);
  assert.match(loop, /if \(answering\) usageTotals\.provider = prov;/);
});

test('a measured context is never replaced by the stored-chat estimate, and an estimate is never trusted', async () => {
  const src = read('src/utils/appHelpers.jsx');
  assert.match(src, /const measured = Boolean\(candidate && Number\(candidate\.ctx_v\) >= 2 && candTokens > 0\);/);
  assert.match(src, /const poisonedSmall = Boolean\(!measured && !isCompactedCand/);
  assert.match(src, /ctx_v: 0, \/\/ an estimate is never a measured figure/);
});
