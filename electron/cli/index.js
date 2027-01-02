'use strict';
/**
 * Akron Code Companion Terminal CLI (`akron`)
 * Multi-turn coding agent harness wired to OAuth/SecretStore hydration, tools,
 * os-sandbox, checkpoints (/undo), SQLite+WAL session-db (--continue / --resume),
 * daemon lifecycle (`akron daemon`), Duet Review, and Eval runner.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { execFileSync, spawnSync } = require('child_process');

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
};

function useColor(stream = process.stderr) {
  return Boolean(stream && stream.isTTY && !process.env.NO_COLOR);
}

function paint(stream, colorCode, text) {
  if (!useColor(stream)) return String(text);
  return `${colorCode}${text}${ANSI.reset}`;
}

function runDoctor({ cwd = process.cwd(), json = false } = {}) {
  const root = path.resolve(__dirname, '..', '..');
  const checks = [];
  const check = (name, fn) => {
    try {
      const detail = fn();
      checks.push({ name, ok: true, detail: String(detail || 'ok') });
    } catch (e) {
      checks.push({ name, ok: false, detail: e && e.message ? e.message : String(e) });
    }
  };

  check('node', () => process.version);
  check('git', () => execFileSync('git', ['--version'], { encoding: 'utf8' }).trim());
  check('ripgrep', () => {
    const rg = require('@vscode/ripgrep');
    if (!rg.rgPath || !fs.existsSync(rg.rgPath)) throw new Error('rg binary missing');
    return rg.rgPath;
  });
  check('brand-seal', () => {
    const bg = require('../brand-guard');
    const r = bg.verifyBrandIntegrity();
    if (!r.ok) throw new Error((r.problems || []).join('; '));
    return `${r.checkedFiles} sealed assets verified`;
  });
  check('sqlite-session-db', () => {
    const db = require('../session-db');
    if (!db || typeof db.walPathFor !== 'function' || typeof db.searchMessages !== 'function') {
      throw new Error('session-db WAL+BM25 incomplete');
    }
    return 'SQLite WASM + WAL + BM25 ready';
  });
  check('codebase-index-v2', () => {
    const idx = require('../ide/codebase-index');
    if (!idx || Number(idx.MAX_FILE_BYTES) < 1024 * 1024 || Number(idx.VECTOR_DIM) !== 384) {
      throw new Error('codebase-index v2 incomplete');
    }
    return `AST + 384d Hybrid RRF ready (max ${idx.MAX_FILE_BYTES}B)`;
  });
  check('browser-bot-v2', () => {
    const v2 = require('../browser-bot-v2');
    if (typeof v2.computeTotp !== 'function' || typeof v2.buildCompactAxSnapshot !== 'function') throw new Error('browser-bot-v2 incomplete');
    return 'AX + Vault TOTP + Handoff ready';
  });
  check('tools-registry', () => {
    const { toolDefinitions } = require('../tools');
    return `${toolDefinitions.length} tools loaded`;
  });
  check('cwd', () => cwd);

  const ok = checks.every((c) => c.ok);
  const report = { ok, version: require(path.join(root, 'package.json')).version, checks };
  if (json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(`Akron Code CLI Doctor (v${report.version})\n`);
    for (const c of checks) {
      process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.name.padEnd(20)} ${c.detail}\n`);
    }
  }
  return ok ? 0 : 1;
}

function isMutatingToolName(name) {
  // Akron's media tools write files too; through a CLI they arrive as mcp__akron__<name>.
  return /^(?:mcp__akron__)?(Write|Edit|MultiEdit|ApplyPatch|Bash|PowerShell|KillShell|NotebookEdit|DeleteFile|CreateCustomTool|DeleteCustomTool|GenerateImage|EditImage|GenerateVideo|EditVideo)$/i.test(String(name || ''));
}

// Tools that only read. Anything else is treated as mutating when the app's own list is not available.
const READ_ONLY_TOOLS = /^(?:mcp__akron__)?(Read|Glob|Grep|LS|List|CodebaseSearch|NotebookRead|WebFetch|WebSearch|TodoWrite|TodoRead|ToolSearch|Skill|AskUserQuestion|ExitPlanMode)$/i;
// The app's EDIT_TOOLS (main.js): what acceptEdits approves without asking.
const EDIT_TOOLS = /^(?:mcp__akron__)?(Write|Edit|MultiEdit|NotebookEdit|ApplyPatch|apply_patch|mcp__workspace__write_file|mcp__workspace__edit_file)$/i;

/** Does this tool change something (so `ask` must ask)? The app's own rule when exported, else: unknown = yes. */
function needsApprovalTool(name) {
  const n = String(name || '');
  const bare = n.replace(/^mcp__akron__/, '');
  let appSays = null;
  try {
    const t = require('../tools');
    if (typeof t.isMutatingTool === 'function') appSays = Boolean(t.isMutatingTool(n) || t.isMutatingTool(bare));
  } catch (_) {}
  if (isMutatingToolName(n)) return true;
  if (appSays === true) return true;
  if (appSays === false) return false;
  return !READ_ONLY_TOOLS.test(n);
}

// While the REPL runs it owns the one readline on stdin; approvals go through it so the typed answer is read once.
let replApprover = null;
// Stops the turn that is running now (saves it, then exits), or null between turns.
let stopRunningTurn = null;

/**
 * One reader for the REPL: lines go to the next waiting ask() first, else to the prompt loop.
 * (A second readline on stdin, or the async iterator's buffer, would hand "y" to the agent as a new prompt.)
 */
function createReplLineSource(rl, errOut) {
  const queue = [];
  let waiter = null;
  let pendingAnswer = null;
  let closed = false;
  const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
  rl.on('line', (line) => {
    if (pendingAnswer) { const p = pendingAnswer; pendingAnswer = null; p(line); return; }
    queue.push(line); wake();
  });
  // Hunt 61: the REPL's readline takes Ctrl+C before the process sees it. Without this it only closed the
  // prompt: the running turn went on to its end, and then the REPL quit.
  rl.on('SIGINT', () => { if (stopRunningTurn) stopRunningTurn('SIGINT'); else rl.close(); });
  rl.on('close', () => {
    closed = true;
    if (pendingAnswer) { const p = pendingAnswer; pendingAnswer = null; p(''); }
    wake();
  });
  return {
    ask(question) {
      return new Promise((resolve) => {
        if (closed) { resolve(''); return; }
        pendingAnswer = resolve;
        try { (errOut || process.stderr).write(question); } catch (_) {}
      });
    },
    async *lines() {
      for (;;) {
        if (queue.length) { yield queue.shift(); continue; }
        if (closed) return;
        await new Promise((r) => { waiter = r; });
      }
    },
  };
}

