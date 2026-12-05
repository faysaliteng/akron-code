'use strict';
// Plan item 38: Codex keeps one long-lived `codex app-server` thread per conversation instead of a
// `codex exec` process per turn. The first turn starts a thread (Akron's instructions as developer
// instructions, the conversation so far as the first message); each later turn sends only the new
// message to the same thread. A thread Codex saved on disk is resumed with `thread/resume` after an
// Akron restart while the prompt cache is warm. Anything the thread cannot know about (another
// model, folder or permission mode, an edited or forked history) starts a fresh thread.
//
// Protocol: JSON-RPC 2.0, one JSON object per line on stdio (`codex app-server`, Codex CLI 0.173):
//   initialize → initialized; thread/start | thread/resume; turn/start; turn/interrupt.
//   Events: item/agentMessage/delta, item/reasoning/*Delta, item/started, item/completed,
//   thread/tokenUsage/updated, error, turn/completed.
//   Between turns (plan item 45): thread/compact/start → thread/compacted.
// Approvals stay off (approvalPolicy "never"), as with `codex exec`; the sandbox follows Akron's
// permission mode. Akron never passes app-server's --startup-sign-out.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');
const { flattenConvo, planSessionTurn } = require('./cli-session-history');
const archive = require('./compaction-archive');

const TTL_MS = Number(process.env.AKRON_CODEX_SESSION_TTL_MS) || 60 * 60 * 1000;
const MAX_SESSIONS = Number(process.env.AKRON_CODEX_SESSION_MAX) || 4;
const WARM_MS = Number(process.env.AKRON_CODEX_RESUME_WARM_MS) || 5 * 60 * 1000;
const START_TIMEOUT_MS = 30000;
const COMPACT_TIMEOUT_MS = Number(process.env.AKRON_CODEX_COMPACT_TIMEOUT_MS) || 180000;
const sessions = new Map(); // convId -> session

function sandboxFor(permissions) {
  const p = String(permissions || 'auto').toLowerCase();
  if (p === 'plan') return 'read-only';
  if (p === 'bypass') return 'danger-full-access';
  return 'workspace-write';
}

function keyOf({ bin, cwd, model, permissions, effort }) {
  return [String(bin || ''), path.resolve(String(cwd || '.')), String(model || ''), sandboxFor(permissions), String(effort || '')].join('|');
}

// ---- threads Codex saved, so a conversation resumes after an Akron restart ----
function threadsFile() { return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'codex-threads.json'); }
function loadThreads() { try { return JSON.parse(fs.readFileSync(threadsFile(), 'utf8')) || {}; } catch (_) { return {}; } }
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const compact = (h) => (h || []).map((m) => { const t = norm(m.content); return { role: m.role, content: t.length <= 320 ? t : `${t.slice(0, 160)} ${t.slice(-160)}` }; });
function saveThread(convId, rec) {
  try {
    const all = loadThreads();
    all[convId] = { ...rec, history: compact(rec.history) };
    const ids = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
    for (const id of ids.slice(200)) delete all[id];
    fs.mkdirSync(path.dirname(threadsFile()), { recursive: true });
    fs.writeFileSync(threadsFile(), JSON.stringify(all), { mode: 0o600 });
  } catch (_) {}
}
function planThreadResume(convId, { key, incoming, now = Date.now(), warmMs = WARM_MS }) {
  const r = loadThreads()[convId];
  if (!r || !r.threadId) return { ok: false, reason: 'no_thread' };
  if (r.key !== key) return { ok: false, reason: 'config_changed' };
  if (now - (r.at || 0) > warmMs) return { ok: false, reason: 'cache_cold' };
  const plan = planSessionTurn(r.history, incoming);
  return plan.ok ? { ok: true, threadId: r.threadId, text: plan.text } : { ok: false, reason: plan.reason };
}

