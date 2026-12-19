'use strict';
// Tasks handed to the Akron Server (roadmap Phase 7, part 2): "hand it over and close the lid".
//
// The whole agent loop runs here, on the server, with the provider keys the app sent (server-vault)
// and the permission profile chosen at submit (server-permissions). Every task lives on disk:
//
//   <dataDir>/server-tasks/<id>/task.json     the task, its status and its result
//   <dataDir>/server-tasks/<id>/events.jsonl  what happened, in order (text, tool calls, refusals)
//
// so a restart, a closed laptop or a dropped connection loses nothing: the app reads the result the
// next time it is online and marks it collected. When a task ends the server itself sends the
// "finished" alert through the push channels the app gave it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const cc = require('./cloud-crypto');
const perms = require('./server-permissions');

const DEFAULT_MAX_STEPS = 60;
const HARD_MAX_STEPS = 1000;
const MAX_PROMPT = 100_000;
const MAX_EVENTS_READ = 2000;
const KEEP_TASKS = 300;
// Repository clones (<workspace>/akron-tasks/<id>) of finished tasks kept on disk, newest first (hunt 58: they
// were never deleted, so a server that took repo tasks filled its disk). AKRON_SERVER_KEEP_CLONES changes it.
const KEEP_CLONES_DEFAULT = 20;
const DONE = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
// Why a running task's AbortController fired: the user's Cancel, or the server shutting down.
const ABORT_CANCEL = 'akron:cancel';
const ABORT_STOP = 'akron:server-stop';
const STOP_NOTE = '(Stopped after {steps} steps: the step limit of this server task. Hand it over again with a follow-up to continue.)';

function clampInt(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

function stepLimitFromEnv(env = process.env) {
  return clampInt(env.AKRON_SERVER_MAX_STEPS, 1, HARD_MAX_STEPS, DEFAULT_MAX_STEPS);
}

function newId() { return 'tsk_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex'); }
const validId = (id) => /^tsk_[a-z0-9]{6,40}$/.test(String(id || ''));

