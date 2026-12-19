'use strict';
// Plan item 28 (study: docs/teardown/cursor-grok-build/04 §Compaction): staged compaction with the
// history kept on disk. Until now a compaction dropped the oldest turns and kept only a short digest,
// so the exact words were gone for the model. Now:
//   - at ~65% of the window a small fast model summarises the older turns in the background, while
//     the agent keeps working (the summary is used when the swap comes);
//   - at 80% the turns that leave the window are written word for word to
//     ~/.autobot/transcripts/<chat>/compaction/segment_NNN.md (+ INDEX.md), and the note that
//     replaces them says where, so the model can Read the exact history back;
//   - if the summary is not ready (or failed), the existing mechanical digest is used, still with the
//     archive.

const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { noDotSegment, isDirectChild } = require('./safe-path');
const { redactToolArgs } = require('./skill-extractor');
const { scrubSecrets } = require('./secret-scrub');

const SEGMENT_CAP = 5 * 1024 * 1024; // bytes per segment file
const BACKGROUND_RATIO = 0.5; // the summary starts at 50% so it is ready when compaction runs at 60% (12 Dec)

function baseDir() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'transcripts');
}

// One folder name per chat. `.`/`..`/a leading dot get a `_` in front (5 Dec 2026 audit: a chat id of `..`
// made removeChatFiles delete all of ~/.autobot); real ids keep the same folder names as before.
// An id that had to be changed (a `:` or other character replaced, or cut at 80) also gets
// `-<8 hex of its sha1>`: `cli:abc` and `cli_abc` shared one folder, so deleting one chat deleted the
// other's saved history (re-hunt 43). An id that was already a plain name keeps its folder unchanged.
function legacySafeId(id) {
  return noDotSegment(String(id || 'scratch').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80), 'scratch');
}
function safeId(id) {
  const raw = String(id || 'scratch');
  const legacy = legacySafeId(id);
  if (legacy === raw) return legacy;
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8);
  return `${legacy.slice(0, 80)}-${hash}`;
}
/** The chat's folder in `parent`; reading falls back to the pre-hash folder name when only that exists. */
function chatDir(parent, id, { forRead = false } = {}) {
  const dir = path.join(parent, safeId(id));
  if (!forRead) return dir;
  const legacy = path.join(parent, legacySafeId(id));
  if (legacy !== dir && !fs.existsSync(dir) && fs.existsSync(legacy)) return legacy;
  return dir;
}

function flat(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => {
      if (!p || typeof p !== 'object') return String(p || '');
      if (typeof p.text === 'string') return p.text;
      if (p.type === 'image_url' || p.type === 'image') return '[image]';
      return '';
    }).filter(Boolean).join('\n');
  }
  try { return JSON.stringify(content); } catch (_) { return String(content); }
}

/** One message as Markdown: role, tool calls with their arguments, and the full text. */
function messageMarkdown(m, i) {
  const role = String((m && m.role) || 'user');
  const name = m && m.name ? ` (${m.name})` : '';
  const lines = [`### ${i + 1}. ${role}${name}`];
  const text = flat(m && m.content);
  if (text) lines.push('', text);
  for (const tc of (m && Array.isArray(m.tool_calls) ? m.tool_calls : [])) {
    const fn = (tc && tc.function) || tc || {};
    let args = fn.arguments;
    // Typed text of input tools (passwords, card numbers, vault fills) is never archived.
    let parsed = args;
    if (typeof args === 'string') { try { parsed = JSON.parse(args); } catch (_) { parsed = null; } }
    if (parsed && typeof parsed === 'object') args = JSON.stringify(redactToolArgs(fn.name, parsed));
    else if (typeof args === 'string' && redactToolArgs(fn.name, 'x') !== 'x') args = '<typed text>';
    if (typeof args !== 'string') { try { args = JSON.stringify(args || {}); } catch (_) { args = String(args); } }
    lines.push('', `Tool call: ${fn.name || 'tool'} ${args}`);
  }
  return lines.join('\n');
}

/**
 * Write the dropped messages to the chat's compaction folder; returns { file, index, segment }.
 * Never throws (an unwritable disk must not break a turn); returns null on failure.
 */
