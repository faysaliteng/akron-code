// The plan under a reply (owner, 25 Dec 2026: "show steps and plans same like claude app do", without "2/2" or "1/1").
// The agent keeps its list with whatever its engine calls it: TodoWrite (Akron's own models, OpenCode, Cursor, ZCode, and
// Claude Code through Akron's bridge), update_plan (Codex), todo_write (Grok), SetTodoList (Kimi), write_todos (Gemini),
// update_todo (Copilot, a Markdown list), TaskCreate / TaskUpdate (a board, one call per step). One shape comes out:
// [{ text, doing, state }], state 'done' | 'now' | 'open' | 'left' (given up).
import { inferTodoProgress } from './todoProgress.js';
import { isListCall } from './toolResultText.js';

const nameOf = (t) => String((t && t.name) || '').replace(/^mcp__akron__/i, '').toLowerCase();
const words = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 240);

function stateOf(s, completed) {
  const v = String(s == null ? '' : s).toLowerCase();
  if (completed === true || /complet|done|finish/.test(v)) return 'done';
  if (/progress|active|doing|running|current/.test(v)) return 'now';
  if (/cancel|skip|abandon|delete/.test(v)) return 'left';
  return 'open';
}

/** "- [x] Read the file" lines, or a list sent as JSON text. */
function listFromText(text) {
  const s = String(text || '').trim();
  if (/^[[{]/.test(s)) { try { const v = JSON.parse(s); return [v, v && v.todos, v && v.plan].find(Array.isArray) || null; } catch (_) { return null; } } // anything else in it took the whole chat down
  const rows = [...s.matchAll(/^\s*(?:[-*]|\d+[.)])\s*\[( |x|X|-|~|>)\]\s*(.+)$/gm)];
  return rows.length ? rows.map((m) => ({ content: m[2], status: /x/i.test(m[1]) ? 'completed' : m[1] === ' ' ? 'pending' : 'in_progress' })) : null;
}

function listIn(args) {
  const a = args && typeof args === 'object' ? args : {};
  for (const v of [a.todos, a.plan, a.items, a.tasks, a.steps]) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') { const l = listFromText(v); if (l) return l; }
  }
  return null;
}

const step = (x) => {
  const o = x && typeof x === 'object' ? x : { content: x };
  // A number in front ("2. Run the tests") is a count again: the list has its order.
  const text = words(o.content || o.step || o.title || o.subject || o.text || o.description || o.activeForm).replace(/^(?:step\s*)?\d{1,2}\s*[.):]\s+/i, '');
  return { id: o.id == null ? '' : String(o.id), text, doing: words(o.activeForm || o.active_form), state: stateOf(o.status || o.state, o.completed) };
};

/** The newest plan in a turn's calls, or [] (one step is no plan). `tools`: the turn's tool calls, oldest first. */
export function planOf(tools) {
  let steps = [];
  let at = -1;
  let made = 0;
  (Array.isArray(tools) ? tools : []).forEach((t, i) => {
    if (!t || t.parentId || t.status === 'error' || !isListCall(t.name)) return; // a helper's list is its own
    const name = nameOf(t);
    const a = t.args && typeof t.args === 'object' ? t.args : {};
    if (name === 'taskcreate') {
      made += 1;
      const id = (/#(\d+)/.exec(typeof t.result === 'string' ? t.result : '') || [])[1] || String(made);
      const s = step({ ...a, id });
      if (s.text) { steps = [...steps, s]; at = i; }
      return;
    }
    if (name === 'taskupdate') {
      const id = String(a.taskId || a.task_id || a.id || '');
      if (!steps.some((s) => s.id === id)) return;
      if (/delete/i.test(String(a.status || ''))) steps = steps.filter((s) => s.id !== id);
      else steps = steps.map((s) => (s.id === id ? { ...s, text: words(a.subject) || s.text, doing: words(a.activeForm) || s.doing, state: a.status ? stateOf(a.status) : s.state } : s));
      at = i;
      return;
    }
    if (/read|list$|get$|boundary/.test(name) && name !== 'settodolist' && name !== 'todolist') return;
    const list = listIn(a);
    if (!list) return;
    const next = list.map(step);
    if (a.merge === true && steps.length) {
      const known = new Map(next.filter((s) => s.id).map((s) => [s.id, s]));
      steps = [...steps.map((s) => (s.id && known.has(s.id) ? { ...s, ...known.get(s.id), text: known.get(s.id).text || s.text } : s)), ...next.filter((s) => s.text && !steps.some((k) => k.id && k.id === s.id))];
    } else steps = next.filter((s) => s.text);
    at = i;
  });
  if (steps.length < 2) return [];
  // Steps whose files were written after the list are done, though the model forgot to tick them.
  const seen = inferTodoProgress(steps.map((s) => ({ ...s, content: s.text, status: s.state === 'done' ? 'completed' : s.state === 'now' ? 'in_progress' : s.state === 'left' ? 'skipped' : 'pending' })), (tools || []).slice(at + 1));
  return seen.map(({ text, doing, status }) => ({ text, doing, state: status === 'completed' ? 'done' : status === 'in_progress' ? 'now' : status === 'skipped' ? 'left' : 'open' }));
}