function writeAtomic(fp, obj) {
  const tmp = `${fp}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
}

function validRepoUrl(u) {
  const s = String(u || '').trim();
  if (!s || s.length > 400 || s.startsWith('-') || /\s/.test(s)) return false;
  return /^https:\/\/[^/]+\/.+/.test(s) || /^ssh:\/\/[^/]+\/.+/.test(s) || /^git@[\w.-]+:[\w./~-]+$/.test(s);
}
const validBranch = (b) => /^[\w][\w./-]{0,99}$/.test(String(b || '')) && !String(b).includes('..');

function lastAssistantText(history) {
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (!m || m.role !== 'assistant') continue;
    if (typeof m.content === 'string' && m.content.trim()) return m.content;
    if (Array.isArray(m.content)) {
      const t = m.content.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join('');
      if (t.trim()) return t;
    }
  }
  return '';
}

/** The provider for a task: a key the app sent, else env keys, else the server's own Akron settings. */
async function defaultResolveRuntime(task, { vault, env = process.env } = {}) {
  const rows = vault ? vault.providers() : [];
  let row = null;
  if (task.keyId) row = rows.find((r) => r.id === task.keyId) || null;
  if (!row && task.model) row = rows.find((r) => r.model && r.model === task.model) || null;
  if (!row && rows.length) row = rows[0];
  if (!row && env.AKRON_PROVIDER_API_KEY && env.AKRON_PROVIDER_BASE_URL) {
    row = { id: 'env', name: 'Server environment', baseURL: env.AKRON_PROVIDER_BASE_URL, model: env.AKRON_PROVIDER_MODEL || '', apiKey: env.AKRON_PROVIDER_API_KEY };
  }
  if (row) {
    const provider = { name: row.name, baseURL: row.baseURL, apiKey: row.apiKey, model: task.model || row.model, supportsTools: true };
    return { provider, orchestrator: null, oauthAccounts: [], ollamaModels: [], autoRouterConfig: null, hydrateProvider: async (p) => p, source: row.id };
  }
  const rt = await require('./provider-hydrate').resolveRuntimeForTurn({ modelOverride: task.model || '' });
  return { ...rt, source: 'server-settings' };
}

function createTaskRunner({
  dataDir,
  workspaceRoot,
  vault = null,
  token = '',
  stepLimit = stepLimitFromEnv(),
  concurrency = clampInt(process.env.AKRON_SERVER_CONCURRENCY, 1, 8, 2),
  runAgentImpl = null,
  resolveRuntime = null,
  push = null,
  gitClone = null,
  now = () => Date.now(),
  keepClones: keepClonesOpt = null,
} = {}) {
  if (!dataDir) throw new Error('createTaskRunner needs a dataDir');
  const root = path.join(dataDir, 'server-tasks');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const wsRoot = path.resolve(workspaceRoot || process.cwd());
  const limit = clampInt(stepLimit, 1, HARD_MAX_STEPS, DEFAULT_MAX_STEPS);
  const queue = [];
  const running = new Map(); // id -> { ac, promise }
  const subscribers = new Map(); // id -> Set<fn>
  const waiters = new Map(); // id -> [resolve]
  let stopped = false;

  const dirOf = (id) => path.join(root, id);
  const cloneDirOf = (id) => path.join(wsRoot, 'akron-tasks', id);
  const keepClones = clampInt(keepClonesOpt != null ? keepClonesOpt : process.env.AKRON_SERVER_KEEP_CLONES, 1, KEEP_TASKS, KEEP_CLONES_DEFAULT);
  const taskFile = (id) => path.join(dirOf(id), 'task.json');
  const eventsFile = (id) => path.join(dirOf(id), 'events.jsonl');

  function read(id) {
    if (!validId(id)) return null;
    try { return JSON.parse(fs.readFileSync(taskFile(id), 'utf8')); } catch (_) { return null; }
  }
  function save(t) { writeAtomic(taskFile(t.id), t); return t; }
  function patch(id, p) {
    const t = read(id);
    if (!t) return null;
    return save({ ...t, ...p });
  }

  function secretsList() {
    const s = [];
    try { if (vault) s.push(...vault.secrets()); } catch (_) {}
    if (token) s.push(token);
    return s;
  }

  function appendEvent(id, evt, secrets) {
    const t = read(id);
    if (!t) return;
    const seq = (t.eventCount || 0) + 1;
    const clean = JSON.parse(cc.redact(JSON.stringify({ ...evt, seq, ts: now() }), secrets));
    fs.appendFileSync(eventsFile(id), JSON.stringify(clean) + '\n', { mode: 0o600 });
    save({ ...t, eventCount: seq });
    for (const fn of subscribers.get(id) || []) { try { fn(clean); } catch (_) {} }
  }

  function publicTask(t) {
    if (!t) return null;
    const { prompt, history, ...rest } = t;
    return { ...rest, promptPreview: String(prompt || '').slice(0, 200) };
  }

  /** Where the task works: a folder under the workspace, or a fresh clone of a repository. */
  function resolveCwd(input) {
    const raw = String(input.cwd || '').trim();
    if (!raw) return wsRoot;
    const abs = path.resolve(wsRoot, raw);
    let real = abs;
    try { real = fs.realpathSync(abs); } catch (_) { throw new Error(`The folder ${raw} does not exist on the server.`); }
    let realRoot = wsRoot;
    try { realRoot = fs.realpathSync(wsRoot); } catch (_) {}
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error('The folder must be inside the server workspace.');
    if (!fs.statSync(real).isDirectory()) throw new Error(`${raw} is not a folder.`);
    return real;
  }

  const cloneImpl = gitClone || ((url, branch, dest) => new Promise((resolve, reject) => {
    const args = ['-c', 'protocol.ext.allow=never', 'clone', '--depth', '50'];
    if (branch) args.push('--branch', branch);
    args.push('--', url, dest);
    execFile('git', args, { timeout: 5 * 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, _o, stderr) => {
      if (err) reject(new Error('git clone failed: ' + String(stderr || err.message).split('\n').filter(Boolean).slice(-1)[0]));
      else resolve();
    });
  }));

  function submit(input = {}) {
    if (stopped) return { ok: false, error: 'The server is stopping.' };
    const prompt = String(input.prompt || '').trim();
    if (!prompt) return { ok: false, error: 'A task needs a prompt.' };
    if (prompt.length > MAX_PROMPT) return { ok: false, error: 'The prompt is too long.' };
    const repo = String(input.repo || '').trim();
    const branch = String(input.branch || '').trim();
    if (repo && !validRepoUrl(repo)) return { ok: false, error: 'The repository must be an https://, ssh:// or git@host: address.' };
    if (branch && !validBranch(branch)) return { ok: false, error: 'That branch name is not valid.' };
    let cwd = '';
    if (!repo) {
      try { cwd = resolveCwd(input); } catch (e) { return { ok: false, error: e.message }; }
    }
    const id = newId();
    fs.mkdirSync(dirOf(id), { recursive: true, mode: 0o700 });
    const t = save({
      id,
      status: 'queued',
      origin: input.origin === 'schedule' ? 'schedule' : 'app',
      title: String(input.title || prompt.split('\n')[0]).slice(0, 120),
      prompt,
      history: Array.isArray(input.history) ? input.history.slice(-40).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 20000) })) : [],
      chatId: String(input.chatId || '').slice(0, 200),
      scheduleId: String(input.scheduleId || '').slice(0, 120),
      cwd,
      repo,
      branch,
      model: String(input.model || '').slice(0, 160),
      keyId: String(input.keyId || '').slice(0, 64),
      permissions: perms.normalize(input.permissions),
      maxSteps: clampInt(input.maxSteps, 1, limit, limit),
      notify: input.notify !== false,
      createdAt: now(),
      startedAt: null,
      finishedAt: null,
      durationMs: 0,
      result: null,
      error: null,
      collected: false,
      eventCount: 0,
    });
    fs.writeFileSync(eventsFile(id), '', { mode: 0o600 });
    appendEvent(id, { type: 'status', status: 'queued' }, []);
    queue.push(id);
    pump();
    return { ok: true, task: publicTask(t) };
  }

  function pump() {
    while (!stopped && running.size < concurrency && queue.length) {
      const id = queue.shift();
      const ac = new AbortController();
      const promise = execute(id, ac).catch(() => {}).finally(() => {
        running.delete(id);
        for (const r of waiters.get(id) || []) { try { r(read(id)); } catch (_) {} }
        waiters.delete(id);
        pump();
      });
      running.set(id, { ac, promise });
    }
  }

  async function execute(id, ac) {
    let t = read(id);
    if (!t || t.status !== 'queued') return;
    const secrets = secretsList();
    const startedAt = now();
    t = patch(id, { status: 'running', startedAt });
    appendEvent(id, { type: 'status', status: 'running' }, secrets);
    let text = '';
    let pending = '';
    let flushTimer = null;
    let toolCount = 0;
    let usedModel = t.model || '';
    let fatal = null;
    const flush = () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (pending) { appendEvent(id, { type: 'text', text: pending }, secrets); pending = ''; }
    };
    const run = perms.forRun(t.permissions);
    // Every refusal goes into the task log as it happens, whichever lock caught it: approveTool (a
    // command off the list, a tool that still reached it), or the agent loop's own allowlist, which
    // refuses a tool that was never offered before approveTool is asked (that one used to be missing
    // from the log and from deniedCount, so the log showed the call as if it had run).
    const deniedByApprove = [];
    const logDenied = (d) => appendEvent(id, { type: 'denied', tool: d.tool, reason: d.reason }, secrets);
    const approveTool = async (name, args) => {
      const before = run.denied.length;
      const verdict = await run.approveTool(name, args);
      for (const d of run.denied.slice(before)) { deniedByApprove.push(d.tool); logDenied(d); }
      return verdict;
    };
    try {
      let cwd = t.cwd || wsRoot;
      if (t.repo) {
        const dest = cloneDirOf(id);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        appendEvent(id, { type: 'notice', text: `Cloning ${t.repo}${t.branch ? ` (${t.branch})` : ''}` }, secrets);
        await cloneImpl(t.repo, t.branch, dest);
        cwd = dest;
        patch(id, { cwd });
      }
      const runtime = await (resolveRuntime || ((task) => defaultResolveRuntime(task, { vault })))(t);
      if (!runtime || !runtime.provider) throw new Error('No model is set up on the server. Send a provider key from the app (Settings → Environments → Your server).');
      usedModel = (runtime.provider && runtime.provider.model) || usedModel;
      appendEvent(id, { type: 'notice', text: `Model: ${usedModel || 'default'} · ${perms.describe(t.permissions)} · up to ${t.maxSteps} steps` }, secrets);
      const runner = runAgentImpl || require('./llm').runAgent;
      const messages = [...(t.history || []), { role: 'user', content: t.prompt }];
      const history = await runner({
        provider: runtime.provider,
        orchestrator: runtime.orchestrator,
        messages,
        cwd,
        maxSteps: t.maxSteps,
        permissionMode: 'auto',
        toolAllow: run.toolAllow,
        approveTool,
        signal: ac.signal,
        stopNote: STOP_NOTE,
        convId: t.chatId || id,
        hydrateProvider: runtime.hydrateProvider,
        oauthAccounts: runtime.oauthAccounts,
        ollamaModels: runtime.ollamaModels,
        autoRouterConfig: runtime.autoRouterConfig,
        systemSuffix: `<server_task>\nYou are running unattended on the user's Akron Server, in ${cwd}. Nobody can answer questions until the task ends: make reasonable choices, finish the work, and end with a short report of what you did and what is left. Allowed: ${perms.describe(t.permissions)}.\n</server_task>`,
        turnStart: true,
        emit: (evt) => {
          if (!evt || typeof evt !== 'object') return;
          if (evt.type === 'delta' && evt.text) {
            text += evt.text;
            pending += evt.text;
            if (pending.length > 2000) flush();
            else if (!flushTimer) { flushTimer = setTimeout(flush, 400); if (flushTimer.unref) flushTimer.unref(); }
          } else if (evt.type === 'tool_start' || (evt.type === 'tool' && evt.name)) {
            flush();
            toolCount++;
            text = '';
            const a = evt.args || {};
            const target = String(a.command || a.path || a.file_path || a.pattern || a.query || a.url || '').slice(0, 200);
            appendEvent(id, { type: 'tool', name: evt.name, target }, secrets);
          } else if (evt.type === 'toolResult' && evt.isError && evt.name && !run.toolAllow.has(evt.name)) {
            const seen = deniedByApprove.indexOf(evt.name);
            if (seen >= 0) deniedByApprove.splice(seen, 1);
            else { const d = { tool: String(evt.name), reason: 'not allowed for this task' }; run.denied.push(d); logDenied(d); }
          } else if (evt.type === 'route' && evt.model) {
            usedModel = evt.model;
          } else if (evt.type === 'limit') {
            flush();
            appendEvent(id, { type: 'notice', text: `Stopped after ${evt.steps} steps (the task's step limit).` }, secrets);
          } else if (evt.type === 'error' && evt.message) {
            fatal = new Error(String(evt.message));
          }
        },
      });
      flush();
      const finalText = lastAssistantText(history) || text;
      if (ac.signal.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
      if (fatal && !finalText.trim()) throw fatal;
      const finishedAt = now();
      const result = { text: cc.redact(finalText, secrets).slice(0, 200_000), model: usedModel, toolCount, deniedCount: run.denied.length };
      patch(id, { status: 'succeeded', finishedAt, durationMs: finishedAt - startedAt, result });
      appendEvent(id, { type: 'done', status: 'succeeded' }, secrets);
    } catch (err) {
      flush();
      const finishedAt = now();
      // A server shutdown (restart, update, `docker compose up -d`) is not the user's Cancel: the
      // task is marked interrupted with the reason, the way recover() marks one cut off by a crash.
      // It used to end up "cancelled", so the chat told the user they had cancelled it.
      const interrupted = ac.signal.aborted && ac.signal.reason === ABORT_STOP;
      const cancelled = !interrupted && (Boolean(err && err.cancelled) || ac.signal.aborted);
      const message = interrupted
        ? 'The server stopped while this task was running (a restart or an update). Send it again to finish it.'
        : cc.redact(String((err && err.message) || err), secrets).slice(0, 2000);
      patch(id, {
        status: interrupted ? 'interrupted' : cancelled ? 'cancelled' : 'failed',
        finishedAt,
        durationMs: finishedAt - startedAt,
        error: cancelled ? null : message,
        result: text ? { text: cc.redact(text, secrets).slice(0, 200_000), model: usedModel, toolCount, deniedCount: run.denied.length } : null,
      });
      appendEvent(id, { type: 'done', status: interrupted ? 'interrupted' : cancelled ? 'cancelled' : 'failed', error: cancelled ? undefined : message }, secrets);
    }
    // The process is going away: no alert that could hold up the shutdown.
    if (!(ac.signal.aborted && ac.signal.reason === ABORT_STOP)) await notifyFinished(read(id));
    prune();
  }

  async function notifyFinished(t) {
    if (!t || !t.notify || t.status === 'cancelled') return null;
    try {
      const cfg = vault ? vault.pushConfig() : null;
      const pushMod = push || require('./push-channels');
      const alertMod = require('./run-finish-alert');
      const ok = t.status === 'succeeded';
      const alert = alertMod.buildFinishAlert({ title: t.title, ok, elapsedMs: t.durationMs, summary: ok ? (t.result && t.result.text) : t.error, source: t.origin === 'schedule' ? 'automation' : 'chat' });
      alert.title = `Akron Server · ${ok ? 'Finished' : 'Failed'}`;
      const opts = { ...alert };
      if (cfg) opts.config = { ...cfg, enabled: true };
      else opts.storePath = path.join(dataDir, 'push-channels.json');
      const r = await pushMod.sendPushAlert(opts);
      return r;
    } catch (_) { return null; }
  }

  /** A clone folder some queued or running task still works in (a follow-up can name it as its folder). */
  function cloneInUse(dir, tasks) {
    return tasks.some((t) => t && !DONE.has(t.status) && t.cwd && (path.resolve(t.cwd) === dir || path.resolve(t.cwd).startsWith(dir + path.sep)));
  }
  function removeClone(id, tasks) {
    const dir = cloneDirOf(id);
    try {
      if (!fs.existsSync(dir) || cloneInUse(dir, tasks)) return false;
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (_) { return false; }
  }
  function prune() {
    try {
      const ids = fs.readdirSync(root).filter(validId).sort();
      const tasks = ids.map((id) => read(id));
      // Clones: only the newest `keepClones` finished tasks keep theirs.
      let kept = 0;
      for (let i = ids.length - 1; i >= 0; i--) {
        const t = tasks[i];
        if (!t || !t.repo || !DONE.has(t.status)) continue;
        if (!fs.existsSync(cloneDirOf(ids[i]))) continue;
        if (kept < keepClones) { kept++; continue; }
        removeClone(ids[i], tasks);
      }
      if (ids.length <= KEEP_TASKS) return;
      for (let i = 0; i < ids.length - KEEP_TASKS; i++) {
        const t = tasks[i];
        if (t && DONE.has(t.status) && t.collected) {
          removeClone(ids[i], tasks);
          fs.rmSync(dirOf(ids[i]), { recursive: true, force: true });
        }
      }
    } catch (_) {}
  }

  function list({ limit: max = 50, uncollected = false, chatId = '' } = {}) {
    let ids = [];
    try { ids = fs.readdirSync(root).filter(validId).sort().reverse(); } catch (_) {}
    const out = [];
    for (const id of ids) {
      const t = read(id);
      if (!t) continue;
      if (uncollected && (t.collected || !DONE.has(t.status))) continue;
      if (chatId && t.chatId !== chatId) continue;
      out.push(publicTask(t));
      if (out.length >= Math.max(1, Math.min(200, Number(max) || 50))) break;
    }
    return out;
  }

  function get(id) { return publicTask(read(id)); }

  function events(id, after = 0) {
    if (!read(id)) return null;
    let lines = [];
    try { lines = fs.readFileSync(eventsFile(id), 'utf8').split('\n').filter(Boolean); } catch (_) {}
    const out = [];
    for (const l of lines) {
      try { const e = JSON.parse(l); if (e.seq > Number(after || 0)) out.push(e); } catch (_) {}
      if (out.length >= MAX_EVENTS_READ) break;
    }
    const t = read(id);
    return { events: out, done: DONE.has(t.status), status: t.status };
  }

  function subscribe(id, fn) {
    if (!subscribers.has(id)) subscribers.set(id, new Set());
    subscribers.get(id).add(fn);
    return () => { const s = subscribers.get(id); if (s) { s.delete(fn); if (!s.size) subscribers.delete(id); } };
  }

  function cancel(id) {
    const t = read(id);
    if (!t) return { ok: false, error: 'No such task.' };
    if (DONE.has(t.status)) return { ok: true, status: t.status, already: true };
    const qi = queue.indexOf(id);
    if (qi >= 0) {
      queue.splice(qi, 1);
      patch(id, { status: 'cancelled', finishedAt: now() });
      appendEvent(id, { type: 'done', status: 'cancelled' }, []);
      for (const r of waiters.get(id) || []) { try { r(read(id)); } catch (_) {} }
      waiters.delete(id);
      return { ok: true, status: 'cancelled' };
    }
    const r = running.get(id);
    if (r) r.ac.abort(ABORT_CANCEL);
    return { ok: true, status: 'cancelling' };
  }

  function ack(id) {
    const t = read(id);
    if (!t) return { ok: false, error: 'No such task.' };
    if (!DONE.has(t.status)) return { ok: false, error: 'The task has not finished.' };
    patch(id, { collected: true, collectedAt: now() });
    return { ok: true };
  }

  /** Submit and wait for the end (scheduled runs). Resolves with the finished task. */
  function runAndWait(input) {
    const r = submit(input);
    if (!r.ok) return Promise.reject(new Error(r.error));
    return new Promise((resolve) => {
      const id = r.task.id;
      const t = read(id);
      if (t && DONE.has(t.status)) return resolve(publicTask(t));
      if (!waiters.has(id)) waiters.set(id, []);
      waiters.get(id).push((done) => resolve(publicTask(done)));
    });
  }

  /** After a restart: queued tasks run again, a task cut off mid-run is marked interrupted. */
  function recover() {
    let ids = [];
    try { ids = fs.readdirSync(root).filter(validId).sort(); } catch (_) {}
    let requeued = 0; let interrupted = 0;
    for (const id of ids) {
      const t = read(id);
      if (!t) continue;
      if (t.status === 'running') {
        patch(id, { status: 'interrupted', finishedAt: now(), error: 'The server restarted while this task was running.' });
        appendEvent(id, { type: 'done', status: 'interrupted' }, []);
        interrupted++;
      } else if (t.status === 'queued' && !queue.includes(id)) {
        queue.push(id);
        requeued++;
      }
    }
    pump();
    return { requeued, interrupted };
  }

  async function stop() {
    stopped = true;
    for (const { ac } of running.values()) { try { ac.abort(ABORT_STOP); } catch (_) {} }
    await Promise.all([...running.values()].map((r) => r.promise));
  }

  return { submit, list, get, events, subscribe, cancel, ack, runAndWait, recover, stop, stepLimit: limit, notifyFinished };
}

module.exports = { createTaskRunner, stepLimitFromEnv, validRepoUrl, defaultResolveRuntime, DEFAULT_MAX_STEPS, HARD_MAX_STEPS };
