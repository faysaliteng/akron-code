'use strict';
// ---- Swarm run state on disk: resume a stopped worker or a stopped swarm ------
//
// While a swarm runs, its plan, each worker's status, the worktree a stopped
// worker keeps, a short transcript of what that worker did, and the tail of the
// board are written to ~/.autobot/swarm-state/<run>.json. With it:
//   - a worker the user stopped (Stop on the Team & Routing board) can be resumed
//     from its transcript and its kept worktree, during the run or later;
//   - a whole swarm that was stopped (the stop button, "stop" in the chat, a
//     budget, an app restart) can be resumed from its saved plan: finished work
//     is kept, only the unfinished workers run, then the Supervisor merges.
//
// AKRON_SWARM_STATE_DIR moves the folder (tests). Under the test runner nothing is
// written unless that is set, so a test never writes into a real ~/.autobot.

const fs = require('fs');
const path = require('path');
const os = require('os');

const KEEP = 30;
const RESULT_MAX = 8000;
const TRANSCRIPT_MAX = 24000;
const BOARD_KEEP = 200;

function stateDir() {
  if (process.env.AKRON_SWARM_STATE_DIR) return process.env.AKRON_SWARM_STATE_DIR;
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'swarm-state');
}

function enabled() {
  return !(process.env.NODE_TEST_CONTEXT && !process.env.AKRON_SWARM_STATE_DIR);
}

const safeId = (id) => String(id || '').replace(/[^\w.-]/g, '_').slice(0, 80);
const fileOf = (id) => path.join(stateDir(), safeId(id) + '.json');

/** Write the state (atomically). Returns true when it was written. */
function save(state) {
  if (!enabled() || !state || !state.id) return false;
  try {
    const dir = stateDir();
    fs.mkdirSync(dir, { recursive: true });
    const tmp = fileOf(state.id) + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ ...state, savedAt: Date.now() }, null, 1));
    fs.renameSync(tmp, fileOf(state.id));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, t: (() => { try { return fs.statSync(path.join(dir, f)).mtimeMs; } catch (_) { return 0; } })() }))
      .sort((a, b) => b.t - a.t);
    for (const old of files.slice(KEEP)) { try { fs.rmSync(path.join(dir, old.f), { force: true }); } catch (_) {} }
    return true;
  } catch (_) { return false; }
}

function load(id) {
  try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch (_) { return null; }
}

function remove(id) {
  try { fs.rmSync(fileOf(id), { force: true }); return true; } catch (_) { return false; }
}

/** Tasks of a saved run that did not finish (what a resume would run). */
function unfinishedTasks(state, { includeKilled = false } = {}) {
  if (!state || !Array.isArray(state.tasks)) return [];
  const res = state.results || {};
  return state.tasks.filter((t) => {
    const r = res[t.id];
    if (!r) return true;
    if (r.status === 'done') return false;
    if (r.status === 'killed') return includeKilled;
    return true;
  });
}

