'use strict';

const fs = require('fs');
const path = require('path');

function normalizePunctuation(s) {
  return String(s || '')
    .trim()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ');
}

// 4-tier fuzzy line-sequence matcher: exact -> trimEnd -> trim -> normalized punctuation
function seekSequence(lines, pattern, startIdx = 0) {
  if (!pattern.length) return Math.max(0, Math.min(startIdx, lines.length));
  if (pattern.length > lines.length) return -1;

  const tiers = [
    (a, b) => a === b,
    (a, b) => a.trimEnd() === b.trimEnd(),
    (a, b) => a.trim() === b.trim(),
    (a, b) => normalizePunctuation(a) === normalizePunctuation(b),
  ];

  const maxStart = lines.length - pattern.length;
  for (const eq of tiers) {
    for (let i = Math.max(0, startIdx); i <= maxStart; i++) {
      let ok = true;
      for (let j = 0; j < pattern.length; j++) {
        if (!eq(lines[i + j], pattern[j])) { ok = false; break; }
      }
      if (ok) return i;
    }
    for (let i = 0; i < Math.max(0, startIdx) && i <= maxStart; i++) {
      let ok = true;
      for (let j = 0; j < pattern.length; j++) {
        if (!eq(lines[i + j], pattern[j])) { ok = false; break; }
      }
      if (ok) return i;
    }
  }
  return -1;
}

const POSITION_FUZZ = 3; // lines a unified hunk may sit from its stated position (an earlier edit shifted it)

