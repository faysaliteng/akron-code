// Item 93 (hand test 4 Dec, 18:22): a helper's row, opened, showed its result as raw JSON:
// [{"type":"text","text":"  <tools-used-before-summary>Bash</tools-used-before-summary>\n  \n[Subagent hand-back] …
// Claude Code hands an Agent call's result back as content blocks, framed for the model (a tag listing the
// helper's tools, a "[Subagent hand-back]" preamble, every report line indented, the agent's id and a
// <usage> block). A person reads the report itself.

/** The text of a tool result: content blocks (also as JSON text) become their text. */
export function resultBlocksText(result) {
  if (result == null) return '';
  if (Array.isArray(result)) return blocksText(result) ?? '';
  if (typeof result === 'object') {
    if (typeof result.content === 'string') return result.content;
    if (Array.isArray(result.content)) return blocksText(result.content) ?? '';
    if (typeof result.text === 'string') return result.text;
    if (typeof result.output === 'string') return result.output;
    try { return JSON.stringify(result); } catch (_) { return String(result); }
  }
  const s = String(result);
  if (/^\s*\[\s*\{/.test(s)) {
    try {
      const text = blocksText(JSON.parse(s));
      if (text != null) return text;
    } catch (_) { /* not JSON: shown as it is */ }
  }
  return s;
}

function blocksText(arr) {
  if (!Array.isArray(arr) || !arr.length || !arr.every((b) => b && typeof b === 'object' && typeof b.type === 'string')) return null;
  return arr.map((b) => (typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
}

const ASYNC_RE = /^\s*Async agent launched successfully\b/;
// Item 93 F3 (hand test 4 Dec 22:52): Claude Code now hands a helper's report back through the helper's own
// SubagentHandback call (its `message` is the report). The Agent call's result then only says "This agent's
// report was delivered to you as a message from "<id>" (its SubagentHandback call). Read it there; …".
const HANDBACK_NOTE_RE = /^\s*This agent's report was delivered to you as a message from "[^"]*" \(its SubagentHandback call\)\.[^\n]*/;

/** A helper's report without the frame Claude Code puts around it for the model. */
export function agentReportText(text) {
  const s = String(text || '');
  if (ASYNC_RE.test(s)) return 'Started in the background; it reports back when it finishes.';
  if (HANDBACK_NOTE_RE.test(s)) return 'It reported back in its own message.';
  let t = s.replace(/<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>/g, '');
  const frame = t.match(/\[Subagent hand-back\][\s\S]*?The report follows:[ \t]*\n/);
  if (frame) t = t.slice(frame.index + frame[0].length);
  t = t.replace(/<usage>[\s\S]*?<\/usage>/g, '');
  t = t.split('\n').filter((l) => !/^agentId: \S+/.test(l)).join('\n');
  const lines = t.split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  t = lines.map((l) => l.slice(Math.min(cut, l.match(/^ */)[0].length))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t || s.trim();
}

/** A call that hands work to a helper (Claude Code's Agent, earlier Task). */
export function isHelperCall(name) {
  const n = String(name || '').toLowerCase();
  return n === 'agent' || n === 'task';
}

/** Claude Code's call by which a helper hands its report back (item 93 F3). */
export function isHandbackCall(name) {
  return String(name || '').toLowerCase() === 'subagenthandback';
}

function handbackMessage(t) {
  const m = t && t.args && t.args.message;
  return typeof m === 'string' && m.trim() ? m.trim() : '';
}

/** The agent's own list of what is still to do (Akron's and Claude Code's TodoWrite, Codex's update_plan, the task
 *  board). Such a call has no row and is not counted as work: what it holds stands as the plan under the reply
 *  (utils/planSteps.js, owner 24 and 25 Dec 2026). /todos prints it when the user asks. */
const LIST_CALLS = new Set(['todowrite', 'todo_write', 'todoread', 'todo_read', 'todo', 'updatetodos', 'update_plan', 'updateplan', 'task_boundary', 'taskcreate', 'taskupdate', 'tasklist', 'taskget', 'settodolist', 'todolist', 'write_todos', 'update_todo']);
export function isListCall(name) {
  return LIST_CALLS.has(String(name || '').replace(/^mcp__akron__/i, '').toLowerCase());
}

/** The running call the live line under a reply shows (LiveToolActivityCard): the newest one, not a Swarm (its panel
 *  tells of it) and not the agent's own list. Its row waits until it has ended: one command was on three lines. */
export function liveLineCall(tools) {
  return [...(tools || [])].reverse().find((t) => t && t.status === 'running' && t.name !== 'Swarm' && !isListCall(t.name)) || null;
}

/** The step that has just ended, while the next one has not begun and nothing is written yet: the live line keeps its place then. It
 *  went away after every step and came back with the next, and the plan under it hopped up and down each time. */
export function stepJustEnded(live) {
  const segs = (live && live.segments) || [];
  const last = [...segs].reverse().find((s) => s && (s.type === 'tools' || String(s.text || '').trim()));
  if (!last || last.type !== 'tools') return null;
  const ids = new Set((last.ids || []).map(String));
  return [...(live.tools || [])].reverse().find((t) => t && ids.has(String(t.id)) && !isListCall(t.name)) || null;
}

/** A helper's SubagentHandback call joins its Agent call: the report shows on the Delegated row, and the
 *  hand-back is no row of its own. One whose Agent call is not in `all` stays (it reads "Reported back"). */
export function foldHandbacks(tools, all = tools) {
  const given = Array.isArray(tools) ? tools : [];
  const list = given.some((t) => t && isListCall(t.name)) ? given.filter((t) => !(t && isListCall(t.name))) : given;
  if (!list.some((t) => t && isHandbackCall(t.name))) return list;
  const pool = Array.isArray(all) ? all : list;
  const ids = new Set(pool.map((t) => t && t.id).filter(Boolean).map(String));
  const reports = new Map();
  for (const t of pool) if (t && isHandbackCall(t.name) && t.parentId && handbackMessage(t)) reports.set(String(t.parentId), handbackMessage(t));
  return list
    .filter((t) => !(t && isHandbackCall(t.name) && t.parentId && ids.has(String(t.parentId))))
    .map((t) => (t && t.id && reports.has(String(t.id)) && isHelperCall(t.name) ? { ...t, handback: reports.get(String(t.id)) } : t));
}

/** What a tool row shows when opened. */
export function toolResultDisplay(name, result, t) {
  if (isHelperCall(name) && t && typeof t.handback === 'string' && t.handback.trim()) return t.handback.trim();
  if (isHandbackCall(name) && handbackMessage(t)) return handbackMessage(t);
  const text = resultBlocksText(result);
  return isHelperCall(name) ? agentReportText(text) : text;
}
