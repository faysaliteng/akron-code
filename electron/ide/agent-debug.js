'use strict';
// The agent's hands on the IDE debugger (IdeDebug tool) and its view of the
// processes started from the IDE terminals (IdeProcesses tool).
//
// IdeState only shows what the renderer last pushed; this drives the running
// DAP session itself (dap-session.js): breakpoints, continue / pause / step,
// evaluate, and the live call stack and variables. Breakpoints the agent sets
// or clears are also sent to the IDE window, so the editor gutter and the
// saved breakpoint list stay the same as what the debugger has.
//
// Permission checks happen where every other tool's do (permissions.decide via
// the tool runner): IdeDebug is a mutating tool, except its read-only actions
// (READ_ONLY_ACTIONS), and IdeProcesses is read-only.

const path = require('path');
// Debugger values, evaluate results, pause descriptions and process command lines are target-program /
// user-shell controlled and go to the cloud model: secrets in them leave as [REDACTED].
const { scrubSecrets } = require('../secret-scrub');

const ACTIONS = ['status', 'list_breakpoints', 'set_breakpoint', 'clear_breakpoint', 'continue', 'pause', 'step_over', 'step_into', 'step_out', 'evaluate', 'stack', 'variables'];
const READ_ONLY_ACTIONS = new Set(['status', 'list_breakpoints', 'stack', 'variables']);
const RUN_COMMANDS = { continue: 'continue', pause: 'pause', step_over: 'next', step_into: 'stepIn', step_out: 'stepOut' };
const MAX_VALUE = 300;
const MAX_VARS = 60;

let notifier = null; // (evt) => void: tells the IDE windows about agent breakpoint changes
function setNotifier(fn) { notifier = typeof fn === 'function' ? fn : null; }
function notify(evt) { try { if (notifier) notifier(evt); } catch (_) {} }

