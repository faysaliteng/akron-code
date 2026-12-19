// While the debugger is paused, hovering an identifier (or a.b.c member
// chain) in Monaco evaluates it in the selected stack frame and shows the
// value inline.

import { ensureMonaco, monaco } from '../monacoSetup';

const KEYWORDS = new Set(['if', 'else', 'for', 'while', 'return', 'function', 'def', 'class', 'const', 'let', 'var', 'import', 'from', 'new', 'await', 'async', 'in', 'of', 'and', 'or', 'not', 'true', 'false', 'null', 'undefined', 'None', 'True', 'False', 'func', 'fn', 'pub', 'mut', 'struct', 'package', 'try', 'catch', 'except', 'with', 'lambda', 'yield', 'typeof', 'instanceof']);
const CHAIN_RE = /[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*/g;

// Expression under `column` (1-based) on `lineText`: hovering `b` in `a.b.c`
// gives `a.b`. Returns { expression, startColumn, endColumn } or null.
export function expressionAt(lineText, column) {
  const text = String(lineText || '');
  const idx = column - 1;
  CHAIN_RE.lastIndex = 0;
  let m;
  while ((m = CHAIN_RE.exec(text))) {
    const start = m.index;
    const end = start + m[0].length;
    if (idx < start || idx >= end) continue;
    // Cut the chain after the segment the cursor is on.
    let cut = end;
    for (let i = idx; i < end; i++) {
      if (text[i] === '.' || text[i] === '?') { cut = i; break; }
    }
    const expression = text.slice(start, cut);
    if (!expression || KEYWORDS.has(expression)) return null;
    return { expression, startColumn: start + 1, endColumn: cut + 1 };
  }
  return null;
}

function escapeFence(s) {
  return String(s).replace(/```/g, '`​``');
}

// getState() -> { paused, sessionId, frameId } ; evaluate(expr) -> Promise<{ ok, result, type }>
export function registerDebugHover(getState, evaluate) {
  ensureMonaco();
  const disposable = monaco.languages.registerHoverProvider('*', {
    async provideHover(model, position) {
      const st = getState();
      if (!st || !st.paused || !st.sessionId) return null;
      const hit = expressionAt(model.getLineContent(position.lineNumber), position.column);
      if (!hit) return null;
      try {
        const r = await evaluate(hit.expression);
        if (!r || !r.ok || r.result == null || r.result === '') return null;
        const value = String(r.result).slice(0, 2000);
        return {
          range: new monaco.Range(position.lineNumber, hit.startColumn, position.lineNumber, hit.endColumn),
          contents: [{ value: '```\n' + escapeFence(`${hit.expression} = ${value}`) + '\n```' + (r.type ? `\n\n*${r.type}*` : '') }],
        };
      } catch (_) {
        return null;
      }
    },
  });
  return () => { try { disposable.dispose(); } catch (_) {} };
}
