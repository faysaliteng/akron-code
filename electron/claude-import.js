'use strict';
// Import Claude Code conversations into Akron (owner, 2 Dec 2026, after Grok
// Build's "Import your Claude Code conversations — sync your chats and continue
// them"). Claude Code keeps one JSONL file per session under
// ~/.claude/projects/<folder-with-dashes>/<sessionId>.jsonl: one line per event.
// Only `user` and `assistant` lines (plus `custom-title`) matter here; the many
// bookkeeping lines (api-request*, data-flow-records, file-history-*, queue-
// operation, attachment, mode, …) are skipped. Each user turn becomes one Akron
// user message, and everything the assistant did until the next user turn —
// text, tool calls and their results — becomes one Akron assistant message, the
// same shape Akron's own turns have. Pure functions; nothing here writes into
// ~/.claude. The conversation id is derived from the session id, so importing
// again updates the same conversation instead of making a copy.

const fs = require('fs');
const os = require('os');
const path = require('path');

const ID_PREFIX = 'cc_';
const MAX_RESULT_CHARS = 2000; // a tool result kept for display and recap, not the whole log (chats live in app storage)
const MAX_MESSAGES = 300; // a huge session keeps its latest messages; the rest stays in Claude Code
const MAX_CONV_CHARS = 800000; // one imported chat stays under ~0.8 MB of app storage
const MAX_FILE_BYTES = 200 * 1024 * 1024;

function claudeHome(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function convIdFor(sessionId) {
  return ID_PREFIX + String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

function readLines(file) {
  let st;
  try { st = fs.statSync(file); } catch (_) { return []; }
  if (!st.isFile() || st.size > MAX_FILE_BYTES) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line || line[0] !== '{') continue;
    try { out.push(JSON.parse(line)); } catch (_) { /* a torn last line */ }
  }
  return out;
}

// Hunt 58: the app's scan and import read a session line by line from a stream, giving the event loop a turn
// every few hundred lines. readFileSync + JSON.parse of a 200 MB session froze the whole window for seconds.
const YIELD_EVERY_LINES = 200;
async function readLinesAsync(file) {
  let st;
  try { st = await fs.promises.stat(file); } catch (_) { return []; }
  if (!st.isFile() || st.size > MAX_FILE_BYTES) return [];
  const out = [];
  const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  const rl = require('readline').createInterface({ input: stream, crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of rl) {
      if (++n % YIELD_EVERY_LINES === 0) await new Promise((r) => setImmediate(r));
      if (!line || line[0] !== '{') continue;
      try { out.push(JSON.parse(line)); } catch (_) { /* a torn last line */ }
    }
  } catch (_) { /* a file that vanished mid-read: what was read so far */ } finally { rl.close(); stream.destroy(); }
  return out;
}

const tsOf = (e) => { const t = Date.parse(e && e.timestamp); return Number.isFinite(t) ? t : 0; };

function blocksOf(message) {
  const c = message && message.content;
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  return Array.isArray(c) ? c.filter((b) => b && typeof b === 'object') : [];
}