function defaultDeps() {
  return {
    dap: require('./dap-session'),
    snapshot: require('./agent-snapshot'),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

const short = (v, max = MAX_VALUE) => { const s = scrubSecrets(String(v == null ? '' : v)); return s.length > max ? s.slice(0, max) + '…' : s; };
const rel = (cwd, file) => (cwd && file && file.startsWith(cwd + path.sep) ? file.slice(cwd.length + 1) : file);

function isReadOnlyAction(action) { return READ_ONLY_ACTIONS.has(String(action || '')); }

function resolveFile(file, cwd) {
  const f = String(file || '').trim();
  if (!f) return '';
  return path.resolve(cwd || process.cwd(), f);
}

/** Breakpoints in a file as the debugger (or, with no session, the IDE) knows them. */
function breakpointsOf(file, session, snap) {
  if (session && session.breakpointsByFile && session.breakpointsByFile[file]) return session.breakpointsByFile[file].map((b) => ({ ...b }));
  const list = snap && snap.debug && Array.isArray(snap.debug.breakpoints) ? snap.debug.breakpoints : [];
  return list.filter((b) => path.resolve(b.file) === file).map((b) => ({ line: b.line, ...(b.condition ? { condition: b.condition } : {}) }));
}

/** Keep the in-memory IDE snapshot in step, so IdeState shows the change before the renderer pushes again. */
function patchSnapshot(snap, file, bps) {
  if (!snap || !snap.debug || !Array.isArray(snap.debug.breakpoints)) return;
  snap.debug.breakpoints = snap.debug.breakpoints.filter((b) => path.resolve(b.file) !== file)
    .concat(bps.map((b) => ({ file, line: b.line, condition: b.condition || '' })));
}

function formatPaused(p, cwd) {
  if (!p) return 'The program is running (not paused).';
  const lines = [`Paused${p.reason ? ` on ${p.reason}` : ''} at ${rel(cwd, p.file) || '?'}:${p.line || '?'}${p.description ? ` — ${short(p.description, 2000)}` : ''}`];
  const frames = (p.frames || []).slice(0, 8);
  if (frames.length) {
    lines.push('Call stack (top first):');
    frames.forEach((f, i) => lines.push(`${i}. ${f.name}${f.file ? ` — ${rel(cwd, f.file)}:${f.line}` : ''} [frameId ${f.id}]`));
  }
  return lines.join('\n');
}

/** Wait for the next pause (pauseSeq moves), the end of the session, or the timeout. */
async function waitForStop(session, beforeSeq, waitMs, d) {
  const until = Date.now() + Math.max(0, waitMs);
  while (Date.now() < until) {
    if (session.ended) return 'ended';
    if ((session.pauseSeq || 0) !== beforeSeq && session.lastPaused) return 'paused';
    await d.sleep(50);
  }
  return session.ended ? 'ended' : ((session.pauseSeq || 0) !== beforeSeq && session.lastPaused ? 'paused' : 'running');
}

async function setFileBreakpoints(file, bps, session, snap) {
  let result = bps.map((b) => ({ line: b.line, verified: false, message: 'no debug session yet; applied when one starts' }));
  if (session) {
    const r = await session.command('setBreakpoints', { file, breakpoints: bps });
    if (!r || r.ok === false) throw new Error((r && r.error) || 'The debugger refused the breakpoints');
    result = (r.body && r.body.breakpoints) || result;
  }
  patchSnapshot(snap, file, bps);
  notify({ type: 'breakpoints', file, breakpoints: bps });
  return result;
}

async function variablesText(session, args, cwd) {
  const out = [];
  const depthArg = Number(args.variablesReference);
  if (Number.isFinite(depthArg) && depthArg > 0) {
    const r = await session.command('variables', { variablesReference: depthArg });
    if (!r || r.ok === false) return `Could not read variables: ${(r && r.error) || 'unknown error'}`;
    const vars = (r.body && r.body.variables) || [];
    if (!vars.length) return '(no children)';
    for (const v of vars.slice(0, MAX_VARS)) out.push(`- ${v.name} = ${short(v.value)}${v.type ? ` (${v.type})` : ''}${v.variablesReference ? ` [variablesReference ${v.variablesReference}]` : ''}`);
    return out.join('\n');
  }
  const frameId = args.frameId != null ? Number(args.frameId) : (session.lastPaused ? session.lastPaused.frameId : session.frameId);
  const sc = await session.command('scopes', { frameId });
  if (!sc || sc.ok === false) return `Could not read scopes: ${(sc && sc.error) || 'unknown error'}`;
  const scopes = (sc.body && sc.body.scopes) || [];
  if (!scopes.length) return session.kind === 'legacy' ? 'This debugger (built-in fallback) shows variables only in the IDE; call IdeState with section "debug".' : 'No scopes in this frame.';
  for (const s of scopes.slice(0, 4)) {
    out.push(`[${s.name}]${s.expensive ? ' (expensive, not loaded)' : ''}`);
    let vars = Array.isArray(s.variables) ? s.variables : null;
    if (!vars && !s.expensive && s.variablesReference) {
      const r = await session.command('variables', { variablesReference: s.variablesReference });
      vars = r && r.ok !== false && r.body ? r.body.variables || [] : [];
    }
    for (const v of (vars || []).slice(0, MAX_VARS)) out.push(`- ${v.name} = ${short(v.value)}${v.type ? ` (${v.type})` : ''}${v.variablesReference ? ` [variablesReference ${v.variablesReference}]` : ''}`);
    if (s.expensive && s.variablesReference) out.push(`  (call again with variablesReference ${s.variablesReference} to load)`);
  }
  if (frameId != null) out.unshift(`Variables of frame ${frameId}${session.lastPaused && session.lastPaused.file ? ` (${rel(cwd, session.lastPaused.file)}:${session.lastPaused.line})` : ''}:`);
  return out.join('\n');
}

/**
 * Run one IdeDebug action. Returns text for the model.
 * args: { action, file, line, condition, expression, frameId, threadId, variablesReference, wait_ms }
 */
async function runDebug(args = {}, { cwd = '' } = {}, d = defaultDeps()) {
  const action = String(args.action || 'status');
  if (!ACTIONS.includes(action)) return `Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}.`;
  const snap = d.snapshot.get();
  const root = cwd || (snap && snap.cwd) || '';
  const session = d.dap.currentSession();

  if (action === 'status') {
    if (!session) return 'No debug session is running. Ask the user to start one (Run and Debug in the IDE), or set breakpoints now; they apply when a session starts.';
    return `Debug session ${session.id} (${session.adapterId || session.kind}).\n${formatPaused(session.lastPaused, root)}`;
  }

  if (action === 'list_breakpoints') {
    const all = {};
    if (session && session.breakpointsByFile) for (const [f, bps] of Object.entries(session.breakpointsByFile)) all[f] = bps;
    if (snap && snap.debug) for (const b of snap.debug.breakpoints || []) { const f = path.resolve(b.file); if (!all[f]) all[f] = breakpointsOf(f, null, snap); }
    const rows = [];
    for (const [f, bps] of Object.entries(all)) for (const b of bps) rows.push(`- ${rel(root, f)}:${b.line}${b.condition ? ` if ${b.condition}` : ''}`);
    return rows.length ? `Breakpoints:\n${rows.join('\n')}` : 'No breakpoints are set.';
  }

  if (action === 'set_breakpoint' || action === 'clear_breakpoint') {
    const file = resolveFile(args.file, root);
    const line = Math.floor(Number(args.line));
    if (!file) return 'Give "file" (path to the source file).';
    if (action === 'set_breakpoint' && !(line >= 1)) return 'Give "line" (1-based) for the breakpoint.';
    let bps = breakpointsOf(file, session, snap);
    if (action === 'set_breakpoint') {
      bps = bps.filter((b) => b.line !== line).concat([{ line, ...(args.condition ? { condition: String(args.condition).slice(0, 500) } : {}) }]).sort((a, b) => a.line - b.line);
    } else {
      bps = line >= 1 ? bps.filter((b) => b.line !== line) : [];
    }
    try {
      const result = await setFileBreakpoints(file, bps, session, snap);
      if (action === 'clear_breakpoint') return `Cleared ${line >= 1 ? `the breakpoint at ${rel(root, file)}:${line}` : `all breakpoints in ${rel(root, file)}`}. ${bps.length} left in that file.`;
      const mine = result.find((b) => b.line === line) || result[result.length - 1];
      const status = !session ? 'saved; it applies when a debug session starts' : (mine && mine.verified ? 'verified by the debugger' : `not verified yet${mine && mine.message ? ` (${mine.message})` : ''}`);
      return `Breakpoint set at ${rel(root, file)}:${line}${args.condition ? ` if ${args.condition}` : ''} — ${status}.`;
    } catch (err) {
      return `Could not change breakpoints: ${err.message}`;
    }
  }

  if (!session) return 'No debug session is running, so there is nothing to ' + action.replace('_', ' ') + '. Ask the user to start one from Run and Debug in the IDE.';

  if (RUN_COMMANDS[action]) {
    const before = session.pauseSeq || 0;
    if (action !== 'pause' && !session.lastPaused) return 'The program is not paused, so it cannot ' + action.replace('_', ' ') + '. Use "pause" or set a breakpoint first.';
    const r = await session.command(RUN_COMMANDS[action], args.threadId != null ? { threadId: Number(args.threadId) } : {});
    if (!r || r.ok === false) return `${action} failed: ${(r && r.error) || 'unknown error'}`;
    const waitMs = Math.max(0, Math.min(Number.isFinite(Number(args.wait_ms)) ? Number(args.wait_ms) : (action === 'continue' ? 5000 : 3000), 30000));
    const state = await waitForStop(session, before, waitMs, d);
    if (state === 'ended') return `${action}: the debug session ended (the program finished or was stopped).`;
    if (state === 'running') return `${action}: sent. The program is running and did not pause within ${waitMs} ms; call IdeDebug "status" later.`;
    return `${action}: done.\n${formatPaused(session.lastPaused, root)}`;
  }

  if (action === 'evaluate') {
    const expression = String(args.expression || '').trim();
    if (!expression) return 'Give "expression" to evaluate.';
    if (expression.length > 4000) return 'The expression is too long (4000 characters at most).';
    const frameId = args.frameId != null ? Number(args.frameId) : undefined;
    const r = await session.command('evaluate', { expression, ...(frameId != null ? { frameId } : {}), context: 'repl' });
    if (!r || r.ok === false) return `Evaluate failed: ${(r && r.error) || 'unknown error'}`;
    const b = r.body || {};
    return `${expression} = ${short(b.result, 2000)}${b.type ? ` (${b.type})` : ''}${b.variablesReference ? `\n[variablesReference ${b.variablesReference}: call IdeDebug "variables" with it to expand]` : ''}`;
  }

  if (action === 'stack') {
    const r = await session.command('stackTrace', args.threadId != null ? { threadId: Number(args.threadId) } : {});
    if (!r || r.ok === false) {
      if (session.lastPaused) return formatPaused(session.lastPaused, root);
      return `Could not read the call stack: ${(r && r.error) || 'unknown error'}`;
    }
    const frames = (r.body && r.body.stackFrames) || [];
    if (!frames.length) return session.lastPaused ? formatPaused(session.lastPaused, root) : 'No call stack (the program is running).';
    return 'Call stack (top first):\n' + frames.slice(0, 30).map((f, i) => `${i}. ${f.name}${f.file ? ` — ${rel(root, f.file)}:${f.line}` : ''} [frameId ${f.id}]`).join('\n');
  }

  if (action === 'variables') {
    if (!session.lastPaused && !(Number(args.variablesReference) > 0)) return 'The program is not paused; variables can be read only while it is paused.';
    return variablesText(session, args, root);
  }
  return `Unknown action "${action}".`;
}

// ---- IdeProcesses: processes started from the IDE terminals ----

/** `ps -A -o pid=,ppid=,pcpu=,rss=,etime=,command=` -> [{ pid, ppid, cpu, rssKb, elapsed, command }] */
function parsePs(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), rssKb: Number(m[4]), elapsed: m[5], command: m[6] });
  }
  return rows;
}

