'use strict';
// ---- Swarm control: the user's Stop / Resume for one worker -------------------
//
// A running swarm registers itself here under its run id (the Team & Routing
// board's run id) with two handlers: stop one worker (its turn is aborted, its
// worktree and partial transcript are kept) and resume one stopped worker. The
// board's buttons reach these through IPC (ipc/ipc-swarm-control.js).
//
// A run that is no longer live is resumed from its saved state (swarm-state.js)
// by a launcher: the last Swarm tool call in this app session leaves one (it
// knows the chat's models and tools); after an app restart the IPC layer builds
// one from the saved settings.

const live = new Map(); // runId -> { stateId, stopWorker, resumeWorker, stopRun }
// Launchers are keyed by chat: one global slot let Resume on chat A's board run with chat B's provider, tools and
// permission mode. '' is the unkeyed slot (a caller that has no chat; the IPC layer never fills it).
const launchers = new Map(); // convId | '' -> async (savedState, { onlyTasks }) -> swarm summary
const MAX_LAUNCHERS = 24;

function register(runId, api = {}) {
  if (!runId) return () => {};
  live.set(String(runId), { ...api });
  return () => { if (live.get(String(runId)) && live.get(String(runId)).stopWorker === api.stopWorker) live.delete(String(runId)); };
}

function unregister(runId) { live.delete(String(runId)); }

function isLive(runId) { return live.has(String(runId || '')); }

/** The live run that saves into `stateId` (a resumed run has a new board id). */
function liveByState(stateId) {
  for (const [id, api] of live) if (api.stateId === stateId || id === stateId) return id;
  return null;
}

/** action: 'stop' | 'resume' for one worker of a live run. → { ok, text|error } */
async function control(runId, taskId, action) {
  const api = live.get(String(runId || ''));
  if (!api) return { ok: false, live: false, error: 'This swarm is not running any more.' };
  const fn = action === 'stop' ? api.stopWorker : action === 'resume' ? api.resumeWorker : action === 'stop-run' ? api.stopRun : null;
  if (typeof fn !== 'function') return { ok: false, live: true, error: `Unknown action "${action}".` };
  try {
    const r = await fn(String(taskId || ''));
    return r && typeof r === 'object' ? { live: true, ...r } : { ok: true, live: true, text: String(r || '') };
  } catch (e) {
    return { ok: false, live: true, error: String((e && e.message) || e) };
  }
}

/** Registers the launcher of one chat (key = its convId). Without a key it fills the unkeyed slot. */
function setLauncher(fn, key = '') {
  const k = String(key || '');
  launchers.delete(k);
  if (typeof fn !== 'function') return;
  launchers.set(k, fn);
  while (launchers.size > MAX_LAUNCHERS) launchers.delete(launchers.keys().next().value);
}
/**
 * The launcher for a saved swarm: the one of ITS chat, else the unkeyed slot, else null (the caller then
 * builds one from the swarm's own saved settings). Never another chat's launcher.
 */
function getLauncher(state) {
  const convId = state && state.chat && state.chat.convId ? String(state.chat.convId) : '';
  if (convId && launchers.has(convId)) return launchers.get(convId);
  return launchers.get('') || null;
}

// Strictest first. A resume that runs without its chat must not be more permissive than the saved or the
// current mode, so it takes the stricter of the two.
const MODE_STRICTNESS = ['plan', 'ask', 'default', 'acceptEdits', 'auto', 'bypass', 'bypassPermissions'];
function stricterPermissionMode(a, b) {
  // A saved mode Akron does not know (`dontAsk`, a newer name) is not "no mode": it becomes Ask, so the
  // resume can never take a more permissive known one (bypass) instead. Only a missing mode defers to the other.
  const known = (m) => (m == null || m === '' || MODE_STRICTNESS.includes(String(m)) ? m : 'ask');
  a = known(a); b = known(b);
  const rank = (m) => { const i = MODE_STRICTNESS.indexOf(String(m || '')); return i < 0 ? -1 : i; };
  const ra = rank(a); const rb = rank(b);
  if (ra < 0 && rb < 0) return 'ask'; // neither is a known mode: ask rather than guess
  if (ra < 0) return String(b);
  if (rb < 0) return String(a);
  return ra <= rb ? String(a) : String(b);
}

function _reset() { live.clear(); launchers.clear(); }

module.exports = { register, unregister, isLive, liveByState, control, setLauncher, getLauncher, stricterPermissionMode, _reset };
