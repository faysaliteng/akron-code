'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core('swarm-routing'); if (why) { require('node:test').test('tracked-tasks (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
// Plan item 29 (study 02 §9.9): tracked tasks with statuses, owners and links; each team-run
// subtask is a tracked task on the "swarm" board.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tracked-tasks-'));
process.env.AUTOBOT_HOME = home;
process.env.AKRON_SWARM_RUNS_DIR = path.join(home, 'swarm-runs');
const tasks = require('../electron/tasks');
const routing = require('../electron/swarm-routing');
const parity = require('../electron/parity');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('links: kinds are checked, merged by kind+ref; a counts_for_completion link holds "done" until it is in', () => {
  assert.equal(tasks.ROOT, home, 'the board lives in the test folder');
  const c = tasks.createTask({ team_name: 'tt', subject: 'Ship the login fix', links: [{ kind: 'pr', ref: '#12', counts_for_completion: true }, { kind: 'bogus', ref: 'x' }] });
  assert.deepEqual(c.task.links, [{ kind: 'pr', ref: '#12', counts_for_completion: true }]);
  const u = tasks.updateTask({ team_name: 'tt', taskId: c.task.id, status: 'completed', addLinks: [{ kind: 'agent', ref: 'w1' }, { kind: 'pr', ref: '#12', label: 'login fix' }] });
  assert.equal(u.task.links.length, 2);
  assert.equal(u.task.links[0].label, 'login fix');
  assert.deepEqual(tasks.waitingOn(u.task).map((l) => l.ref), ['#12']);
  assert.match(tasks.formatTaskList({ team_name: 'tt' }), /done once #12 is in/);
  const d = tasks.updateTask({ team_name: 'tt', taskId: c.task.id, linkDone: '#12' });
  assert.deepEqual(tasks.waitingOn(d.task), []);
  assert.doesNotMatch(tasks.formatTaskList({ team_name: 'tt' }), /done once/);
});

test("statuses: the team's own, by category with descriptions; claiming and blockers still work", () => {
  const bad = tasks.setStatuses('kb', [{ id: 'review', category: 'in_progress' }]);
  assert.equal(bad.ok, false, 'needs a todo and a done status');
  const ok = tasks.setStatuses('kb', [
    { id: 'backlog', category: 'todo', description: 'Agreed, not started' },
    { id: 'review', category: 'in_progress', description: 'Waiting for a reviewer' },
    { id: 'shipped', category: 'done', description: 'Released' },
  ]);
  assert.equal(ok.ok, true);
  const a = tasks.createTask({ team_name: 'kb', subject: 'A' }).task;
  const b = tasks.createTask({ team_name: 'kb', subject: 'B', blockedBy: [a.id] }).task;
  const r = tasks.updateTask({ team_name: 'kb', taskId: a.id, status: 'review' });
  assert.equal(r.task.status, 'in_progress');
  assert.equal(r.task.statusId, 'review');
  assert.equal(tasks.updateTask({ team_name: 'kb', taskId: a.id, status: 'nope' }).ok, false);
  tasks.updateTask({ team_name: 'kb', taskId: a.id, status: 'shipped' });
  const l = tasks.listTasks({ team_name: 'kb' });
  assert.ok(l.claimable.includes(b.id), 'a "shipped" (done) blocker frees its dependents');
  assert.deepEqual(Object.fromEntries(l.statuses.map((s) => [s.id, s.task_count])), { backlog: 1, review: 0, shipped: 1 });
  assert.match(tasks.formatTaskList({ team_name: 'kb' }), /Statuses: backlog \(todo\) — Agreed, not started/);
  assert.equal(tasks.listTasks({ team_name: 'kb', status: 'shipped' }).tasks.length, 1);
});

test('tools: TeamCreate takes statuses; TaskCreate/TaskUpdate take links; TaskGet shows them', async () => {
  const out = await parity.HANDLERS.TeamCreate({ team_name: 'tools-team', statuses: [{ id: 'todo', category: 'todo' }, { id: 'done', category: 'done' }] }, {});
  assert.match(String(out), /Statuses: todo, done\./);
  const cr = await parity.HANDLERS.TaskCreate({ team_name: 'tools-team', subject: 'X', links: [{ kind: 'doc', ref: 'docs/spec.md' }] }, {});
  const id = /#(\d+)/.exec(String(cr))[1];
  const up = await parity.HANDLERS.TaskUpdate({ team_name: 'tools-team', taskId: id, status: 'done', addLinks: [{ kind: 'pr', ref: 'org/repo#5', counts_for_completion: true }] }, {});
  assert.match(String(up), /counts as done once org\/repo#5 is in/);
  assert.match(String(await parity.HANDLERS.TaskGet({ team_name: 'tools-team', taskId: id }, {})), /Links: doc:docs\/spec\.md, pr:org\/repo#5 \(proof, pending\)/);
});

test('a team run: every subtask becomes a tracked task with owner, status, links and the worker report', () => {
  const run = routing.startRun({ goal: 'Add a dark mode', supervisor: 'm' });
  const t = routing.upsertTask(run, '1', { title: 'Theme tokens', status: 'pending' });
  assert.ok(t.taskKey, 'the routing task carries its board key');
  routing.upsertTask(run, '1', { status: 'running', worker: 'theme-tokens' });
  let bt = tasks.getTask({ team_name: 'swarm', taskId: t.taskKey }).task;
  assert.equal(bt.status, 'in_progress');
  assert.equal(bt.owner, 'theme-tokens');
  assert.deepEqual(bt.links, [{ kind: 'agent', ref: 'theme-tokens' }]);
  assert.equal(bt.metadata.swarmTaskId, '1');
  routing.upsertTask(run, '1', { status: 'done', report: { files: 'src/theme.css', checks: 'npm test passed', blockers: 'none' }, branch: 'swm-theme' });
  bt = tasks.getTask({ team_name: 'swarm', taskId: t.taskKey }).task;
  assert.equal(bt.status, 'completed');
  assert.equal(bt.metadata.files, 'src/theme.css');
  assert.equal(bt.metadata.blockers, undefined, '"none" is not a blocker');
  assert.ok(bt.links.some((l) => l.kind === 'branch' && l.ref === 'swm-theme'));
  const t2 = routing.upsertTask(run, '2', { title: 'Toggle', status: 'pending' });
  routing.upsertTask(run, '2', { status: 'running', worker: 'toggle' });
  routing.upsertTask(run, '2', { status: 'error', error: 'model failed' });
  const b2 = tasks.getTask({ team_name: 'swarm', taskId: t2.taskKey }).task;
  assert.equal(b2.status, 'pending');
  assert.equal(b2.owner, null, 'a failed task is claimable again');
  assert.equal(b2.metadata.outcome, 'error');
  routing.finishRun(run);
});

test('wired: the plan event carries taskKey, the card shows it, old run tasks age out', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(sw, /taskKey: t\.taskKey \|\| undefined/);
  assert.match(sw, /status: 'running', attempts: round, error: '', skills: skills \|\| null, worker: workerName/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8'), /data-testid="mc-task-key"/);
  assert.ok(require('../electron/housekeeping').AGED_DIRS.some((d) => d.rel === path.join('tasks', 'swarm')));
});