function resultText(block) {
  const c = block && block.content;
  let s;
  if (typeof c === 'string') s = c;
  else if (Array.isArray(c)) s = c.map((x) => (x && x.type === 'text' ? x.text : x && x.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');
  else s = '';
  return s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + `\n… (${s.length - MAX_RESULT_CHARS} more characters not imported)` : s;
}

// Tool arguments keep their shape (paths, commands, patterns) but long strings
// such as a whole file passed to Write are cut: the file itself is on disk.
const MAX_ARG_CHARS = 1000;
function trimArgs(input) {
  if (!input || typeof input !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' && v.length > MAX_ARG_CHARS) out[k] = v.slice(0, MAX_ARG_CHARS) + `\n… (${v.length - MAX_ARG_CHARS} more characters not imported)`;
    else if (v && typeof v === 'object') { const j = JSON.stringify(v); out[k] = j.length > MAX_ARG_CHARS ? j.slice(0, MAX_ARG_CHARS) + '…' : v; }
    else out[k] = v;
  }
  return out;
}

// Claude Code's own wrappers around slash commands and local command output are
// not something the user typed into the conversation.
const NOISE_RE = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|local-command-caveat)>/;

// Akron wraps its own instructions this way when it starts the Claude CLI
// (cli-runner.js). Such a session is one of Akron's own runs, never a chat to
// import, and the block is never a title (owner's screenshot, 3 Dec 12:03: the
// demo profile imported 11 of Akron's runs titled "<system_instructions>…").
const WRAPPER_BLOCK_RE = /^\s*<system_instructions>[\s\S]*?<\/system_instructions>\s*/;

/** A title from the first thing the user typed: leading tag blocks left out, at most 80 characters. */
function cleanTitle(text, cwd = '') {
  let t = String(text || '');
  for (let i = 0; i < 8; i++) {
    const m = /^\s*<([A-Za-z][\w-]*)>[\s\S]*?<\/\1>\s*/.exec(t);
    if (!m) break;
    t = t.slice(m[0].length);
  }
  t = t.replace(/\s+/g, ' ').trim();
  if (!t || t.startsWith('<')) {
    const base = cwd ? path.basename(cwd) : '';
    return base ? `Claude Code in ${base}` : 'Claude Code conversation';
  }
  return t.length > 80 ? t.slice(0, 79).trimEnd() + '…' : t;
}

// Whether a session file is one Akron itself started: its first user line (or
// the queued prompt before it) opens with Akron's wrapper. Only the first 64 KB
// are read, once per file version.
const peekCache = new Map();
function startedByAkron(file, mtimeMs = 0) {
  const hit = peekCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.akron;
  let akron = false;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(65536);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      for (const raw of buf.toString('utf8', 0, n).split('\n')) {
        const ln = raw.slice(0, 8000);
        const isUser = ln.includes('"type":"user"') && !ln.includes('"isMeta":true') && !ln.includes('"tool_result"');
        const isQueued = ln.includes('"type":"queue-operation"') && ln.includes('"operation":"enqueue"');
        if (!isUser && !isQueued) continue;
        akron = /"(?:content|text)":"\s*<system_instructions>/.test(ln);
        break;
      }
    } finally { fs.closeSync(fd); }
  } catch (_) { akron = false; }
  if (peekCache.size > 5000) peekCache.clear();
  peekCache.set(file, { mtimeMs, akron });
  return akron;
}

function userText(e) {
  const parts = [];
  let images = 0;
  for (const b of blocksOf(e.message)) {
    if (b.type === 'text' && typeof b.text === 'string' && !NOISE_RE.test(b.text)) {
      const t = b.text.replace(WRAPPER_BLOCK_RE, '');
      if (t.trim()) parts.push(t);
    }
    else if (b.type === 'image') images += 1;
  }
  const text = parts.join('\n\n').trim();
  return images ? (text ? text + '\n\n' : '') + `[${images} image${images === 1 ? '' : 's'} not imported]` : text;
}

/** The first user message that is the user's own words (a compacted-history summary only when nothing else is). */
function firstRealUser(messages) {
  const users = messages.filter((m) => m.role === 'user');
  return users.find((m) => !/^\[Summary of earlier conversation\]/.test(String(m.content || ''))) || users[0];
}

function isToolResultOnly(e) {
  const blocks = blocksOf(e.message);
  return blocks.length > 0 && blocks.every((b) => b.type === 'tool_result');
}

/** Turn one session file into an Akron conversation, or null if it has no turns. */
function parseSession(file) {
  return buildSession(readLines(file), file);
}

/** parseSession without blocking the main process (streamed read). */
async function parseSessionAsync(file) {
  return buildSession(await readLinesAsync(file), file);
}

