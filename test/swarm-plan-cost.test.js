'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The team's planning step (owner, 2 Dec 2026: "cut down costs"). A small notes
// app spent 175K tokens on the Supervisor's plan alone: the "8 steps" cap never
// reached the Claude CLI, so it could read round after round. Now the folder
// listing is in the prompt, an empty folder is planned in one turn with no
// tools, and otherwise the CLI gets --max-turns 4.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sw = require('../electron/swarm');
const cli = require('../electron/cli-runner');

const PLAN = JSON.stringify({ subtasks: [{ id: 't1', title: 'API', prompt: 'build the api', tier: 'heavy' }, { id: 't2', title: 'UI', prompt: 'build the ui', tier: 'heavy' }], synthesis: 'merge' });

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'akron-plan-')); }

async function plan(cwd, replies) {
  const calls = [];
  const runAgent = async (o) => { calls.push(o); return [{ role: 'assistant', content: replies.shift() || '' }]; };
  const out = await sw.decompose({ runAgent, supervisor: { model: 'claude-opus-5-5' }, roster: [], rosterText: 'opus', goal: 'Build a notes app with an Express API and a React UI', cwd, swarmRules: 'rules' });
  return { calls, out };
}

test('folder snapshot: empty folder, a README only, and a real project', () => {
  const a = tmp();
  assert.equal(sw.folderSnapshot(a).empty, true);
  fs.writeFileSync(path.join(a, 'README.md'), '# notes');
  assert.equal(sw.folderSnapshot(a).empty, true);
  const b = tmp();
  fs.mkdirSync(path.join(b, 'src'));
  fs.mkdirSync(path.join(b, 'node_modules'));
  fs.mkdirSync(path.join(b, '.git'));
  fs.writeFileSync(path.join(b, 'src', 'app.js'), '');
  fs.writeFileSync(path.join(b, 'package.json'), '{"name":"notes","scripts":{"start":"node src/app.js"}}');
  const s = sw.folderSnapshot(b);
  assert.equal(s.empty, false);
  assert.match(s.text, /src\/\nsrc\/app\.js/);
  assert.doesNotMatch(s.text, /node_modules|\.git/);
  assert.match(s.text, /package\.json \(start\):\n\{"name":"notes"/);
  assert.equal(sw.folderSnapshot(path.join(b, 'nope')).empty, true);
});

test('the CLI planner gets a turn cap, and a single no-tool turn gets no tool definitions', () => {
  const capped = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'SYS', { workerTurn: 'planner', maxTurns: sw.PLAN_MAX_TURNS });
  assert.equal(capped[capped.indexOf('--max-turns') + 1], '4');
  assert.equal(capped[capped.indexOf('--tools') + 1], cli.CLAUDE_PLANNER_TOOLS || 'Read,Glob,Grep,LS');
  const none = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'SYS', { workerTurn: 'planner', singleTurn: true, noTools: true });
  assert.equal(none[none.indexOf('--max-turns') + 1], '1');
  assert.equal(none[none.indexOf('--tools') + 1], '');
  const worker = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'SYS', { workerTurn: true });
  assert.equal(worker.includes('--max-turns'), false, 'workers keep no cap');
});

test('an empty folder is planned in one turn with no tools', async () => {
  const { calls, out } = await plan(tmp(), [PLAN]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].maxSteps, 1);
  assert.deepEqual([...calls[0].toolAllow], ['__none__']);
  assert.match(calls[0].messages[0].content, /PROJECT FOLDER \(what is there now\):\n\(empty folder\)\nThe folder is empty/);
  assert.equal(out.subtasks.length, 2);
});

test('a real project gets at most four rounds of reads, then one no-tool turn if no plan came back', async () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src', 'server.js'), '');
  fs.writeFileSync(path.join(d, 'src', 'ui.jsx'), '');
  fs.writeFileSync(path.join(d, 'package.json'), '{}');
  const { calls, out } = await plan(d, ['I read server.js; it uses Express.', PLAN]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cliMaxTurns, 4);
  assert.equal(calls[0].toolAllow, sw.PLAN_TOOLS);
  assert.match(calls[0].messages[0].content, /src\/server\.js/);
  assert.deepEqual([...calls[1].toolAllow], ['__none__']);
  assert.match(calls[1].messages[0].content, /WHAT YOU FOUND SO FAR:\nI read server\.js[\s\S]*no tool turns left/);
  assert.equal(out.subtasks.length, 2);
  const one = await plan(d, [PLAN]);
  assert.equal(one.calls.length, 1, 'a plan on the first try needs no second turn');
});

test('decompose source: listing in the prompt, one no-tool turn for an empty folder, a cap and a no-tool retry otherwise', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /'\\n\\nPROJECT FOLDER \(what is there now\):\\n' \+ snap\.text/);
  assert.match(src, /text = await ask\(prompt, !snap\.empty\);/);
  assert.match(src, /cliMaxTurns: withTools \? PLAN_MAX_TURNS : 0,/);
  assert.match(src, /toolAllow: withTools \? PLAN_TOOLS : new Set\(\['__none__'\]\),/);
  assert.match(src, /You have no tool turns left\. Reply now with ONLY the JSON plan\./);
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /maxTurns: Number\(opts\.cliMaxTurns\) > 0 \? Number\(opts\.cliMaxTurns\) : 0,\n\s+noTools: !tools \|\| tools\.length === 0,/);
});

test('the Supervisor review checks every requirement, including each way to open the result', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /Check the result against EVERY requirement in the user's goal, one by one, including each stated way to run or open it/);
  assert.match(src, /ES module scripts are blocked from file:\/\//);
});