/** Windows: CSV from `Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,WorkingSetSize,CommandLine,Name | ConvertTo-Csv`. */
function parseWinCsv(text) {
  const rows = [];
  const lines = String(text || '').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
  const header = lines.shift();
  if (!header) return rows;
  const cols = header.replace(/"/g, '').split(',');
  const at = (name) => cols.indexOf(name);
  const split = (l) => { const out = []; let cur = ''; let q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (c === ',' && !q) { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
  for (const l of lines) {
    const v = split(l);
    const pid = Number(v[at('ProcessId')]);
    if (!pid) continue;
    rows.push({ pid, ppid: Number(v[at('ParentProcessId')]) || 0, cpu: null, rssKb: Math.round((Number(v[at('WorkingSetSize')]) || 0) / 1024), elapsed: '', command: v[at('CommandLine')] || v[at('Name')] || '' });
  }
  return rows;
}

/** Every descendant of rootPid (depth-first, with depth). */
function descendants(rows, rootPid) {
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const out = [];
  const seen = new Set();
  const walk = (pid, depth) => {
    for (const c of kids.get(pid) || []) {
      if (seen.has(c.pid)) continue;
      seen.add(c.pid);
      out.push({ ...c, depth });
      walk(c.pid, depth + 1);
    }
  };
  walk(rootPid, 0);
  return out;
}

function readProcessTable({ execFileSync = require('child_process').execFileSync, platform = process.platform } = {}) {
  if (platform === 'win32') {
    const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,Name,CommandLine | ConvertTo-Csv -NoTypeInformation';
    return parseWinCsv(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 8000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }));
  }
  return parsePs(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,rss=,etime=,command='], { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024 }));
}

// Helpers between the terminal and the shell (the python pty helper, a node-pty worker) are not the user's work.
const HELPER = /(^|[\\/])python3?(\.\d+)?\s+-u\s+-c\s|pty-worker\.js|pty-host\.js/;
// An interactive shell with no script (`/bin/zsh -i`, `-bash`, `pwsh -NoLogo`): the terminal's own shell.
function isBareShell(command) {
  const parts = String(command || '').trim().split(/\s+/);
  const name = path.basename(parts[0] || '').replace(/^-/, '').replace(/\.exe$/i, '').toLowerCase();
  if (!['zsh', 'bash', 'fish', 'sh', 'dash', 'ksh', 'nu', 'pwsh', 'powershell', 'cmd'].includes(name)) return false;
  // Skip what Akron's shell integration adds itself (bash `--init-file <path> -i`, fish `--init-command …`,
  // pwsh `-EncodedCommand <b64>`): with them an idle tab read as "1 process running" (hunt, 12 Dec 2026).
  // ps prints the command line space-joined, so a path with spaces spans tokens up to the next flag.
  const rest = parts.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (/^--(init-file|rcfile)$/i.test(a) || /^-EncodedCommand$/i.test(a)) { while (i + 1 < rest.length && !rest[i + 1].startsWith('-')) i++; continue; }
    if (/^--init-command$/i.test(a)) return true;
    if (!/^(-[a-z]+|--login|--interactive|-NoLogo|-NoExit)$/i.test(a)) return false;
  }
  return true;
}

/**
 * Text listing the processes running under each IDE terminal.
 * sessions: [{ id, pid, shell, title }] (pty.listPtys() plus the snapshot's tab titles).
 */
function formatProcesses(sessions, rows, { includeShells = false } = {}) {
  const out = [];
  let total = 0;
  for (const s of sessions) {
    if (!s.pid) { out.push(`### ${s.title || s.id} (${s.shell || 'shell'}) — process id unknown (${s.backend || 'remote'} terminal)`); continue; }
    const tree = descendants(rows, s.pid).filter((r) => !HELPER.test(r.command));
    // The interactive shell itself sits at the top of the tree; its children are what the user started.
    const work = includeShells ? tree : tree.filter((r) => !(r.depth === 0 && isBareShell(r.command)));
    const base = work.length ? Math.min(...work.map((r) => r.depth)) : 0;
    out.push(`### ${s.title || s.id} (${s.shell || 'shell'}, terminal ${s.id})`);
    if (!work.length) { out.push('idle — no command running'); continue; }
    for (const r of work.slice(0, 40)) {
      total++;
      out.push(`${'  '.repeat(Math.min(r.depth - base, 6))}- pid ${r.pid}: ${short(r.command, 240)}${r.elapsed ? ` (running ${r.elapsed}` : ' ('}${r.cpu != null ? `, ${r.cpu}% cpu` : ''}${r.rssKb ? `, ${Math.round(r.rssKb / 1024)} MB` : ''})`);
    }
  }
  if (!sessions.length) return 'No IDE terminal is open.';
  out.unshift(`${total} process${total === 1 ? '' : 'es'} running in ${sessions.length} IDE terminal${sessions.length === 1 ? '' : 's'}:`);
  return out.join('\n');
}

async function listProcesses(args = {}, d = {}) {
  const pty = d.pty || require('./pty');
  const snapshot = d.snapshot || require('./agent-snapshot');
  const snap = snapshot.get();
  const titles = new Map(((snap && snap.terminal && snap.terminal.tabs) || []).map((t) => [t.id, t.title]));
  const sessions = (await Promise.resolve(pty.listPtys())).map((s) => ({ ...s, title: titles.get(s.id) || s.title || '' }));
  if (!sessions.length) return 'No IDE terminal is open.';
  let rows = [];
  try { rows = (d.readProcessTable || readProcessTable)(); } catch (err) { return `Could not read the process list: ${err.message}`; }
  return formatProcesses(sessions, rows, { includeShells: !!args.include_shells });
}

module.exports = { isBareShell, ACTIONS, READ_ONLY_ACTIONS, isReadOnlyAction, runDebug, setNotifier, listProcesses, formatProcesses, parsePs, parseWinCsv, descendants, readProcessTable, waitForStop };
