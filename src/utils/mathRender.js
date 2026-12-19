import katex from 'katex';
import { Lexer } from 'marked';

// Math in answers, rendered like Antigravity and Claude do: $…$ and \(…\) inline,
// $$…$$ and \[…\] as a block. Before 2 Dec 2026 Akron showed the raw LaTeX.
// Code blocks and inline code are left alone, and a dollar amount ("$2 a month
// or $22 once") is never taken for math.

const SLOT = (i) => `AKMATHSLOT${i}X`;

function render(tex, display) {
  try {
    return katex.renderToString(String(tex).trim(), { displayMode: display, throwOnError: false, output: 'html', strict: 'ignore', trust: false, maxExpand: 200, maxSize: 20 });
  } catch (_) {
    return String(tex).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  }
}

// Inline $…$ only when it reads as math: a letter, a backslash command or an
// operator inside, not just a number, and no space just inside the dollars.
function looksMath(t) {
  if (/^\s|\s$/.test(t)) return false;
  // "$2$" is maths; "$2 a month or $22" never gets here (a space sits inside the dollars).
  if (/^\d+(?:[.,]\d+)?$/.test(t)) return true;
  if (/^[\d.,\s]+$/.test(t)) return false;
  return /[\\^_{}=+\-*/<>|a-zA-Z]/.test(t);
}

const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Hunt 43: indented code blocks (four spaces or a tab) are code too, so "$x$" in them stays text.
// Markdown decides what is one (not a list item's continuation, not inside a paragraph), so the same
// lexer that renders the answer finds them; each is then located in the source text.
export function indentedCodeRanges(src) {
  const s = String(src || '');
  if (!/^[ \t>]*(?: {4}|\t)/m.test(s)) return []; // no line indented as code (also inside a quote)
  let tokens;
  try { tokens = Lexer.lex(s); } catch (_) { return []; }
  const found = [];
  const walk = (ts) => {
    for (const t of ts || []) {
      if (!t) continue;
      if (t.type === 'code' && t.codeBlockStyle === 'indented') found.push(t);
      if (Array.isArray(t.tokens)) walk(t.tokens);
      if (Array.isArray(t.items)) walk(t.items);
    }
  };
  walk(tokens);
  const out = [];
  let cursor = 0;
  for (const t of found) {
    const raw = String(t.raw || '').replace(/\n+$/, '');
    let at = raw ? s.indexOf(raw, cursor) : -1;
    let end = at + raw.length;
    if (at < 0) {
      // Inside a list or a quote the lexer strips the prefix: match the lines with any indent or "> " before them.
      const lines = String(t.text || '').split('\n').map((l) => escRe(l.trim()));
      if (!lines.join('')) continue;
      const re = new RegExp(lines.join('[ \\t]*\\n[ \\t>]*'), 'g');
      re.lastIndex = cursor;
      const m = re.exec(s);
      if (!m) continue;
      at = m.index; end = m.index + m[0].length;
    }
    out.push([at, end]);
    cursor = end;
  }
  return out;
}

/** Replace math with placeholders; returns { text, slots }. */
export function protectMath(src) {
  const slots = [];
  const put = (tex, display) => { slots.push(render(tex, display)); return (display ? '\n\n' : '') + SLOT(slots.length - 1) + (display ? '\n\n' : ''); };
  // Code is left untouched: ``` and ~~~ fences, `inline code` (hunt 43: ~~~ was parsed as math) ...
  const all = String(src || '');
  const parts = [];
  const codeRe = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;
  const ranges = [];
  let cm;
  while ((cm = codeRe.exec(all))) { ranges.push([cm.index, cm.index + cm[0].length]); if (!cm[0].length) codeRe.lastIndex++; }
  // ... and indented code blocks. Overlapping ranges (a backtick inside indented code) are joined.
  ranges.push(...indentedCodeRanges(all));
  ranges.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  let pos = 0;
  for (const [a, b] of merged) {
    parts.push(all.slice(pos, a), all.slice(a, b));
    pos = b;
  }
  parts.push(all.slice(pos));
  const text = parts.map((p, i) => {
    if (i % 2 === 1) return p; // code: untouched
    return p
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => put(t, true))
      .replace(/\\\[((?:(?!\\\[)[\s\S]){1,5000}?)\\\]/g, (_, t) => put(t, true))
      .replace(/\\\(((?:(?!\\\()[\s\S]){1,5000}?)\\\)/g, (_, t) => put(t, false))
      .replace(/(^|[^\\$\w])\$([^$\n]+?)\$(?![\w$])/g, (m, pre, t) => (looksMath(t) ? pre + put(t, false) : m));
  }).join('');
  return { text, slots };
}

/** Put the rendered math back into the HTML marked produced. */
export function restoreMath(html, slots) {
  if (!slots || !slots.length) return html;
  return String(html)
    .replace(/<p>\s*AKMATHSLOT(\d+)X\s*<\/p>/g, (_, i) => `<div class="math-block">${slots[Number(i)] || ''}</div>`)
    .replace(/AKMATHSLOT(\d+)X/g, (_, i) => slots[Number(i)] || '');
}