function buildSession(lines, file) {
  if (!lines.length) return null;
  let sessionId = '';
  let cwd = '';
  let title = '';
  let model = '';
  let gitBranch = '';
  const messages = [];
  let current = null; // the assistant message being built
  const toolsById = new Map();
  const closeAssistant = () => {
    if (current && (current.content.trim() || current.tools.length)) {
      current.content = current.content.trim();
      messages.push(current);
    }
    current = null;
  };
  for (const e of lines) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'custom-title' && typeof e.customTitle === 'string' && e.customTitle.trim()) { title = e.customTitle.trim(); continue; }
    // A message the user typed while the agent was working is stored as a
    // queued command; it is a real user turn.
    // Only what a person typed: Claude Code also queues its own background-task
    // notifications this way (origin kind "task-notification").
    if (e.type === 'attachment' && e.attachment && e.attachment.type === 'queued_command') {
      const a = e.attachment;
      const human = (a.origin && typeof a.origin === 'object' ? a.origin.kind === 'human' : a.humanTurn === true || a.commandMode === 'prompt');
      const text = human ? (typeof a.prompt === 'string' ? (NOISE_RE.test(a.prompt) ? '' : a.prompt.trim()) : userText({ message: { content: a.prompt } })) : '';
      if (text) {
        closeAssistant();
        messages.push({ id: '', role: 'user', content: text, ts: tsOf(e) || undefined, queued: true });
      }
      continue;
    }
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    if (e.isSidechain) continue; // a sub-agent's own thread, not the conversation
    if (e.sessionId && !sessionId) sessionId = String(e.sessionId);
    if (e.cwd) cwd = String(e.cwd);
    if (e.gitBranch) gitBranch = String(e.gitBranch);
    const ts = tsOf(e);
    if (e.type === 'user') {
      if (isToolResultOnly(e)) {
        for (const b of blocksOf(e.message)) {
          const t = toolsById.get(b.tool_use_id);
          if (!t) continue;
          t.result = resultText(b);
          t.status = b.is_error ? 'error' : 'done';
          if (ts && t.startedAt) t.durationMs = Math.max(0, ts - t.startedAt);
        }
        continue;
      }
      if (e.isMeta) continue;
      const text = userText(e);
      if (!text) continue;
      closeAssistant();
      messages.push({ id: `${convIdFor(sessionId)}_${messages.length}`, role: 'user', content: e.isCompactSummary ? `[Summary of earlier conversation]\n${text}` : text, ts: ts || undefined });
      continue;
    }
    // assistant: Claude Code writes one line per content block; keep adding to
    // the current assistant message until the next real user turn.
    const msg = e.message || {};
    if (msg.model && msg.model !== '<synthetic>') model = String(msg.model);
    if (!current) current = { id: `${convIdFor(sessionId)}_${messages.length}`, role: 'assistant', content: '', tools: [], ts: ts || undefined, model: msg.model && msg.model !== '<synthetic>' ? String(msg.model) : undefined, importedFrom: 'claude-code' };
    if (ts) current.ts = ts;
    for (const b of blocksOf(msg)) {
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        current.content += (current.content && !/\n\s*$/.test(current.content) ? '\n\n' : '') + b.text;
      } else if (b.type === 'tool_use') {
        const t = { id: String(b.id || ''), name: String(b.name || 'tool'), args: trimArgs(b.input), status: 'done', result: '', startedAt: ts || undefined };
        current.tools.push(t);
        if (t.id) toolsById.set(t.id, t);
      }
      // thinking blocks stay out: they are long, and the answer carries the result
    }
  }
  closeAssistant();
  if (!messages.some((m) => m.role === 'user')) return null;
  if (!sessionId) sessionId = path.basename(file, '.jsonl');
  if (messages.length > MAX_MESSAGES) {
    let cut = messages.slice(messages.length - MAX_MESSAGES);
    while (cut.length && cut[0].role !== 'user') cut = cut.slice(1); // start on a user turn
    const left = messages.length - cut.length;
    if (!title) title = cleanTitle(firstRealUser(messages).content, cwd); // hunt 58: from the real first message, not the note below
    messages.splice(0, messages.length, { id: '', role: 'user', content: `[Imported from Claude Code: the ${left} earliest messages of this session were left out to keep the chat light. The full session stays in Claude Code.]`, ts: cut[0] && cut[0].ts }, ...cut);
  }
  // Over the budget: drop tool outputs from the oldest messages first (names
  // and arguments stay, so the chat still shows what was done).
  let size = JSON.stringify(messages).length;
  for (const m of messages) {
    if (size <= MAX_CONV_CHARS) break;
    for (const t of m.tools || []) {
      if (size <= MAX_CONV_CHARS) break;
      if (t.result && t.result.length > 40) { size -= t.result.length - 24; t.result = '(output not imported)'; }
    }
  }
  // Still over: older tool calls keep only the arguments that say what they did.
  const KEEP_ARGS = ['file_path', 'path', 'command', 'pattern', 'url', 'query', 'description', 'glob'];
  for (const m of messages) {
    if (size <= MAX_CONV_CHARS) break;
    for (const t of m.tools || []) {
      if (size <= MAX_CONV_CHARS) break;
      const before = JSON.stringify(t.args || {}).length;
      const slim = {};
      for (const k of KEEP_ARGS) if (t.args && t.args[k] != null) slim[k] = typeof t.args[k] === 'string' ? t.args[k].slice(0, 200) : t.args[k];
      t.args = slim;
      size -= Math.max(0, before - JSON.stringify(slim).length);
    }
  }
  const id = convIdFor(sessionId);
  messages.forEach((m, i) => { m.id = `${id}_${i}`; });
  if (!title) title = cleanTitle(firstRealUser(messages).content, cwd);
  const firstTs = messages.find((m) => m.ts) ? messages.find((m) => m.ts).ts : 0;
  const lastTs = [...messages].reverse().find((m) => m.ts) ? [...messages].reverse().find((m) => m.ts).ts : firstTs;
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch (_) {}
  return {
    id,
    title,
    cwd,
    model,
    ts: firstTs || Date.now(),
    updatedAt: lastTs || firstTs || Date.now(),
    messages,
    importedFrom: { tool: 'claude-code', sessionId, file, mtimeMs: Math.round(mtimeMs), gitBranch: gitBranch || undefined, importedAt: Date.now() },
  };
}