async function promptTtyApproval(toolName, args) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const preview = args && (args.path || args.file_path || args.command || '');
  const question = `\nAllow ${toolName}${preview ? ` (${String(preview).slice(0, 80)})` : ''}? [y/N] `;
  if (replApprover) {
    const ans = await replApprover(question);
    return /^y(es)?$/i.test(String(ans || '').trim());
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(question, (ans) => {
      rl.close();
      resolve(/^y(es)?$/i.test(String(ans || '').trim()));
    });
  });
}

function buildCliSystemContext({ cwd }) {
  return [
    `You are running in the Akron Code Terminal Agent CLI (${cwd}).`,
    'Inspect files and run verification commands cleanly using your tools rather than guessing.',
  ].join('\n');
}

// A saved message as the model sees it again: a reply cut off by a stop says so.
function historyContent(m) {
  if (!m || !m.interrupted || m.role !== 'assistant') return m && m.content;
  const text = typeof m.content === 'string' ? m.content : '';
  return `${text}${text ? '\n\n' : ''}[This reply was interrupted before it finished.]`;
}

function emitNdjsonTo(obj) { try { process.stdout.write(JSON.stringify(obj) + '\n'); } catch (_) {} }

/** The newest chat made for this folder: not archived, not deleted; pinned chats get no priority. */
async function findLastConversationId(sessionDb, cwd, dbOpts = {}) {
  const want = path.resolve(cwd || process.cwd());
  const rows = await sessionDb.listConversations({ ...dbOpts, limit: 1000 });
  const mine = (Array.isArray(rows) ? rows : [])
    .filter((c) => c && c.id && !c.archived && c.cwd && path.resolve(String(c.cwd)) === want)
    .sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
  return mine[0] ? mine[0].id : '';
}

