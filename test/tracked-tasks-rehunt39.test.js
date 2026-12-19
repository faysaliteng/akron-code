'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 39: round 38's claim guard ("already owned by X") silently dropped the swarm mirror's reassignment of a
// retried subtask to another worker; the mirror is the board's authoritative writer, so it overrides the guard.
const test = require('node:test');
const assert = require('node:assert/strict');
const tracked = require('../electron/tracked-tasks');
const tasks = require('../electron/tasks');

test('a retried swarm subtask moves to the new worker on the board', () => {
  const run = { id: 'run-r39', goal: 'g' };
  const t = { id: 's1', title: 'Subtask one' };
  const id = tracked.mirror(run, t, { status: 'running', worker: 'worker-A' });
  assert.ok(id);
  tracked.mirror(run, t, { status: 'running', worker: 'worker-B' });
  const got = tasks.getTask({ team_name: tracked.TEAM, taskId: id });
  const task = got.task || got;
  assert.equal(task.owner, 'worker-B');
});

test('a teammate claim still cannot take over another owner without force', () => {
  const r = tasks.createTask({ team_name: 'r39-team', subject: 'x' });
  const id = r.task.id;
  assert.equal(tasks.updateTask({ team_name: 'r39-team', taskId: id, owner: 'A' }).ok, true);
  assert.equal(tasks.updateTask({ team_name: 'r39-team', taskId: id, owner: 'B' }).ok, false);
});
