// VS Code language-configuration.json -> Monaco LanguageConfiguration (pure; tested in node).
// Covers comments, brackets, colorizedBracketPairs, autoClosingPairs (incl. notIn),
// autoCloseBefore, surroundingPairs, wordPattern, folding (markers, offSide),
// indentationRules and onEnterRules. Patterns may be strings or { pattern, flags }.

// monaco.languages.IndentAction
const INDENT_ACTION = { none: 0, indent: 1, indentoutdent: 2, outdent: 3 };

export function toRegExp(x) {
  try {
    if (typeof x === 'string') return new RegExp(x);
    if (x && typeof x.pattern === 'string') {
      const flags = String(x.flags || '').replace(/[^dgimsuy]/g, '');
      try { return new RegExp(x.pattern, flags); } catch (e) {
        // Patterns written for VS Code's engine can use escapes that unicode mode rejects.
        if (/u/.test(flags)) return new RegExp(x.pattern, flags.replace('u', ''));
        throw e;
      }
    }
  } catch (_) {}
  return undefined;
}

function pairs(arr) {
  if (!Array.isArray(arr)) return undefined;
  const out = [];
  for (const p of arr) {
    if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') out.push({ open: p[0], close: p[1] });
    else if (p && typeof p.open === 'string' && typeof p.close === 'string') {
      const notIn = Array.isArray(p.notIn) ? p.notIn.filter((x) => x === 'string' || x === 'comment') : typeof p.notIn === 'string' ? [p.notIn] : undefined;
      out.push(notIn && notIn.length ? { open: p.open, close: p.close, notIn } : { open: p.open, close: p.close });
    }
  }
  return out;
}

function charPairs(arr) {
  return Array.isArray(arr) ? arr.filter((b) => Array.isArray(b) && b.length === 2 && typeof b[0] === 'string' && typeof b[1] === 'string') : undefined;
}

function onEnterRule(r) {
  if (!r || !r.beforeText || !r.action) return null;
  const beforeText = toRegExp(r.beforeText);
  if (!beforeText) return null;
  const a = r.action;
  const indent = INDENT_ACTION[String(a.indent || a.indentAction || 'none').toLowerCase()];
  const action = { indentAction: indent === undefined ? 0 : indent };
  if (typeof a.appendText === 'string') action.appendText = a.appendText;
  if (typeof a.removeText === 'number') action.removeText = a.removeText;
  const out = { beforeText, action };
  const afterText = r.afterText ? toRegExp(r.afterText) : undefined;
  const previousLineText = r.previousLineText ? toRegExp(r.previousLineText) : undefined;
  if (afterText) out.afterText = afterText;
  if (previousLineText) out.previousLineText = previousLineText;
  return out;
}

export function toLanguageConfiguration(c) {
  if (!c || typeof c !== 'object') return null;
  const out = {};
  if (c.comments) {
    const cm = {};
    if (typeof c.comments.lineComment === 'string') cm.lineComment = c.comments.lineComment;
    else if (c.comments.lineComment && typeof c.comments.lineComment.comment === 'string') cm.lineComment = c.comments.lineComment.comment; // newer { comment, noIndent } form
    const bc = charPairs([c.comments.blockComment]);
    if (bc && bc.length) cm.blockComment = bc[0];
    if (Object.keys(cm).length) out.comments = cm;
  }
  const brackets = charPairs(c.brackets);
  if (brackets) out.brackets = brackets;
  const colorized = charPairs(c.colorizedBracketPairs);
  if (colorized) out.colorizedBracketPairs = colorized;
  const ac = pairs(c.autoClosingPairs);
  if (ac) out.autoClosingPairs = ac;
  if (typeof c.autoCloseBefore === 'string') out.autoCloseBefore = c.autoCloseBefore;
  const sp = pairs(c.surroundingPairs);
  if (sp) out.surroundingPairs = sp.map(({ open, close }) => ({ open, close }));
  const wp = c.wordPattern ? toRegExp(c.wordPattern) : undefined;
  if (wp) out.wordPattern = wp;
  if (c.folding) {
    const f = {};
    if (typeof c.folding.offSide === 'boolean') f.offSide = c.folding.offSide;
    const start = c.folding.markers && toRegExp(c.folding.markers.start);
    const end = c.folding.markers && toRegExp(c.folding.markers.end);
    if (start && end) f.markers = { start, end };
    if (Object.keys(f).length) out.folding = f;
  }
  if (c.indentationRules) {
    const ir = {};
    for (const k of ['increaseIndentPattern', 'decreaseIndentPattern', 'indentNextLinePattern', 'unIndentedLinePattern']) { const r = toRegExp(c.indentationRules[k]); if (r) ir[k] = r; }
    // Monaco requires both of these when indentationRules is set.
    if (ir.increaseIndentPattern && ir.decreaseIndentPattern) out.indentationRules = ir;
  }
  if (Array.isArray(c.onEnterRules)) {
    const rules = c.onEnterRules.map(onEnterRule).filter(Boolean);
    if (rules.length) out.onEnterRules = rules;
  }
  return out;
}
