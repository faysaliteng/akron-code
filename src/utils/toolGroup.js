// The one-line summary over a turn's tool calls ("Ran 2 commands, read 1 file · tip.js").
// Moved out of WorkspaceViews.jsx so it can be tested on its own.
import { summarizeChangedFiles } from '../components/LiveProgress.jsx';
import { declinedResult } from './agentTerminals.js';
import { isCliPlanFile } from '../review-helpers.mjs';
import { tr, tfCount } from './r1-i18n.js';

// ── Change accounting ──────────────────────────────────────────────────────
// Example summarises a run inline — "Ran 6 commands, read and edited
// opencode.json, 1 blocked +2 −2" — instead of dumping a column of tool JSON.
// The counters are derived from the args the model actually sent, so they can
// never drift from what hit disk.
export const BLOCKED_RE = /denied at permission|prompt blocked|blocked by hook|not available to this sub-agent|blocked by pretooluse|needs approval|permission denied|user rejected/i;

export function isBlockedRow(t) {
  if (!t || t.status !== 'error') return false;
  return BLOCKED_RE.test(String(t.result || ''));
}

// Item 90 (hand test 4 Dec, 18:08): the latest reply's footer read "108 tasks" in a chat where nothing had
// run in the background, and its link opened a run log reading "Replay (30) · Checkpoints (0)". The count
// took every command, helper and checkpoint in the chat, commands that were never run included. Only work
// started with run_in_background keeps going after its call returns, so only that is a background task.
export function isBackgroundTask(t) {
  if (!t) return false;
  if (!(t.background === true || (t.args && t.args.run_in_background === true))) return false;
  if (t.status === 'error' && (isBlockedRow(t) || declinedResult(t.result || t.error))) return false;
  return true;
}

// Item 90 F2 (hand test 4 Dec, 19:34): while a background command waited on the Allow card the footer read
// "5 background tasks", then 4 once it was skipped. A call still on an Allow card has not started.
export function backgroundTaskCount(tools, waitingOk) {
  const waiting = new Set((waitingOk && waitingOk.toolUseIds) || []);
  return (tools || []).filter((t) => isBackgroundTask(t) && !(t && t.status === 'running' && waiting.has(String(t.id)))).length;
}

// Bucket a tool call into the vocabulary the summary line speaks.
// Tool names differ by CLI: Claude Code (Bash, Write…), Antigravity (run_command, write_to_file,
// view_file…), Codex, Cursor and Copilot. An Antigravity turn showed "3 other tools, 2 other
// tools" for what were a file write and two commands (3 Dec 15:58, item 38b).
// Item 81 F32 (4 Dec 17:13): Claude Code's Agent call counted as "1 other tool"; it is a delegated task.
const TOOL_KINDS = {
  command: ['bash', 'run_command', 'run_terminal_cmd', 'shell', 'exec_command', 'execute_command', 'terminal', 'command'],
  file: ['read', 'readfile', 'read_file', 'ls', 'listdir', 'list_dir', 'listfiles', 'list_directory', 'view_file', 'view_code_item', 'view_file_outline'],
  write: ['write', 'write_to_file', 'write_file', 'create_file'],
  edit: ['edit', 'multiedit', 'strreplace', 'str_replace', 'replace_file_content', 'multi_replace_file_content', 'edit_file', 'apply_patch', 'applypatch'],
  search: ['glob', 'grep', 'search', 'grep_search', 'find_by_name', 'codebase_search', 'search_files', 'file_search'],
  page: ['webfetch', 'websearch', 'browser_open', 'browser_navigate', 'read_url_content', 'search_web', 'web_search', 'fetch'],
  plan: ['todowrite', 'todo_write', 'exitplanmode', 'update_plan'],
  agent: ['task', 'agent'],
  // Item 95 (hand test 4 Dec 22:27): a question on Akron's card read "1 other tool" in the group's line.
  ask: ['askuserquestion', 'ask_user_question', 'ask_followup_question'],
};
const KIND_OF = new Map(Object.entries(TOOL_KINDS).flatMap(([k, names]) => names.map((n) => [n, k])));
export function groupKind(name) {
  return KIND_OF.get(String(name || '').toLowerCase()) || 'other';
}
// Item 95 F9 (hand test 4 Dec 22:02): Claude Code's Write of its own plan file read "Wrote 1 file … +32 −0".
function rowKind(t) {
  const k = groupKind(t && t.name);
  return (k === 'write' || k === 'edit') && t.args && isCliPlanFile(t.args.file_path || t.args.path) ? 'plan' : k;
}

