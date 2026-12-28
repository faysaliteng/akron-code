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
// permission mode. Akron never passes app-server's --startup-sign-out. In Ask first / Accept edits the
// user is told at the start of the turn that Codex runs tools without asking (cli-runner cliNoAskNotice).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');
const { flattenConvo, planSessionTurn } = require('./cli-session-history');
const archive = require('./compaction-archive');
const cliErrors = require('./cli-errors');

const TTL_MS = Number(process.env.AKRON_CODEX_SESSION_TTL_MS) || 60 * 60 * 1000;
const MAX_SESSIONS = Number(process.env.AKRON_CODEX_SESSION_MAX) || 4;
const WARM_MS = Number(process.env.AKRON_CODEX_RESUME_WARM_MS) || 5 * 60 * 1000;
const START_TIMEOUT_MS = 30000;
const COMPACT_TIMEOUT_MS = Number(process.env.AKRON_CODEX_COMPACT_TIMEOUT_MS) || 180000;
const RPC_LINE_CAP = 8 * 1024 * 1024;
const sessions = new Map(); // convId -> session
// Hunt 58: one session start at a time per conversation, and starts in flight count toward MAX_SESSIONS. Two turns
// for one chat used to each start an app-server; the second replaced the first in the map and the first process
// was never disposed.
const startLocks = new Map(); // convId -> promise of the start in progress
let startsInFlight = 0;
async function acquireStart(id) {
  const prev = startLocks.get(id) || Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const chained = prev.then(() => mine);
  startLocks.set(id, chained);
  await prev;
  return () => { release(); if (startLocks.get(id) === chained) startLocks.delete(id); };
}

function sandboxFor(permissions) {
  const p = String(permissions || 'auto').toLowerCase();
  if (p === 'plan') return 'read-only';
  if (p === 'bypass') return 'danger-full-access';
  return 'workspace-write';
}

/**
 * Further folders of the project (extra-folders.js) for one turn: Codex may write there as in the project's own folder. They
 * can change while the thread lives, so they go with the turn, on top of what the thread said it may write.
 */