function writeSegment({ convId, messages = [], model = '', contextTokens = 0, contextWindow = 0, trigger = 'auto', now = Date.now() } = {}) {
  try {
    if (!Array.isArray(messages) || !messages.length) return null;
    // Only a real chat has a history to keep (a sub-agent or a one-shot helper has no chat id), and
    // a test never writes into the real ~/.autobot: 3 Dec a test run without a chat id wrote its
    // filler turns to ~/.autobot/transcripts/scratch.
    if (!convId) return null;
    if (process.env.NODE_TEST_CONTEXT && !process.env.AUTOBOT_HOME) return null;
    const dir = path.join(baseDir(), safeId(convId), 'compaction');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const existing = fs.readdirSync(dir).filter((n) => /^segment_\d{3,}\.md$/.test(n)).sort();
    let segment = existing.reduce((mx, n) => Math.max(mx, parseInt(n.slice(8, -3), 10) || 0), 0) + 1;
    const body0 = messages.map(messageMarkdown).join('\n\n');
    let cut = false;
    let savedBytes = 0;
    let name = '';
    let file = '';
    // wx: two compactions at once never share a segment number; the loser takes the next one.
    for (let tries = 0; ; tries++) {
      name = `segment_${String(segment).padStart(3, '0')}.md`;
      file = path.join(dir, name);
      const head = [
        `# Compacted turns, segment ${segment}`,
        '',
        `${new Date(now).toISOString()} · ${messages.length} messages · model ${model || '?'} · ${trigger}${contextWindow ? ` · at ${contextTokens.toLocaleString('en-US')} of ${contextWindow.toLocaleString('en-US')} tokens` : ''}`,
        '',
      ].join('\n');
      let body = body0;
      let text = head + '\n' + body + '\n';
      cut = false;
      if (Buffer.byteLength(text) > SEGMENT_CAP) {
        // Hunt 53: the LATEST turns are kept (they are what the model needs back); before, the first 5 MB
        // stayed and the newest dropped turns were the ones lost.
        const keep = SEGMENT_CAP - Buffer.byteLength(head) - 400;
        const buf = Buffer.from(body);
        let start = Math.max(0, buf.length - Math.max(0, keep));
        while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++; // never cut inside a UTF-8 character
        body = buf.subarray(start).toString('utf8');
        savedBytes = Buffer.byteLength(body);
        cut = true;
        text = head + `\n…[segment cut at ${Math.round(SEGMENT_CAP / 1048576)} MB]\n[only the first ${((Buffer.byteLength(body0) - savedBytes) / 1048576).toFixed(1)} MB (the oldest turns) is missing from disk; the latest ${(savedBytes / 1048576).toFixed(1)} MB of ${(Buffer.byteLength(body0) / 1048576).toFixed(1)} MB follows]\n\n` + body + '\n';
      }
      try {
        fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
        break;
      } catch (e) {
        if (e && e.code === 'EEXIST' && tries < 200) { segment++; continue; }
        throw e;
      }
    }
    const firstAsk = messages.map((m) => (m && m.role === 'user' ? flat(m.content) : '')).find((t) => t && !/^TOOL RESULT/i.test(t)) || '';
    const index = path.join(dir, 'INDEX.md');
    const line = `- [${name}](${name}) · ${new Date(now).toISOString()} · ${messages.length} messages${firstAsk ? ` · first request: ${firstAsk.replace(/\s+/g, ' ').slice(0, 120)}` : ''}\n`;
    try { // the index is best-effort: the segment is already on disk
      if (!fs.existsSync(index)) fs.writeFileSync(index, '# Compacted history of this chat\n\nEach segment holds turns that left the model\'s window, word for word.\n\n', { mode: 0o600 });
      fs.appendFileSync(index, line);
    } catch (_) {}
    return { file, index, segment, cut, savedBytes: cut ? savedBytes : undefined };
  } catch (_) {
    return null;
  }
}

/**
 * Plan item 45: a CLI (Codex, Claude Code) compacted its own session. Akron keeps the chat's turns
 * that were not saved yet word for word, once each: a small marker in the chat's compaction folder
 * counts what is already saved (a chat edited or forked shorter than that is saved whole again).
 * Returns the segment ({ file, index, segment }) or null when there was nothing new.
 */