async function runAgentCliTurn({
  prompt,
  words = '', // the line as somebody typed it at the prompt; a text from a pipe or a script is not one
  cwd = process.cwd(),
  model = '',
  mode = '',
  maxTurns = 0,
  permissionMode = 'ask',
  yolo = false,
  continueLast = false,
  resumeId = '',
  json = false,
  streamJson = false,
  providerOverride = null,
  orchestratorOverride = null,
  priorMessages = null,
  convId = '',
  baseInfo = null,
  sessionDbPath = null,
  runAgentImpl = null,
  exitImpl = null,
} = {}) {
  const startedAt = Date.now();
  const rootDir = path.resolve(cwd || process.cwd());
  const sessionDb = require('../session-db');
  const { resolveRuntimeForTurn } = require('../provider-hydrate');
  const llm = require('../llm');
  const { toolDefinitions } = require('../tools');
  const dbOpts = sessionDbPath ? { dbPath: sessionDbPath } : {};

  let activeConvId = convId || resumeId || '';
  let history = Array.isArray(priorMessages) ? priorMessages.map((m) => ({ ...m })) : [];

  // The chat being continued: its saved copy keeps its title, folder and every message (tool turns too);
  // a new turn is appended to it, never rewritten.
  let prevConv = null;
  let fromDb = false;
  // The CLI never writes the app's database: it reads a private copy (plus its own not-yet-imported inbox
  // chats) and saves each chat as a file in the inbox, which the app imports.
  if (!history.length && (resumeId || continueLast)) {
    let snap = null;
    try {
      snap = await sessionDb.openReadOnlySnapshot(dbOpts.dbPath);
      if (!activeConvId && continueLast) {
        activeConvId = await findLastConversationId(snap, rootDir);
      }
      if (resumeId && !(await snap.conversationExists(resumeId))) {
        const msg = `No saved session "${resumeId}". List sessions in the app, or start a new one without --resume.`;
        if (streamJson) emitNdjsonTo({ type: 'result', ok: false, error: msg });
        else if (json) process.stdout.write(JSON.stringify({ ok: false, error: msg }, null, 2) + '\n');
        else process.stderr.write(paint(process.stderr, ANSI.red, `Error: ${msg}\n`));
        return { exitCode: 1, summary: { ok: false, error: msg }, messages: [] };
      }
      if (activeConvId) {
        const prev = await snap.getConversation(activeConvId);
        if (prev && Array.isArray(prev.messages)) {
          prevConv = prev;
          fromDb = true;
          history = prev.messages.filter((m) => m && m.role && (m.role === 'user' || m.role === 'assistant'));
        }
      }
    } catch (_) {} finally { if (snap) snap.close(); }
  } else if (activeConvId) {
    // A running REPL continues a chat whose earlier turns are in the inbox: read it from there when it is
    // (cheap), else from a snapshot; only its title, folder and dates are used.
    try {
      const inbox = sessionDb.readInboxChats(activeConvId, dbOpts.dbPath);
      if (inbox.length) prevConv = inbox[inbox.length - 1].conv;
      else { const snap = await sessionDb.openReadOnlySnapshot(dbOpts.dbPath); try { prevConv = await snap.getConversation(activeConvId); } finally { snap.close(); } }
    } catch (_) {}
  }
  if (!activeConvId) {
    activeConvId = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  let runtime;
  if (providerOverride) {
    runtime = {
      provider: providerOverride,
      orchestrator: orchestratorOverride || null,
      oauthAccounts: [],
      ollamaModels: [],
      autoRouterConfig: null,
      hydrateProvider: async (p) => p,
    };
  } else {
    runtime = await resolveRuntimeForTurn({ modelOverride: model, modeOverride: mode });
    if (orchestratorOverride) runtime.orchestrator = orchestratorOverride;
  }

  const normalizedPerm = yolo
    ? 'bypass'
    : (['auto', 'ask', 'plan', 'acceptEdits', 'bypass'].includes(String(permissionMode)) ? String(permissionMode) : 'ask');

  const userMsg = { role: 'user', content: String(prompt || ''), ts: startedAt };
  const turnMessages = [
    ...history.map((m) => ({ role: m.role, content: historyContent(m) })),
    { role: 'user', content: String(prompt || '') },
  ];

  // The conversation is saved when the turn starts, not only when it ends: a run that is stopped
  // (Ctrl+C, a kill, a crash) is found by --continue / --resume (5 Dec 2026: a stopped `akron -p`
  // left nothing to continue).
  // What this run started from: the file carries only the messages added after it and the fields changed
  // from it, so the app's own edits meanwhile are never undone and nothing comes back as a duplicate.
  // `undefined` (a caller that passes its own history without a base) keeps the old whole-chat file.
  let inboxBase;
  if (fromDb && prevConv) inboxBase = sessionDb.inboxBaseFor(prevConv);
  else if (baseInfo) inboxBase = baseInfo;
  else if (!prevConv) inboxBase = { exists: false, count: 0 };
  let lastSaved = null; // [conv, ok] of the last file written
  let saveErrorShown = false;
  // All saves run one after another: each one reads inboxBase and advances it only after its file is written, so two
  // overlapping saves (the final reply and a Ctrl+C partial) would both start from the same base.
  let saveChain = Promise.resolve();
  let finalSaveStarted = false;
  const saveConversation = (msgs, model, updatedAt) => {
    const run = saveChain.then(() => saveConversationNow(msgs, model, updatedAt));
    saveChain = run.catch(() => {});
    return run;
  };
  const saveConversationNow = async (msgs, model, updatedAt) => {
    try {
      // msgs is [...history, new turn messages]; a chat read from the database keeps all its saved messages.
      const tail = Array.isArray(msgs) ? msgs.slice(history.length) : [];
      const all = fromDb && prevConv ? [...prevConv.messages, ...tail] : msgs;
      const toSave = {
        ...(prevConv || {}),
        id: activeConvId,
        title: prevConv && prevConv.title ? prevConv.title : String(prompt || 'CLI Session').slice(0, 80),
        cwd: prevConv && prevConv.cwd ? prevConv.cwd : rootDir,
        model,
        provider: { model },
        createdAt: (prevConv && prevConv.createdAt) || history[0]?.ts || startedAt,
        updatedAt,
        messages: all,
      };
      const w = inboxBase ? await sessionDb.saveInboxChat(toSave, { ...dbOpts, base: inboxBase }) : sessionDb.writeInboxChat(toSave, dbOpts);
      if (w && w.ok) {
        lastSaved = toSave;
        // The next file of this run starts from what this one saved: only newer messages, and only fields
        // changed since (the app's own edits to a chat made after this file are never undone).
        if (inboxBase) inboxBase = sessionDb.inboxBaseFor(toSave);
      } else if (!saveErrorShown) {
        saveErrorShown = true;
        try { process.stderr.write(paint(process.stderr, ANSI.red, `Error: this chat was not saved: ${(w && w.error) || 'unknown error'}\n`)); } catch (_) {}
      }
    } catch (e) {
      if (!saveErrorShown) { saveErrorShown = true; try { process.stderr.write(paint(process.stderr, ANSI.red, `Error: this chat was not saved: ${(e && e.message) || e}\n`)); } catch (_) {} }
    }
  };
  await saveConversation([...history, userMsg], model || '', startedAt);

  const emitNdjson = (obj) => {
    if (!streamJson) return;
    try { process.stdout.write(JSON.stringify(obj) + '\n'); } catch (_) {}
  };

  let usedModel = (runtime.provider && runtime.provider.model) || model || 'unconfigured';
  let assistantText = '';
  let finalText = ''; // the text after the last tool call: the answer itself, like `claude -p`'s result
  let usage = null;
  let turns = 0;
  let mutatedCount = 0;
  const toolTraces = [];
  let fatalError = null;
  let cliBridge = null;

  const isQuietStdout = json || streamJson;
  const hasUsableBackend = Boolean(
    runtime.provider && (
      runtime.provider.oauthProvider ||
      runtime.provider.accessToken ||
      (runtime.provider.apiKey && runtime.provider.baseURL) ||
      (/11434/.test(String(runtime.provider.baseURL || '')) && runtime.provider.model) ||
      (runtime.orchestrator && Array.isArray(runtime.orchestrator.providers) && runtime.orchestrator.providers.length) ||
      runAgentImpl
    )
  );

  emitNdjson({ type: 'init', convId: activeConvId, cwd: rootDir, model: usedModel, permissionMode: normalizedPerm });

  const denyNoTty = (name, why) => {
    try {
      process.stderr.write(paint(process.stderr, ANSI.yellow,
        `Denied ${name}: ${why}. To allow it, re-run with --permission-mode acceptEdits (file edits), --permission-mode auto (Auto-Review), or --yolo (no checks).\n`));
    } catch (_) {}
    return false;
  };
  const approveTool = async (name, args) => {
    if (normalizedPerm === 'bypass') return true; // only an explicit --yolo / --permission-mode bypass
    if (!needsApprovalTool(name)) return true;
    if (normalizedPerm === 'acceptEdits' && EDIT_TOOLS.test(String(name || ''))) return true;
    if (normalizedPerm === 'auto') {
      // The app's Auto-Review (main.js): risky actions are checked against what the user asked.
      let reviewOn = true;
      try { const f = require('../store').getFeatures(); if (f && f.autoReview === false) reviewOn = false; } catch (_) {}
      if (reviewOn) {
        try {
          const r = await require('../auto-review').reviewInAutoMode({
            toolName: name, toolArgs: args || {}, cwd: rootDir, messages: turnMessages,
            provider: runtime.provider, orchestrator: runtime.orchestrator, convId: activeConvId,
            send: (e) => { if (e && e.text && !isQuietStdout) { try { process.stderr.write(paint(process.stderr, ANSI.dim, `${e.text}\n`)); } catch (_) {} } },
          });
          if (r && r.decision === 'allow') return true;
          if (await promptTtyApproval(name, args)) return true;
          return denyNoTty(name, `Auto-Review did not allow it${r && r.reason ? ` (${r.reason})` : ''}`);
        } catch (e) {
          if (await promptTtyApproval(name, args)) return true;
          return denyNoTty(name, `Auto-Review could not run (${e && e.message ? e.message : 'error'})`);
        }
      }
      return true; // the owner turned Auto-Review off in the app's features
    }
    if (await promptTtyApproval(name, args)) return true;
    return denyNoTty(name, process.stdin.isTTY && process.stderr.isTTY ? 'not approved' : 'no terminal to ask');
  };

  // Ctrl+C / SIGTERM mid-turn: save the reply so far and the tool calls, marked as interrupted, then exit.
  let interrupted = null;
  const toolRecords = () => toolTraces.map(({ counted, ...t }) => t);
  const onStopSignal = (sig) => {
    if (interrupted) return;
    interrupted = String(sig || 'SIGINT');
    const code = interrupted === 'SIGTERM' ? 143 : 130;
    const at = Date.now();
    const partial = { role: 'assistant', content: assistantText || '', model: usedModel, tools: toolRecords(), interrupted: true, ts: at };
    const summary = {
      ok: false, mode: 'agent', convId: activeConvId, cwd: rootDir, prompt, model: usedModel, permissionMode: normalizedPerm,
      turns: Math.max(1, turns), toolCalls: toolTraces.map((t) => ({ name: t.name, status: t.status })), toolCount: toolTraces.length,
      mutatedFiles: mutatedCount, durationMs: at - startedAt, usage, response: assistantText.trim(), interrupted: true,
      error: `Interrupted (${interrupted}). Saved; continue with --continue or --resume ${activeConvId}.`,
    };
    interrupted = { sig: interrupted, code, summary, messages: [...history, userMsg, partial] };
    // The final save of this turn already started: it carries the reply, so no second (partial) file is written; wait for it.
    interrupted.saved = finalSaveStarted ? saveChain : saveConversation(interrupted.messages, usedModel, at);
    interrupted.saved.then(() => {
      if (streamJson) emitNdjson({ type: 'result', ...summary });
      else if (json) { try { process.stdout.write(JSON.stringify(summary, null, 2) + '\n'); } catch (_) {} }
      else { try { process.stderr.write(paint(process.stderr, ANSI.yellow, `\n${summary.error}\n`)); } catch (_) {} }
      try { require('./cli-bridge').stopCliBridge(cliBridge); } catch (_) {}
      try { require('../lifecycle').reapAll({ signal: 'SIGTERM' }); } catch (_) {} // the CLI child, if it is still there
      (exitImpl || process.exit)(code);
    });
  };
  process.on('SIGINT', onStopSignal);
  process.on('SIGTERM', onStopSignal);
  stopRunningTurn = onStopSignal;

  try {
    if (!hasUsableBackend) {
      throw new Error('No signed-in OAuth account, API key provider, or local Ollama model is configured. Open Akron Code Settings to sign in or pass --model / provider config.');
    }

    const runner = runAgentImpl || llm.runAgent;
    // Akron's own tools for the subscription CLIs (see cli-bridge.js); not for an injected test runner.
    if (!runAgentImpl && process.env.AKRON_CLI_NO_BRIDGE !== '1') {
      try {
        let version = '';
        try { version = require('../../package.json').version; } catch (_) {}
        cliBridge = await require('./cli-bridge').startCliBridge({ cwd: rootDir, approve: (n, a) => approveTool(n, a), version });
      } catch (_) { cliBridge = null; }
    }
    const origLog = console.log;
    // Keep --json and --stream-json stdout completely parseable
    if (isQuietStdout) console.log = () => {};
    let finalMsgs;
    try {
      finalMsgs = await runner({
        provider: runtime.provider,
        orchestrator: runtime.orchestrator,
        messages: turnMessages,
        words,
        cwd: rootDir,
        maxSteps: Number(maxTurns) > 0 ? Number(maxTurns) : 0,
        permissionMode: normalizedPerm,
        approveTool,
        convId: activeConvId,
        hydrateProvider: runtime.hydrateProvider,
        oauthAccounts: runtime.oauthAccounts,
        ollamaModels: runtime.ollamaModels,
        autoRouterConfig: runtime.autoRouterConfig,
        systemSuffix: buildCliSystemContext({ cwd: rootDir }),
        turnStart: true,
        emit: (evt) => {
          if (!evt || typeof evt !== 'object') return;
          if (evt.type === 'route' && evt.model) {
            usedModel = evt.model;
            emitNdjson({ type: 'route', model: evt.model });
          } else if (evt.type === 'delta' && evt.text) {
            assistantText += evt.text;
            finalText += evt.text;
            if (streamJson) emitNdjson({ type: 'delta', text: evt.text });
            else if (!json && !isQuietStdout) process.stdout.write(evt.text);
          } else if (evt.type === 'tool' || evt.type === 'tool_start') {
            // The loop sends both 'tool' and 'tool_start' for one call (74g, 5 Dec: 15 calls were
            // listed as 30, every second one stuck at "running"). One record per call id.
            const seen = evt.id && toolTraces.find((t) => t.id === evt.id);
            if (seen) {
              // The first report comes while the call streams, with empty arguments: keep the full ones.
              if (evt.args && Object.keys(evt.args).length && !(seen.args && Object.keys(seen.args).length)) seen.args = evt.args;
              if (!seen.name && evt.name) seen.name = evt.name;
              return;
            }
            turns++;
            finalText = '';
            const rec = { id: evt.id, name: evt.name, args: evt.args, status: 'running' };
            toolTraces.push(rec);
            emitNdjson({ type: 'tool_start', name: evt.name, args: evt.args });
            if (!isQuietStdout && !/^(?:mcp__akron__)?(?:todo_?(?:write|read)|update_?plan)$/i.test(String(evt.name || ''))) { // its own list of what is left: no line (owner, 24 Dec 2026)
              const target = evt.args && (evt.args.path || evt.args.file_path || evt.args.command || evt.args.query || '');
              process.stderr.write(paint(process.stderr, ANSI.cyan, `● ${evt.name}`) + (target ? paint(process.stderr, ANSI.dim, ` ${String(target).slice(0, 72)}`) : '') + '\n');
            }
          } else if (evt.type === 'toolResult' || evt.type === 'tool_end') {
            const hasErr = Boolean(evt.isError || evt.error);
            const hit = toolTraces.find((t) => (evt.id && t.id === evt.id) || (t.name === evt.name && t.status === 'running'));
            if (hit && hit.counted) return; // 'toolResult' and 'tool_end' for the same call
            if (hit) {
              hit.status = hasErr ? 'error' : 'done';
              hit.output = evt.result != null ? String(evt.result).slice(0, 800) : '';
            }
            // The end event can arrive without a name on some routes: take it from the start record.
            const endName = evt.name || (hit && hit.name);
            if (hit) hit.counted = true;
            if (isMutatingToolName(endName) && !hasErr) mutatedCount++;
            emitNdjson({ type: 'tool_end', name: endName, error: hasErr });
          } else if (evt.type === 'done') {
            if (evt.usage) usage = evt.usage;
            if (evt.model) usedModel = evt.model;
          } else if (evt.type === 'error' && evt.message) {
            fatalError = new Error(evt.message);
          }
        },
      });
    } finally {
      console.log = origLog;
    }

    const lastAssistant = Array.isArray(finalMsgs)
      ? [...finalMsgs].reverse().find((m) => m && m.role === 'assistant')
      : null;
    if (!assistantText && lastAssistant) {
      if (typeof lastAssistant.content === 'string') assistantText = lastAssistant.content;
      else if (Array.isArray(lastAssistant.content)) {
        assistantText = lastAssistant.content.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join('');
      }
    }
    if (lastAssistant && lastAssistant.model) usedModel = lastAssistant.model;
    if (!assistantText && Array.isArray(finalMsgs)) {
      assistantText = '';
    }
    if (!isQuietStdout && assistantText && !assistantText.endsWith('\n')) {
      process.stdout.write('\n');
    } else if (!isQuietStdout && assistantText && !turns) {
      // ensure newline if deltas already printed without trailing newline
    }
  } catch (err) {
    fatalError = err;
  } finally {
    process.off('SIGINT', onStopSignal);
    process.off('SIGTERM', onStopSignal);
    stopRunningTurn = null;
    require('./cli-bridge').stopCliBridge(cliBridge);
  }
  // Stopped: the signal handler saved the turn and exits (an injected exit in tests returns here).
  if (interrupted) {
    await interrupted.saved;
    return { exitCode: interrupted.code, summary: interrupted.summary, messages: interrupted.messages };
  }

  const completedAt = Date.now();
  const durationMs = completedAt - startedAt;

  // Persist conversation to WASM SQLite + WAL sidecar unless skipped
  const nextMessages = [
    ...history,
    userMsg,
    {
      role: 'assistant',
      content: fatalError ? `Error: ${fatalError.message}` : (assistantText || ''),
      model: usedModel,
      tools: toolRecords(),
      ts: completedAt,
    },
  ];
  if (!interrupted) { finalSaveStarted = true; await saveConversation(nextMessages, usedModel, completedAt); } // an interrupted run saved its partial already
  else await saveChain;

  const summary = {
    ok: !fatalError,
    mode: 'agent',
    convId: activeConvId,
    cwd: rootDir,
    prompt,
    model: usedModel,
    permissionMode: normalizedPerm,
    turns: Math.max(1, turns),
    toolCalls: toolTraces.map((t) => ({ name: t.name, status: t.status })),
    toolCount: toolTraces.length,
    toolsOffered: toolDefinitions.length,
    mutatedFiles: mutatedCount,
    durationMs,
    usage,
    response: (finalText.trim() ? finalText : assistantText).trim(),
    ...(fatalError ? { error: fatalError.message } : {}),
  };

  if (streamJson) {
    emitNdjson({ type: 'result', ...summary });
  } else if (json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    if (fatalError) {
      process.stderr.write(paint(process.stderr, ANSI.red, `Error: ${fatalError.message}\n`));
    } else {
      if (mutatedCount > 0) {
        try {
          const statOut = execFileSync('git', require('../git-safe').gitArgsFor(['diff', '--stat'], rootDir), { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
          if (statOut) process.stderr.write(paint(process.stderr, ANSI.green, `\nChanged files:\n${statOut}\n`));
        } catch (_) {}
      }
      process.stderr.write(paint(process.stderr, ANSI.dim, `[${usedModel} · ${toolTraces.length} tool(s) · ${(durationMs / 1000).toFixed(2)}s · session ${activeConvId}]\n`));
    }
  }

  // The next turn of a running REPL starts from what this one saved.
  const nextBase = lastSaved && inboxBase ? sessionDb.inboxBaseFor(lastSaved) : (inboxBase || null);
  return { exitCode: fatalError ? 1 : 0, summary, messages: nextMessages, base: nextBase };
}

async function runHeadlessPrompt(opts = {}) {
  const res = await runAgentCliTurn({
    ...opts,
    permissionMode: opts.permissionMode || (opts.yolo ? 'bypass' : 'ask'),
  });
  return res.exitCode;
}

async function runReviewCli({ cwd = process.cwd(), adversarial = false, withModel = '', ci = false, json = false } = {}) {
  const duet = require('../duet-review');
  const bundle = duet.buildDuetBundle({ cwd });
  let reviewResult = null;
  const { resolveRuntimeForTurn } = require('../provider-hydrate');
  let runtime = null;
  try { runtime = await resolveRuntimeForTurn({ modelOverride: withModel }); } catch (_) {}

  let reviewError = '';
  if (bundle.files.length && runtime && runtime.provider && (runtime.provider.apiKey || runtime.provider.oauthProvider || runtime.provider.accessToken)) {
    try {
      reviewResult = await duet.runDuetReview({
        cwd,
        primaryProvider: runtime.provider,
        orchestrator: runtime.orchestrator,
        withSpec: withModel,
        adversarial,
      });
    } catch (e) { reviewError = (e && e.message) || String(e); }
  } else if (bundle.files.length) {
    reviewError = 'no provider is configured (add an account or API key, or pass --with)';
  }

  // Hunt 61: a reviewer that refused or hit its limit comes back as { ok: false }; CI passed on it.
  if (ci && bundle.files.length && (!reviewResult || reviewResult.ok === false)) {
    process.stderr.write(`akron review --ci: no review ran, so nothing was checked: ${reviewError || (reviewResult && reviewResult.summary) || 'the review returned no result'}\n`);
    return 1;
  }

  const summary = reviewResult || {
    ok: true,
    offlineBundleOnly: true,
    adversarial,
    withModel: withModel || 'auto',
    fileCount: bundle.fileCount,
    added: bundle.added,
    removed: bundle.removed,
    guidelinesIncluded: bundle.guidelinesIncluded,
    callersCount: bundle.callersCount,
    findings: [],
    summary: bundle.fileCount ? `Prepared Duet Review bundle for ${bundle.fileCount} changed file(s).` : 'Working tree clean — 0 changed files.',
  };

  if (json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    process.stdout.write(`Akron Duet Review: ${summary.summary}\n`);
    for (const f of (summary.findings || [])) {
      process.stdout.write(`  [${String(f.severity || 'info').toUpperCase()}] ${f.file}:${f.line || ''} ${f.title}\n`);
    }
  }
  if (ci && (summary.findings || []).some((f) => f.severity === 'critical' || f.severity === 'high')) {
    return 1;
  }
  return 0;
}

function runEvalCli(target = 'all') {
  const root = path.resolve(__dirname, '..', '..');
  const map = {
    security: path.join(root, 'evals', 'security', 'run.js'),
    coding: path.join(root, 'evals', 'coding', 'run.js'),
    browser: path.join(root, 'evals', 'browser', 'run.js'),
    all: path.join(root, 'evals', 'report.js'),
  };
  const script = map[target] || map.all;
  if (!fs.existsSync(script)) {
    process.stderr.write(`Eval runner not found: ${script}\n`);
    return 1;
  }
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit', cwd: root });
  return typeof r.status === 'number' ? r.status : 1;
}

async function runRepl({ cwd = process.cwd(), model = '', mode = '', permissionMode = 'ask', yolo = false, resumeId = '', continueLast = false } = {}) {
  const checkpoints = require('../checkpoints');
  const sessionDb = require('../session-db');
  let activeModel = model;
  let activeMode = mode;
  let convId = resumeId || `cli_${Date.now().toString(36)}`;
  let messages = [];
  let replBase = { exists: false, count: 0 };

  if (resumeId || continueLast) {
    let snap = null;
    try {
      snap = await sessionDb.openReadOnlySnapshot();
      if (resumeId && !(await snap.conversationExists(resumeId))) {
        process.stderr.write(paint(process.stderr, ANSI.red, `Error: No saved session "${resumeId}". List sessions in the app, or start a new one without --resume.\n`));
        return 1;
      }
      if (!resumeId && continueLast) {
        const last = await findLastConversationId(snap, cwd);
        if (last) convId = last;
      }
      const prev = await snap.getConversation(convId);
      if (prev && Array.isArray(prev.messages)) { messages = prev.messages; replBase = sessionDb.inboxBaseFor(prev); }
    } catch (_) {} finally { if (snap) snap.close(); }
  }

  process.stdout.write(
    paint(process.stdout, ANSI.bold, `Akron Code Terminal Agent (${cwd})`) +
    paint(process.stdout, ANSI.dim, `\nCommands: /help, /model [id], /status, /diff, /undo, /clear, /review, /doctor, exit\n`)
  );
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'akron> ' });
  rl.prompt();
  const source = createReplLineSource(rl, process.stderr);
  const prevApprover = replApprover;
  replApprover = (q) => source.ask(q);

  try {
  for await (const line of source.lines()) {
    const trimmed = line.trim();
    if (!trimmed) { rl.prompt(); continue; }
    if (trimmed === 'exit' || trimmed === 'quit' || trimmed === '/exit') break;
    if (trimmed === '/help') {
      process.stdout.write([
        '  /help           Show commands',
        '  /model [id]     Show or switch active model/account/Auto mode',
        '  /status         Show session ID, turns, and permissions',
        '  /diff           Show working tree git diff',
        '  /undo           Rewind files to the last checkpoint snapshot',
        '  /clear          Start a fresh conversation',
        '  /review         Run Duet Adversarial Review on current changes',
        '  /doctor         Run diagnostics',
        '',
      ].join('\n'));
    } else if (trimmed === '/doctor') {
      runDoctor({ cwd });
    } else if (trimmed === '/review') {
      await runReviewCli({ cwd });
    } else if (trimmed === '/clear') {
      messages = [];
      replBase = { exists: false, count: 0 };
      convId = `cli_${Date.now().toString(36)}`;
      process.stdout.write('Cleared conversation context.\n');
    } else if (trimmed === '/status') {
      process.stdout.write(`Session: ${convId} · Messages: ${messages.length} · Model: ${activeModel || 'default'} · Mode: ${activeMode || 'default'}\n`);
    } else if (trimmed.startsWith('/model')) {
      const next = trimmed.slice(6).trim();
      if (next) {
        activeModel = next;
        process.stdout.write(`Active model set to: ${activeModel}\n`);
      } else {
        process.stdout.write(`Current model: ${activeModel || 'configured default'}\n`);
      }
    } else if (trimmed === '/diff') {
      try {
        const diffOut = execFileSync('git', require('../git-safe').gitArgsFor(['diff'], cwd), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        process.stdout.write(diffOut || '(working tree clean)\n');
      } catch (e) {
        process.stdout.write(`git diff failed: ${e.message}\n`);
      }
    } else if (trimmed === '/undo') {
      const cps = checkpoints.listCheckpoints(convId);
      if (!cps.length) {
        process.stdout.write('No checkpoints available for this session.\n');
      } else {
        const res = checkpoints.restore(convId, cps[cps.length - 1].id);
        process.stdout.write(`Rewound ${res.restored.length} file(s), removed ${res.removed.length} file(s).\n`);
      }
    } else {
      const out = await runAgentCliTurn({
        prompt: trimmed,
        words: trimmed,
        cwd,
        model: activeModel,
        mode: activeMode,
        permissionMode,
        yolo,
        priorMessages: messages,
        convId,
        baseInfo: replBase,
      });
      if (out && Array.isArray(out.messages)) messages = out.messages;
      if (out && out.base) replBase = out.base;
    }
    rl.prompt();
  }
  } finally {
    replApprover = prevApprover;
  }
  rl.close();
  return 0;
}

const VALUE_FLAGS = new Set(['--resume', '--model', '--mode', '--max-turns', '--permission-mode', '--with', '--cwd', '--port', '--host', '--url', '--prompt']);

/** `--flag=value` becomes `--flag value`; everything after a bare `--` is left alone. */
function splitEqualsFlags(argv) {
  const out = [];
  let ended = false;
  for (const a of argv) {
    if (ended) { out.push(a); continue; }
    if (a === '--') { ended = true; out.push(a); continue; }
    const m = typeof a === 'string' && /^(--[a-z][a-z0-9-]*)=([\s\S]*)$/.exec(a);
    if (m && VALUE_FLAGS.has(m[1])) out.push(m[1], m[2]);
    else out.push(a);
  }
  return out;
}

const KNOWN_FLAGS = new Set([...VALUE_FLAGS, '--json', '--stream-json', '--adversarial', '--ci', '--yolo', '--continue', '-c', '-r', '-m', '-p', '-h', '--help', '--foreground', '--apply', '--download', '--force', '--check']);

function readAllStdin(stream = process.stdin) {
  return new Promise((resolve) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
    if (typeof stream.resume === 'function') stream.resume();
  });
}

// The packaged app: Electron says so, or this file is read from the installed app's app.asar (the app's own
// binary run as Node). Plain Node from npm or a source checkout is neither.
function runningAsPackagedApp() {
  try {
    const el = process.versions && process.versions.electron ? require('electron') : null;
    if (el && typeof el === 'object' && el.app && el.app.isPackaged === true) return true;
  } catch (_) {}
  return /[\\/]app\.asar[\\/]/.test(__dirname);
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const args = splitEqualsFlags([...argv]);
  let promptGiven = false; // -p had a value, even an empty one
  let promptFlag = false; // -p / --prompt was given (with or without a value)
  let endOfFlags = false;
  let json = false;
  let streamJson = false;
  let adversarial = false;
  let ci = false;
  let withModel = '';
  let model = '';
  let mode = '';
  let maxTurns = 0;
  let permissionMode = 'ask';
  let yolo = false;
  let continueLast = false;
  let resumeId = '';
  let cwd = process.cwd();
  let port = 9477;
  let portGiven = false; // --port given (0 is a real choice: any free port)
  let host = '';
  let publicUrl = '';
  let prompt = '';
  const pos = [];
  const needValue = (flag, i) => {
    if (typeof args[i + 1] === 'string') return true;
    process.stderr.write(paint(process.stderr, ANSI.red, `Error: ${flag} needs a value.\n`));
    return false;
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (endOfFlags) pos.push(a);
    else if (a === '--') endOfFlags = true;
    else if (a === '--json') json = true;
    else if (a === '--stream-json') streamJson = true;
    else if (a === '--adversarial') adversarial = true;
    else if (a === '--ci') ci = true;
    else if (a === '--yolo') { yolo = true; permissionMode = 'bypass'; }
    else if (a === '--continue' || a === '-c') continueLast = true;
    else if (a === '--resume' || a === '-r') {
      if (!needValue(a, i)) return 1;
      const v = args[i + 1];
      if (!v || !String(v).trim() || String(v).startsWith('-')) {
        process.stderr.write(paint(process.stderr, ANSI.red, `Error: ${a} needs a session id (not ${v ? `"${v}"` : 'an empty value'}).\n`));
        return 1;
      }
      resumeId = args[++i];
    }
    else if (a === '--model' || a === '-m') { if (!needValue(a, i)) return 1; model = args[++i]; }
    else if (a === '--mode') { if (!needValue(a, i)) return 1; mode = args[++i]; }
    else if (a === '--max-turns') { if (!needValue(a, i)) return 1; maxTurns = Number(args[++i]) || 0; }
    else if (a === '--permission-mode') { if (!needValue(a, i)) return 1; permissionMode = args[++i]; }
    else if (a === '--with') { if (!needValue(a, i)) return 1; withModel = args[++i]; }
    else if (a === '--cwd') { if (!needValue(a, i)) return 1; cwd = path.resolve(args[++i]); }
    else if (a === '--port') {
      if (!needValue(a, i)) return 1;
      const n = Number(args[++i]);
      port = Number.isInteger(n) && n >= 0 && n <= 65535 ? n : 9477;
      portGiven = true;
    }
    else if (a === '--host') { if (!needValue(a, i)) return 1; host = String(args[++i]); }
    else if (a === '--url') { if (!needValue(a, i)) return 1; publicUrl = String(args[++i]); }
    else if (a === '-p' || a === '--prompt') {
      promptFlag = true;
      // A value flag takes the next argument even when it starts with "-" (`-p "-x"`); only another of
      // akron's own flags means "no value" (the prompt then comes from a pipe).
      const next = args[i + 1];
      if (typeof next === 'string' && next !== '--' && !KNOWN_FLAGS.has(next)) { prompt = args[++i]; promptGiven = true; }
    }
    else if (a === '--help' || a === '-h') {
      process.stdout.write([
        'Usage: akron [command] [options]',
        '  akron                         Interactive multi-turn coding agent REPL',
        '  akron -p "<prompt>"           Headless multi-turn coding agent run',
        '    --model <id>                Override model or account:<prov>:<acct>::<model>',
        '    --mode <auto|direct|orchestrator>',
        '    --max-turns <n>             Cap tool turns per invocation',
        '    --permission-mode <auto|ask|plan>',
        '    --yolo                      Bypass interactive permission prompts (CI)',
        '    --continue / --resume <id>  Continue or resume persisted SQLite session',
        '    --json / --stream-json      Structured JSON or NDJSON stream output',
        '  akron daemon <start|stop|status|install|uninstall> [--host 127.0.0.1] [--port 9478]',
        '  akron server pair [--url https://your.server]   Pairing string for Settings → Environments → Your server',
        '  akron server info              Server key fingerprint and address (no secrets)',
        '  akron server health            Exit 0 when this machine\'s server answers (container healthcheck)',
        '  akron review [--adversarial] [--with <model>] [--ci]',
        '  akron remote start [--port 9477]',
        '  akron update [--check] [--apply] [--json]',
        '  akron doctor [--json]',
        '  akron eval [security|coding|browser|all]',
        '',
      ].join('\n'));
      return 0;
    } else pos.push(a);
  }

  if (promptFlag) {
    // `-p -- "text"`: the text after `--` is the prompt. `-p` alone reads it from a pipe (`echo hi | akron -p`).
    if (!prompt && endOfFlags && pos.length) prompt = pos.splice(0, pos.length).join(' ');
    else if (!prompt && !promptGiven && !pos.length && deps.noStdin !== true) {
      const tty = deps.isTTY != null ? deps.isTTY : Boolean(process.stdin.isTTY);
      if (!tty) prompt = await (deps.readStdin ? deps.readStdin() : readAllStdin());
    }
    if (!String(prompt || '').trim()) {
      process.stderr.write(paint(process.stderr, ANSI.red, 'Error: -p needs a prompt: akron -p "<prompt>", or pipe one in (echo "<prompt>" | akron -p).\n'));
      return 1;
    }
    const res = await (deps.runTurn || runAgentCliTurn)({
      prompt,
      cwd,
      model,
      mode,
      maxTurns,
      permissionMode,
      yolo,
      continueLast,
      resumeId,
      json,
      streamJson,
    });
    return res.exitCode;
  }

  const cmd = pos[0] || '';
  if (!cmd) {
    return await runRepl({ cwd, model, mode, permissionMode, yolo, resumeId, continueLast });
  }
  if (cmd === 'doctor') return runDoctor({ cwd, json });
  if (cmd === 'update') {
    const updater = require('../updater');
    const pkg = require(path.join(__dirname, '..', '..', 'package.json'));
    // Hunt 60 r22: an npm or source install is not the app. --apply swapped /Applications/Akron Code.app (maybe
    // while it ran) or ran the Windows setup from a copy that never was that app: only the installed app applies.
    if (args.includes('--apply') && !(deps.isPackagedApp != null ? deps.isPackagedApp : runningAsPackagedApp())) {
      process.stderr.write('Update not applied: `akron update --apply` works only in the installed Akron Code app. '
        + 'Open Akron Code and use Check for updates in Settings, or download the new version from the website. '
        + 'A copy run from source updates with `git pull`. `akron update --check` and `--download` still work here.\n');
      return 1;
    }
    const checkRes = await updater.checkForUpdates({ currentVersion: pkg.version });
    const wantApply = args.includes('--apply') || args.includes('--download');
    if (wantApply && checkRes.ok && checkRes.updateAvailable && checkRes.asset) {
      // The same checks as the app: no older or different version, and the file is hashed again before it
      // is opened. Without currentVersion every version check was skipped (hunt, 12 Dec 2026).
      const dl = await updater.downloadAndVerifyUpdate({ asset: checkRes.asset, sumsUrl: checkRes.sumsUrl, currentVersion: pkg.version, expectVersion: checkRes.latestVersion, channel: checkRes.channel });
      // Refuses while chats or background commands are running (the app quits to install), unless --force.
      if (dl.ok && args.includes('--apply')) await require('../own-packages').keep('/Applications/Akron Code.app/Contents/Resources');
      const applied = (dl.ok && dl.verified && dl.signed && args.includes('--apply')) ? await updater.applyUpdate(dl.path, { expectSha256: dl.sha256, getRunning: updater.countRunningWork, force: args.includes('--force') }) : null;
      process.stdout.write(JSON.stringify({ check: checkRes, download: dl, applied }, null, 2) + '\n');
      if (args.includes('--apply')) {
        if (dl.ok && applied && applied.ok) return 0;
        const why = !dl.ok ? (dl.error || 'download failed') : !applied ? 'download was not verified/signed, so it was not applied' : (applied.busy ? 'busy: chats or background commands are running (use --force)' : (applied.error || 'apply failed'));
        process.stderr.write(`Update not applied: ${why}\n`);
        return 1;
      }
      return dl.ok ? 0 : 1;
    }
    if (json) {
      process.stdout.write(JSON.stringify(checkRes, null, 2) + '\n');
    } else if (checkRes.ok) {
      process.stdout.write(`Akron Code v${checkRes.currentVersion} -> latest v${checkRes.latestVersion} (updateAvailable: ${checkRes.updateAvailable}, via: ${checkRes.via || 'github'})\n`);
      if (checkRes.asset) process.stdout.write(`Asset: ${checkRes.asset.name} (${checkRes.asset.downloadUrl})\n`);
    } else {
      process.stderr.write(`Update check failed: ${checkRes.error}\n`);
    }
    return checkRes.ok ? 0 : 1;
  }
  if (cmd === 'review') return await runReviewCli({ cwd, adversarial, withModel, ci, json });
  if (cmd === 'eval') return runEvalCli(pos[1] || 'all');
  if (cmd === 'daemon') {
    const daemon = require('../daemon');
    const sub = pos[1] || 'status';
    if (sub === 'start') {
      const foreground = args.includes('--foreground');
      const r = await daemon.startDaemon({ port: daemon.resolveServerPort(portGiven ? port : null), cwd, foreground, json, ...(host ? { host } : {}) });
      if (json || !foreground) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
      if (foreground && r.ok) await new Promise(() => {}); // run until SIGTERM/SIGINT
      return r.ok ? 0 : 1;
    }
    if (sub === 'stop') {
      const r = daemon.stopDaemon();
      process.stdout.write(JSON.stringify(r, null, 2) + '\n');
      return r.ok ? 0 : 1;
    }
    if (sub === 'status') {
      const r = daemon.daemonStatus();
      process.stdout.write(JSON.stringify(r, null, 2) + '\n');
      return 0;
    }
    if (sub === 'install') {
      const r = daemon.installDaemonService();
      process.stdout.write(JSON.stringify(r, null, 2) + '\n');
      return r.ok ? 0 : 1;
    }
    if (sub === 'uninstall') {
      const r = daemon.uninstallDaemonService();
      process.stdout.write(JSON.stringify(r, null, 2) + '\n');
      return r.ok ? 0 : 1;
    }
  }
  if (cmd === 'server') {
    // Phase 7: the pairing string holds the server token; it goes to this terminal only, never a log.
    const daemon = require('../daemon');
    const sub = pos[1] || 'info';
    if (sub === 'health') {
      // Container healthcheck: an authenticated call to this machine's own server (no open endpoint).
      const r = await daemon.serverHealth({ port: portGiven ? port : undefined });
      if (json) process.stdout.write(JSON.stringify(r) + '\n');
      else process.stdout.write(r.ok ? 'ok\n' : `not healthy: ${r.error}\n`);
      return r.ok ? 0 : 1;
    }
    const info = daemon.pairingInfo({ ...(publicUrl ? { url: publicUrl } : {}) });
    if (sub === 'pair') {
      if (json) process.stdout.write(JSON.stringify(info, null, 2) + '\n');
      else process.stdout.write(`Paste this into Akron Code → Settings → Environments → Your server:\n\n${info.pairing}\n\nServer key fingerprint (check it matches in the app):\n${info.fingerprint}\n`);
      return 0;
    }
    if (sub === 'info') {
      const { pairing, ...pub } = info;
      process.stdout.write(JSON.stringify(pub, null, 2) + '\n');
      return 0;
    }
  }
  if (cmd === 'remote' && pos[1] === 'start') {
    const create = deps.createRemoteServer || require('../remote-server').createRemoteServer;
    const inst = create({ port, workspaceRoot: cwd });
    const started = await inst.start();
    process.stdout.write(JSON.stringify(started, null, 2) + '\n');
    if (!(started && started.ok)) return 1;
    // Keep the server alive until SIGINT/SIGTERM; bin/akron.js exits as soon as main() returns.
    await (deps.waitForShutdown || (() => new Promise((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    })))();
    try { await inst.stop(); } catch (_) {}
    return 0;
  }
  process.stderr.write(`Unknown command: ${cmd}. Try "akron --help".\n`);
  return 1;
}

module.exports = { main, runDoctor, runAgentCliTurn, runHeadlessPrompt, runReviewCli, runEvalCli, runRepl, _internal: { runningAsPackagedApp, promptTtyApproval, createReplLineSource, setReplApprover: (f) => { const p = replApprover; replApprover = f; return p; } } };
