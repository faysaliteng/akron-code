'use strict';
// Plan item 29 (study 02 §9.9): every team-run subtask is a tracked task on the task board
// (team "swarm"), so it outlives the run: its owner (the worker), its status, links to the
// worker and its branch, and what the worker reported (files, checks, blockers). Called from
// swarm-routing.upsertTask, which sees every state change of a run's tasks.

const TEAM = 'swarm';
const keys = new Map(); // `${runId}:${taskId}` -> board task id

function mirror(run, t, patch = {}) {
  if (!run || !t) return '';
  let tasks;
  try { tasks = require('./tasks'); } catch (_) { return ''; }
  const k = `${run.id}:${t.id}`;
  let id = keys.get(k) || '';
  try {
    if (!id) {
      const r = tasks.createTask({
        team_name: TEAM,
        subject: String(t.title || `Task ${t.id}`).slice(0, 160),
        description: run.goal ? `Part of: ${String(run.goal).slice(0, 400)}` : '',
        metadata: { runId: run.id, swarmTaskId: String(t.id), ...(t.helper ? { helper: true } : {}) },
      });
      if (!r.ok) return '';
      id = r.task.id;
      keys.set(k, id);
    }
    const up = { team_name: TEAM, taskId: id };
    const st = patch.status;
    if (st === 'running') {
      up.status = 'in_progress';
      // The swarm mirror is the board's authoritative writer, not a competing teammate: a retry on another worker reassigns.
      if (patch.worker) { up.owner = String(patch.worker); up.force = true; up.addLinks = [{ kind: 'agent', ref: String(patch.worker) }]; }
    } else if (st === 'done') {
      up.status = 'completed';
      const meta = { outcome: 'done' };
      if (patch.report) {
        if (patch.report.files) meta.files = String(patch.report.files).slice(0, 600);
        if (patch.report.checks) meta.checks = String(patch.report.checks).slice(0, 600);
        if (patch.report.blockers && !/^(none|no|-|n\/a)\.?$/i.test(String(patch.report.blockers).trim())) meta.blockers = String(patch.report.blockers).slice(0, 600);
      }
      up.metadata = meta;
      if (patch.branch) up.addLinks = [{ kind: 'branch', ref: String(patch.branch) }];
    } else if (st === 'error' || st === 'killed' || st === 'stopped') {
      up.status = 'pending';
      up.owner = null;
      up.metadata = { outcome: st, ...(patch.error ? { error: String(patch.error).slice(0, 300) } : {}) };
    } else if (st && st !== 'pending') {
      return id;
    } else {
      return id;
    }
    tasks.updateTask(up);
  } catch (_) {}
  return id;
}

function forget(runId) {
  for (const k of [...keys.keys()]) if (k.startsWith(`${runId}:`)) keys.delete(k);
}

module.exports = { mirror, forget, TEAM, _keys: keys };