function archiveSince({ convId, messages = [], ...meta } = {}) {
  try {
    if (!convId || !Array.isArray(messages) || !messages.length) return null;
    if (process.env.NODE_TEST_CONTEXT && !process.env.AUTOBOT_HOME) return null;
    const mark = path.join(baseDir(), safeId(convId), 'compaction', 'cli-archived.json');
    // A chat archived before its folder got the hash suffix: its marker is still in the old folder.
    const oldMark = path.join(chatDir(baseDir(), convId, { forRead: true }), 'compaction', 'cli-archived.json');
    let count = 0;
    try { count = Number(JSON.parse(fs.readFileSync(fs.existsSync(mark) ? mark : oldMark, 'utf8')).count) || 0; } catch (_) {}
    if (count > messages.length) count = 0;
    const fresh = messages.slice(count).filter((m) => m && m.role !== 'system');
    if (!fresh.length) return null;
    const seg = writeSegment({ convId, messages: fresh, ...meta });
    if (seg) {
      const tmp = `${mark}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmp, JSON.stringify({ count: messages.length, at: Date.now() }), { mode: 0o600 });
      fs.renameSync(tmp, mark);
    }
    return seg;
  } catch (_) {
    return null;
  }
}

/**
 * A chat deleted for good takes its saved turns and pictures with it (~/.autobot/transcripts/<chat>,
 * ~/.autobot/sessions/<chat> and ~/.autobot/attachments/<chat>, plan item 45). Never in a test without its own AUTOBOT_HOME.
 * For an id whose folder name got the hash suffix, its old shared folder (the name without the suffix) is
 * removed only when `opts.legacyShared` is false: that folder may hold another chat's history
 * (`cli:abc` and `cli_abc`), so by default it is kept.
 */
function removeChatFiles(convId, opts = {}) {
  if (!convId) return false;
  if (process.env.NODE_TEST_CONTEXT && !process.env.AUTOBOT_HOME) return false;
  const home = process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  let removed = false;
  const names = new Set([safeId(convId)]);
  // Pictures and archives made before the suffix are under the old name.
  if (opts.legacyShared === false) names.add(legacySafeId(convId));
  for (const parent of [path.join(home, 'transcripts'), path.join(home, 'attachments')]) {
    for (const name of names) {
      const dir = path.join(parent, name);
      if (!isDirectChild(parent, dir)) continue; // never a folder above or beside the chat's own
      try { if (fs.existsSync(dir)) { fs.rmSync(dir, { recursive: true, force: true }); removed = true; } } catch (_) {}
    }
  }
  try { if (require('./sessionlog').removeConv(convId)) removed = true; } catch (_) {} // ~/.autobot/sessions/<chat>: the run logs
  return removed;
}

/** The line the model gets on the next turn after its CLI compacted the chat. */
function cliCompactionNote(cli, file, cut = false) {
  return `<note>${cli} compacted this chat's earlier turns to free its context window.${file ? ` They are saved ${cut ? '(only the latest part; the oldest turns were too big to keep)' : 'word for word (typed passwords and card numbers left out)'} in ${file}; read that file if you need their exact words.` : ''}</note>`;
}

/** A short identity for a message, to check that a background summary covers what is dropped. */
function signature(m) {
  return `${(m && m.role) || ''}|${flat(m && m.content).replace(/\s+/g, ' ').trim().slice(0, 240)}`;
}

/** Fraction of `dropped` that the summary was made from. */
function coverage(coveredSet, dropped) {
  const list = (Array.isArray(dropped) ? dropped : []).filter((m) => m && m.role !== 'system');
  if (!list.length || !coveredSet || !coveredSet.size) return 0;
  return list.filter((m) => coveredSet.has(signature(m))).length / list.length;
}

const SUMMARY_SYSTEM = [
  'You summarise the earlier part of a coding session so the agent can keep working after those turns leave its context window.',
  'Write plain notes, at most about 400 words: what the user asked for (their words where short), decisions made, files created or changed with what changed, commands run and their results, problems found and whether they were fixed, and what was about to happen next.',
  'Keep exact names: file paths, function names, error messages, numbers. Do not invent anything that is not in the transcript.',
].join('\n');

const PART_CLIP = 2500;
const LAST_ASK_CLIP = 12000;

/** The index of the latest real user request in `messages` (not a tool result), or -1. */
function lastUserIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === 'user' && !/^TOOL RESULT/i.test(flat(m.content).trimStart())) return i;
  }
  return -1;
}

/**
 * The transcript the summarizer reads, oldest first, and how many messages made it in (`count`: a prefix,
 * the swap drops the oldest turns first and coverage is measured against them). Hunt 53: every part is
 * scrubbed of secrets (a tool result with a key in it went to the summary model as it was, and the key
 * stayed in <conversation_summary>), and the latest user request is kept whole, not clipped to 2,500
 * characters, and still included when the budget cut it off.
 */
