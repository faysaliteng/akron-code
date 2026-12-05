'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Team token diet: workers, the planner and the review step get short
// instructions and only the tools their job needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'akron-worker-mode-'));
const keepAlive = setInterval(() => {}, 1000);
test.after(() => { clearInterval(keepAlive); fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); });

const llm = require('../electron/llm');
const cli = require('../electron/cli-runner');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('a worker gets a short system prompt that keeps its working folder', () => {
  const full = 'You are Akron Code…' + 'x'.repeat(30000) + '\n\n<project_workspace>\nYour project working directory is: /p/shop\nCreate and edit files…</project_workspace>';
  const msgs = [{ role: 'system', content: full }, { role: 'user', content: 'Write stats.py' }];
  const w = llm.workerMessages(msgs, '/p/shop');
  assert.ok(w[0].content.length < 1500, 'worker system prompt is ' + w[0].content.length + ' chars');
  assert.match(w[0].content, /Working folder: \/p\/shop/);
  assert.match(w[0].content, /akron-bg start/);
  assert.equal(w[1].content, 'Write stats.py', 'the task itself is untouched');
  const p = llm.workerMessages(msgs, '/p/shop', 'planner');
  assert.match(p[0].content, /You plan the work/);
  assert.match(p[0].content, /Do not change any file/);
  assert.ok(full.length / w[0].content.length > 20);
});

test('Claude CLI workers get the coding tools only; the planner gets read-only tools', () => {
  const base = { model: 'claude-sonnet-5-5' };
  const worker = cli.buildCliInvocation('claude', base, 'task', 'SYS', { workerTurn: true });
  const i = worker.indexOf('--tools');
  assert.ok(i > 0);
  assert.equal(worker[i + 1], cli.CLAUDE_WORKER_TOOLS);
  // Measured 2 Dec 2026 (isolated, same task): ~5.6K tokens a step with Akron's
  // short prompt replacing Claude Code's, ~11K with it appended; 35% cheaper.
  assert.equal(worker[worker.indexOf('--system-prompt') + 1], 'SYS', 'Akron\'s worker prompt replaces Claude Code\'s');
  assert.ok(!worker.includes('--append-system-prompt'));
  process.env.AKRON_FULL_WORKER_PROMPT = '1';
  try { assert.ok(cli.buildCliInvocation('claude', base, 'task', 'SYS', { workerTurn: true }).includes('--append-system-prompt'), 'opt-out keeps the old prompt'); } finally { delete process.env.AKRON_FULL_WORKER_PROMPT; }
  const planner = cli.buildCliInvocation('claude', base, 'plan', 'SYS', { workerTurn: 'planner' });
  assert.equal(planner[planner.indexOf('--tools') + 1], cli.CLAUDE_PLANNER_TOOLS);
  assert.doesNotMatch(cli.CLAUDE_PLANNER_TOOLS, /Write|Edit|Bash/);
  const normal = cli.buildCliInvocation('claude', base, 'hi there', 'SYS', {});
  assert.equal(normal.includes('--tools'), false, 'a normal turn keeps every tool');
});

test('Swarm marks workers, the planner and the review step', () => {
  const sw = read('electron', 'swarm.js');
  assert.match(sw, /workerTurn: true, \/\/ compact instructions and coding tools only/);
  assert.match(sw, /workerTurn: 'planner'/);
  assert.match(sw, /workerTurn: true, \/\/ the review step/);
  const l = require('./helpers/split-src').readSplit('electron/llm.js');
  // 1.7.38: the profile rules moved to tool-surface.js (same order, same result for workers).
  assert.match(read('electron', 'tool-surface.js'), /if \(opts\.workerTurn === true \|\| opts\.workerTurn === 'planner'\) return 'lean';/, 'API workers get the coding-core tool profile');
  assert.strictEqual(require('../electron/tool-surface').pickProfile({ opts: { workerTurn: true }, env: {} }), 'lean');
  assert.match(l, /surface\.pickProfile\(\{ opts, depth, isSmallContext, isMediumContext, poolMode, isLocalOllama/, 'the loop asks tool-surface.js');
  assert.match(l, /process\.env\.AKRON_FULL_WORKER_PROMPT !== '1'/, 'an escape hatch exists');
  const c = read('electron', 'cli-runner.js');
  assert.match(c, /const wantWarm = !leanTurn && !workerTurn/, 'a worker never reuses the full-tool warm process');
});

test('a small team job gets a mid-tier Supervisor; big or risky jobs keep a frontier one', () => {
  const sw = require('../electron/swarm');
  assert.equal(sw.isSmallTeamGoal('Use a team of two agents: one writes stats.py with mean() and median(), the other writes test_stats.py with 6 unittest cases.'), true);
  assert.equal(sw.isSmallTeamGoal('Build "Akron Clinic", a complete appointment-booking web app: a Node.js + Express + SQLite backend with a REST API, login with two roles, a responsive frontend, seed data, 30 tests and a README.'), false);
  assert.equal(sw.isSmallTeamGoal('Audit the auth flow for security holes'), false, 'security work keeps a frontier Supervisor');
  assert.equal(sw.isSmallTeamGoal('x '.repeat(400)), false, 'a long request is not small');
  assert.equal(sw.isSmallTeamGoal('write a and b', { smallTeam: false }), false);
  const src = read('electron', 'swarm.js');
  assert.match(src, /if \(!pinnedSupervisor && !plannerPool && isSmallTeamGoal\(goal, opts\)\)/, 'a pinned Supervisor or a Planner pool is never replaced');
  assert.match(src, /if \(smallPlan && !pinnedSupervisor && !plannerPool && !opts\.reviewPrompt\)/, 'small plans get a mid-tier reviewer');
  // Only accounts that passed the live check and are usable now can be picked.
  assert.match(src, /const ok = \(r\) => r && \(!gate \|\| typeof gate\.usable !== 'function' \|\| gate\.usable\(r\)\) && !isSignedOutRow\(r, swarmAccounts\);/);
  assert.equal(sw.isSmallTeamGoal('build a game'), false, 'short but unscoped: frontier Supervisor');
});
