// A checklist the model wrote with TodoWrite and then never updated (owner's FableAI notes run,
// 9 Dec 11:45: the card said "Progress · 0/11" while eight of its files were already written).
// A step that names files counts as done once every one of those files has been written after the
// checklist; the next open step shows as in progress. The model's own statuses always win.

const FILE_RE = /(?:[\w.-]+\/)*[\w-][\w.-]*\.(?:js|mjs|cjs|jsx|ts|tsx|json|md|html?|css|scss|py|go|rs|java|rb|php|sql|sh|ya?ml|toml|txt|env|gitignore)\b|(?:^|[\s(,])\.(?:gitignore|env|npmrc|nvmrc)\b/gi;
const WRITE_RE = /^(Write|Edit|MultiEdit|StrReplace)$/;

function filesIn(text) {
  const raw = String(text || '');
  // "public/ (index.html, style.css, app.js)": the folder applies to the names in the brackets.
  const expanded = raw.replace(/([\w.-]+\/)\s*\(([^)]*)\)/g, (_, dir, list) => list.split(/[,\s]+/).filter(Boolean).map((n) => dir + n).join(' '));
  return [...new Set((expanded.match(FILE_RE) || []).map((f) => f.trim().replace(/^[(,]/, '').toLowerCase()))];
}

function writtenPaths(tools) {
  return (tools || []).filter((t) => t && WRITE_RE.test(String(t.name || '')) && t.status !== 'error' && t.status !== 'running')
    .map((t) => String((t.args && (t.args.file_path || t.args.path)) || '').replace(/\\/g, '/').toLowerCase())
    .filter(Boolean);
}

const matches = (paths, f) => paths.some((p) => p === f || p.endsWith('/' + f));

/** todos: the TodoWrite list; laterTools: the tools that ran after that TodoWrite call. */
export function inferTodoProgress(todos, laterTools) {
  const list = Array.isArray(todos) ? todos : [];
  const paths = writtenPaths(laterTools);
  if (!paths.length) return list;
  let inferred = false;
  const out = list.map((t) => {
    const st = t && (t.status || t.state);
    if (!t || st === 'completed' || st === 'skipped') return t;
    const files = filesIn(t.content);
    if (files.length && files.every((f) => matches(paths, f))) { inferred = true; return { ...t, status: 'completed', inferred: true }; }
    return t;
  });
  if (!inferred) return out;
  // Steps before the last one done that name no files (a quick check) were passed: done too.
  const isDone = (t) => t && ['completed', 'skipped'].includes(t.status || t.state);
  let last = -1; out.forEach((t, i) => { if (isDone(t)) last = i; });
  for (let i = 0; i < last; i++) {
    if (out[i] && !isDone(out[i]) && (out[i].status || out[i].state) !== 'in_progress' && !filesIn(out[i].content).length) out[i] = { ...out[i], status: 'completed', inferred: true };
  }
  if (out.some((t) => t && (t.status || t.state) === 'in_progress')) return out;
  const next = out.findIndex((t, i) => i > last && t && !isDone(t));
  if (next >= 0) out[next] = { ...out[next], status: 'in_progress' };
  return out;
}

export const _filesIn = filesIn;
