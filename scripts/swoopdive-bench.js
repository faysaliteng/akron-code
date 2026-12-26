#!/usr/bin/env node
'use strict';
// SwoopDive timing report from a journal (default ~/.autobot/swoopdive/journal.jsonl, or AUTOBOT_HOME's).
//
//   node scripts/swoopdive-bench.js [journal.jsonl] [--json]
//
// Per run: speed, surface, turns, actions, end-to-end ms, time paused (the user's hand on the input), working
// time (end-to-end minus pauses), plan latency per tier (the model), look/action/settle ms, and the judge's time.
// The journal holds no typed text and no page or screen content, so the report never does either.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function journalPath(arg) {
  if (arg && !arg.startsWith('--')) return path.resolve(arg);
  const home = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(home, 'swoopdive', 'journal.jsonl');
}
function readRuns(file) {
  const runs = []; let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch (_) { continue; }
    const at = Number(e.at || e.t) || 0;
    if (e.kind === 'run_start') { cur = { runId: e.runId, task: String(e.task || '').slice(0, 70), speed: e.speed || 'deliberate', surface: e.surface || 'native', mode: e.mode, startedAt: at, plans: [], actions: [], looks: [], pauses: [], end: null }; runs.push(cur); continue; }
    if (!cur) continue;
    if (e.kind === 'plan') cur.plans.push({ tier: e.tier || 'main', ms: Number(e.ms) || 0, n: Array.isArray(e.commands) ? e.commands.length : 0, escalated: !!e.escalated });
    else if (e.kind === 'action') cur.actions.push({ ms: Number(e.ms) || 0, surface: e.surface || 'native' });
    else if (e.kind === 'see') cur.looks.push({ ms: Number(e.ms) || 0, elements: Number(e.elements) || 0 });
    else if (e.kind === 'pause') cur.pauses.push({ at, reason: e.reason, afterMs: 0 });
    else if (e.kind === 'resume') { const p = cur.pauses[cur.pauses.length - 1]; if (p && !p.afterMs) p.afterMs = Number(e.afterMs) || (at - p.at); }
    else if (e.kind === 'run_end') { cur.end = { status: e.status, ms: Number(e.ms) || (at - cur.startedAt), turns: e.turns, actions: e.actions, interrupts: e.interrupts, timing: e.timing || null }; cur = null; }
  }
  return runs;
}
const avg = (xs) => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;
function summarize(run) {
  const paused = run.pauses.reduce((a, p) => a + (p.afterMs || 0), 0);
  const byTier = {};
  for (const p of run.plans) { (byTier[p.tier] = byTier[p.tier] || []).push(p.ms); }
  const t = run.end && run.end.timing;
  return {
    runId: run.runId, task: run.task, speed: run.speed, surface: run.surface, status: run.end ? run.end.status : 'unfinished',
    turns: run.end ? run.end.turns : run.plans.length, actions: run.actions.length,
    endToEndMs: run.end ? run.end.ms : 0, pausedMs: paused, workingMs: run.end ? Math.max(0, run.end.ms - paused) : 0,
    planMs: Object.fromEntries(Object.entries(byTier).map(([k, v]) => [k, avg(v)])), escalations: run.plans.filter((p) => p.escalated).length,
    lookMs: avg(run.looks.map((l) => l.ms)), actionMs: avg(run.actions.map((a) => a.ms)),
    settleMs: t ? t.settleMs : null, judgeMs: t ? t.judgeMs : null, unchangedViews: t ? t.unchangedViews : null, reusedViews: t ? t.reusedViews : null,
    msPerAction: run.actions.length && run.end ? Math.round(Math.max(0, run.end.ms - paused) / run.actions.length) : null,
  };
}
function main() {
  const args = process.argv.slice(2);
  const file = journalPath(args[0]);
  if (!fs.existsSync(file)) { console.error(`No journal at ${file}`); process.exit(2); }
  const rows = readRuns(file).map(summarize);
  if (args.includes('--json')) { console.log(JSON.stringify(rows, null, 2)); return; }
  const pad = (s, n) => String(s == null ? '' : s).padEnd(n).slice(0, n);
  console.log(pad('speed', 10) + pad('surface', 8) + pad('status', 9) + pad('turns', 6) + pad('acts', 5) + pad('end-to-end', 11) + pad('paused', 8) + pad('working', 8) + pad('ms/act', 7) + pad('plan main', 10) + pad('plan fast', 10) + pad('look', 6) + pad('act', 5) + pad('settle', 7) + 'task');
  for (const r of rows) {
    console.log(pad(r.speed, 10) + pad(r.surface, 8) + pad(r.status, 9) + pad(r.turns, 6) + pad(r.actions, 5) + pad(r.endToEndMs + ' ms', 11) + pad(r.pausedMs, 8) + pad(r.workingMs, 8) + pad(r.msPerAction, 7) + pad(r.planMs.main || '', 10) + pad(r.planMs.fast || '', 10) + pad(r.lookMs, 6) + pad(r.actionMs, 5) + pad(r.settleMs == null ? '' : r.settleMs, 7) + r.task);
  }
  const done = rows.filter((r) => r.status === 'done');
  if (done.length) {
    console.log('');
    console.log(`${done.length} finished run(s): working time avg ${avg(done.map((r) => r.workingMs))} ms, per action avg ${avg(done.filter((r) => r.msPerAction).map((r) => r.msPerAction))} ms, plan (main) avg ${avg(done.filter((r) => r.planMs.main).map((r) => r.planMs.main))} ms, plan (fast) avg ${avg(done.filter((r) => r.planMs.fast).map((r) => r.planMs.fast))} ms, action avg ${avg(done.map((r) => r.actionMs))} ms`);
  }
}
if (require.main === module) main();
module.exports = { readRuns, summarize };