// Every part of the line is one string of the catalog with its number in it, so each language keeps its own word order:
// the line stayed English in all the others (26 Dec 2026).
const FILE_WORDS = {
  file: {
    done: { one: 'read {n} file', other: 'read {n} files' },
    running: { one: 'reading {n} file', other: 'reading {n} files' },
    not: { one: '{n} file not read', other: '{n} files not read' },
  },
  write: {
    done: { one: 'wrote {n} file', other: 'wrote {n} files' },
    running: { one: 'writing {n} file', other: 'writing {n} files' },
    not: { one: '{n} file not written', other: '{n} files not written' },
  },
  edit: {
    done: { one: 'edited {n} file', other: 'edited {n} files' },
    running: { one: 'editing {n} file', other: 'editing {n} files' },
    not: { one: '{n} file not edited', other: '{n} files not edited' },
  },
};

// Item 81 F32 (hand test 4 Dec, 17:13): a helper's command waited on the Allow card while the group
// read "Ran 1 command, 1 other tool" (spinner on), and after it was denied the header still said "Ran 1
// command" above its own "Not run" row. A command is counted as ran, running or not run, as its row says.
// `inWords(name)` says what a tool did that has no bucket of its own ("clicked in the page", "used SwoopDive"): the line read
// "4 other tools", which tells nobody anything (owner, 25 Dec 2026: every step in words).
export function describeGroup(rows, inWords = null) {
  const counts = new Map();
  const files = [];
  let added = 0;
  let removed = 0;
  let blocked = 0;
  let failed = 0;
  let cmdRunning = 0;
  let cmdNotRun = 0;
  let agentsRunning = 0;
  let asked = 0;
  // Item 99 (hand test 4 Dec 23:43): an Edit declined on the Allow card read "Edited 1 file, asked 2 questions" above
  // its own "Not edited …/notes.txt" row. A file call is counted as done, under way or not done, as its row says
  // (rows: any failed write or edit reads "Not written"/"Not edited"; only a declined read reads "Not read").
  // Item 99 F1 (hand test 5 Dec 00:35): the model's first Edit of notes.txt missed ("theta6"; the file had "THETA6") and
  // its second worked, and the group read "Edited 1 file, 1 file not edited" for the one file. Each file is counted
  // once per kind: under way while a call on it runs, else done if any call on it worked, else not done.
  const fileState = { file: new Map(), write: new Map(), edit: new Map() };
  const RANK = { not: 1, done: 2, running: 3 };
  rows.forEach((t, i) => {
    const kind = rowKind(t);
    if (!(kind in fileState)) return;
    const p = (t.args && (t.args.path || t.args.file_path || t.args.TargetFile || t.args.AbsolutePath || t.args.target_file)) || '';
    const key = p ? String(p).replace(/\\/g, '/') : '#' + i;
    const state = t.status === 'running' ? 'running'
      : t.status === 'error' && (kind !== 'file' || declinedResult(t.result || t.error)) ? 'not' : 'done';
    const prev = fileState[kind].get(key);
    if (!prev || RANK[state] > RANK[prev]) fileState[kind].set(key, state);
  });
  const fileCount = (kind, state) => [...fileState[kind].values()].filter((v) => v === state).length;
  for (const t of rows) {
    const kind = rowKind(t);
    counts.set(kind, (counts.get(kind) || 0) + 1);
    // Item 98 (hand test 4 Dec 23:22): one call with two questions read "asked 1 question"; count the questions.
    if (kind === 'ask') asked += Array.isArray(t.args && t.args.questions) && t.args.questions.length ? t.args.questions.length : 1;
    if (kind === 'command' && t.status === 'running') cmdRunning += 1;
    else if (kind === 'command' && t.status === 'error' && declinedResult(t.result || t.error)) cmdNotRun += 1;
    if (kind === 'agent' && t.status === 'running') agentsRunning += 1;
    if (isBlockedRow(t)) blocked += 1;
    // A step that failed (not one the user declined or a rule blocked) shows on the closed group line too:
    // "Ran 3 commands" hid a failed build until the group was opened (review, 12 Dec 2026).
    else if (t.status === 'error' && !declinedResult(t.result || t.error)) failed += 1;
    if (kind === 'file' || kind === 'write' || kind === 'edit') {
      const p = (t.args && (t.args.path || t.args.file_path || t.args.TargetFile || t.args.AbsolutePath || t.args.target_file)) || '';
      const name = String(p).replace(/\\/g, '/').split('/').filter(Boolean).pop();
      if (name && !files.includes(name)) files.push(name);
    }
  }
  // The same count as the "files changed" bar under the answer (owner, 13 Dec 2026: the line read
  // "+317 −9" over a bar reading "+308"): a file made in these calls counts the lines it ends with,
  // not every edit on the way, and failed calls change nothing.
  const net = summarizeChangedFiles(rows);
  added = net.totalAdded;
  removed = net.totalRemoved;
  const parts = [];
  const n = (k) => counts.get(k) || 0;
  const cmdRan = n('command') - cmdRunning - cmdNotRun;
  if (cmdRan) parts.push(tfCount(cmdRan, { one: 'ran {n} command', other: 'ran {n} commands' }));
  if (cmdRunning) parts.push(tfCount(cmdRunning, { one: 'running {n} command', other: 'running {n} commands' }));
  if (cmdNotRun) parts.push(tfCount(cmdNotRun, { one: '{n} command not run', other: '{n} commands not run' }));
  for (const kind of ['file', 'write', 'edit']) {
    for (const state of ['done', 'running', 'not']) {
      const count = fileCount(kind, state);
      if (count) parts.push(tfCount(count, FILE_WORDS[kind][state]));
    }
  }
  if (n('search')) parts.push(tfCount(n('search'), { one: 'searched {n}×', other: 'searched {n}×' }));
  if (n('page')) parts.push(tfCount(n('page'), { one: 'fetched {n} page', other: 'fetched {n} pages' }));
  const agentsDone = n('agent') - agentsRunning;
  if (agentsDone) parts.push(tfCount(agentsDone, { one: 'delegated {n} task', other: 'delegated {n} tasks' }));
  if (agentsRunning) parts.push(tfCount(agentsRunning, { one: 'delegating {n} task', other: 'delegating {n} tasks' }));
  if (asked) parts.push(tfCount(asked, { one: 'asked {n} question', other: 'asked {n} questions' }));
  if (n('plan')) parts.push(tr('updated the plan'));
  const others = rows.filter((t) => rowKind(t) === 'other');
  const said = inWords ? [...new Set(others.map((t) => inWords(t.name)).filter(Boolean))] : [];
  if (said.length) parts.push(...said.slice(0, 3), ...(said.length > 3 ? [tr('and more')] : []));
  else if (others.length) parts.push(tfCount(others.length, { one: 'used {n} other tool', other: 'used {n} other tools' }));
  let text = parts.join(', ');
  // Name at most two touched files: the point is orientation, not an inventory.
  if (files.length) {
    const shown = files.slice(0, 2).join(', ');
    text += (text ? ' · ' : '') + (files.length > 2 ? tr('{files} and {n} more', { files: shown, n: files.length - 2 }) : shown);
  }
  if (!text) text = tfCount(rows.length, { one: '{n} tool call', other: '{n} tool calls' });
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return { text, added, removed, blocked, failed };
}

