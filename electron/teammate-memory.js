'use strict';
// Item 66: a teammate keeps its own MEMORY.md. After a turn (its chat or a check-in) it can change
// it in two ways, both applied here by Akron, never by the model writing the file:
//   - the teammate_remember tool { line | lines, section?, mode?: append | replace | remove }
//   - a fenced block at the end of its reply (for turns that cannot call tools):
//       ```memory
//       append: Preferences
//       - The user wants small PRs.
//       replace: Build
//       - pnpm test, then pnpm build.
//       remove: Old plan
//       ```
//     Lines before any "append:/replace:/remove:" line are added to the top part (no section).
//     Akron takes the block out of the reply the user sees and shows "Memory updated: …" instead.
// Rules: no secrets (a line that looks like a password, key or token is left out), at most 16 KB
// (the oldest notes go first, and a note at the top says how many were trimmed), the user can
// still edit the file in the teammate's settings.

const fs = require('fs');
const path = require('path');

const MEMORY_CAP = 16 * 1024;
const MAX_LINE = 500;
const MAX_OPS = 20;
const MAX_LINES_PER_OP = 40;
const LOG_KEEP = 30;
const TRIM_NOTE_RE = /^_(\d+) older notes? (?:was|were) trimmed .*_$/;

const bytes = (s) => Buffer.byteLength(String(s || ''), 'utf8');

/** True when a line looks like a password, key or token (never kept in memory). */
function isSecret(line) {
  const s = String(line || '');
  if (/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_|AKIA[0-9A-Z]{16}|xox[bap]-|-----BEGIN [A-Z ]*PRIVATE KEY)/.test(s)) return true;
  if (/\b(password|passwd|passcode|api[_ -]?key|token|secret)\s*[:=]/i.test(s)) return true;
  try { if (require('./audit-stream').redactSecrets(s).total > 0) return true; } catch (_) {}
  return false;
}

// ---- MEMORY.md as a title, a top part and "## " sections ----------------------------------

function parse(text) {
  const doc = { title: '', sections: [{ name: '', lines: [] }] };
  let cur = doc.sections[0];
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!doc.title && /^# \S/.test(line) && cur.name === '' && !cur.lines.some((l) => l.trim())) { doc.title = line.slice(2).trim(); continue; }
    const h = /^## +(.+)$/.exec(line);
    if (h) { cur = { name: h[1].trim(), lines: [] }; doc.sections.push(cur); continue; }
    cur.lines.push(line);
  }
  for (const s of doc.sections) {
    while (s.lines.length && !s.lines[0].trim()) s.lines.shift();
    while (s.lines.length && !s.lines[s.lines.length - 1].trim()) s.lines.pop();
  }
  return doc;
}

function serialize(doc) {
  const parts = [];
  if (doc.title) parts.push(`# ${doc.title}`);
  for (const s of doc.sections) {
    if (s.name) parts.push(`\n## ${s.name}`);
    if (s.lines.length) parts.push(s.lines.join('\n'));
  }
  return `${parts.join('\n').replace(/^\n+/, '')}\n`;
}

const findSection = (doc, name) => doc.sections.find((s) => s.name.toLowerCase() === String(name || '').trim().toLowerCase()) || null;

