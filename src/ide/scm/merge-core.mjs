// Merge-conflict core for the Source Control merge editor (renderer) and tests (Node).
// Pure functions only: no DOM, no Electron, no Monaco.
//
// Understands git's conflict markers in both the default ("merge") style and the
// diff3 / zdiff3 style that adds a `|||||||` base section:
//
//   <<<<<<< HEAD
//   current (ours)
//   ||||||| base            <- diff3 only
//   common ancestor
//   =======
//   incoming (theirs)
//   >>>>>>> feature
//
// Lines keep their own line terminators, so resolving a conflict reproduces the
// file byte for byte outside the conflict (CRLF files stay CRLF, a missing final
// newline stays missing).

const RE_START = /^<{7}(?:[ \t](.*))?$/;
const RE_BASE = /^\|{7}(?:[ \t](.*))?$/;
const RE_SEP = /^={7}[ \t]*$/;
const RE_END = /^>{7}(?:[ \t](.*))?$/;

/** Split text into lines that keep their terminator ("a\n", "b\r\n", "c"). */
export function splitLinesKeepEol(text) {
  const s = String(text == null ? '' : text);
  if (!s) return [];
  const out = [];
  let i = 0;
  while (i < s.length) {
    const nl = s.indexOf('\n', i);
    if (nl === -1) { out.push(s.slice(i)); break; }
    out.push(s.slice(i, nl + 1));
    i = nl + 1;
  }
  return out;
}

function bare(line) {
  return line.replace(/\r?\n$/, '');
}

export function hasConflictMarkers(text) {
  return parseConflicts(text).conflicts.length > 0;
}

/**
 * Parse text into segments.
 * Returns { segments, conflicts, eol } where segments is an ordered list of
 *   { type: 'text', text }
 *   { type: 'conflict', index, current, base, incoming, currentLabel, baseLabel,
 *     incomingLabel, startLine, endLine, raw }
 * `current` / `incoming` / `base` are strings (base is null without diff3).
 * Line numbers are 1-based and inclusive (marker lines included).
 * An unterminated conflict block is kept as plain text.
 */
export function parseConflicts(text) {
  const lines = splitLinesKeepEol(text);
  const segments = [];
  const conflicts = [];
  let textBuf = [];
  const flushText = () => {
    if (textBuf.length) { segments.push({ type: 'text', text: textBuf.join('') }); textBuf = []; }
  };
  let i = 0;
  while (i < lines.length) {
    const m = RE_START.exec(bare(lines[i]));
    if (!m) { textBuf.push(lines[i]); i++; continue; }
    // Try to read a full conflict block starting at i.
    const start = i;
    const cur = [];
    const base = [];
    const inc = [];
    let baseLabel = null;
    let hasBase = false;
    let state = 'current';
    let endLabel = null;
    let j = i + 1;
    let closed = false;
    for (; j < lines.length; j++) {
      const b = bare(lines[j]);
      if (state === 'current') {
        const mb = RE_BASE.exec(b);
        if (mb) { state = 'base'; hasBase = true; baseLabel = mb[1] != null ? mb[1] : ''; continue; }
        if (RE_SEP.test(b)) { state = 'incoming'; continue; }
        if (RE_START.test(b)) break; // nested / stray start: malformed
        cur.push(lines[j]);
      } else if (state === 'base') {
        if (RE_SEP.test(b)) { state = 'incoming'; continue; }
        if (RE_START.test(b)) break;
        base.push(lines[j]);
      } else {
        const me = RE_END.exec(b);
        if (me) { endLabel = me[1] != null ? me[1] : ''; closed = true; break; }
        if (RE_START.test(b)) break;
        inc.push(lines[j]);
      }
    }
    if (!closed) {
      // Malformed: keep the start line as text and continue scanning after it.
      textBuf.push(lines[start]);
      i = start + 1;
      continue;
    }
    flushText();
    const seg = {
      type: 'conflict',
      index: conflicts.length,
      current: cur.join(''),
      base: hasBase ? base.join('') : null,
      incoming: inc.join(''),
      currentLabel: m[1] != null ? m[1] : '',
      baseLabel: hasBase ? baseLabel : null,
      incomingLabel: endLabel,
      startLine: start + 1,
      endLine: j + 1,
      raw: lines.slice(start, j + 1).join(''),
    };
    // The marker line's terminator matters when the block is the file's last line.
    seg.trailingEol = /\r?\n$/.test(lines[j]) ? (lines[j].endsWith('\r\n') ? '\r\n' : '\n') : '';
    segments.push(seg);
    conflicts.push(seg);
    i = j + 1;
  }
  flushText();
  const crlf = (String(text || '').match(/\r\n/g) || []).length;
  const lf = (String(text || '').match(/\n/g) || []).length - crlf;
  return { segments, conflicts, eol: crlf > lf ? '\r\n' : '\n' };
}

function withEol(s, eol) {
  if (!s) return s;
  return /\n$/.test(s) ? s : s + eol;
}

/**
 * The text that replaces one conflict for a given choice:
 * 'current' (ours), 'incoming' (theirs), 'both' (current then incoming),
 * 'both-incoming-first', 'base', or { text } for a custom resolution.
 */