// ---- JSON-RPC over the child's stdio ----
function createRpc(child) {
  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  let buf = '';
  let closed = false;
  const send = (obj) => { if (!closed) child.stdin.write(JSON.stringify(obj) + '\n'); };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line || line[0] !== '{') continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      if (msg.id != null && !msg.method && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(String(msg.error.message || 'Codex app-server error')), { rpcError: msg.error }));
        else p.resolve(msg.result);
      } else if (msg.method && msg.id != null) {
        // A request from Codex (an approval, a token refresh…): approvals are off, so answer no.
        const decline = /requestApproval$|Approval$/.test(msg.method) ? { result: { decision: 'decline' } } : { error: { code: -32601, message: `Akron does not handle ${msg.method}` } };
        send({ jsonrpc: '2.0', id: msg.id, ...decline });
      } else if (msg.method) {
        // A copy: a listener added while this message is delivered (the compaction after a turn,
        // plan item 45) must not receive the message that ended the turn.
        for (const fn of [...listeners]) { try { fn(msg.method, msg.params || {}); } catch (_) {} }
      }
    }
  });
  const failAll = (err) => { closed = true; for (const p of pending.values()) p.reject(err); pending.clear(); };
  child.once('exit', (code) => failAll(new Error(`codex app-server exited (${code})`)));
  child.once('error', (e) => failAll(e));
  return {
    request(method, params, timeoutMs = 0) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ jsonrpc: '2.0', id, method, params });
        if (timeoutMs) {
          const t = setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`codex app-server did not answer ${method}`)); } }, timeoutMs);
          if (t.unref) t.unref();
        }
      });
    },
    notify(method, params) { send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get closed() { return closed; },
  };
}

function dispose(convId, reason = 'disposed') {
  const s = sessions.get(convId);
  if (!s) return false;
  sessions.delete(convId);
  if (s.idleTimer) clearTimeout(s.idleTimer);
  try { s.child.kill('SIGTERM'); } catch (_) {}
  s.disposeReason = reason;
  return true;
}
function disposeAll(reason = 'shutdown') { for (const id of [...sessions.keys()]) dispose(id, reason); }

async function startProcess({ bin, env, cwd, spawnImpl }) {
  const child = (spawnImpl || nodeSpawn)(bin, ['app-server', ...require('./tool-bridge').codexMcpArgs()], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  if (child.stderr) child.stderr.on('data', () => {});
  if (child.stdin) child.stdin.on('error', () => {});
  const rpc = createRpc(child);
  await rpc.request('initialize', { clientInfo: { name: 'akron-code', title: 'Akron Code', version: '1' }, capabilities: null }, START_TIMEOUT_MS);
  rpc.notify('initialized');
  return { child, rpc };
}

/**
 * Plan item 45: a thread that holds 70% of the model's window after a turn is compacted by Codex
 * itself (`thread/compact/start`) before the next turn, instead of mid-task at Codex's own limit.
 * Akron's record of the chat's turns is saved word for word first (compaction-archive.js); the next
 * turn tells the model where. The next turn waits for the compaction (bounded).
 */
function compactBetweenTurns(sess, { contextTokens, contextWindow, model }) {
  const rec = { at: Date.now(), contextTokens, contextWindow, ok: false, file: '', turnId: '', told: false };
  const seg = archive.archiveSince({ convId: sess.convId, messages: sess.history, model, contextTokens, contextWindow, trigger: 'Codex compaction between turns' });
  rec.file = seg ? seg.file : '';
  sess.compacting = new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const done = (ok, why) => {
      if (settled) return;
      settled = true;
      off();
      if (timer) clearTimeout(timer);
      rec.ok = ok;
      rec.why = why || '';
      sess.lastCompaction = rec;
      sess.compacting = null;
      resolve(rec);
    };
    const off = sess.rpc.on((method, p) => {
      if (p.threadId && p.threadId !== sess.threadId) return;
      if (method === 'thread/compacted') done(true);
      else if (method === 'item/completed' && p.item && p.item.type === 'contextCompaction') done(true);
      else if (method === 'turn/started' && p.turn && !rec.turnId) rec.turnId = p.turn.id;
      else if (method === 'turn/completed' && p.turn && rec.turnId && p.turn.id === rec.turnId) done(p.turn.status === 'completed', p.turn.status);
    });
    timer = setTimeout(() => done(false, 'timeout'), COMPACT_TIMEOUT_MS);
    if (timer.unref) timer.unref();
    sess.rpc.request('thread/compact/start', { threadId: sess.threadId }, START_TIMEOUT_MS).catch((e) => done(false, (e && e.message) || 'refused'));
  });
  return sess.compacting;
}