function cleanSection(name) {
  return String(name || '').replace(/^#+\s*/, '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** One memory line: trimmed, at most 500 characters, a "- " bullet unless it is already a list line. */
function cleanLine(line) {
  let s = String(line == null ? '' : line).replace(/[\r\n]+/g, ' ').replace(/\s+$/, '');
  const indent = (/^\s*/.exec(s) || [''])[0].length;
  s = s.trim();
  if (!s) return '';
  if (/^#{1,2} /.test(s)) s = s.replace(/^#+ /, ''); // a heading inside a body would start a new section
  if (s.length > MAX_LINE) s = `${s.slice(0, MAX_LINE - 1)}…`;
  if (!/^([-*+] |\d+[.)] |### |> )/.test(s)) s = `- ${s}`;
  return indent >= 2 && /^[-*+] /.test(s) ? `  ${s}` : s;
}

// ---- operations ---------------------------------------------------------------------------

/** Make the ops list safe: known modes, clean names, clean lines, secrets left out. */
function normalizeOps(ops) {
  const out = [];
  let dropped = 0;
  for (const op of (Array.isArray(ops) ? ops : []).slice(0, MAX_OPS)) {
    if (!op || typeof op !== 'object') continue;
    const mode = ['append', 'replace', 'remove'].includes(op.mode) ? op.mode : 'append';
    const section = cleanSection(op.section);
    if (mode !== 'append' && !section) continue; // the top part is only ever added to
    const lines = [];
    for (const l of (Array.isArray(op.lines) ? op.lines : []).slice(0, MAX_LINES_PER_OP)) {
      const c = cleanLine(l);
      if (!c) continue;
      if (isSecret(c)) { dropped += 1; continue; }
      lines.push(c);
    }
    if (mode === 'append' && !lines.length) continue;
    out.push({ mode, section, lines });
  }
  return { ops: out, dropped };
}

/** Drop the oldest notes (first bullets first, top part first) until the file fits the cap. */
function trimToCap(doc, cap) {
  const top = doc.sections[0];
  const noteIdx = top.lines.findIndex((l) => TRIM_NOTE_RE.test(l));
  const before = noteIdx >= 0 ? Number(TRIM_NOTE_RE.exec(top.lines[noteIdx])[1]) || 0 : 0;
  const oldNote = noteIdx >= 0 ? top.lines[noteIdx] : '';
  if (noteIdx >= 0) top.lines.splice(noteIdx, 1);
  let trimmed = 0;
  const withNote = () => {
    if (!trimmed && !before) return serialize(doc);
    const n = before + trimmed;
    const day = new Date().toISOString().slice(0, 10);
    const note = trimmed ? `_${n} older note${n === 1 ? ' was' : 's were'} trimmed (last on ${day}) to keep this memory under ${Math.round(cap / 1024)} KB._` : oldNote;
    top.lines.unshift(note);
    const s = serialize(doc);
    top.lines.shift();
    return s;
  };
  const dropOne = () => {
    for (const s of doc.sections) {
      const i = s.lines.findIndex((l) => /^\s*[-*+] |^\s*\d+[.)] /.test(l));
      if (i >= 0) { s.lines.splice(i, 1); while (s.lines.length && !s.lines[0].trim()) s.lines.shift(); return true; }
    }
    for (const s of doc.sections) if (s.lines.length) { s.lines.shift(); return true; }
    return false;
  };
  let text = withNote();
  while (bytes(text) > cap) {
    if (!dropOne()) break;
    trimmed += 1;
    text = withNote();
  }
  // Empty named sections left behind by trimming go too.
  doc.sections = doc.sections.filter((s, i) => i === 0 || s.lines.length);
  text = withNote();
  if (bytes(text) > cap) text = Buffer.from(text, 'utf8').subarray(0, cap - 1).toString('utf8').replace(/�+$/, '') + '\n';
  return { text, trimmed };
}

/**
 * Apply ops to MEMORY.md text. Returns { text, changed, summary } where summary is
 * { added, replaced: [names], removed: [names], dropped, trimmed, sections: [names added to] }.
 */
function applyOps(memoryText, ops, { cap = MEMORY_CAP, title = '' } = {}) {
  const doc = parse(memoryText);
  if (!doc.title && title) doc.title = title;
  const norm = normalizeOps(ops);
  const summary = { added: 0, replaced: [], removed: [], dropped: norm.dropped, trimmed: 0, sections: [] };
  for (const op of norm.ops) {
    if (op.mode === 'remove' || (op.mode === 'replace' && !op.lines.length)) {
      const s = findSection(doc, op.section);
      if (s) { doc.sections.splice(doc.sections.indexOf(s), 1); summary.removed.push(s.name); }
      continue;
    }
    let s = op.section ? findSection(doc, op.section) : doc.sections[0];
    if (!s) { s = { name: op.section, lines: [] }; doc.sections.push(s); }
    if (op.mode === 'replace') {
      s.lines = op.lines.slice();
      summary.replaced.push(s.name);
      continue;
    }
    const have = new Set(s.lines.map((l) => l.trim().toLowerCase()));
    let n = 0;
    for (const l of op.lines) {
      if (have.has(l.trim().toLowerCase())) continue;
      have.add(l.trim().toLowerCase());
      s.lines.push(l);
      n += 1;
    }
    if (n) { summary.added += n; if (!summary.sections.includes(s.name)) summary.sections.push(s.name); }
  }
  const { text, trimmed } = trimToCap(doc, cap);
  summary.trimmed = trimmed;
  const changed = text !== String(memoryText || '') && Boolean(summary.added || summary.replaced.length || summary.removed.length || trimmed);
  return { text: changed ? text : String(memoryText || ''), changed, summary };
}

/** The plain line the chat shows. Empty when nothing changed and nothing was left out. */
function summaryLine(summary) {
  if (!summary) return '';
  const bits = [];
  if (summary.added) {
    const where = summary.sections.filter(Boolean).length ? summary.sections.map((n) => n || 'the top part') : [];
    bits.push(`${summary.added} note${summary.added === 1 ? '' : 's'} added${where.length ? ` to ${where.join(', ')}` : ''}`);
  }
  if (summary.replaced.length) bits.push(`${summary.replaced.join(', ')} rewritten`);
  if (summary.removed.length) bits.push(`${summary.removed.join(', ')} removed`);
  if (summary.trimmed) bits.push(`${summary.trimmed} older note${summary.trimmed === 1 ? '' : 's'} trimmed to stay under ${Math.round(MEMORY_CAP / 1024)} KB`);
  const left = summary.dropped ? `${summary.dropped} line${summary.dropped === 1 ? '' : 's'} left out (looked like a secret)` : '';
  if (!bits.length) return left ? `Memory not changed: ${left}.` : '';
  return `Memory updated: ${bits.join('; ')}${left ? `; ${left}` : ''}.`;
}

// ---- the fenced block in a reply --------------------------------------------------------

const BLOCK_RE = /(^|\n)[ \t]*(```|~~~)[ \t]*memory[ \t]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/gi;

/** Ops from the body of one ```memory block. */
function parseBlockBody(body) {
  const ops = [];
  let cur = null;
  for (const raw of String(body || '').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    const head = /^\s*(append|add|replace|rewrite|remove|delete|forget)\s*(?:to\s+)?(?:section\s+)?:\s*(.*)$/i.exec(line);
    const hash = /^\s*##\s+(.+)$/.exec(line);
    if (head) {
      const verb = head[1].toLowerCase();
      const mode = /^(replace|rewrite)$/.test(verb) ? 'replace' : /^(remove|delete|forget)$/.test(verb) ? 'remove' : 'append';
      cur = { mode, section: head[2].trim(), lines: [] };
      ops.push(cur);
      continue;
    }
    if (hash) { cur = { mode: 'append', section: hash[1].trim(), lines: [] }; ops.push(cur); continue; }
    if (!cur) { cur = { mode: 'append', section: '', lines: [] }; ops.push(cur); }
    cur.lines.push(line);
  }
  return ops;
}

/** { ops, clean }: the ops of every ```memory block in a reply, and the reply without them. */
function parseReply(text) {
  const src = String(text || '');
  const ops = [];
  let found = false;
  const clean = src.replace(BLOCK_RE, (m, lead, fence, body) => { found = true; ops.push(...parseBlockBody(body)); return lead; });
  return { ops, found, clean: found ? clean.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') : src };
}

// ---- on disk ------------------------------------------------------------------------------

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // Hunt 58: a unique temp name, removed when the write fails (a fixed `<pid>.tmp` was left behind).
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, p);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

function logPath(t) { return path.join(t.dir, 'memory-log.json'); }
function readLog(t) { try { const v = JSON.parse(fs.readFileSync(logPath(t), 'utf8')); return Array.isArray(v) ? v : []; } catch (_) { return []; } }

/**
 * Apply ops to a teammate's MEMORY.md. `source` is 'tool', 'reply' or 'checkin'.
 * Returns { ok, changed, line, summary } or { ok:false, error }.
 */
function applyToTeammate(id, ops, { source = 'tool', cap = MEMORY_CAP } = {}) {
  const t = require('./teammates').get(id);
  if (!t) return { ok: false, error: 'No such teammate.' };
  const r = applyOps(t.memory, ops, { cap, title: `What ${t.name} remembers` });
  const line = summaryLine(r.summary);
  if (r.changed) {
    writeAtomic(path.join(t.dir, 'MEMORY.md'), r.text);
    const log = [{ at: Date.now(), source, line }, ...readLog(t)].slice(0, LOG_KEEP);
    try { writeAtomic(logPath(t), JSON.stringify(log, null, 2)); } catch (_) {}
    try { require('./teammate-events').emit(t.id, { kind: 'memory', line }); } catch (_) {}
  }
  return { ok: true, changed: r.changed, line, summary: r.summary };
}

/** Apply the ```memory blocks of a reply; returns { clean, line, changed, found }. */
function applyReply(id, text, { source = 'reply' } = {}) {
  const p = parseReply(text);
  if (!p.found) return { clean: p.clean, line: '', changed: false, found: false };
  const r = p.ops.length ? applyToTeammate(id, p.ops, { source }) : { ok: true, changed: false, line: '' };
  return { clean: p.clean, line: r.ok ? r.line : '', changed: Boolean(r.ok && r.changed), found: true };
}

/** Memory changes the teammate made since `since` (ms), newest first. */
function updatesSince(id, since = 0) {
  const t = require('./teammates').get(id);
  if (!t) return [];
  return readLog(t).filter((e) => e && Number(e.at) >= Number(since || 0));
}

module.exports = {
  MEMORY_CAP, isSecret, parse, serialize, applyOps, summaryLine, parseReply, parseBlockBody,
  applyToTeammate, applyReply, updatesSince, trimToCap, cleanLine,
};