function foldersFor(sess, cwd, permissions) {
  const extra = require('./extra-folders');
  const dirs = extra.dirs(cwd); const now = dirs.join('\n'); const before = sess.folders;
  if (now === before && !dirs.length) return {};
  sess.folders = now;
  const out = {};
  if (now !== before && !(before === undefined && !dirs.length)) out.note = extra.line(cwd) || 'This project has no further folders any more.';
  if (sandboxFor(permissions) === 'workspace-write') {
    const own = sess.sandbox && sess.sandbox.type === 'workspaceWrite' ? sess.sandbox : { type: 'workspaceWrite', writableRoots: [], networkAccess: false };
    out.sandboxPolicy = { ...own, writableRoots: [...new Set([...(own.writableRoots || []), ...dirs])] };
  }
  return out;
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
    // Hunt 58: a temp file and a rename, so a crash mid-write never leaves a torn file (loadThreads would then
    // read {} and every chat would lose its resumable thread). The read-modify-write is synchronous, so saves in
    // this process cannot interleave.
    const tmp = `${threadsFile()}.${process.pid}.${require('crypto').randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
      fs.renameSync(tmp, threadsFile());
    } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
  } catch (_) {}
}
/** Hunt 44: a deleted chat's saved thread goes with it (ipc-features stopChatJobs). */
function forgetThread(convId) {
  const id = String(convId || '');
  try {
    const all = loadThreads();
    if (!id || !Object.prototype.hasOwnProperty.call(all, id)) return false;
    delete all[id];
    const tmp = `${threadsFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(tmp, threadsFile());
    return true;
  } catch (_) { return false; }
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
function createRpc(child, { lineCap = RPC_LINE_CAP } = {}) {
  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  let buf = '';
  let closed = false;
  const send = (obj) => { if (!closed) child.stdin.write(JSON.stringify(obj) + '\n'); };
  child.stdout.setEncoding('utf8');
  // Hunt 44: the buffer had no cap, so a newline-less flood grew it without bound. As in cli-runner's
  // stdout reader: buf[0..scanned) holds no newline; a pending line over 8 MB is dropped and the rest of
  // it skipped up to its newline.
  let scanned = 0;
  let skippingLine = false;
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n', scanned)) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      scanned = 0;
      if (skippingLine) { skippingLine = false; continue; }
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
    scanned = buf.length;
    if (buf.length > lineCap) {
      if (!skippingLine) { try { console.warn('[codex-app-server] dropped an oversized stdout line (over 8 MB without a newline)'); } catch (_) {} }
      skippingLine = true;
      buf = '';
      scanned = 0;
    } else if (skippingLine) {
      buf = '';
      scanned = 0;
    }
  });
  const failAll = (err) => { closed = true; for (const p of pending.values()) p.reject(err); pending.clear(); };
  child.once('exit', (code) => failAll(new Error(`codex app-server exited (${code})`)));
  child.once('error', (e) => failAll(e));
  return {
    request(method, params, timeoutMs = 0) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        if (closed) { reject(new Error('codex app-server has ended')); return; }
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

// Re-hunt 42: stop the app-server AND what it started (shell commands, dev servers, MCP servers),
// with SIGKILL for survivors; a bare child.kill('SIGTERM') left them all running.
function stopChild(child) {
  if (!child) return;
  try {
    if (child instanceof require('child_process').ChildProcess && Number(child.pid) > 0) { require('./lifecycle').killTree(child, { graceMs: 1500 }); return; }
  } catch (_) {}
  try { child.kill('SIGTERM'); } catch (_) {}
}
function dispose(convId, reason = 'disposed') {
  const s = sessions.get(convId);
  if (!s) return false;
  sessions.delete(convId);
  if (s.idleTimer) clearTimeout(s.idleTimer);
  stopChild(s.child);
  s.disposeReason = reason;
  return true;
}
function disposeAll(reason = 'shutdown') { for (const id of [...sessions.keys()]) dispose(id, reason); }

const abortError = (partialContent) => Object.assign(new Error('This operation was aborted'), { name: 'AbortError', ...(partialContent === undefined ? {} : { partialContent }) });
/** The answer to `promise`, or an AbortError as soon as the person presses Stop: a start or a compaction that hangs held the chat for 30 s and more. */
function orStop(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onStop = () => reject(abortError());
    if (signal.aborted) onStop(); else signal.addEventListener('abort', onStop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onStop));
  });
}