function transcriptParts(messages, maxChars = 60000) {
  const list = Array.isArray(messages) ? messages : [];
  const lastAsk = lastUserIndex(list);
  const line = (m, i) => {
    const body = scrubSecrets(flat(m && m.content)).slice(0, i === lastAsk ? LAST_ASK_CLIP : PART_CLIP);
    const calls = (m && Array.isArray(m.tool_calls)) ? ' [tool calls: ' + m.tool_calls.map((tc) => ((tc && tc.function) || tc || {}).name).filter(Boolean).join(', ') + ']' : '';
    return `${(m && m.role) || 'user'}: ${body}${calls}`;
  };
  const parts = [];
  let total = 0;
  let count = 0;
  let cut = false;
  for (let i = 0; i < list.length; i++) {
    const t = line(list[i], i);
    total += t.length;
    if (total > maxChars) { cut = true; break; }
    parts.push(t);
    count++;
  }
  if (cut) {
    parts.push('…[later part cut]');
    if (lastAsk >= count) parts.push(`(the latest request, kept whole)\n${line(list[lastAsk], lastAsk)}`);
  }
  return { text: parts.join('\n\n'), count };
}

function transcriptText(messages, maxChars = 60000) {
  return transcriptParts(messages, maxChars).text;
}

/**
 * Start a background summary of `messages`. Returns a job { covered, promise, text, failed }.
 * summarize(chatMessages) → Promise<string> is injected (the cheapest fast model of the chat).
 */
function startBackgroundSummary(messages, summarize) {
  const list = (Array.isArray(messages) ? messages : []).filter((m) => m && m.role !== 'system');
  // Only the messages that fit the summarizer's transcript count as covered.
  const tr = transcriptParts(list);
  const job = { covered: new Set(list.slice(0, tr.count).map(signature)), count: tr.count, text: null, failed: false, startedAt: Date.now() };
  job.promise = Promise.resolve()
    .then(() => summarize([{ role: 'system', content: SUMMARY_SYSTEM }, { role: 'user', content: `TRANSCRIPT OF THE EARLIER TURNS:\n\n${tr.text}` }]))
    .then((t) => { const s = scrubSecrets(String(t || '').trim()); if (s.length > 40) job.text = s.slice(0, 6000); else { job.failed = true; job.reason = `too short (${s.length} characters)`; } return job; })
    .catch((e) => { job.failed = true; job.reason = String((e && e.message) || e).slice(0, 200); return job; });
  return job;
}

// A summary started near the end of one turn is used at the next turn's compaction: Akron runs a
// new agent run per turn, so the pending job lives here, per chat (bounded, newest kept).
const pendingByConv = new Map();
function pendingFor(convId) { return convId ? (pendingByConv.get(String(convId)) || null) : null; }
function setPending(convId, job) {
  if (!convId) return;
  const k = String(convId);
  if (job) { pendingByConv.delete(k); pendingByConv.set(k, job); } else pendingByConv.delete(k);
  while (pendingByConv.size > 50) pendingByConv.delete(pendingByConv.keys().next().value);
}

/** The note that replaces dropped turns when a summary is ready. */
function summaryNote(summary, archivePath, cut = false) {
  return `<conversation_summary>\nThe earlier part of this session left the model's context window. Summary of it:\n${summary}\n</conversation_summary>${archivePath ? `\nThe earlier turns are saved ${cut ? 'in part (only the latest part fit; the oldest turns are not saved)' : 'word for word (typed passwords and card numbers left out)'} in ${archivePath} — Read it if you need the exact text.` : ''}`;
}

// Plan item 45: a CLI session is compacted at 60% (owner 12 Dec; was 70%) of the model's window, between turns where the
// CLI allows it (Codex `thread/compact/start`; Claude Code checks its threshold before each request).
// AKRON_CLI_COMPACT_PCT (5–95) moves it, for a test on a small window.
const CLI_COMPACT_RATIO = Math.min(0.95, Math.max(0.05, (Number(process.env.AKRON_CLI_COMPACT_PCT) || 60) / 100));

module.exports = { lastUserIndex, safeId, legacySafeId, chatDir, archiveSince, cliCompactionNote, removeChatFiles, CLI_COMPACT_RATIO, writeSegment, startBackgroundSummary, summaryNote, coverage, signature, transcriptText, transcriptParts, messageMarkdown, baseDir, pendingFor, setPending, BACKGROUND_RATIO, SEGMENT_CAP, SUMMARY_SYSTEM };
