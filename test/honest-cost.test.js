'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Honest cost (owner, 2 Dec 2026: cut costs, see the real numbers). Cached
// prompt tokens are billed at their own rates; pricing them at the full input
// rate showed "est. $2.23" for a 146K-token turn that was mostly cache reads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ue = require('../electron/usage-estimator');

test('cache reads cost a tenth of the input rate (a twentieth on Opus 5.5 and 5.6), cache writes 1.25x, fresh input and output their list prices', () => {
  const p = ue.priceFor('claude-opus-5-5');
  const full = ue.estimateCostUsd('claude-opus-5-5', { prompt_tokens: 145700, completion_tokens: 523 });
  const honest = ue.estimateCostUsd('claude-opus-5-5', { prompt_tokens: 145700, completion_tokens: 523, cache_read_input_tokens: 120000, cache_creation_input_tokens: 5000 });
  const want = ((145700 - 125000 + 120000 * 0.05 + 5000 * 1.25) / 1e6) * p.in + (523 / 1e6) * p.out;
  assert.ok(Math.abs(honest - want) < 1e-9);
  assert.ok(honest < full / 3, `${honest} vs ${full}`);
});

test('the renderer prices the same way and the panel shows a labelled cost line', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const helpers = read('src/utils/appHelpers.jsx');
  assert.match(helpers, /export const estimateCost = \(model, prompt, completion, cacheRead = 0, cacheWrite = 0\) =>/);
  assert.match(helpers, /\(fresh \+ cr \* cacheReadFactor\(model\) \+ cw \* 1\.25\) \/ 1e6\) \* p\.in/);
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /usageTotals\.cache_read_tokens = \(usageTotals\.cache_read_tokens \|\| 0\) \+ pcr;/);
  assert.match(llm, /row\.cacheRead = \(row\.cacheRead \|\| 0\) \+ \(Number\(normU\.cache_read_input_tokens\) \|\| 0\);/);
  const env = read('src/components/chat/EnvPanelView.jsx');
  assert.match(env, /data-testid="env-now-cost"/);
  assert.match(env, /\(in your plan\)/);
  // item 61: 0 for a model on this computer; item 64 (5 Dec): a cost the CLI reported itself wins.
  assert.match(helpers, /export const rowCost = \(r, est = estimateCostFor\) => \(r && r\.costReported/);
  assert.match(read('src/components/chat/TokenUsageChip.jsx'), /models\.reduce\(\(n, r\) => n \+ rowCost\(r\), 0\)/);
});

test('context breakdown: what the sent prompt is made of, by kind', () => {
  const llm = require('../electron/llm');
  const sys = 'You are Akron.'.repeat(100) + '\n<project_memory>\n' + 'm'.repeat(400) + '\n</project_memory>\n<project_workspace>\nfolder\n</project_workspace>';
  const b = llm.promptBreakdown([{ role: 'system', content: sys }, { role: 'user', content: 'u'.repeat(800) }], [{ type: 'function', function: { name: 'Read', description: 'd'.repeat(200) } }], { cli: true, profile: 'solo' });
  assert.ok(b.instructions >= 349 && b.instructions <= 352, String(b.instructions)); // 1,400 characters of instructions plus the newlines between blocks
  assert.ok(b.memory >= 100 && b.memory < 120);
  assert.ok(b.workspace > 0);
  assert.equal(b.conversation, 200);
  assert.ok(b.tools > 50);
  assert.equal(b.cli, true);
  assert.equal(b.profile, 'solo');
  const env = fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/EnvPanelView.jsx'), 'utf8');
  assert.match(env, /data-testid="env-now-breakdown"/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src/hooks/useAutobotEventStream.js'), 'utf8'), /case 'prompt-breakdown':/);
});

test('Claude list prices follow the model version (Opus 5.6 and 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50, Fable 5.2 $8/$40)', () => {
  const want = { 'claude-opus-5-6': [4, 20], 'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-opus-4-1': [15, 75], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-4-6': [3, 15], 'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5], 'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50] };
  for (const [m, [i, o]] of Object.entries(want)) assert.deepEqual(ue.priceFor(m), { in: i, out: o }, m);
  const helpers = fs.readFileSync(path.join(__dirname, '..', 'src/utils/appHelpers.jsx'), 'utf8');
  assert.ok(helpers.includes("{ re: /opus-5-[56]/i, in: 4, out: 20 }"), 'the renderer table matches');
});