// Does `pattern` match `lines` at exactly `idx`, by the same four tiers seekSequence uses?
function matchesAt(lines, pattern, idx) {
  if (idx < 0 || idx + pattern.length > lines.length) return false;
  const tiers = [
    (a, b) => a === b,
    (a, b) => a.trimEnd() === b.trimEnd(),
    (a, b) => a.trim() === b.trim(),
    (a, b) => normalizePunctuation(a) === normalizePunctuation(b),
  ];
  for (const eq of tiers) {
    let ok = true;
    for (let j = 0; j < pattern.length; j++) if (!eq(lines[idx + j], pattern[j])) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}

// The position nearest `want` (within `fuzz` lines) where `pattern` matches, or -1 (hunt 53).
function seekNear(lines, pattern, want, fuzz) {
  if (!pattern.length) return Math.max(0, Math.min(want, lines.length));
  for (let d = 0; d <= fuzz; d++) {
    if (matchesAt(lines, pattern, want - d)) return want - d;
    if (d && matchesAt(lines, pattern, want + d)) return want + d;
  }
  return -1;
}

// "\ No newline at end of file" names the side of the line just before it: after a `-` line the OLD file had no
// final newline, after a `+` line the NEW file has none, after a context line both. Hunt 60: the marker was ignored
// for updates, so a hunk that adds or removes the final newline changed nothing ("a\nb" + a line "c" came out as
// "a\nb\nc", with no newline at the end), and in the V4A format the marker line was taken as context and the hunk
// failed to apply.
function markNoEol(chunk) {
  const last = chunk.lines[chunk.lines.length - 1];
  const op = last ? last.op : ' ';
  if (op === '-' || op === ' ') chunk.oldNoEol = true;
  if (op === '+' || op === ' ') chunk.newNoEol = true;
}

function parseChunks(lines, startIdx) {
  const chunks = [];
  let i = startIdx;
  let current = null;

  const flush = () => {
    if (current) {
      chunks.push(current);
      current = null;
    }
  };

  while (i < lines.length) {
    const ln = lines[i];
    if (ln.startsWith('*** End Patch') || ln.startsWith('*** Add File:') || ln.startsWith('*** Delete File:') || ln.startsWith('*** Update File:')) {
      break;
    }
    if (ln.startsWith('@@')) {
      flush();
      current = { contextHint: ln.slice(2).trim(), lines: [] };
      i++;
      continue;
    }
    if (ln.startsWith('*** End of File')) {
      if (current) current.eof = true;
      i++;
      continue;
    }
    // Only the marker itself ("\ No newline…", a backslash and a space): a bare context line such as "\section{x}" stays text.
    if (current && /^\\ \S/.test(ln)) { markNoEol(current); i++; continue; }
    if (!current) current = { contextHint: '', lines: [] };
    if (ln.startsWith('+') || ln.startsWith('-') || ln.startsWith(' ')) {
      current.lines.push({ op: ln[0], text: ln.slice(1) });
    } else {
      current.lines.push({ op: ' ', text: ln });
    }
    i++;
  }
  flush();
  return { chunks, nextIdx: i };
}

// Hunt 53: a created file ends with a newline like every other text file, unless the patch says
// "\ No newline at end of file". An add with no lines stays empty.
function addFileContent(addLines, noEol) {
  if (!addLines.length) return '';
  return addLines.join('\n') + (noEol ? '' : '\n');
}

// `--- a/f.txt<TAB>2020-01-01 10:00:00` (diff -u) names f.txt: everything from the first tab is a time stamp,
// then the a/ b/ prefix goes (hunt 53). A `/dev/null` side is left alone.
function headerPath(line, prefix) {
  let p = line.slice(4);
  const tab = p.indexOf('\t');
  if (tab >= 0) p = p.slice(0, tab);
  p = p.trim();
  if (p === '/dev/null') return p;
  return p.replace(prefix, '');
}

function parsePatch(patchText) {
  const raw = String(patchText || '').replace(/\r\n/g, '\n');
  const lines = raw.split('\n');
  const hunks = [];

  if (lines.some((l) => l.trim() === '*** Begin Patch')) {
    let i = lines.findIndex((l) => l.trim() === '*** Begin Patch') + 1;
    while (i < lines.length) {
      const ln = lines[i];
      if (ln.trim() === '*** End Patch') break;
      if (ln.startsWith('*** Add File:')) {
        const filePath = ln.slice('*** Add File:'.length).trim();
        i++;
        const addLines = [];
        let noEol = false;
        while (i < lines.length && !lines[i].startsWith('*** ')) {
          const l = lines[i];
          if (l.startsWith('\\')) noEol = true; // "\ No newline at end of file"
          else addLines.push(l.startsWith('+') ? l.slice(1) : l);
          i++;
        }
        hunks.push({ type: 'add', path: filePath, content: addFileContent(addLines, noEol) });
        continue;
      }
      if (ln.startsWith('*** Delete File:')) {
        const filePath = ln.slice('*** Delete File:'.length).trim();
        hunks.push({ type: 'delete', path: filePath });
        i++;
        continue;
      }
      if (ln.startsWith('*** Update File:')) {
        const filePath = ln.slice('*** Update File:'.length).trim();
        i++;
        let moveTo = null;
        if (i < lines.length && lines[i].startsWith('*** Move to:')) {
          moveTo = lines[i].slice('*** Move to:'.length).trim();
          i++;
        }
        const parsed = parseChunks(lines, i);
        i = parsed.nextIdx;
        hunks.push({ type: 'update', path: filePath, moveTo, chunks: parsed.chunks });
        continue;
      }
      i++;
    }
    return { ok: hunks.length > 0, hunks };
  }

  // Fallback: standard unified diff (`--- a/...` + `+++ b/...`)
  let i = 0;
  while (i < lines.length) {
    if (lines[i].startsWith('--- ') && i + 1 < lines.length && lines[i + 1].startsWith('+++ ')) {
      const oldP = headerPath(lines[i], /^a\//);
      const newP = headerPath(lines[i + 1], /^b\//);
      i += 2;
      const chunks = [];
      let cur = null;
      let remOld = 0;
      let remNew = 0;
      let counted = false;
      // A hunk ends by its @@ counts, never by a removed `-- x` line that reads as `--- x`.
      while (i < lines.length) {
        const ln = lines[i];
        const inCounted = cur && counted && (remOld > 0 || remNew > 0);
        // "\ No newline at end of file" follows the LAST line of a hunk, when its counts are already spent.
        if (cur && ln.startsWith('\\')) { cur.noEol = true; markNoEol(cur); i++; continue; }
        if (!inCounted && ln.startsWith('--- ') && i + 1 < lines.length && lines[i + 1].startsWith('+++ ')) break;
        if (!inCounted && ln.startsWith('@@')) {
          if (cur) chunks.push(cur);
          cur = { contextHint: '', lines: [] };
          const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(ln);
          counted = !!m;
          if (m) cur.oldStart = Number(m[1]); // hunt 53: the stated old line, used to place the hunk
          remOld = m ? (m[2] === undefined ? 1 : Number(m[2])) : 0;
          remNew = m ? (m[3] === undefined ? 1 : Number(m[3])) : 0;
        } else if (inCounted) {
          const op = ln === '' ? ' ' : ln[0];
          if (op === '+' && remNew > 0) { remNew--; cur.lines.push({ op, text: ln.slice(1) }); }
          else if (op === '-' && remOld > 0) { remOld--; cur.lines.push({ op, text: ln.slice(1) }); }
          else if (op === ' ' && remOld > 0 && remNew > 0) { remOld--; remNew--; cur.lines.push({ op, text: ln.slice(1) }); }
          else { remOld = 0; remNew = 0; continue; } // malformed counts: reprocess outside the hunk
        } else if (cur && !counted && (ln.startsWith('+') || ln.startsWith('-') || ln.startsWith(' '))) {
          cur.lines.push({ op: ln[0], text: ln.slice(1) });
        }
        i++;
      }
      if (cur) chunks.push(cur);
      if (oldP === '/dev/null') {
        const addLines = chunks.flatMap((c) => c.lines.filter((x) => x.op === '+').map((x) => x.text));
        hunks.push({ type: 'add', path: newP, content: addFileContent(addLines, chunks.some((c) => c.noEol)) });
      } else if (newP === '/dev/null') {
        hunks.push({ type: 'delete', path: oldP });
      } else {
        hunks.push({ type: 'update', path: oldP, moveTo: oldP !== newP ? newP : null, chunks });
      }
      continue;
    }
    i++;
  }
  return { ok: hunks.length > 0, hunks };
}

function applyChunksToText(originalText, chunks, fileLabel) {
  let text = String(originalText);
  const bom = text.charCodeAt(0) === 0xFEFF;
  if (bom) text = text.slice(1);
  // An empty file has no lines (not one empty line): an end-of-file insert must not start with a blank line.
  const wasEmpty = text === '';
  const hadTrailingNewline = text.endsWith('\n');
  let lines = wasEmpty ? [] : text.split('\n');
  if (hadTrailingNewline && lines[lines.length - 1] === '') lines.pop();
  // Per line: true = ended CRLF, false = LF, null = last line with no terminator at all.
  let crs = lines.map((l, i) => {
    const unterminated = i === lines.length - 1 && !hadTrailingNewline;
    if (unterminated) return null;
    return l.endsWith('\r');
  });
  lines = lines.map((l, i) => (crs[i] ? l.slice(0, -1) : l));
  const nCr = crs.filter((x) => x === true).length;
  const nLf = crs.filter((x) => x === false).length;
  const newCr = nCr > nLf;

  // Whether the result ends with a newline: as the file did, unless a hunk's "\ No newline" marker says otherwise.
  let endsWithNewline = hadTrailingNewline;
  let cursor = 0;
  let added = 0;
  let removed = 0;
  let delta = 0; // lines added minus lines removed so far: maps a hunk's stated old line onto the edited text

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const ch = chunks[cIdx];
    // Hunt 61: `@@ class B` directly followed by `@@ def run():` means the run() inside B. The first hint was dropped,
    // so the run() of whatever class came first was edited.
    const prev = chunks[cIdx - 1];
    const findHint = () => {
      const from = prev && prev.contextHint && !prev.lines.length ? cursor : 0;
      return seekSequence(lines, [ch.contextHint], from);
    };
    if (ch.contextHint && !ch.lines.length) {
      const at = findHint();
      if (at >= 0) cursor = at + 1;
      continue;
    }
    let oldSeq = ch.lines.filter((x) => x.op === ' ' || x.op === '-').map((x) => x.text);
    const newSeq = ch.lines.filter((x) => x.op === ' ' || x.op === '+').map((x) => x.text);
    added += ch.lines.filter((x) => x.op === '+').length;
    removed += ch.lines.filter((x) => x.op === '-').length;
    // Hunt 53: a unified hunk says where it belongs (`@@ -a,b`). For `-a,0` (git diff -U0) the new lines go
    // after old line a; otherwise old line a is the first line of the hunk. Before, the numbers were ignored:
    // a zero-context hunk landed at the cursor (the top of the file for the first hunk) and a hunk whose
    // context repeats elsewhere matched the first copy after the cursor.
    const stated = Number.isInteger(ch.oldStart) && ch.oldStart >= 0;
    if (ch.newNoEol) endsWithNewline = false;
    else if (ch.oldNoEol) endsWithNewline = true;

    let searchStart = cursor;
    if (ch.contextHint) {
      const hintPos = findHint();
      if (hintPos >= 0) searchStart = hintPos;
    }
    if (ch.eof && oldSeq.length) {
      searchStart = Math.max(0, lines.length - oldSeq.length);
    }

    if (!oldSeq.length) {
      let insertAt = ch.eof ? lines.length : cursor;
      // Hunt 61: `@@ class Bar:` with only added lines goes below that line. The hint was ignored, so the lines
      // landed at the top of the file and the patch was reported as applied.
      if (ch.contextHint && !stated && !ch.eof) {
        const at = findHint();
        if (at < 0) return { ok: false, error: `Patch failed in ${fileLabel}: could not locate ${JSON.stringify(ch.contextHint)} for hunk #${cIdx + 1}` };
        insertAt = at + 1;
      }
      if (stated && !ch.eof) insertAt = Math.max(0, Math.min(lines.length, ch.oldStart + delta));
      lines.splice(insertAt, 0, ...newSeq);
      crs.splice(insertAt, 0, ...newSeq.map(() => newCr));
      cursor = insertAt + newSeq.length;
      delta += newSeq.length;
      continue;
    }

    let pos = -1;
    if (stated) pos = seekNear(lines, oldSeq, ch.oldStart - 1 + delta, POSITION_FUZZ);
    if (pos < 0) pos = seekSequence(lines, oldSeq, searchStart);
    // Hunt 61: an empty line before `*** End Patch` or the next section reads as a blank context line. When the hunk
    // is found only without it, it was layout, not text.
    let hunkLines = ch.lines;
    while (pos < 0 && !stated && hunkLines.length > 1) {
      const tail = hunkLines[hunkLines.length - 1];
      if (tail.op !== ' ' || tail.text !== '' || !hunkLines.slice(0, -1).some((x) => x.op !== '+')) break;
      hunkLines = hunkLines.slice(0, -1);
      oldSeq = oldSeq.slice(0, -1);
      pos = seekSequence(lines, oldSeq, ch.eof ? Math.max(0, lines.length - oldSeq.length) : searchStart);
    }
    if (pos < 0) {
      return {
        ok: false,
        error: `Patch failed in ${fileLabel}: could not locate hunk #${cIdx + 1} starting with ${JSON.stringify(oldSeq[0] || '')}`,
      };
    }
    // Unchanged (context) lines keep their original bytes and ending; only new lines take the file's ending.
    const repLines = [];
    const repCrs = [];
    let k = pos;
    for (const x of hunkLines) {
      if (x.op === ' ') { repLines.push(lines[k]); repCrs.push(crs[k]); k++; }
      else if (x.op === '-') k++;
      else { repLines.push(x.text); repCrs.push(newCr); }
    }
    lines.splice(pos, oldSeq.length, ...repLines);
    crs.splice(pos, oldSeq.length, ...repCrs);
    cursor = pos + repLines.length;
    delta += repLines.length - oldSeq.length;
  }

  const last = lines.length - 1;
  let nextText = lines.map((l, i) => {
    let c = crs[i];
    if (c === null) c = i === last && !endsWithNewline ? false : newCr;
    else if (i === last && !endsWithNewline) c = false;
    return l + (c ? '\r' : '');
  }).join('\n');
  if (lines.length === 0) return { ok: true, content: '', added, removed }; // every line removed: an empty file, not a lone newline (re-hunt 13)
  if (endsWithNewline || (wasEmpty && lines.length && !chunks.some((c) => c.newNoEol))) nextText += '\n';
  if (bom) nextText = '﻿' + nextText;
  return { ok: true, content: nextText, added, removed };
}

function nativeReal(p) {
  try { return (fs.realpathSync.native || fs.realpathSync)(p); } catch (_) { return path.resolve(p); }
}

// Same file on disk (case-only name, hard link, symlink): compares real identities, not path strings.
function sameFileIdentity(a, b) {
  try {
    const sa = fs.statSync(a, { bigint: true }); // bigint: a 64-bit inode must not lose its low bits as a double
    const sb = fs.statSync(b, { bigint: true });
    if (sa.ino && sb.ino) return sa.ino === sb.ino && sa.dev === sb.dev;
    return nativeReal(a) === nativeReal(b);
  } catch (_) { return false; }
}

// True only on a case-insensitive file system: both spellings are one directory entry (same inode, and the
// directory lists just one of them). Two names that are separate hard links on a case-sensitive file system
// are both listed, and renaming one over the other would drop a name.
function caseInsensitiveAlias(a, b) {
  try {
    if (!sameFileIdentity(a, b)) return false;
    const names = new Set(fs.readdirSync(path.dirname(a)));
    return names.has(path.basename(a)) !== names.has(path.basename(b));
  } catch (_) { return false; }
}

function applyPatchToWorkspace({
  patch,
  cwd,
  resolvePath = (p, d) => (path.isAbsolute(p) ? p : path.resolve(d || process.cwd(), p)),
  readMtimes = null,
  sandboxMod = null,
  editGuard = null,
  takeCheckpoint = null,
} = {}) {
  const parsed = parsePatch(patch);
  if (!parsed.ok) {
    return {
      ok: false,
      error: 'Invalid or empty patch. Expected Codex V4A format (`*** Begin Patch` ... `*** End Patch`) or unified diff.',
    };
  }

  // Stage 1: Validate every operation in memory before mutating any file (all-or-nothing).
  // `overlay` holds the virtual result of earlier sections, so several sections for one path apply cumulatively.
  const ops = [];
  const overlay = new Map(); // identity key -> { exists, content }
  const keyOf = (p) => nativeReal(p);
  const existsNow = (p) => { const o = overlay.get(keyOf(p)); return o ? o.exists : fs.existsSync(p); };
  for (const h of parsed.hunks) {
    let absPath;
    try {
      absPath = resolvePath(h.path, cwd);
    } catch (e) {
      return { ok: false, error: `Invalid patch path "${h.path}": ${e.message}` };
    }
    if (sandboxMod) {
      const wr = sandboxMod.isWriteAllowed(absPath);
      if (wr !== true) return { ok: false, error: wr.reason || `Write blocked for ${absPath}` };
    }
    const srcKey = keyOf(absPath);

    if (h.type === 'add') {
      if (existsNow(absPath)) {
        return { ok: false, error: `Add failed: ${absPath} already exists. Use Update File to change it.` };
      }
      ops.push({ type: 'add', absPath, relPath: h.path, content: h.content, added: h.content === '' ? 0 : h.content.replace(/\n$/, '').split('\n').length, removed: 0 });
      overlay.set(srcKey, { exists: true, content: h.content });
    } else if (h.type === 'delete') {
      if (!existsNow(absPath)) {
        return { ok: false, error: `Delete failed: ${absPath} does not exist.` };
      }
      if (editGuard && !overlay.has(srcKey)) {
        const stale = editGuard.checkStaleRead(readMtimes, absPath);
        if (!stale.ok) return { ok: false, error: stale.error };
      }
      ops.push({ type: 'delete', absPath, relPath: h.path, added: 0, removed: 1 });
      overlay.set(srcKey, { exists: false, content: null });
    } else if (h.type === 'update') {
      if (!existsNow(absPath)) {
        return { ok: false, error: `Update failed: ${absPath} does not exist.` };
      }
      const staged = overlay.get(srcKey);
      if (editGuard && !staged) {
        const stale = editGuard.checkStaleRead(readMtimes, absPath);
        if (!stale.ok) return { ok: false, error: stale.error };
      }
      let orig;
      if (staged) orig = staged.content;
      else {
        const buf = fs.readFileSync(absPath);
        // A binary or non-UTF-8 file would be corrupted by a text round trip: refuse it.
        const asText = buf.toString('utf8');
        if (buf.includes(0) || !Buffer.from(asText, 'utf8').equals(buf)) {
          return { ok: false, error: `Update failed: ${h.path} is a binary or non-UTF-8 file; a text patch would corrupt it.` };
        }
        orig = asText;
      }
      const applied = applyChunksToText(orig, h.chunks || [], h.path);
      if (!applied.ok) return applied;
      let destPath = absPath;
      let sameFile = true;
      if (h.moveTo) {
        destPath = resolvePath(h.moveTo, cwd);
        if (sandboxMod) {
          const wr2 = sandboxMod.isWriteAllowed(destPath);
          if (wr2 !== true) return { ok: false, error: wr2.reason || `Write blocked for ${destPath}` };
        }
        const destKey = keyOf(destPath);
        sameFile = destKey === srcKey || (!overlay.has(srcKey) && !overlay.has(destKey) && sameFileIdentity(absPath, destPath));
        if (!sameFile && existsNow(destPath)) {
          return { ok: false, error: `Move failed: ${destPath} already exists.` };
        }
      }
      ops.push({
        type: 'update',
        absPath,
        destPath,
        sameFile,
        relPath: h.moveTo || h.path,
        content: applied.content,
        added: applied.added,
        removed: applied.removed,
      });
      const hardLink = sameFile && destPath !== absPath && keyOf(destPath) !== srcKey; // another name of the same inode, not a case alias or symlink
      ops[ops.length - 1].hardLink = hardLink;
      if (sameFile && !hardLink) overlay.set(srcKey, { exists: true, content: applied.content });
      else {
        overlay.set(srcKey, { exists: false, content: null });
        overlay.set(keyOf(destPath), { exists: true, content: applied.content });
      }
    }
  }

  // Stage 2: Checkpoints + commit all disk mutations. Every change is journaled first: if any step throws, the files
  // already written are put back and the ones created are removed, then the error is rethrown (all-or-nothing, re-hunt 13).
  const summaries = [];
  const diags = [];
  const undo = [];
  const pendingBackups = []; // renamed-away big files, removed once the whole batch succeeded
  const rollback = () => { for (let i = undo.length - 1; i >= 0; i--) { try { undo[i](); } catch (_) { /* best effort */ } } };
  const BIG_FILE = 32 * 1024 * 1024; // above this a backup is a file copy, never a buffer in memory
  // null only when there is no file. A file that exists but cannot be backed up THROWS, so the patch stops before
  // it is changed: treating it as "did not exist" made rollback delete the user's file (round 15).
  const statFile = (p) => {
    let st;
    try { st = fs.statSync(p); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null; throw e; }
    if (!st.isFile()) return null;
    const mode = st.mode & 0o7777;
    if (st.size <= BIG_FILE) return { buf: fs.readFileSync(p), mode };
    const bak = path.join(path.dirname(p), `.akron-bak-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    pendingBackups.push(bak); // listed first: a half-written copy is removed too
    fs.copyFileSync(p, bak);
    return { bak, mode };
  };
  const restoreFile = (p, before) => {
    if (before.bak) { fs.copyFileSync(before.bak, p); try { fs.rmSync(before.bak, { force: true }); } catch (_) { /* leftover backup */ } }
    else fs.writeFileSync(p, before.buf);
    try { fs.chmodSync(p, before.mode); } catch (_) { /* mode kept */ }
  };
  const dropBackups = () => { for (const b of pendingBackups.splice(0)) try { fs.rmSync(b, { force: true }); } catch (_) { /* leftover backup */ } };
  const topMissingDir = (d) => { let top = null; let cur = d; while (cur && !fs.existsSync(cur)) { top = cur; const up = path.dirname(cur); if (up === cur) break; cur = up; } return top; };
  const writeTracked = (p, content) => {
    const before = statFile(p);
    const made = topMissingDir(path.dirname(p));
    if (made) undo.push(() => fs.rmSync(made, { recursive: true, force: true }));
    let danglingTarget = null; // a dangling symlink: the write creates its target, so undo removes that, never the link (round 16)
    if (!before) { try { if (fs.lstatSync(p).isSymbolicLink()) danglingTarget = path.resolve(path.dirname(p), fs.readlinkSync(p)); } catch (_) {} }
    undo.push(before ? () => restoreFile(p, before) : danglingTarget ? () => fs.rmSync(danglingTarget, { force: true }) : () => fs.rmSync(p, { force: true }));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
  };
  const unlinkTracked = (p) => {
    let ls = null; try { ls = fs.lstatSync(p); } catch (_) { return; }
    if (ls.isSymbolicLink()) { const target = fs.readlinkSync(p); undo.push(() => fs.symlinkSync(target, p)); fs.unlinkSync(p); return; }
    if (ls.isFile() && ls.size > BIG_FILE) {
      // A big file is renamed to a hidden backup beside it (no copy, no memory) and renamed back on rollback.
      const bak = path.join(path.dirname(p), `.akron-del-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      fs.renameSync(p, bak);
      undo.push(() => fs.renameSync(bak, p));
      pendingBackups.push(bak);
      return;
    }
    const before = statFile(p);
    if (before) undo.push(() => restoreFile(p, before));
    fs.unlinkSync(p);
  };
  const renameTracked = (from, to) => { fs.renameSync(from, to); undo.push(() => fs.renameSync(to, from)); };
  // The directory entry that really holds this file when only the case of the name differs from `want` and `other`.
  const realEntryName = (dir, want, other) => {
    try {
      const names = fs.readdirSync(dir);
      if (names.includes(want) || names.includes(other)) return null; // one of the spellings is the real one: the plain case
      const lower = want.toLowerCase();
      return names.find((n) => n.toLowerCase() === lower && sameFileIdentity(path.join(dir, n), path.join(dir, want))) || null;
    } catch (_) { return null; }
  };
  try {
    for (const op of ops) {
      if (typeof takeCheckpoint === 'function') {
        try { takeCheckpoint(op.absPath); } catch (_) {}
        if (op.destPath && op.destPath !== op.absPath) {
          try { takeCheckpoint(op.destPath); } catch (_) {}
        }
      }
      if (op.type === 'add') {
        writeTracked(op.absPath, op.content);
        if (editGuard) {
          editGuard.recordFileRead(readMtimes, op.absPath);
          const d = editGuard.collectPostEditDiagnostics(op.absPath, cwd);
          if (d) diags.push(d.trim());
        }
        summaries.push(`A ${op.relPath} (+${op.added})`);
      } else if (op.type === 'delete') {
        // The key is computed BEFORE the unlink: realpath fails once the file is gone.
        const delKey = editGuard && editGuard.readKey ? editGuard.readKey(op.absPath) : null;
        unlinkTracked(op.absPath);
        if (readMtimes instanceof Map) { readMtimes.delete(op.absPath); if (delKey) readMtimes.delete(delKey); }
        summaries.push(`D ${op.relPath}`);
      } else if (op.type === 'update') {
        const writePath = op.destPath || op.absPath;
        if (op.sameFile) {
          // Same file under another name (case-only rename, link): never unlink the "old" name when it is the new one.
          const caseOnly = writePath !== op.absPath && path.dirname(writePath) === path.dirname(op.absPath)
            && writePath.toLowerCase() === op.absPath.toLowerCase();
          if (op.hardLink && writePath !== op.absPath && !caseOnly) {
            // A move to a DIFFERENT name that is a hard link of the source: the move removes the source name (the patch
            // asked for it). The source name goes FIRST (journaled as a re-link, so rollback keeps the link), then the
            // content is written through the destination name that still holds the inode.
            const oldKey = editGuard && editGuard.readKey ? editGuard.readKey(op.absPath) : null;
            fs.unlinkSync(op.absPath);
            undo.push(() => fs.linkSync(writePath, op.absPath));
            writeTracked(writePath, op.content);
            if (readMtimes instanceof Map) { readMtimes.delete(op.absPath); if (oldKey) readMtimes.delete(oldKey); }
          } else if (op.hardLink) {
            // A case-only respelling where both spellings are separate hard-link entries (case-sensitive disk): both
            // names stay and the shared content is updated in place (round 15: round 14 removed one, failing on Linux).
            writeTracked(op.absPath, op.content);
          } else if (!(writePath !== op.absPath && path.dirname(writePath) === path.dirname(op.absPath)
              && writePath.toLowerCase() === op.absPath.toLowerCase())) {
            writeTracked(op.absPath, op.content);
          } else if (writePath !== op.absPath && path.dirname(writePath) === path.dirname(op.absPath)
              && writePath.toLowerCase() === op.absPath.toLowerCase()) {
            writeTracked(op.absPath, op.content);
            const dir = path.dirname(op.absPath);
            const real = caseInsensitiveAlias(op.absPath, writePath) ? path.basename(op.absPath) : realEntryName(dir, path.basename(op.absPath), path.basename(writePath));
            if (real && real !== path.basename(writePath)) {
              const tmp = path.join(dir, `.akron-rename-${process.pid}-${Date.now()}`);
              renameTracked(path.join(dir, real), tmp);
              try { renameTracked(tmp, writePath); } catch (e) {
                try { fs.renameSync(tmp, path.join(dir, real)); undo.pop(); } catch (_) {} // put the original name back
                throw e;
              }
            }
          }
        } else {
          writeTracked(writePath, op.content);
          if (writePath !== op.absPath && fs.existsSync(op.absPath)) {
            const oldKey = editGuard && editGuard.readKey ? editGuard.readKey(op.absPath) : null;
            unlinkTracked(op.absPath);
            if (readMtimes instanceof Map) { readMtimes.delete(op.absPath); if (oldKey) readMtimes.delete(oldKey); }
          }
        }
        if (editGuard) {
          editGuard.recordFileRead(readMtimes, writePath);
          const d = editGuard.collectPostEditDiagnostics(writePath, cwd);
          if (d) diags.push(d.trim());
        }
        summaries.push(`M ${op.relPath} (+${op.added} -${op.removed})`);
      }
    }
  } catch (e) {
    rollback();
    dropBackups();
    throw e;
  }
  dropBackups();

  const out = `Success. Applied patch to ${ops.length} file${ops.length === 1 ? '' : 's'}:\n` + summaries.join('\n')
    + (diags.length ? '\n\n' + diags.join('\n') : '');
  return { ok: true, count: ops.length, summaries, content: out };
}

module.exports = {
  parsePatch,
  seekSequence,
  applyChunksToText,
  applyPatchToWorkspace,
};