export function resolutionText(seg, choice, eol = '\n') {
  let out;
  if (choice && typeof choice === 'object' && typeof choice.text === 'string') out = choice.text;
  else if (choice === 'current') out = seg.current;
  else if (choice === 'incoming') out = seg.incoming;
  else if (choice === 'base') out = seg.base || '';
  else if (choice === 'both') out = withEol(seg.current, eol) + seg.incoming;
  else if (choice === 'both-incoming-first') out = withEol(seg.incoming, eol) + seg.current;
  else throw new Error('Unknown conflict resolution: ' + String(choice));
  // Content inside a block always ends with a newline (a marker follows it). If the
  // block was the file's last line and had no newline after >>>>>>>, drop the one we carry.
  if (!seg.trailingEol && out.endsWith('\n')) out = out.replace(/\r?\n$/, '');
  return out;
}

function render(segments, pick, eol) {
  return segments.map((s) => {
    if (s.type === 'text') return s.text;
    const choice = pick(s);
    return choice == null ? s.raw : resolutionText(s, choice, eol);
  }).join('');
}

/** Resolve conflict number `index` (0-based); other conflicts stay as they are. */
export function resolveConflict(text, index, choice) {
  const { segments, conflicts, eol } = parseConflicts(text);
  if (!conflicts[index]) throw new Error('No conflict #' + (index + 1));
  return render(segments, (s) => (s.index === index ? choice : null), eol);
}

/** Resolve every conflict with the same choice. */
export function resolveAllConflicts(text, choice) {
  const { segments, eol } = parseConflicts(text);
  return render(segments, () => choice, eol);
}

/** One-line summary per conflict for the UI list. */
export function summarizeConflicts(text) {
  return parseConflicts(text).conflicts.map((c) => ({
    index: c.index,
    startLine: c.startLine,
    endLine: c.endLine,
    currentLines: splitLinesKeepEol(c.current).length,
    incomingLines: splitLinesKeepEol(c.incoming).length,
    hasBase: c.base != null,
    currentLabel: c.currentLabel,
    incomingLabel: c.incomingLabel,
  }));
}

/**
 * Prompt for "Resolve with Agent": the conflict hunks with a few lines of
 * surrounding context, plus clear instructions. `index` limits it to one hunk.
 */
export function buildAgentConflictPrompt({ relPath, text, index = null, contextLines = 6, maxChars = 16000 }) {
  const lines = splitLinesKeepEol(text).map(bare);
  const { conflicts } = parseConflicts(text);
  const picked = index == null ? conflicts : conflicts.filter((c) => c.index === index);
  const fence = '```';
  const parts = [];
  parts.push(`Resolve the git merge conflict${picked.length === 1 ? '' : 's'} in \`${relPath}\`.`);
  parts.push('For each hunk, combine "current" (ours, the checked-out branch) and "incoming" (theirs) so both intents are kept where they are compatible; when they truly clash, prefer the version that keeps the code correct and say why. Edit the file in place, remove every conflict marker (<<<<<<< ||||||| ======= >>>>>>>), keep the rest of the file unchanged, then run `git add` on the file only if it builds/tests cleanly.');
  for (const c of picked) {
    const from = Math.max(1, c.startLine - contextLines);
    const to = Math.min(lines.length, c.endLine + contextLines);
    const before = lines.slice(from - 1, c.startLine - 1).join('\n');
    const after = lines.slice(c.endLine, to).join('\n');
    const block = [
      `### Conflict ${c.index + 1} of ${conflicts.length} (lines ${c.startLine}-${c.endLine})`,
      before ? `Context before:\n${fence}\n${before}\n${fence}` : '',
      `Current (ours${c.currentLabel ? ': ' + c.currentLabel : ''}):\n${fence}\n${c.current.replace(/\r?\n$/, '')}\n${fence}`,
      c.base != null ? `Base (common ancestor):\n${fence}\n${c.base.replace(/\r?\n$/, '')}\n${fence}` : '',
      `Incoming (theirs${c.incomingLabel ? ': ' + c.incomingLabel : ''}):\n${fence}\n${c.incoming.replace(/\r?\n$/, '')}\n${fence}`,
      after ? `Context after:\n${fence}\n${after}\n${fence}` : '',
    ].filter(Boolean).join('\n');
    parts.push(block);
  }
  let out = parts.join('\n\n');
  if (out.length > maxChars) out = out.slice(0, maxChars) + '\n…(truncated; open the file for the remaining hunks)';
  return out;
}

/**
 * 1-based line ranges inside one conflict block, for editor decorations:
 * { start, current: [from, to] | null, baseMarker, base, separator, incoming, end }.
 * Empty sections are null.
 */
export function conflictLineRanges(seg) {
  const n = (s) => splitLinesKeepEol(s || '').length;
  let line = seg.startLine;
  const out = { start: line };
  const span = (count) => (count > 0 ? [line + 1, line + count] : null);
  const cc = n(seg.current);
  out.current = span(cc);
  line += cc;
  if (seg.base != null) {
    line += 1;
    out.baseMarker = line;
    const bc = n(seg.base);
    out.base = span(bc);
    line += bc;
  } else {
    out.baseMarker = null;
    out.base = null;
  }
  line += 1;
  out.separator = line;
  const ic = n(seg.incoming);
  out.incoming = span(ic);
  out.end = seg.endLine;
  return out;
}

/** Porcelain XY codes that mean "unmerged". */
export const CONFLICT_CODES = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'];

export function conflictKindLabel(xy) {
  switch (xy) {
    case 'UU': return 'both modified';
    case 'AA': return 'both added';
    case 'DD': return 'both deleted';
    case 'AU': return 'added by us';
    case 'UA': return 'added by them';
    case 'DU': return 'deleted by us';
    case 'UD': return 'deleted by them';
    default: return 'conflict';
  }
}