/** Claude Code session files on this computer, newest first (main threads only). */
function findSessionFiles(home = claudeHome()) {
  const root = path.join(home, 'projects');
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return []; }
  // Sessions Akron's own chats keep for resuming (claude-resume.js) are not offered back as imports.
  let owned = {};
  try { owned = JSON.parse(fs.readFileSync(require('./claude-resume').file(), 'utf8')).owned || {}; } catch (_) { owned = {}; }
  const files = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    let ents;
    try { ents = fs.readdirSync(path.join(root, d.name), { withFileTypes: true }); } catch (_) { continue; }
    for (const f of ents) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      if (owned[f.name.slice(0, -'.jsonl'.length)]) continue;
      const full = path.join(root, d.name, f.name);
      try {
        const st = fs.statSync(full);
        const mtimeMs = Math.round(st.mtimeMs);
        // Akron's own runs (team workers, best-of-N candidates, chats from before the
        // resume registry, or a second profile with its own registry) are not imports.
        if (startedByAkron(full, mtimeMs)) continue;
        files.push({ file: full, sizeBytes: st.size, mtimeMs });
      } catch (_) {}
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

const scanCache = new Map(); // file -> { mtimeMs, sizeBytes, row } so unchanged files are never re-parsed
const SCAN_CACHE_MAX = 2000;

function scanRow(f, known) {
  return scanRowFrom(f, known, (file) => parseSession(file));
}
async function scanRowAsync(f, known) {
  const hit = scanCache.get(f.file);
  const conv = !hit || hit.mtimeMs !== f.mtimeMs || hit.sizeBytes !== f.sizeBytes ? await parseSessionAsync(f.file) : undefined;
  return scanRowFrom(f, known, () => conv);
}
function scanRowFrom(f, known, parse) {
  let hit = scanCache.get(f.file);
  if (!hit || hit.mtimeMs !== f.mtimeMs || hit.sizeBytes !== f.sizeBytes) {
    const conv = parse(f.file);
    hit = { mtimeMs: f.mtimeMs, sizeBytes: f.sizeBytes, row: conv ? {
      id: conv.id,
      sessionId: conv.importedFrom.sessionId,
      title: conv.title,
      cwd: conv.cwd,
      turns: conv.messages.filter((m) => m.role === 'user').length,
      updatedAt: conv.updatedAt,
      sizeBytes: f.sizeBytes,
    } : null };
    if (scanCache.size >= SCAN_CACHE_MAX) scanCache.delete(scanCache.keys().next().value);
    scanCache.set(f.file, hit);
  }
  if (!hit.row) return null;
  const had = Object.prototype.hasOwnProperty.call(known, hit.row.id) ? Number(known[hit.row.id]) || 0 : null;
  return { ...hit.row, state: had === null ? 'new' : (f.mtimeMs > had ? 'changed' : 'imported') };
}

/**
 * What an import would bring in, without importing: one row per session with
 * title, folder, turns and whether Akron already has it (and whether the file
 * changed since). `known` maps conversation id → importedFrom.mtimeMs.
 * Unchanged files are served from a cache; use scanAsync to keep the event loop free.
 */
function scan({ home = claudeHome(), known = {} } = {}) {
  const rows = [];
  for (const f of findSessionFiles(home)) {
    const r = scanRow(f, known);
    if (r) rows.push(r);
  }
  return rows;
}