/** Saved runs, newest first, with what a resume would do. */
function list() {
  const dir = stateDir();
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch (_) { return []; }
  const out = [];
  for (const f of names) {
    let s = null;
    try { s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { continue; }
    if (!s || !s.id) continue;
    const unfinished = unfinishedTasks(s);
    out.push({
      id: s.id, goal: s.goal || '', status: s.status || 'unknown', savedAt: s.savedAt || 0, cwd: s.cwd || '',
      tasks: (s.tasks || []).length,
      unfinished: unfinished.map((t) => ({ id: t.id, title: t.title, status: (s.results && s.results[t.id] && s.results[t.id].status) || 'not started' })),
      resumable: s.status !== 'running' && s.status !== 'done' && unfinished.length > 0,
      costUsd: s.costUsd || 0,
      chat: s.chat && s.chat.convId ? { convId: s.chat.convId, title: s.chat.title || '' } : null,
      resumeRequestedAt: (s.resumeRequest && Number(s.resumeRequest.at)) || 0, // a resume waiting in its chat's queue (swarm-resume.js)
    });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * A short running transcript of one worker's turn, built from its events (the
 * agent loop copies its messages, so a stopped turn's messages are not returned).
 */
function transcriptRecorder({ max = TRANSCRIPT_MAX } = {}) {
  const lines = [];
  let text = '';
  let size = 0;
  const push = (line) => {
    lines.push(line);
    size += line.length + 1;
    while (size > max && lines.length > 1) size -= lines.shift().length + 1;
  };
  const flushText = () => {
    const t = text.replace(/\s+\n/g, '\n').trim();
    if (t) push('ASSISTANT: ' + t.slice(-4000));
    text = '';
  };
  const short = (v, n) => {
    let s;
    try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch (_) { s = String(v); }
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  };
  return {
    see(evt) {
      if (!evt || typeof evt !== 'object') return;
      if (evt.type === 'delta' || evt.type === 'text') text += String(evt.text || evt.delta || '');
      else if (evt.type === 'tool') { flushText(); push(`TOOL ${evt.name || 'tool'}(${short(evt.args, 300)})`); }
      else if (evt.type === 'toolResult') push(`  → ${evt.isError ? 'ERROR ' : ''}${short(evt.result, 400)}`);
    },
    text() { flushText(); return lines.join('\n'); },
    /** Files the worker wrote or edited, from its tool calls (relative or absolute). */
    touched() {
      const out = new Set();
      for (const l of lines) {
        const m = /^TOOL (?:Write|Edit|MultiEdit|NotebookEdit|apply_patch|write_file|edit_file)\((.*)\)$/.exec(l);
        if (!m) continue;
        const fm = /"(?:file_path|path|notebook_path|filePath)"\s*:\s*"([^"]+)"/.exec(m[1]);
        if (fm) out.add(fm[1]);
      }
      return [...out];
    },
  };
}

/** The briefing a resumed worker gets: its earlier transcript and where its work is. */
function resumeBriefing({ transcript = '', result = '', worktree = null, reason = '' } = {}) {
  const where = worktree && worktree.branch
    ? `Your earlier changes are already in this folder (your git worktree, branch ${worktree.branch}); build on them.`
    : 'Any files you already wrote are still in the project folder; build on them.';
  return `YOU ARE RESUMING. You were stopped part-way through this subtask${reason ? ` (${reason})` : ''}. ${where}
Do not start over and do not redo finished steps: check what is on disk, then continue from where you stopped and finish the subtask.
${transcript ? `\nWHAT YOU DID BEFORE YOU WERE STOPPED (your earlier turn, oldest first):\n${String(transcript).slice(-TRANSCRIPT_MAX)}\n` : ''}${result && !transcript ? `\nYOUR EARLIER PARTIAL REPORT:\n${String(result).slice(0, 3000)}\n` : ''}`;
}

// The chat a swarm belongs to, saved with its state so a resume after an app restart runs in that chat
// (swarm-resume.js) with its tools, instead of on the default settings with the answer as an app notice.
// Only what names the model: never a key or token (the main process looks the key up again at resume).
const PROVIDER_FIELDS = ['baseURL', 'model', 'routingMode', 'oauthProvider', 'transport', 'name', 'label', 'contextWindow', 'reasoningLevel', 'id'];
function chatInfo({ convId = '', title = '', provider = null, swarm = false, permissionMode = '' } = {}) {
  const id = String(convId || '').slice(0, 200);
  if (!id || id === 'scratch') return null;
  const p = {};
  if (provider && typeof provider === 'object') {
    for (const k of PROVIDER_FIELDS) {
      const v = provider[k];
      if (typeof v === 'string' && v) p[k] = v.slice(0, 300);
      else if (typeof v === 'number' && Number.isFinite(v)) p[k] = v;
    }
  }
  return {
    convId: id,
    title: String(title || '').slice(0, 200),
    provider: Object.keys(p).length ? p : null,
    mode: { swarm: swarm === true, permissions: String(permissionMode || '').slice(0, 40) || 'auto' },
  };
}

/** A result row as it is saved (big fields capped). */
function packResult(r) {
  if (!r) return null;
  const out = {
    status: r.status, model: r.model || null, round: r.round || 0, ms: r.ms || 0,
    result: String(r.result || '').slice(0, RESULT_MAX),
  };
  if (r.worktree && r.worktree.branch && !r.worktree.merged) out.worktree = { path: r.worktree.path, branch: r.worktree.branch, gitRoot: r.worktree.gitRoot, baseHead: r.worktree.baseHead };
  // A worker that failed or hung: its files are on this branch, and a resume goes on from them.
  if (r.keptWorktree && r.keptWorktree.branch) out.keptWorktree = { path: r.keptWorktree.path, branch: r.keptWorktree.branch, gitRoot: r.keptWorktree.gitRoot, baseHead: r.keptWorktree.baseHead };
  if (r.transcript) out.transcript = String(r.transcript).slice(-TRANSCRIPT_MAX);
  if (r.report) out.report = r.report;
  if (r.verify) out.verify = r.verify;
  if (r.resumable) out.resumable = true;
  return out;
}

module.exports = { stateDir, enabled, save, load, remove, list, unfinishedTasks, transcriptRecorder, resumeBriefing, packResult, chatInfo, BOARD_KEEP };
