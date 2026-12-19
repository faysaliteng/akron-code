'use strict';
// ---- Resume a stopped swarm in its own chat -----------------------------------
//
// Before: after an app restart, Resume on the Team & Routing board ran the saved
// swarm on the default settings, without the chat's MCP tools, and its answer
// arrived as an app notice. Now the swarm's state names its chat (swarm-state.js
// chatInfo: chat id, model and mode, never a key), and a resume goes through that
// chat's normal turn:
//
//   1. the board's Resume calls arm(): the request is written into the saved
//      state (so it survives another restart) and a message is queued in the
//      chat (the same 'task-notification' queue a background agent uses: sent at
//      once when the chat is idle, after the current reply when it is busy);
//   2. that message starts an ordinary turn (autobot:run → agent loop) with the
//      chat's model, permissions and MCP tools;
//   3. the agent loop sees the message is an armed resume (claim()) and runs the
//      Swarm tool with { resume } itself (no model call to decide it), so the
//      swarm's progress and final answer appear in that chat.
//
// When the chat no longer exists, ipc-swarm-control.js keeps the old path (a
// launcher, answer as an app notice), now with the saved model when it has one.

const swarmState = require('./swarm-state');

const TTL_MS = 24 * 3600 * 1000; // a queued resume that was never sent is forgotten after a day
const MARK = 'swarm run ';

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** Is a resume of this saved state waiting in its chat? */
function pending(state, now = Date.now()) {
  const at = state && state.resumeRequest && Number(state.resumeRequest.at);
  return Boolean(at && now - at < TTL_MS);
}

/** The message the chat receives (the user sees it; the marker line is how the loop recognises it). */
function requestText(state, onlyTasks) {
  const only = Array.isArray(onlyTasks) && onlyTasks.length ? new Set(onlyTasks.map(String)) : null;
  const left = swarmState.unfinishedTasks(state, { includeKilled: Boolean(only) }).filter((t) => !only || only.has(String(t.id)));
  const names = left.slice(0, 6).map((t) => clip(t.title || t.id, 60)).join(', ') + (left.length > 6 ? `, and ${left.length - 6} more` : '');
  const what = only
    ? `Resume the stopped worker${left.length === 1 ? '' : 's'} ${names || [...only].join(', ')}; the swarm then merges and reviews.`
    : `${left.length} unfinished worker${left.length === 1 ? '' : 's'} continue${left.length === 1 ? 's' : ''}${names ? ': ' + names : ''}. Finished work is kept.`;
  return `[Resume the stopped Swarm (${MARK}${state.id})]\n\nGoal: ${clip(state.goal, 400)}\n${what}`;
}

/**
 * Arm a resume of saved state `stateId` in its chat. Returns { ok, convId, taskId, text } or { ok: false, error }.
 * `save` and `load` are injectable for tests.
 */
function arm(stateId, onlyTasks, { now = Date.now(), load = swarmState.load, save = swarmState.save } = {}) {
  const state = load(stateId);
  if (!state) return { ok: false, error: 'This swarm has no saved state to resume from.' };
  const convId = state.chat && state.chat.convId;
  if (!convId) return { ok: false, error: 'This swarm does not name its chat.' };
  const tasks = Array.isArray(onlyTasks) && onlyTasks.length ? onlyTasks.map(String).slice(0, 50) : null;
  const next = { ...state, resumeRequest: { at: now, onlyTasks: tasks } };
  if (!save(next)) return { ok: false, error: 'Could not save the resume request.' };
  return { ok: true, convId, taskId: 'swarm-resume:' + state.id, text: requestText(state, tasks) };
}

/** Drop a queued request (the user discarded the swarm, or the chat is gone). */
function disarm(stateId, { load = swarmState.load, save = swarmState.save } = {}) {
  const state = load(stateId);
  if (!state || !state.resumeRequest) return false;
  const next = { ...state };
  delete next.resumeRequest;
  return save(next);
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n');
    return '';
  }
  return '';
}

/**
 * Called by the agent loop at the start of a top-level turn of chat `convId`. When the turn's message is an
 * armed resume of a swarm that belongs to this chat, the request is used up and { stateId, onlyTasks } comes
 * back; anything else (a user who typed the same words, an expired or other chat's request) gives null.
 */
function claim(convId, messages, { now = Date.now(), load = swarmState.load, save = swarmState.save } = {}) {
  const id = String(convId || '');
  if (!id) return null;
  const text = lastUserText(messages);
  if (!text || !text.includes(MARK)) return null;
  const m = /\[Resume the stopped Swarm \(swarm run ([\w.-]{1,120})\)\]/.exec(text);
  if (!m) return null;
  const state = load(m[1]);
  if (!state || !state.chat || state.chat.convId !== id || !pending(state, now)) return null;
  const onlyTasks = Array.isArray(state.resumeRequest.onlyTasks) && state.resumeRequest.onlyTasks.length ? state.resumeRequest.onlyTasks.map(String) : undefined;
  const next = { ...state };
  delete next.resumeRequest;
  save(next);
  return { stateId: String(state.id), onlyTasks };
}

const normBase = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/^(https?:\/\/)localhost\b/i, '$1127.0.0.1').toLowerCase();

/**
 * The saved chat model as a provider for the fallback path (chat gone): the key is looked up in the
 * settings (the active provider when it is the same endpoint, else the per-endpoint key map). Null when
 * nothing was saved.
 */
function savedProvider(chat, settings) {
  const saved = chat && chat.provider;
  if (!saved || (!saved.baseURL && !saved.oauthProvider && !saved.transport)) return null;
  const s = settings || {};
  const active = s.provider && typeof s.provider === 'object' ? s.provider : null;
  const base = normBase(saved.baseURL);
  if (active && base && normBase(active.baseURL) === base && String(active.oauthProvider || '') === String(saved.oauthProvider || '')) {
    return { ...active, ...saved };
  }
  const keys = s.providerKeys && typeof s.providerKeys === 'object' ? s.providerKeys : {};
  let apiKey = '';
  for (const [k, v] of Object.entries(keys)) if (base && normBase(k) === base && typeof v === 'string' && v.trim()) { apiKey = v.trim(); break; }
  return { ...saved, ...(apiKey ? { apiKey } : {}) };
}

module.exports = { arm, disarm, claim, pending, requestText, savedProvider, lastUserText, TTL_MS };
