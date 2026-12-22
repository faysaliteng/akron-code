'use strict';
// One YAML-frontmatter reader for SKILL.md, agent and command files (store.js, repo-packs.js).
//
// Hunt 53: store.js read only the exact `>` / `|` block indicators, so `description: >-` was stored as the
// literal ">-" and its lines were dropped, while repo-packs.js read `[>|][+-]?` and found the closing fence with
// indexOf('\n---'), which also matched `\n----` and `\n---x`. Both now share this parser:
//   - a leading BOM and CRLF line ends are normalised first;
//   - the opening fence is a first line that is exactly `---`; the closing fence is a line that is exactly
//     `---` or `...` (trailing spaces/tabs allowed), never `----` or `---x`;
//   - block scalars `>`, `|`, `>-`, `|-`, `>+`, `|+` take the following indented (or blank) lines: folded (`>`)
//     joins them with spaces (a blank line is a paragraph break), literal (`|`) keeps the line breaks; `-` strips
//     the trailing line break, `+` keeps it, no sign clips to one;
//   - a key with no value followed by indented `- item` lines is a list (array);
//   - a quoted scalar loses its quotes.
// Returns null when the text has no (closed) frontmatter block.

const OPEN_FENCE = /^---[ \t]*$/;
const CLOSE_FENCE = /^(?:---|\.\.\.)[ \t]*$/;
const BLOCK_INDICATOR = /^[>|][+-]?$/;

function normalise(text) {
  return String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** { head: string|null, body: string, src } — head is null when there is no closed frontmatter block. */
function splitFrontmatter(text) {
  const src = normalise(text);
  const lines = src.split('\n');
  if (!OPEN_FENCE.test(lines[0] || '')) return { src, head: null, body: src, closeLine: -1 };
  for (let i = 1; i < lines.length; i++) {
    if (CLOSE_FENCE.test(lines[i])) {
      return { src, head: lines.slice(1, i).join('\n'), body: lines.slice(i + 1).join('\n'), closeLine: i };
    }
  }
  return { src, head: null, body: src, closeLine: -1 };
}

function unquote(val) {
  const v = String(val);
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) return v.slice(1, -1);
  return v;
}

/**
 * Read a block scalar whose indicator was on line `i`; the block's lines are the indented or blank lines that
 * follow. Returns { value, next } with `next` the index of the last line consumed.
 */
function readBlockScalar(indicator, lines, i) {
  const folded = indicator[0] === '>';
  const chomp = indicator[1] || '';
  const raw = [];
  let j = i;
  while (j + 1 < lines.length && (/^\s+\S/.test(lines[j + 1]) || lines[j + 1].trim() === '')) {
    j++;
    raw.push(lines[j]);
  }
  // Trailing blank lines belong to the chomping, not to the text.
  let end = raw.length;
  while (end > 0 && raw[end - 1].trim() === '') end--;
  const body = raw.slice(0, end);
  let value;
  if (folded) {
    const paras = [];
    let cur = [];
    for (const l of body) {
      if (l.trim() === '') { if (cur.length) { paras.push(cur.join(' ')); cur = []; } }
      else cur.push(l.trim());
    }
    if (cur.length) paras.push(cur.join(' '));
    value = paras.join('\n');
  } else {
    const indent = body.reduce((m, l) => (l.trim() === '' ? m : Math.min(m, l.match(/^\s*/)[0].length)), Infinity);
    value = body.map((l) => (l.trim() === '' ? '' : l.slice(indent === Infinity ? 0 : indent))).join('\n');
  }
  if (value && chomp === '+') value += '\n'.repeat(1 + (raw.length - end));
  // `-` strips the final line break; the default (clip) keeps one, which a single-line consumer trims anyway.
  return { value, next: j };
}

/** The frontmatter block as an object ({} when the block is empty), or null when the text has none. */
function parseFrontmatter(text) {
  const split = splitFrontmatter(text);
  if (split.head == null) return null;
  const lines = split.head.split('\n');
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();
    if (BLOCK_INDICATOR.test(val)) {
      const r = readBlockScalar(val, lines, i);
      val = r.value;
      i = r.next;
    } else if (val === '' && i + 1 < lines.length && /^\s*-\s/.test(lines[i + 1])) { // YAML also allows the dashes at the key's own column
      const items = [];
      while (i + 1 < lines.length && (/^\s*-\s/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        i++;
        const m = /^\s*-\s+(.*)$/.exec(lines[i]);
        if (m) items.push(unquote(m[1].trim()));
      }
      val = items;
    } else {
      const quoted = /^(["']).*\1$/.test(val);
      val = unquote(val);
      // A plain scalar may continue on indented lines (YAML folds them with spaces).
      if (!quoted && val !== '') {
        while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]) && !/^\s+-\s/.test(lines[i + 1])) { i++; val += ' ' + lines[i].trim(); }
      }
    }
    out[key] = val;
  }
  return out;
}

module.exports = { parseFrontmatter, splitFrontmatter, readBlockScalar, OPEN_FENCE, CLOSE_FENCE };