async function scanAsync({ home = claudeHome(), known = {} } = {}) {
  const rows = [];
  for (const f of findSessionFiles(home)) {
    await new Promise((r) => setImmediate(r));
    const r = await scanRowAsync(f, known);
    if (r) rows.push(r);
  }
  return rows;
}

/**
 * Import every session (or only `ids`); returns the Akron conversations to save.
 * `seen` (filled when passed) records every file checked, by file-name id and
 * time, so files with no conversation in them stop counting as pending.
 * Files are chosen by name + mtime first; only the ones needed are parsed.
 */
function* importPlan({ home, ids, known, seen }) {
  const want = Array.isArray(ids) && ids.length ? new Set(ids) : null;
  const files = findSessionFiles(home);
  const matched = new Set();
  const rest = [];
  for (const f of files) {
    const nameId = convIdFor(path.basename(f.file, '.jsonl'));
    if (seen && typeof seen === 'object') seen[nameId] = f.mtimeMs;
    if (want) {
      if (want.has(nameId)) { matched.add(nameId); yield { f, want, nameId }; } else rest.push({ f, nameId });
      continue;
    }
    const had = Object.prototype.hasOwnProperty.call(known, nameId) ? Number(known[nameId]) || 0 : null;
    if (had !== null && f.mtimeMs <= had) continue; // unchanged since the last import
    yield { f, want, nameId };
  }
  // A wanted id that matched no file name (session id inside the file differs): fall back to parsing the rest.
  if (want && [...want].some((w) => !matched.has(w))) for (const r of rest) yield { f: r.f, want, nameId: r.nameId };
}

function takeConv({ f, want }, known, out, parsed) {
  const conv = parsed !== undefined ? parsed : parseSession(f.file);
  if (!conv) return;
  if (want && !want.has(conv.id)) return;
  const had = Object.prototype.hasOwnProperty.call(known, conv.id) ? Number(known[conv.id]) || 0 : null;
  if (!want && had !== null && f.mtimeMs <= had) return;
  out.push(conv);
}

function importSessions({ home = claudeHome(), ids = null, known = {}, seen = null } = {}) {
  const out = [];
  for (const step of importPlan({ home, ids, known, seen })) takeConv(step, known, out);
  return out;
}

async function importSessionsAsync({ home = claudeHome(), ids = null, known = {}, seen = null } = {}) {
  const out = [];
  for (const step of importPlan({ home, ids, known, seen })) {
    await new Promise((r) => setImmediate(r));
    takeConv(step, known, out, await parseSessionAsync(step.f.file));
  }
  return out;
}

/**
 * Cheap check for the banner: how many session files are new or changed since
 * the last import, from file names and times only (no parsing).
 */
function pendingCount({ home = claudeHome(), known = {} } = {}) {
  let n = 0;
  for (const f of findSessionFiles(home)) {
    const id = convIdFor(path.basename(f.file, '.jsonl'));
    const had = Object.prototype.hasOwnProperty.call(known, id) ? Number(known[id]) || 0 : null;
    if (had === null || f.mtimeMs > had) n += 1;
  }
  return n;
}

/**
 * Did the user continue this chat in Akron after it was imported? `stored` is the saved copy, `incoming`
 * a fresh import of the same Claude Code session. True when the saved copy is longer, newer, or holds a
 * message the import did not make (imported messages are numbered `<conv id>_<n>`): importing over it
 * would drop those turns, so the saved chat is kept.
 */
function continuedLocally(stored, incoming) {
  if (!stored || !incoming || typeof stored !== 'object') return false;
  const sm = Array.isArray(stored.messages) ? stored.messages : [];
  const im = Array.isArray(incoming.messages) ? incoming.messages : [];
  if (sm.length > im.length) return true;
  if ((Number(stored.updatedAt) || 0) > (Number(incoming.updatedAt) || 0)) return true;
  const own = String(incoming.id || stored.id || '') + '_';
  return sm.some((m) => m && typeof m.id === 'string' && m.id && !m.id.startsWith(own));
}

module.exports = { continuedLocally, claudeHome, convIdFor, parseSession, parseSessionAsync, findSessionFiles, scan, scanAsync, importSessions, importSessionsAsync, pendingCount, cleanTitle, startedByAkron, ID_PREFIX };
