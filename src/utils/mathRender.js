import katex from 'katex';

// Math in answers, rendered like Antigravity and Claude do: $…$ and \(…\) inline,
// $$…$$ and \[…\] as a block. Before 2 Dec 2026 Akron showed the raw LaTeX.
// Code blocks and inline code are left alone, and a dollar amount ("$2 a month
// or $22 once") is never taken for math.

const SLOT = (i) => `AKMATHSLOT${i}X`;

function render(tex, display) {
  try {
    return katex.renderToString(String(tex).trim(), { displayMode: display, throwOnError: false, output: 'html', strict: 'ignore' });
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

/** Replace math with placeholders; returns { text, slots }. */
export function protectMath(src) {
  const slots = [];
  const put = (tex, display) => { slots.push(render(tex, display)); return (display ? '\n\n' : '') + SLOT(slots.length - 1) + (display ? '\n\n' : ''); };
  const parts = String(src || '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g);
  const text = parts.map((p, i) => {
    if (i % 2 === 1) return p; // code: untouched
    return p
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => put(t, true))
      .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => put(t, true))
      .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => put(t, false))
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
