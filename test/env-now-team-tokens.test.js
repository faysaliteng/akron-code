'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner's Windows 11 screenshots, 5 Dec: during a swarm turn the Environment panel's
// "Now running · Tokens" row read "0 in · 0 out" while the supervisor card said 110.1k,
// the workers 851.7k and 186.5k, and Mission Control 1.38M. The row read only the main
// agent's own usage. It now adds the supervisor, the swarm workers and the sub-agents.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src/utils/teamUsage.js')).href);

test('a running swarm adds the supervisor, the workers and the sub-agents', async () => {
  const { teamUsage } = await load();
  const run = {
    streaming: true,
    swarmInfo: { supervisor: { model: 'claude-opus-5-5', tokens: 110100, prompt: 100000, completion: 10100, costUsd: 0 } },
    subAgents: [
      { key: '1', model: 'claude-opus-5-5', tokens: 851700, prompt: 800000, completion: 51700, costUsd: 2.5 },
      { key: '2', model: 'claude-sonnet-5-5', tokens: 186500, prompt: 180000, completion: 6500 },
      { key: '3', model: 'claude-opus-5-5', tokens: 0 }, // waiting to start
    ],
    live: { subUsage: { explore: { name: 'explore', model: 'claude-haiku-5-5', total: 1200, prompt: 1000, completion: 200 } } },
  };
  const t = teamUsage(run, () => 1);
  assert.equal(t.agents, 4);
  assert.equal(t.prompt, 100000 + 800000 + 180000 + 1000);
  assert.equal(t.completion, 10100 + 51700 + 6500 + 200);
  assert.equal(t.total, 110100 + 851700 + 186500 + 1200);
  assert.equal(t.costUsd, 1 + 2.5 + 1 + 1, 'a reported cost is kept, the rest is estimated');
});

test('a saved answer counts the same way, and nothing gives zeros', async () => {
  const { teamUsage } = await load();
  const t = teamUsage({ subUsage: { a: { name: 'a', total: 500, prompt: 400, completion: 100 } }, subAgents: [{ key: 'w', tokens: 300 }] });
  assert.equal(t.agents, 2);
  assert.equal(t.prompt, 400 + 300, 'a total without a split is still counted');
  assert.equal(t.completion, 100);
  for (const empty of [null, undefined, {}, { swarmInfo: {} }, { subAgents: 'x' }]) {
    assert.deepEqual(teamUsage(empty), { prompt: 0, completion: 0, total: 0, costUsd: 0, agents: 0 });
  }
});

test('the Now running row adds the team to the main agent', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/chat/EnvPanelView.jsx'), 'utf8');
  assert.match(src, /import \{ teamUsage \} from '\.\.\/\.\.\/utils\/teamUsage\.js';/);
  assert.match(src, /const team = teamUsage\(streaming \? run : lastAnswer, \(m, p, c, prov\) => estimateCostFor\(m, prov, p, c\)\);/); // item 61: free on this computer
  assert.match(src, /const prompt = mainPrompt \+ team\.prompt;/);
  assert.match(src, /const completion = mainCompletion \+ team\.completion;/);
  assert.match(src, /\+ team\.costUsd;/);
  assert.match(src, /<NowRunning run=\{run\} lastUsage=\{lastUsage\} provider=\{provider\} lastAnswer=\{lastAnswerOf\(activeConv\)\} \/>/);
});

test('the panel gets the swarm board, and Last run reads the saved answer (no double count)', () => {
  // 5 Dec 14:04 in the installed demo: the panel's run was { live, streaming, startedAt } only, so a
  // running swarm still read 0; after it, "Last run" said 133.8k in while the answer said 68.3k
  // (the chat-wide last usage of a swarm turn is already the swarm's sum).
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(app, /run=\{\{ live: liveForActive, streaming: [^}]*startedAt: runStartedAt, swarmInfo: effectiveSwarmInfo, subAgents: effectiveSubAgents \}\}/);
  const src = fs.readFileSync(path.join(ROOT, 'src/components/chat/EnvPanelView.jsx'), 'utf8');
  assert.match(src, /const fromAnswer = !streaming && Boolean\(answerTu \|\| team\.agents > 0\);/);
  assert.match(src, /const base = fromAnswer \? null : lastUsage;/);
  assert.match(src, /const tu = \(live && live\.turnUsage\) \|\| answerTu;/);
  assert.match(src, /const mainPrompt = tu \? Number\(tu\.prompt\) \|\| 0 : Number\(base && base\.prompt_tokens\) \|\| 0;/);
  assert.doesNotMatch(src, /Number\(lastUsage && lastUsage\.prompt_tokens\)/);
});
