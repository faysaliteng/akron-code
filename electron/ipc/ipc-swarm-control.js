'use strict';
/**
 * IPC for the Team & Routing board's Stop / Resume buttons (electron/swarm-control.js,
 * electron/swarm-state.js). Registered from ipc-features-2.js so main.js stays under
 * its line cap.
 *
 *   list              saved swarm runs that can be resumed (also after a restart)
 *   stop    runId taskId    stop one worker of a running swarm (worktree + transcript kept)
 *   resume  runId taskId    resume one stopped worker; when its swarm is no longer
 *                           running, the saved swarm is resumed for that worker only
 *   resume-run stateId      resume a whole stopped swarm from its saved plan
 *   discard stateId         forget a saved run and remove the worktrees it kept
 *
 * A resume of a run that is not live goes to the chat the swarm belongs to (its state
 * names it: swarm-state.js chatInfo): a message is queued there and the chat's normal
 * turn runs the resume with that chat's model, permissions and MCP tools, so progress
 * and the final answer appear in the chat (swarm-resume.js). Only when that chat no
 * longer exists (or an older saved run names none) is it launched here: with the
 * launcher the last Swarm tool call of this app session left, else with the saved
 * model (or the settings' models); its notices and final answer arrive as app notices.
 */

module.exports = function registerSwarmControlIpc(ctx) {
  const { ipcMain, BrowserWindow, store, runAgent, hydrateProvider, oneLine, sessionDb } = ctx;
  const swarmControl = require('../swarm-control');
  const swarmState = require('../swarm-state');
  const swarmResume = require('../swarm-resume');
  const err = (e) => (typeof oneLine === 'function' ? oneLine(e) : String((e && e.message) || e));
  const hostRuns = new Map(); // stateId -> AbortController of a resume launched from here

  const toAll = (channel, payload) => {
    let wins = [];
    try { wins = BrowserWindow.getAllWindows(); } catch (_) {}
    for (const w of wins) {
      try { if (w && !w.isDestroyed()) w.webContents.send(channel, payload); } catch (_) {}
    }
  };
  const notice = (text) => { if (text) toAll('akron:notice', String(text).slice(0, 600)); };

  // Does the chat still exist? (No session store wired: cannot tell, so the chat path is not taken.)
  // A chat in "Recently deleted" does not: getConversation() still returns its saved copy, and a resume
  // queued for it would wait in a chat the window no longer shows (the board then hid Resume for a day).
  async function chatExists(convId) {
    if (!convId || !sessionDb) return false;
    try {
      if (typeof sessionDb.conversationExists === 'function') return Boolean(await sessionDb.conversationExists(String(convId)));
      if (typeof sessionDb.getConversation !== 'function') return false;
      const conv = await sessionDb.getConversation(String(convId));
      return Boolean(conv && !conv.deletedAt);
    } catch (_) { return false; }
  }

  // The window that pressed Resume gets the queued message (one window only: two would send it twice).
  function chatWindow(sender) {
    if (sender && typeof sender.send === 'function' && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed())) return sender;
    let wins = [];
    try { wins = BrowserWindow.getAllWindows(); } catch (_) {}
    const w = wins.find((x) => x && !x.isDestroyed() && x.webContents);
    return w ? w.webContents : null;
  }

  async function hostLauncher(state) {
    let provider = null;
    let orchestrator = null;
    try {
      const settings = store.getSettings() || {};
      // The swarm's own model when its state saved one (its key comes from the settings, never the state file).
      const saved = swarmResume.savedProvider(state && state.chat, settings);
      const base = saved || settings.provider || null;
      provider = base ? await hydrateProvider(base) : null;
    } catch (_) { provider = null; }
    try {
      orchestrator = typeof store.getOrchestrator === 'function' ? store.getOrchestrator() : null;
      if (orchestrator) orchestrator = (await require('../orch-hydrate').hydrateOrchestrator(orchestrator, hydrateProvider)).orch;
    } catch (_) {}
    if (!provider && !orchestrator) throw new Error('No model is set up: open Settings and pick a model, then resume.');
    let builtinToolNames;
    try { builtinToolNames = require('../tools').toolDefinitions.map((t) => t.name); } catch (_) {}
    const ra = (o) => runAgent({ hydrateProvider, ...o });
    return (state, o = {}) => require('../swarm').swarm(state.goal, {
      runAgent: ra,
      provider,
      orchestrator,
      cwd: state.cwd || undefined,
      emit: o.emit,
      signal: o.signal,
      resume: state,
      resumeTasks: o.onlyTasks,
      critique: !(state.opts && state.opts.critique === false),
      worktreeIsolation: (state.opts && state.opts.worktreeIsolation) || undefined,
      budget: (state.opts && state.opts.budget) || undefined,
      concurrency: Math.min(Number(state.opts && state.opts.concurrency) || 4, 8),
      maxSteps: Number(state.opts && state.opts.maxSteps) || 0,
      swarmAutoCommit: !!(state.opts && state.opts.swarmAutoCommit),
      filterConnectedCli: true,
      allowTrivialFastPath: false,
      builtinToolNames,
      // Round 14: the stricter of the swarm's saved mode and the user's current mode, never a looser one.
      permissionMode: swarmControl.stricterPermissionMode(state && state.chat && state.chat.mode && state.chat.mode.permissions, (() => { try { return (store.getSettings() || {}).permissionMode; } catch (_) { return undefined; } })()),
    });
  }

  // Hunt 53 fix: the state id is reserved in hostRuns before the first await (chatExists / hostLauncher), so two
  // quick Resume clicks cannot both pass the "still running" check and start the same swarm twice on the same
  // worktrees (or arm its chat twice). The reservation is released on every path that does not start a run.
  async function launchResume(stateId, onlyTasks, sender) {
    const state = swarmState.load(stateId);
    if (!state) return { ok: false, error: 'This swarm has no saved state to resume from.' };
    if (swarmControl.liveByState(stateId) || hostRuns.has(stateId)) return { ok: false, error: 'This swarm is still running.' };
    const ac = new AbortController();
    hostRuns.set(stateId, ac);
    let started = false;
    try {
      const r = await launchReserved(stateId, state, onlyTasks, sender, ac);
      started = Boolean(r && r.ok && r.started && !r.queued);
      return r;
    } finally {
      if (!started && hostRuns.get(stateId) === ac) hostRuns.delete(stateId);
    }
  }

  async function launchReserved(stateId, state, onlyTasks, sender, ac) {
    if (!swarmState.unfinishedTasks(state, { includeKilled: Boolean(onlyTasks) }).length) return { ok: false, error: 'Every worker of this swarm finished; there is nothing to resume.' };
    if (swarmResume.pending(state)) return { ok: true, queued: true, convId: state.chat && state.chat.convId, text: 'This resume is already waiting in its chat.' };
    // Its chat still exists: the resume runs there, as that chat's next turn (swarm-resume.js).
    const convId = state.chat && state.chat.convId;
    const win = convId ? chatWindow(sender) : null;
    if (convId && win && await chatExists(convId)) {
      const armed = swarmResume.arm(stateId, onlyTasks);
      if (!armed.ok) return armed;
      try {
        win.send('autobot:event', { convId: armed.convId, type: 'task-notification', taskId: armed.taskId, label: 'Swarm', status: 'resume', text: armed.text });
      } catch (e) {
        swarmResume.disarm(stateId);
        return { ok: false, error: err(e) };
      }
      return { ok: true, started: true, queued: true, convId: armed.convId, text: 'Resuming the swarm in its chat: it runs there with that chat\'s model and tools.' };
    }
    if (state.resumeRequest) swarmResume.disarm(stateId); // its chat is gone: an old request can never be claimed
    let launcher = swarmControl.getLauncher(state);
    if (!launcher) {
      try { launcher = await hostLauncher(state); } catch (e) { return { ok: false, error: err(e) }; }
    }
    if (ac.signal.aborted) return { ok: false, error: 'The resume was stopped before it started.' };
    const emit = (evt) => { if (evt && evt.type === 'notice') notice(evt.text); };
    Promise.resolve()
      .then(() => launcher(state, { onlyTasks: onlyTasks && onlyTasks.length ? onlyTasks : undefined, emit, signal: ac.signal }))
      .then((out) => {
        const ans = out && out.answer ? String(out.answer).replace(/\s+/g, ' ').trim() : '';
        notice(`Resumed Swarm finished${ans ? ': ' + ans.slice(0, 400) : '.'}`);
      })
      .catch((e) => { if (!ac.signal.aborted) notice('Resumed Swarm stopped: ' + err(e)); })
      .finally(() => { if (hostRuns.get(stateId) === ac) hostRuns.delete(stateId); });
    return { ok: true, started: true, text: onlyTasks && onlyTasks.length ? 'Resuming the worker; its swarm merges and reviews when it finishes.' : 'Resuming the swarm from its saved plan.' };
  }

  ipcMain.handle('autobot:swarmControl', async (_e, payload = {}) => {
    try {
      const p = payload && typeof payload === 'object' ? payload : {};
      const action = String(p.action || '');
      const runId = String(p.runId || '').slice(0, 120);
      const taskId = String(p.taskId || '').slice(0, 120);
      const stateId = String(p.stateId || p.runId || '').slice(0, 120);
      if (action === 'list') {
        const runs = swarmState.list().map((r) => {
          const live = Boolean(swarmControl.liveByState(r.id)) || hostRuns.has(r.id);
          // A run saved as running that is not live was cut off (the app quit): resumable.
          const queued = !live && swarmResume.pending({ resumeRequest: { at: r.resumeRequestedAt } });
          return { ...r, live, queued, resumable: !live && !queued && r.unfinished.length > 0 && r.status !== 'done' };
        });
        return { ok: true, runs };
      }
      if (action === 'stop') {
        if (hostRuns.has(stateId) && !taskId) { try { hostRuns.get(stateId).abort(); } catch (_) {} return { ok: true, text: 'Stopping the resumed swarm.' }; }
        return await swarmControl.control(runId, taskId, 'stop');
      }
      if (action === 'resume') {
        if (swarmControl.isLive(runId)) return await swarmControl.control(runId, taskId, 'resume');
        return await launchResume(stateId, taskId ? [taskId] : null, _e && _e.sender);
      }
      if (action === 'resume-run') return await launchResume(stateId, null, _e && _e.sender);
      if (action === 'discard') {
        if (swarmControl.liveByState(stateId) || hostRuns.has(stateId)) return { ok: false, error: 'This swarm is still running.' };
        const state = swarmState.load(stateId);
        if (state && state.results) {
          const { discardWorktree } = require('../swarm');
          for (const r of Object.values(state.results)) {
            if (r && r.worktree && r.worktree.gitRoot) { try { await discardWorktree(r.worktree.gitRoot, r.worktree.path, r.worktree.branch); } catch (_) {} }
          }
        }
        swarmState.remove(stateId);
        return { ok: true, text: 'Forgot the saved swarm and removed the worktrees it kept.' };
      }
      return { ok: false, error: `Unknown action "${action}".` };
    } catch (e) {
      return { ok: false, error: err(e) };
    }
  });
};
