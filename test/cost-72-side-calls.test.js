'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 72 (b): no hidden side calls. Every feature is documented and metered.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const hl = require('../electron/helper-lane');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const doc = read('docs', 'SIDE-CALLS.md');

test('every helper feature has a row in docs/SIDE-CALLS.md, and every row is a feature', () => {
  const documented = [...doc.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]);
  for (const f of Object.keys(hl.FEATURES)) assert.ok(documented.includes(f), `${f} missing from docs/SIDE-CALLS.md`);
  for (const f of documented) assert.ok(hl.FEATURES[f], `${f} documented but not in FEATURES`);
});

test('every feature has a lane, an input cap and an output cap', () => {
  for (const [f, s] of Object.entries(hl.FEATURES)) {
    assert.ok(['cheap', 'chat', 'rows'].includes(s.lane), `${f} lane`);
    assert.ok(s.inputChars > 0 && s.outputTokens > 0, `${f} caps`);
  }
});

test('no direct chatWithFailover helper calls left outside the turn and the helper lane', () => {
  // Files that may call chatWithFailover directly: the turn itself, the lane, llm.js, and swarm / worker turns.
  const allowed = new Set(['llm.js', 'helper-lane.js', 'agent-loop.js', 'swarm.js', 'worker-mode.js', 'browserbot.js']);
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'vendor') walk(p); continue; }
      if (!e.name.endsWith('.js')) continue;
      const src = fs.readFileSync(p, 'utf8');
      if (/chatWithFailover\(\{[^}]*cliSingleTurn/.test(src) && !allowed.has(e.name)) hits.push(path.relative(root, p));
    }
  };
  walk(path.join(root, 'electron'));
  assert.deepEqual(hits, []);
});

test('the renderer may only name whitelisted features, and the IPC returns the ledger', () => {
  const ipc = read('electron', 'ipc', 'ipc-features.js');
  assert.match(ipc, /autobot:sideCalls/);
  for (const f of ['reply-summary', 'reply-suggestions', 'side-question', 'slash-command']) assert.ok(ipc.includes(`'${f}'`), f);
  assert.match(read('electron', 'preload.js'), /sideCalls:/);
  assert.match(read('src', 'components', 'chat', 'PromptSuggestions.jsx'), /reply-summary/);
  assert.match(read('src', 'components', 'chat', 'SideChatPane.jsx'), /side-question/);
  assert.match(read('src', 'hooks', 'slashCommands.jsx'), /sideCalls\(/);
});

test('in-turn side calls are added to the turn usage', () => {
  const al = read('electron', 'agent-loop.js');
  assert.match(al, /feature: 'background-summary'[^\n]{0,400}onUsage: \(u, m\) => addUsage\(u, m\)/);
  assert.match(al, /feature: 'change-review'[^\n]{0,400}onUsage: \(u, m\) => addUsage\(u, m\)/);
});

test('plain-HTTP side calls are recorded in the ledger', () => {
  assert.match(read('electron', 'ide', 'fim.js'), /record\(\{ feature: 'fim-complete'/);
  assert.match(read('electron', 'task-router.js'), /ledger\.record\(/);
  assert.match(read('electron', 'main.js'), /provider-test/);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /model-autopick/);
});