/**
 * One turn on this conversation's Codex thread. Resolves like runCliTurn: { role, content, model,
 * usage, cliHandledTools, cliEditedFiles, finish_reason }. Throws { fallbackToExec: true } when the
 * app-server could not be started or did not answer before any output, so the caller uses exec.
 */
async function runTurn({ convId, bin, env, cwd, provider = {}, permissions = 'auto', systemPrompt = '', prompt = '', messages = [], images = [], emit = () => {}, onDelta = () => {}, signal = null, timeoutMs = 0, spawnImpl = null }) {
  const id = String(convId || '');
  const model = String(provider.model || '').trim();
  const effort = String(provider.reasoningLevel || '').toLowerCase();
  const key = keyOf({ bin, cwd, model, permissions, effort });
  const incoming = flattenConvo(messages);
  let s = sessions.get(id);
  let text = '';
  let how = 'live';

  if (s && s.compacting) await Promise.race([s.compacting, new Promise((r) => { const t = setTimeout(r, COMPACT_TIMEOUT_MS); if (t.unref) t.unref(); })]);
  if (s && (s.key !== key || s.rpc.closed || s.busy)) { dispose(id, s.busy ? 'busy' : 'config_changed'); s = null; }
  if (s) {
    const plan = planSessionTurn(s.history, incoming);
    if (plan.ok) text = plan.text; else { dispose(id, plan.reason); s = null; }
  }
  if (!s) {
    while (sessions.size >= MAX_SESSIONS) {
      let victim = null;
      for (const c of sessions.values()) if (!c.busy && (!victim || c.lastUsedAt < victim.lastUsedAt)) victim = c;
      if (!victim) break;
      dispose(victim.convId, 'evicted');
    }
    let proc;
    try { proc = await startProcess({ bin, env, cwd, spawnImpl }); } catch (e) { throw Object.assign(new Error(`codex app-server: ${e.message}`), { fallbackToExec: true }); }
    const base = { model: model || null, cwd, approvalPolicy: 'never', sandbox: sandboxFor(permissions) };
    const resume = planThreadResume(id, { key, incoming });
    let threadId = '';
    try {
      if (resume.ok) {
        const r = await proc.rpc.request('thread/resume', { threadId: resume.threadId, ...base, excludeTurns: true }, START_TIMEOUT_MS);
        threadId = (r && r.thread && r.thread.id) || resume.threadId;
        text = resume.text;
        how = 'resumed';
      }
    } catch (_) { threadId = ''; }
    if (!threadId) {
      try {
        const r = await proc.rpc.request('thread/start', { ...base, developerInstructions: systemPrompt || null, ephemeral: false }, START_TIMEOUT_MS);
        threadId = r && r.thread && r.thread.id;
      } catch (e) { try { proc.child.kill('SIGTERM'); } catch (_) {} throw Object.assign(new Error(`codex app-server: ${e.message}`), { fallbackToExec: true }); }
      if (!threadId) { try { proc.child.kill('SIGTERM'); } catch (_) {} throw Object.assign(new Error('codex app-server started no thread'), { fallbackToExec: true }); }
      text = prompt;
      how = 'new';
    }
    s = { convId: id, key, child: proc.child, rpc: proc.rpc, threadId, history: [], busy: false, lastUsedAt: Date.now(), idleTimer: null, turns: 0 };
    const sess = s;
    proc.child.once('exit', () => { if (sessions.get(id) === sess) sessions.delete(id); });
    sessions.set(id, s);
  }
  if (how === 'resumed') { try { emit({ type: 'notice', text: 'Resumed this chat\'s Codex thread after a restart: only your new message was sent.' }); } catch (_) {} }
  // The thread was compacted after the last turn: say so once, and tell the model where the turns are.
  const comp = s.lastCompaction && !s.lastCompaction.told ? s.lastCompaction : null;
  if (comp) {
    comp.told = true;
    if (comp.ok) {
      const pct = comp.contextWindow ? Math.round((comp.contextTokens / comp.contextWindow) * 100) : 0;
      try { emit({ type: 'notice', text: `Codex compacted this chat's thread between turns${pct ? ` (it held ${pct}% of the model's window)` : ''}.${comp.file ? ` The earlier turns are saved word for word in ${comp.file}.` : ''}` }); } catch (_) {}
      try { emit({ type: 'cli_compacted', cli: 'codex', contextTokens: comp.contextTokens, contextWindow: comp.contextWindow, file: comp.file }); } catch (_) {}
      text = `${archive.cliCompactionNote('Codex', comp.file)}\n\n${text}`;
    }
  }

  s.busy = true;
  if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
  const sess = s;
  const state = { text: '', finalText: '', usage: null, model: model || 'codex', edited: new Set(), turnId: '', sawOutput: false, ctx: 0, window: 0 };

  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      off();
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      sess.busy = false;
      sess.lastUsedAt = Date.now();
      if (err) {
        if (err.name === 'AbortError') { sess.history = []; dispose(id, 'stopped'); } else dispose(id, 'turn_failed');
        reject(err);
        return;
      }
      const reply = state.text || state.finalText;
      sess.history = reply.trim() ? [...incoming, { role: 'assistant', content: reply }] : [...incoming];
      sess.turns += 1;
      saveThread(id, { threadId: sess.threadId, key, at: Date.now(), history: sess.history });
      sess.idleTimer = setTimeout(() => dispose(id, 'idle_ttl'), TTL_MS);
      if (sess.idleTimer.unref) sess.idleTimer.unref();
      resolve(value);
      if (state.window > 0 && state.ctx / state.window >= archive.CLI_COMPACT_RATIO && !sess.rpc.closed && sessions.get(id) === sess) {
        compactBetweenTurns(sess, { contextTokens: state.ctx, contextWindow: state.window, model: state.model });
      }
    };
    const off = sess.rpc.on((method, p) => {
      if (p.threadId && p.threadId !== sess.threadId) return;
      if (method === 'item/agentMessage/delta' && p.delta) {
        state.sawOutput = true;
        state.text += p.delta;
        onDelta(p.delta, false);
        emit({ type: 'text', text: p.delta });
      } else if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && p.delta) {
        onDelta(p.delta, true);
        emit({ type: 'thinking', text: p.delta });
      } else if (method === 'item/started' && p.item) {
        const it = p.item;
        state.sawOutput = true;
        // A second message in the turn is a new paragraph: the reply read "…in one line.- `index.html`"
        // when Codex wrote a message, ran commands, then wrote the list (3 Dec 17:05).
        if (it.type === 'agentMessage' && state.text && !/\n\s*$/.test(state.text)) {
          state.text += '\n\n';
          onDelta('\n\n', false);
          emit({ type: 'text', text: '\n\n' });
        }
        if (it.type === 'commandExecution') {
          emit({ type: 'tool_use', id: it.id, name: 'Bash', args: { command: it.command } });
          emit({ type: 'tool', id: it.id, name: 'Bash', args: { command: it.command } });
        } else if (it.type === 'fileChange') {
          for (const c of it.changes || []) {
            const fp = path.isAbsolute(c.path) ? c.path : path.resolve(cwd, c.path);
            emit({ type: 'file_edit', path: fp, tool: 'Edit' });
          }
          // Item 92 F15 (5 Dec 2026): the chat draws a step from 'tool' (as for commands and every other CLI);
          // with 'tool_use' alone, Codex's edits, Akron tools and web searches never showed as steps.
          const changed = (it.changes || []).map((c) => c.path);
          const files = { files: changed, file_path: changed[0] || '' };
          emit({ type: 'tool_use', id: it.id, name: 'Edit', args: files });
          emit({ type: 'tool', id: it.id, name: 'Edit', args: files });
        } else if (it.type === 'mcpToolCall') {
          const name = `mcp__${it.server}__${it.tool}`;
          emit({ type: 'tool_use', id: it.id, name, args: it.arguments || {} });
          emit({ type: 'tool', id: it.id, name, args: it.arguments || {} });
        } else if (it.type === 'webSearch') {
          emit({ type: 'tool_use', id: it.id, name: 'WebSearch', args: { query: it.query || '' } });
          emit({ type: 'tool', id: it.id, name: 'WebSearch', args: { query: it.query || '' } });
        }
      } else if (method === 'item/completed' && p.item) {
        const it = p.item;
        if (it.type === 'agentMessage' && it.text) state.finalText = state.finalText ? `${state.finalText}\n\n${it.text}` : it.text;
        else if (it.type === 'commandExecution') emit({ type: 'toolResult', id: it.id, name: 'Bash', result: String(it.aggregatedOutput || '').slice(0, 20000), isError: it.exitCode != null && it.exitCode !== 0 });
        else if (it.type === 'fileChange') {
          for (const c of it.changes || []) state.edited.add(path.isAbsolute(c.path) ? c.path : path.resolve(cwd, c.path));
          emit({ type: 'toolResult', id: it.id, name: 'Edit', result: (it.changes || []).map((c) => `${c.kind && c.kind.type ? c.kind.type : 'update'} ${c.path}`).join('\n'), isError: it.status === 'failed' });
        } else if (it.type === 'mcpToolCall') emit({ type: 'toolResult', id: it.id, name: `mcp__${it.server}__${it.tool}`, result: JSON.stringify(it.result || it.error || '').slice(0, 20000), isError: Boolean(it.error) });
      } else if (method === 'thread/tokenUsage/updated' && p.tokenUsage && p.tokenUsage.last) {
        const u = p.tokenUsage.last;
        state.ctx = Number(u.totalTokens) || ((Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0));
        state.window = Number(p.tokenUsage.modelContextWindow) || state.window;
        state.usage = { input_tokens: Number(u.inputTokens) || 0, output_tokens: Number(u.outputTokens) || 0, cache_read_input_tokens: Number(u.cachedInputTokens) || 0, total_tokens: Number(u.totalTokens) || 0 };
      } else if (method === 'account/rateLimits/updated') {
        try { require('./plan-usage').recordCodexSnapshot(p); } catch (_) {} // item 84: the plan's own figures
      } else if (method === 'error' && p.error && !p.willRetry) {
        state.error = String(p.error.message || 'Codex error');
      } else if (method === 'turn/completed' && p.turn) {
        const t = p.turn;
        // Item 84: ask Codex for the plan's figures after every turn (its own request, no quota spent).
        sess.rpc.request('account/rateLimits/read', {}, 5000).then((r) => { try { require('./plan-usage').recordCodexSnapshot(r); } catch (_) {} }).catch(() => {});
        if (t.status === 'completed') {
          const content = state.text || state.finalText;
          if (state.usage) emit({ type: 'done_usage', usage: state.usage, model: state.model });
          finish(null, { role: 'assistant', content, tool_calls: [], cliHandledTools: true, cliEditedFiles: [...state.edited], finish_reason: 'stop', model: state.model, usage: state.usage || undefined, codexThread: { threadId: sess.threadId, how } });
        } else if (t.status === 'interrupted') {
          finish(Object.assign(new Error('This operation was aborted'), { name: 'AbortError', partialContent: state.text }));
        } else {
          const msg = (t.error && t.error.message) || state.error || 'Codex turn failed';
          finish(Object.assign(new Error(msg), { partialContent: state.text, transient: Boolean(state.text) }));
        }
      }
    });
    const onAbort = () => {
      sess.rpc.request('turn/interrupt', { threadId: sess.threadId, turnId: state.turnId }, 5000).catch(() => {});
      setTimeout(() => finish(Object.assign(new Error('This operation was aborted'), { name: 'AbortError', partialContent: state.text })), 3000).unref?.();
    };
    if (signal) { if (signal.aborted) { onAbort(); } else signal.addEventListener('abort', onAbort, { once: true }); }
    if (timeoutMs) {
      timer = setTimeout(() => finish(Object.assign(new Error(`Codex did not finish within ${Math.round(timeoutMs / 1000)} s`), { partialContent: state.text, transient: true })), timeoutMs);
      if (timer.unref) timer.unref();
    }
    // The newest message's pictures go as pictures (plan item 45); earlier ones are path lines in the text.
    const input = [{ type: 'text', text, text_elements: [] }, ...(Array.isArray(images) ? images : []).filter(Boolean).map((p) => ({ type: 'localImage', path: String(p) }))];
    sess.rpc.request('turn/start', { threadId: sess.threadId, input, ...(effort && ['low', 'medium', 'high', 'xhigh', 'minimal'].includes(effort) ? { effort } : {}) }, START_TIMEOUT_MS)
      .then((r) => { if (r && r.turn && r.turn.id) state.turnId = r.turn.id; })
      .catch((e) => {
        if (!state.sawOutput) { done = true; off(); if (timer) clearTimeout(timer); sess.busy = false; dispose(id, 'turn_start_failed'); reject(Object.assign(new Error(`codex app-server: ${e.message}`), { fallbackToExec: true })); }
        else finish(e);
      });
  });
}