async function startProcess({ bin, env, cwd, spawnImpl, convId = '', signal = null }) {
  // convId: the bridge knows which Akron chat this Codex belongs to (approvals, folder; re-hunt 42).
  const child = (spawnImpl || nodeSpawn)(bin, ['app-server', ...require('./tool-bridge').codexMcpArgs(undefined, undefined, ['plan'], convId)], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  try { if (child && child.pid) require('./lifecycle').track(child, 'codex app-server'); } catch (_) {}
  if (child.stderr) child.stderr.on('data', () => {});
  if (child.stdin) child.stdin.on('error', () => {});
  const rpc = createRpc(child);
  try {
    await orStop(rpc.request('initialize', { clientInfo: { name: 'akron-code', title: 'Akron Code', version: '1' }, capabilities: null }, START_TIMEOUT_MS), signal);
    rpc.notify('initialized');
  } catch (e) {
    stopChild(child); // never leave an orphan app-server behind
    throw e;
  }
  return { child, rpc };
}

/**
 * Plan item 45: a thread that holds 60% (owner 12 Dec) of the model's window after a turn is compacted by Codex
 * itself (`thread/compact/start`) before the next turn, instead of mid-task at Codex's own limit.
 * Akron's record of the chat's turns is saved word for word first (compaction-archive.js); the next
 * turn tells the model where. The next turn waits for the compaction (bounded).
 */
function compactBetweenTurns(sess, { contextTokens, contextWindow, model }) {
  const rec = { at: Date.now(), contextTokens, contextWindow, ok: false, file: '', turnId: '', told: false };
  const seg = archive.archiveSince({ convId: sess.convId, messages: sess.history, model, contextTokens, contextWindow, trigger: 'Codex compaction between turns' });
  rec.file = seg ? seg.file : ''; rec.cut = !!(seg && seg.cut);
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
async function runTurn({ convId, bin, env, cwd, provider = {}, permissions = 'auto', systemPrompt = '', prompt = '', messages = [], images = [], emit = () => {}, onDelta = () => {}, signal = null, timeoutMs = 0, spawnImpl = null, onSignedOut = null }) {
  const id = String(convId || '');
  const model = String(provider.model || '').trim();
  const effort = String(provider.reasoningLevel || '').toLowerCase().replace(/^max$/, 'xhigh');
  const key = keyOf({ bin, cwd, model, permissions, effort });
  const incoming = flattenConvo(messages);
  let s;
  let text = '';
  let how = 'live';
  const releaseStart = await acquireStart(id);
  let counted = false;
  try {
  if (signal && signal.aborted) throw abortError(); // stopped while it waited for the start before it
  s = sessions.get(id);
  if (s && s.compacting) await orStop(Promise.race([s.compacting, new Promise((r) => { const t = setTimeout(r, COMPACT_TIMEOUT_MS); if (t.unref) t.unref(); })]), signal);
  if (s && (s.key !== key || s.rpc.closed || s.busy)) { dispose(id, s.busy ? 'busy' : 'config_changed'); s = null; }
  if (s) {
    const plan = planSessionTurn(s.history, incoming);
    if (plan.ok) text = plan.text; else { dispose(id, plan.reason); s = null; }
  }
  if (!s) {
    while (sessions.size + startsInFlight >= MAX_SESSIONS) {
      let victim = null;
      for (const c of sessions.values()) if (!c.busy && (!victim || c.lastUsedAt < victim.lastUsedAt)) victim = c;
      if (!victim) break;
      dispose(victim.convId, 'evicted');
    }
    let proc;
    startsInFlight++;
    counted = true;
    try { proc = await startProcess({ bin, env, cwd, spawnImpl, convId: id, signal }); } catch (e) { if (e.name === 'AbortError') throw e; throw Object.assign(new Error(`codex app-server: ${e.message}`), { fallbackToExec: true }); }
    const base = { model: model || null, cwd, approvalPolicy: 'never', sandbox: sandboxFor(permissions) };
    const resume = planThreadResume(id, { key, incoming });
    let threadId = ''; let sandbox = null;
    try {
      if (resume.ok) {
        const r = await orStop(proc.rpc.request('thread/resume', { threadId: resume.threadId, ...base, excludeTurns: true }, START_TIMEOUT_MS), signal);
        threadId = (r && r.thread && r.thread.id) || resume.threadId; sandbox = (r && r.sandbox) || null;
        text = resume.text;
        how = 'resumed';
      }
    } catch (_) { threadId = ''; }
    if (!threadId) {
      try {
        const r = await orStop(proc.rpc.request('thread/start', { ...base, developerInstructions: systemPrompt || null, ephemeral: false }, START_TIMEOUT_MS), signal);
        threadId = r && r.thread && r.thread.id; sandbox = (r && r.sandbox) || null;
      } catch (e) { stopChild(proc.child); if (e.name === 'AbortError') throw e; throw Object.assign(new Error(`codex app-server: ${e.message}`), { fallbackToExec: true }); }
      if (!threadId) { stopChild(proc.child); throw Object.assign(new Error('codex app-server started no thread'), { fallbackToExec: true }); }
      text = prompt;
      how = 'new';
    }
    s = { convId: id, key, child: proc.child, rpc: proc.rpc, threadId, history: [], busy: false, lastUsedAt: Date.now(), idleTimer: null, turns: 0, sandbox };
    // A new thread has the folders in its instructions; a resumed one may not know them yet.
    if (how === 'new' && require('./extra-folders').dirs(cwd).length === 0) s.folders = '';
    const sess = s;
    proc.child.once('exit', () => { if (sessions.get(id) === sess) sessions.delete(id); });
    sessions.set(id, s);
    startsInFlight--;
    counted = false;
  }
  if (how === 'resumed') { try { emit({ type: 'notice', text: 'Resumed this chat\'s Codex thread: only your new message was sent.' }); } catch (_) {} }
  // The thread was compacted after the last turn: say so once, and tell the model where the turns are.
  const comp = s.lastCompaction && !s.lastCompaction.told ? s.lastCompaction : null;
  if (comp) {
    comp.told = true;
    if (comp.ok) {
      const pct = comp.contextWindow ? Math.round((comp.contextTokens / comp.contextWindow) * 100) : 0;
      try { emit({ type: 'notice', text: `Codex compacted this chat's thread between turns${pct ? ` (it held ${pct}% of the model's window)` : ''}.${comp.file ? ` The earlier turns are saved ${comp.cut ? 'in part' : 'word for word'} in ${comp.file}.` : ''}` }); } catch (_) {}
      try { emit({ type: 'cli_compacted', cli: 'codex', contextTokens: comp.contextTokens, contextWindow: comp.contextWindow, file: comp.file }); } catch (_) {}
      text = `${archive.cliCompactionNote('Codex', comp.file, !!comp.cut)}\n\n${text}`;
    }
  }

  s.busy = true;
  if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
  } finally { if (counted) startsInFlight--; releaseStart(); } // end of the per-chat start lock (hunt 58)
  const sess = s;
  const state = { text: '', finalText: '', usage: null, model: model || 'codex', edited: new Set(), turnId: '', sawOutput: false, steps: 0, ctx: 0, window: 0 };
  // Only this turn's own session: a stopped turn whose Codex ended late closed the session of the message after it,
  // and that answer broke off with "The Codex process stopped before finishing".
  const drop = (why) => { if (sessions.get(id) === sess) dispose(id, why); };

  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      off();
      try { sess.child.off('exit', onExit); } catch (_) {}
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      sess.busy = false;
      sess.lastUsedAt = Date.now();
      if (err) {
        if (err.name === 'AbortError') { sess.history = []; drop('stopped'); } else drop('turn_failed');
        reject(err);
        return;
      }
      const reply = state.text || state.finalText;
      sess.history = reply.trim() ? [...incoming, { role: 'assistant', content: reply }] : [...incoming];
      sess.turns += 1;
      saveThread(id, { threadId: sess.threadId, key, cwd: path.resolve(String(cwd || '.')), at: Date.now(), history: sess.history });
      sess.idleTimer = setTimeout(() => drop('idle_ttl'), TTL_MS);
      if (sess.idleTimer.unref) sess.idleTimer.unref();
      resolve(value);
      if (state.window > 0 && state.ctx / state.window >= archive.CLI_COMPACT_RATIO && !sess.rpc.closed && sessions.get(id) === sess) {
        compactBetweenTurns(sess, { contextTokens: state.ctx, contextWindow: state.window, model: state.model });
      }
    };
    let heldCompleted = [];
    let turnIdUnknowable = false;
    const handleCompletedUnchecked = (h) => onEvent('turn/completed', h);
    const setTurnId = (tid) => {
      if (!tid || state.turnId) return;
      state.turnId = tid;
      const held = heldCompleted; heldCompleted = [];
      for (const h of held) onEvent('turn/completed', h);
    };
    const off = sess.rpc.on((method, p) => onEvent(method, p));
    function onEvent(method, p) {
      if (p.threadId && p.threadId !== sess.threadId) return;
      // Only this turn's events count: a compaction turn's late turn/completed (after its wait timed
      // out) must not end the next user turn with empty text.
      if (method === 'turn/started' && p.turn && p.turn.id) { setTurnId(p.turn.id); return; }
      const evTurn = method === 'turn/completed' ? (p.turn && p.turn.id) : (p.turnId || (p.item && p.item.turnId) || '');
      if (evTurn && state.turnId && evTurn !== state.turnId) return;
      if (method === 'turn/completed' && p.turn && p.turn.id && !state.turnId && !turnIdUnknowable) { if (!done) heldCompleted.push(p); return; }
      if (signal && signal.aborted && /Delta$|\/delta$/.test(method)) return; // Stop was pressed: no more words, while Codex takes its leave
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
        if (!/^(?:userMessage|agentMessage|reasoning)$/.test(it.type)) state.steps += 1;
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
        } else if (it.type === 'webSearch') {
          // Codex names the search only when it is over; the row stayed open and without its words.
          if (it.query) emit({ type: 'tool', id: it.id, name: 'WebSearch', args: { query: it.query } });
          emit({ type: 'toolResult', id: it.id, name: 'WebSearch', result: '', isError: false });
        } else if (it.type === 'mcpToolCall') emit({ type: 'toolResult', id: it.id, name: `mcp__${it.server}__${it.tool}`, result: JSON.stringify(it.result || it.error || '').slice(0, 20000), isError: Boolean(it.error) });
      } else if (method === 'turn/plan/updated' && Array.isArray(p.plan)) {
        require('./cli-runner').planEvent(emit, `plan-${p.turnId || 'turn'}-${(state.plans = (state.plans || 0) + 1)}`, p.plan.slice(0, 60));
      } else if (method === 'thread/tokenUsage/updated' && p.tokenUsage && p.tokenUsage.last) {
        const u = p.tokenUsage.last;
        state.ctx = Number(u.totalTokens) || ((Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0));
        state.window = Number(p.tokenUsage.modelContextWindow) || state.window;
        // Hunt 61: `last` is one model call; a turn is many (one per tool step), so a long turn was saved with
        // only its final call's tokens. `total` counts the whole thread: the turn is `total` minus what stood
        // before its first call. Codex counts the cached part inside inputTokens; Akron adds the two (Claude's
        // way), so the cached part is taken out here (it was counted twice).
        const n = (o, k) => Number(o && o[k]) || 0;
        const total = n(p.tokenUsage.total, 'totalTokens') >= n(u, 'totalTokens') ? p.tokenUsage.total : null;
        if (!state.usageBase || state.usageTurn !== p.turnId) {
          state.usageTurn = p.turnId;
          state.usageBase = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens'].map((k) => [k, Math.max(0, n(total, k) - n(u, k))]));
        }
        const spent = (k) => (total ? Math.max(n(u, k), n(total, k) - state.usageBase[k]) : n(u, k));
        const cached = Math.min(spent('cachedInputTokens'), spent('inputTokens'));
        state.usage = { input_tokens: spent('inputTokens') - cached, output_tokens: spent('outputTokens'), cache_read_input_tokens: cached, total_tokens: spent('totalTokens'), context_tokens: n(u, 'inputTokens') };
      } else if (method === 'account/rateLimits/updated') {
        try { require('./plan-usage').recordCodexSnapshot(p); } catch (_) {} // item 84: the plan's own figures
      } else if (method === 'error' && p.error && !p.willRetry) {
        state.error = p.error;
      } else if (method === 'turn/completed' && p.turn) {
        const t = p.turn;
        // Item 84: ask Codex for the plan's figures after every turn (its own request, no quota spent).
        sess.rpc.request('account/rateLimits/read', {}, 5000).then((r) => { try { require('./plan-usage').recordCodexSnapshot(r); } catch (_) {} }).catch(() => {});
        if (t.status === 'completed') {
          const content = state.text || state.finalText;
          if (state.usage) emit({ type: 'done_usage', usage: state.usage, model: state.model });
          finish(null, { role: 'assistant', content, tool_calls: [], cliHandledTools: true, cliEditedFiles: [...state.edited], finish_reason: 'stop', model: state.model, usage: state.usage || undefined, codexThread: { threadId: sess.threadId, how } });
        } else if (t.status === 'interrupted') {
          finish(abortError(state.text));
        } else {
          // A limit, a sign-in, a model this account does not have: said in words and marked, so the chat offers
          // the right thing and Auto goes on (it was raw JSON with no meaning).
          const e = (t.error && t.error.message ? t.error : state.error) || {};
          const said = cliErrors.plainError(e.message || 'Codex turn failed');
          const worked = Boolean(state.text.trim() || state.steps);
          const err = Object.assign(new Error(said.text), { partialContent: state.text, transient: Boolean(state.text) });
          cliErrors.classify(err, { kind: 'codex', status: said.status, info: e.codexErrorInfo, midTurn: worked, onSignedOut });
          err._canRetryWithoutModel = !worked && Boolean(model) && cliErrors.refusesModel(said.text, 'codex');
          finish(err);
        }
      }
    }
    // The process ended mid-turn (killed, crashed) before turn/completed: the turn failed, it did not
    // finish (5 Dec 2026, akron -p). Before turn/start answers, its own failure path (exec fallback) runs.
    function onExit(code, sig) {
      if (!state.turnId && !state.sawOutput) return;
      if (signal && signal.aborted) { finish(abortError(state.text)); return; }
      const err = new Error(`The Codex process stopped before finishing (${sig ? `signal ${sig}` : `exit code ${code}`})`);
      err.cliStopped = { signal: sig || '', code: code == null ? null : code };
      if (state.text && state.text.trim()) err.partialReply = state.text;
      finish(err);
    }
    try { sess.child.once('exit', onExit); } catch (_) {}
    const onAbort = () => {
      sess.rpc.request('turn/interrupt', { threadId: sess.threadId, turnId: state.turnId }, 5000).catch(() => {});
      setTimeout(() => finish(abortError(state.text)), 3000).unref?.();
    };
    if (signal) { if (signal.aborted) { onAbort(); } else signal.addEventListener('abort', onAbort, { once: true }); }
    // No limit given (an ordinary chat turn): the CLI watchdog's absolute limit, so a wedged app-server
    // that never sends turn/completed cannot leave the chat running for ever (re-hunt 43).
    if (!timeoutMs) { try { timeoutMs = require('./cli-watchdog').limitsFor(0, process.env, { kind: 'codex' }).absoluteMs; } catch (_) { timeoutMs = 0; } }
    if (timeoutMs) {
      timer = setTimeout(() => finish(Object.assign(new Error(`Codex did not finish within ${Math.round(timeoutMs / 1000)} s`), { partialContent: state.text, transient: true })), timeoutMs);
      if (timer.unref) timer.unref();
    }
    // The newest message's pictures go as pictures (plan item 45); earlier ones are path lines in the text.
    const { note, sandboxPolicy } = foldersFor(sess, cwd, permissions);
    const input = [{ type: 'text', text: note ? `${note}\n\n${text}` : text, text_elements: [] }, ...(Array.isArray(images) ? images : []).filter(Boolean).map((p) => ({ type: 'localImage', path: String(p) }))];
    sess.rpc.request('turn/start', { threadId: sess.threadId, input, ...(effort && ['low', 'medium', 'high', 'xhigh', 'minimal'].includes(effort) ? { effort } : {}), ...(sandboxPolicy ? { sandboxPolicy } : {}) }, START_TIMEOUT_MS)
      .then((r) => {
        if (r && r.turn && r.turn.id) setTurnId(r.turn.id);
        else { turnIdUnknowable = true; const held = heldCompleted; heldCompleted = []; for (const h of held) handleCompletedUnchecked(h); } // no id given: cannot compare, take it
      })
      .catch((e) => {
        if (!state.sawOutput) { done = true; off(); if (timer) clearTimeout(timer); sess.busy = false; drop('turn_start_failed'); reject(Object.assign(new Error(`codex app-server: ${e.message}`), { fallbackToExec: true })); }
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
    if (proc) stopChild(proc.child);
  }
}

function stats() {
  return { size: sessions.size, max: MAX_SESSIONS, entries: [...sessions.values()].map((s) => ({ convId: s.convId, threadId: s.threadId, turns: s.turns, busy: s.busy, idleMs: Date.now() - s.lastUsedAt })) };
}

module.exports = { _saveThread: saveThread, runTurn, compactBetweenTurns, listModels, dispose, disposeAll, stats, sandboxFor, keyOf, planThreadResume, forgetThread, threadsFile, createRpc, _sessions: sessions };
