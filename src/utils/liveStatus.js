// Live work updates: say what is happening right now, in plain words.
//
// A long run used to show "Running tool… 6m 52s" or "planning" and nothing else,
// for minutes. These helpers turn the events Akron already receives into one
// short sentence per agent and one headline for the whole run.

const VERBS = [
  [/^(read|read_file|view|view_file|cat|open_file|notebookread)$/i, 'Reading'],
  [/^(edit|multiedit|write|write_file|create_file|replace|apply_patch|str_replace|notebookedit|update_file)/i, 'Editing'],
  [/^(bash|run_command|shell|exec|execute|terminal|run_terminal_cmd|local_shell)/i, 'Running'],
  [/^(grep|glob|search|find|list_dir|ls|codebase_search|file_search|find_by_name|grep_search)/i, 'Searching'],
  [/^(webfetch|websearch|web_search|fetch|browser_|ext_browser|read_url)/i, 'Browsing'],
  [/^(todowrite|update_plan|updateplan|task_boundary)/i, 'Working'], // its own list: nothing to tell (owner, 24 Dec 2026: no steps)
  [/^(task|agent|swarm)$/i, 'Delegating'],
];

export function toolPhrase(name, arg) {
  const n = String(name || '').trim();
  const a = String(arg || '').replace(/\s+/g, ' ').trim();
  const hit = VERBS.find(([re]) => re.test(n));
  const verb = hit ? hit[1] : n;
  if (!verb) return '';
  if (hit && hit[1] === 'Working') return verb;
  // A path is clearer as its last two parts; a command as its first words.
  const short = /[\\/]/.test(a) && !/\s/.test(a) ? a.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : a.slice(0, 70);
  if (short) return `${verb} ${short}`;
  // No argument yet: still say something a person can read.
  return hit ? ({ Reading: 'Reading a file', Editing: 'Editing a file', Running: 'Running a command', Searching: 'Searching the project', Browsing: 'Using the browser', Delegating: 'Delegating a task' }[verb] || verb) : verb;
}

const k = (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));