/**
 * The models this Codex account can use, from Codex itself (`model/list`). Akron's built-in list
 * went stale: on 3 Dec it offered gpt-5-4 / gpt-5.4 / o3, and Codex with a ChatGPT account answered
 * "The 'gpt-5-4' model is not supported"; the account had GPT-6-Luna and GPT-5.6-Luna.
 */
async function listModels({ bin, env = process.env, cwd = os.tmpdir(), spawnImpl = null, timeoutMs = 20000 } = {}) {
  if (!bin) return [];
  let proc;
  try {
    proc = await startProcess({ bin, env, cwd, spawnImpl });
    const r = await proc.rpc.request('model/list', { includeHidden: false }, timeoutMs);
    const data = (r && Array.isArray(r.data)) ? r.data : [];
    return data.filter((m) => m && (m.id || m.model) && !m.hidden).map((m) => ({
      id: String(m.id || m.model),
      label: String(m.displayName || m.id || m.model),
      thinking: true,
      thinkingLevels: Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts.map((e) => (e && (e.reasoningEffort || e.effort)) || e).filter((e) => typeof e === 'string') : undefined,
      recommended: Boolean(m.isDefault),
    }));
  } catch (_) {
    return [];
  } finally {
    if (proc) { try { proc.child.kill('SIGTERM'); } catch (_) {} }
  }
}

function stats() {
  return { size: sessions.size, max: MAX_SESSIONS, entries: [...sessions.values()].map((s) => ({ convId: s.convId, threadId: s.threadId, turns: s.turns, busy: s.busy, idleMs: Date.now() - s.lastUsedAt })) };
}

module.exports = { runTurn, compactBetweenTurns, listModels, dispose, disposeAll, stats, sandboxFor, keyOf, planThreadResume, threadsFile, createRpc, _sessions: sessions };