// Item 97 (hand test of item 95, 4 Dec 23:02): an empty thinking block between a question and an Edit split one
// run of calls into two rows ("Asked …" and "Edited …") where a group ("Edited 1 file, asked 1 question") belongs.
// A part of a reply that draws nothing (empty thinking or text) is dropped, and the runs of calls around it join.
export function tidySegments(segments) {
  const out = [];
  for (const s of Array.isArray(segments) ? segments : []) {
    if (!s) continue;
    if (s.type !== 'tools' && !String(s.text || '').trim()) continue;
    const last = out[out.length - 1];
    if (s.type === 'tools' && last && last.type === 'tools') {
      out[out.length - 1] = { ...last, ids: [...(last.ids || []), ...(s.ids || [])] };
      continue;
    }
    // Two texts in a row are one: drawn as two blocks, "This reply failed" stood on the last line with no room between.
    if (s.type === 'text' && last && last.type === 'text') {
      out[out.length - 1] = { ...last, text: String(last.text || '') + String(s.text || '') };
      continue;
    }
    out.push(s);
  }
  return out;
}

// Owner, 13 Dec 2026 ("clean like opencode"): a small model that thinks between every step left a finished
// reply as "Thought ›, Ran…, Thought ›, Wrote…, Thought ›, Done, Thought ›, — node test.js printed ok", its
// thinking even cutting a sentence in two. Once the reply is finished its thinking is one "Thought" at the top
// (the parts in order, kept whole), the runs of calls it separated are one line, and the text it split is
// joined again exactly as it streamed. The saved reply is not changed; a live reply is drawn as it comes.
export function foldThoughts(segments) {
  const list = tidySegments(segments);
  const idx = list.map((s, i) => (s.type === 'thinking' ? i : -1)).filter((i) => i >= 0);
  if (!idx.length || (idx.length === 1 && idx[0] === 0)) return list;
  const thought = { type: 'thinking', text: idx.map((i) => String(list[i].text || '').trim()).filter(Boolean).join('\n\n') };
  const rest = [];
  for (const s of list) {
    if (s.type === 'thinking') continue;
    const last = rest[rest.length - 1];
    if (last && s.type === 'tools' && last.type === 'tools') {
      rest[rest.length - 1] = { ...last, ids: [...(last.ids || []), ...(s.ids || [])] };
    } else if (last && s.type !== 'tools' && last.type === s.type) {
      rest[rest.length - 1] = { ...last, text: String(last.text || '') + String(s.text || '') };
    } else {
      rest.push(s);
    }
  }
  return [thought, ...rest];
}