// The last full sentence an agent wrote: its own words for what it is doing.
export function lastSentence(text, max = 120) {
  const t = String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[*`#>]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  // JSON or code (a plan being written) is not a sentence anyone wants to read.
  if (/^[[{]/.test(t) || (t.match(/"\s*[:,}\]]|[{[]\s*"/g) || []).length >= 2 || (t.match(/[{}[\]";=]/g) || []).length > t.length * 0.06) return '';
  // Chinese, Japanese and Arabic sentences end in 。！？ and ؟, often with no space after them.
  const parts = t.split(/(?<=[.!?:])\s+|(?<=[。！？؟])\s*/).filter((s) => s.length > 12);
  const s = parts.length ? parts[parts.length - 1] : t;
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

// One line for one agent, from its progress record.
export function describeNow(progress, status) {
  const p = progress || {};
  const st = String(status || 'running');
  if (st === 'done') return '';
  if (st === 'queued') return 'Waiting to start';
  const open = (p.log || []).slice().reverse().find((e) => e && e.kind === 'tool' && !e.done);
  if (open) return toolPhrase(open.name, open.arg);
  if (p.currentTool && p.currentTool.name && !(p.log || []).length) return toolPhrase(p.currentTool.name, p.currentTool.arg);
  const said = lastSentence(p.last);
  if (said) return said;
  if (p.chars) return `Writing · ${k(p.chars)} characters`;
  if (p.think) return `Thinking · ${k(p.think)} characters`;
  return st === 'waiting' ? 'Waiting for a teammate' : 'Starting';
}

// A tool call's one-line argument, whatever the CLI calls it (Antigravity's run_command sends
// CommandLine). The same as toolArgText in agentTerminals.js (tests load each file on its own, so it
// cannot import; test/agy-tool-args.test.js keeps the two in step).
export function toolArgText(args, max = 80) {
  const x = args && typeof args === 'object' ? args : {};
  const cmd = String(x.command || x.cmd || x.script || x.CommandLine || x.commandLine || '').trim();
  const other = String(x.path || x.file_path || x.filePath || x.TargetFile || x.AbsolutePath || x.DirectoryPath || x.SearchPath
    || x.pattern || x.Pattern || x.query || x.Query || x.url || x.Url || x.text || x.description
    || (x.question || (Array.isArray(x.questions) && x.questions.map((q) => q && q.question).filter(Boolean).join(' · ')) || '')); // item 95 F5: every question the call asks
  return (cmd || other).replace(/\s+/g, ' ').trim().slice(0, max);
}

// The same progress reducer the worker cards use, for an agent that has no row
// (the Supervisor while it plans).
export function reduceProgress(prev, evt) {
  const p = prev || { chars: 0, tools: 0, last: '', log: [] };
  if (!evt) return p;
  if (evt.type === 'delta') {
    const text = String(evt.text || '');
    return { ...p, chars: (p.chars || 0) + text.length, last: ((p.last || '') + text).slice(-500) };
  }
  if (evt.type === 'thinking') return { ...p, think: (p.think || 0) + String(evt.text || '').length };
  if (evt.type === 'tool') {
    const arg = toolArgText(evt.args);
    const log = (p.log || []).slice();
    const seen = evt.id ? log.findIndex((e) => e.id === evt.id) : -1;
    if (seen >= 0) { if (arg) log[seen] = { ...log[seen], arg }; return { ...p, log }; }
    log.push({ kind: 'tool', id: evt.id || '', name: evt.name, arg, at: Date.now() });
    return { ...p, tools: (p.tools || 0) + 1, log: log.slice(-20) };
  }
  if (evt.type === 'toolResult') {
    const log = (p.log || []).slice();
    // With an id: that call. Without one: the oldest call of that name still open, since results come
    // back in the order the calls were made (hunt 59 r4, item 17: it marked the newest, even a done one).
    const j = evt.id ? log.findIndex((e) => e.id === evt.id) : log.findIndex((e) => !e.done && e.name === evt.name);
    if (j >= 0) log[j] = { ...log[j], done: true, isError: !!evt.isError };
    return { ...p, log };
  }
  return p;
}

// Headline for the whole run: { label, target }.
export function swarmHeadline(swarmInfo, subAgents) {
  if (!swarmInfo) return null;
  const team = (Array.isArray(subAgents) ? subAgents : []).filter((a) => a && a.role !== 'supervisor');
  const phase = String(swarmInfo.phase || 'planning');
  const sup = swarmInfo.supervisor || {};
  if (phase === 'planning' || !team.length) {
    return { label: 'Supervisor is planning the work', target: describeNow(sup.progress, 'running') };
  }
  if (phase === 'review') return { label: 'Supervisor is reviewing the results', target: describeNow(sup.progress, 'running') };
  if (phase === 'done') return { label: 'Finishing up', target: '' };
  const working = team.filter((a) => a.status === 'running' || a.status === 'working' || a.status === 'waiting');
  const failed = team.filter((a) => a.status === 'error').length;
  // Who works now, and no "1 of 4 done" beside it (owner, 25 Dec 2026: no counters in the chat).
  const label = (working.length ? `${working.length} agent${working.length === 1 ? '' : 's'} working` : 'Waiting for the agents') + (failed ? ` · ${failed} failed` : '');
  // Show the agent that acted most recently.
  const latest = working.slice().sort((a, b) => lastAt(b) - lastAt(a))[0];
  const now = latest ? describeNow(latest.progress, latest.status) : '';
  return { label, target: latest && now ? `${String(latest.name || '').slice(0, 40)}: ${now}` : '' };
}

function lastAt(a) {
  const log = (a && a.progress && a.progress.log) || [];
  return log.length ? Number(log[log.length - 1].at) || 0 : Number(a && a.startedAt) || 0;
}

// ---- Activity feed: one plain line per thing that happened in a team run ------

const dur = (ms) => {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};
const short = (v, n = 60) => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

// The feed line for an event, or '' when the event is not worth a line.
export function feedLine(evt, subTag = '') {
  if (!evt) return '';
  if (evt.type === 'subagent') {
    if (evt.role === 'supervisor' || String(evt.id || evt.name) === 'supervisor') return '';
    const name = short(evt.name || evt.id || 'Agent');
    const st = String(evt.status || '');
    if (st === 'started' || st === 'running') return `${name} started${evt.model ? ' on ' + evt.model : ''}`;
    if (st === 'error') return `${name} failed${evt.reason ? ': ' + short(evt.reason, 90) : ''}`;
    if (st === 'stopped' || st === 'killed') return `${name} stopped${evt.reason ? ': ' + short(evt.reason, 90) : ''}`;
    if (st === 'queued' || st === 'waiting') return '';
    return `${name} finished${evt.ms ? ' in ' + dur(evt.ms) : ''}`;
  }
  if (evt.type === 'swarm') {
    const n = (evt.tasks || []).length;
    if (evt.phase === 'planned') return `Plan ready: ${n} task${n === 1 ? '' : 's'}`;
    if (evt.phase === 'dispatched') return 'All agents reported. The Supervisor is reviewing the results';
    if (evt.phase === 'monitor') { const w = [...(evt.stalled || []), ...(evt.addressed || [])]; return w.length ? `Checking on ${short(w.join(', '), 80)}` : ''; }
    if (evt.phase === 'budget') return `Stopped early: ${short(evt.reason, 100)}`;
    if (evt.phase === 'plan-failed') return `Planning failed: ${short(evt.error, 100)}`;
    if (evt.phase === 'done') return `Team run finished${evt.ms ? ' in ' + dur(evt.ms) : ''}`;
    return '';
  }
  if (evt.type === 'orchestrator' && evt.to) {
    const who = subTag && subTag !== 'supervisor' ? short(subTag, 40) + ': ' : (subTag === 'supervisor' ? 'Supervisor: ' : '');
    return `${who}switched from ${evt.from || 'the first model'} to ${evt.to}${evt.reason ? ' — ' + short(evt.reason, 90) : ''}`;
  }
  return '';
}

// Append a line to swarmInfo.feed (newest last, capped, no immediate repeats).
export function pushFeed(swarmInfo, text, at = Date.now()) {
  if (!swarmInfo || !text) return swarmInfo;
  const feed = Array.isArray(swarmInfo.feed) ? swarmInfo.feed : [];
  if (feed.slice(-4).some((f) => f.text === text)) return swarmInfo;
  return { ...swarmInfo, feed: [...feed, { at, text }].slice(-40) };
}

// Item 81 F30 (hand test 4 Dec, 17:01:33): while a Bash call waited on the Allow card, the chat's live
// rows read "Running tool… 10s" and "Running… for i in 1 2; do echo nine $i; … 9.6s", though nothing had
// run yet (the terminal and the status bar already said "needs your OK"). Given the chat's pending
// Allow cards, this names the call that waits, so those rows can say so instead of "Running…".
export function awaitingOk(permissions) {
  const list = (Array.isArray(permissions) ? permissions : []).filter(Boolean);
  if (!list.length) return null;
  const p = list[0];
  const a = (p && p.args) || {};
  const raw = a.command || a.cmd || a.file_path || a.path || a.filePath || a.url || a.pattern || a.query || a.description || p.summary || '';
  let target = String(raw || '').replace(/\s+/g, ' ').trim();
  if (/[\\/]/.test(target) && !/\s/.test(target)) target = target.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
  if (target.length > 72) target = target.slice(0, 69) + '…';
  return {
    tool: String(p.tool || ''),
    toolUseId: p.toolUseId ? String(p.toolUseId) : null,
    // Item 90 F2: every call on an Allow card in this chat; none of them has started.
    toolUseIds: list.map((x) => (x && x.toolUseId ? String(x.toolUseId) : '')).filter(Boolean),
    target,
    count: list.length,
    label: list.length > 1 ? `Waiting for your OK (${list.length} calls)` : 'Waiting for your OK',
  };
}
