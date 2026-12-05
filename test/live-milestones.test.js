'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand-test fault F18 (4 Dec): Rhea's turn only called teammate_worker (refused: she was paused),
// yet the live progress card ticked "Write & update project files" and "Verify & run commands".
// The card's steps now come only from what the turn really did.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'liveMilestones.js'), 'utf8');
// Bundled: the helper imports declinedResult from agentTerminals.js (item 81 F33).
const out = esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'utils', 'liveMilestones.js')],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform',
  external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { liveMilestones } = mod.exports;

const labels = (items) => items.map((i) => `${i.content}:${i.status}`);

test('a turn that only used one MCP tool shows no write or command step', () => {
  const items = liveMilestones({ streaming: true, tools: [{ name: 'mcp__akron__teammate_worker', status: 'done' }] });
  assert.deepStrictEqual(labels(items), ['Inspect workspace & context:completed', 'Use tools (1):completed']);
});

test('reads, edits and a running command each get their own true step', () => {
  const items = liveMilestones({
    streaming: true,
    tools: [{ name: 'Read', status: 'done' }, { name: 'Read', status: 'done' }, { name: 'Edit', status: 'done' }, { name: 'Bash', status: 'running' }],
  });
  assert.deepStrictEqual(labels(items), [
    'Inspect workspace & context (2 reads):completed',
    'Write & update files (1):completed',
    'Run commands (1):in_progress',
  ]);
});

test('after files changed and before any command, the checks are still to come', () => {
  const items = liveMilestones({ streaming: true, tools: [{ name: 'Write', status: 'done' }] });
  assert.deepStrictEqual(labels(items), [
    'Inspect workspace & context:completed',
    'Write & update files (1):completed',
    'Run tests & verify build:pending',
  ]);
});

test('a tool still streaming in counts as running', () => {
  const items = liveMilestones({ streaming: true, tools: [{ name: 'Read', status: 'done' }], streamingTool: { name: 'Write' } });
  assert.ok(labels(items).includes('Write & update project files:in_progress'));
});

test('no card when the turn is over or has done nothing yet', () => {
  assert.strictEqual(liveMilestones({ streaming: false, tools: [{ name: 'Edit' }] }), null);
  assert.strictEqual(liveMilestones({ streaming: true, tools: [] }), null);
});

test('a Swarm keeps its own phases', () => {
  const items = liveMilestones({
    streaming: true,
    tools: [{ name: 'Read', status: 'done' }],
    subAgents: [{ key: 'w1', status: 'done' }, { key: 'w2', status: 'running' }, { key: 'supervisor', role: 'supervisor', status: 'running' }],
    swarmInfo: { phase: 'running', taskCount: 2 },
  });
  assert.deepStrictEqual(labels(items), [
    'Inspect workspace & context (1 reads):completed',
    'Run Swarm workers (1/2):in_progress',
    "Merge workers' changes:pending",
    'Supervisor review & tests:pending',
  ]);
});

test('the progress card uses these steps', () => {
  const card = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LiveProgress.jsx'), 'utf8');
  assert.match(card, /import \{ liveMilestones \} from '\.\.\/utils\/liveMilestones\.js';/);
  assert.match(card, /const items = liveMilestones\(\{ tools, subAgents, swarmInfo, streamingTool, streaming \}\);/);
  assert.doesNotMatch(card, /verifyRows\.length > 0 \? 'completed'/);
});

// Item 81 F33 (hand test 4 Dec, 17:32): a direct Bash call answered No on the Allow card left the
// card's "Run commands (1)" ticked green while the chat's row said "Not run".
const declined = (name, why = 'The user declined Bash with guidance: Not now. Just tell me you did not run it.') => ({ name, status: 'error', result: why });

test('a command the user refused is "not run", not a green tick', () => {
  const items = liveMilestones({ streaming: true, tools: [declined('Bash')] });
  assert.deepStrictEqual(labels(items), ['Inspect workspace & context:completed', 'Commands not run (1):skipped']);
  const skip = liveMilestones({ streaming: true, tools: [declined('Bash', 'The user declined Bash in Akron. Do not retry it unless they ask.')] });
  assert.deepStrictEqual(labels(skip).slice(1), ['Commands not run (1):skipped']);
});

test('while it waits on the Allow card the step is in progress; one ran and one refused says both', () => {
  assert.deepStrictEqual(labels(liveMilestones({ streaming: true, tools: [{ name: 'Bash', status: 'running' }] })).slice(1), ['Run commands (1):in_progress']);
  const mixed = liveMilestones({ streaming: true, tools: [{ name: 'Bash', status: 'done', result: 'ok' }, declined('Bash')] });
  assert.deepStrictEqual(labels(mixed).slice(1), ['Run commands (1 · 1 not run):completed']);
  const next = liveMilestones({ streaming: true, tools: [declined('Bash')], streamingTool: { name: 'Bash' } });
  assert.deepStrictEqual(labels(next).slice(1), ['Run commands (1 not run):in_progress']);
});

test('a command that ran and failed on its own still counts as run', () => {
  const items = liveMilestones({ streaming: true, tools: [{ name: 'Bash', status: 'error', result: 'exit code 1: Permission denied' }] });
  assert.deepStrictEqual(labels(items).slice(1), ['Run commands (1):completed']);
});

test('a refused write is "Files not written" and does not ask for tests; a refused tool is "not used"', () => {
  const w = liveMilestones({ streaming: true, tools: [declined('Write', 'The user declined Write in Akron.')] });
  assert.deepStrictEqual(labels(w).slice(1), ['Files not written (1):skipped']);
  const t = liveMilestones({ streaming: true, tools: [declined('mcp__x__send', 'The user declined mcp__x__send in Akron.')] });
  assert.deepStrictEqual(labels(t).slice(1), ['Tools not used (1):skipped']);
});

test('the card counts a refused step as finished and draws its own mark', () => {
  const live = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LiveProgress.jsx'), 'utf8');
  assert.match(live, /\['completed', 'skipped'\]\.includes\(t\.status \|\| t\.state\)/);
  assert.match(live, /st === 'skipped' \? <Icon name="Prohibit"/);
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'app-4-team-ide.css'), 'utf8');
  assert.match(css, /\.live-plan-row\.skipped \.live-plan-mark \{ color: var\(--danger/);
});

test('an Agent call is a delegated task, not "Use tools"; with known sub-agents it is not counted twice', () => {
  const waiting = liveMilestones({ streaming: true, tools: [{ name: 'Agent', status: 'running' }, { name: 'Bash', status: 'running' }] });
  assert.deepStrictEqual(labels(waiting).slice(1), ['Delegate tasks (1):in_progress', 'Run commands (1):in_progress']);
  const denied = liveMilestones({ streaming: true, tools: [{ name: 'Agent', status: 'done' }, declined('Bash', 'The user declined Bash in Akron. Do not retry it unless they ask.')] });
  assert.deepStrictEqual(labels(denied).slice(1), ['Delegate tasks (1):completed', 'Commands not run (1):skipped']);
  const known = liveMilestones({ streaming: true, tools: [{ name: 'Task', status: 'running' }], subAgents: [{ status: 'running' }] });
  assert.deepStrictEqual(labels(known).slice(1), ['Run sub-agents (0/1):in_progress']);
  assert.deepStrictEqual(labels(liveMilestones({ streaming: true, tools: [{ name: 'Read', status: 'done' }], streamingTool: { name: 'Agent' } })).slice(1), ['Delegate tasks:in_progress']);
});
