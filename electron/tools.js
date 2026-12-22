'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec, execFile, execFileSync, spawn } = require('child_process');
const store = require('./store');
const visualize = require('./visualize');
const computer = require('./computer');
const chrome = require('./chrome');
const cowork = require('./cowork');
const swarm = require('./swarm');
const browser = require('./browser');
const pluginsDir = require('./plugins');
const scheduler = require('./scheduler');
const parity = require('./parity');
const bg = require('./bg');
const replSession = require('./repl');
const { expandPath } = require('./paths');
const sandbox = require('./sandbox');
const customtools = require('./customtools');
const editGuard = require('./ide/edit-guard');
const applyPatchMod = require('./apply-patch');
const codebaseIndex = require('./ide/codebase-index');
const codemode = require('./codemode');
const skillLearner = require('./skill-learner');
const osSandbox = require('./os-sandbox');
const untrusted = require('./untrusted');
const auditLedger = require('./audit-ledger');
const sideEffectsGuard = auditLedger.createIdempotencyGuard();
const docStudio = require('./doc-studio');
const { mediaDocToolDefinitions, mediaDocExecutors, mediaDocExecutorsByTool } = require('./tools/media-doc-executors');

function bundledNodePathEnv(extraEnv = {}) {
  const appMods = path.join(__dirname, '..', 'node_modules');
  const existing = String((extraEnv && extraEnv.NODE_PATH) || process.env.NODE_PATH || '').trim();
  const nextNodePath = existing
    ? (existing.split(path.delimiter).includes(appMods) ? existing : existing + path.delimiter + appMods)
    : appMods;
  const binDir = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'bin');
  const curPath = String((extraEnv && extraEnv.PATH) || process.env.PATH || '');
  let nextPath = curPath;
  if (fs.existsSync(binDir)) {
    const parts = curPath.split(path.delimiter).filter(Boolean);
    if (parts[0] !== binDir) {
      nextPath = [binDir, ...parts.filter((d) => d !== binDir)].join(path.delimiter);
    }
  }
  // The app's own Node and npm go last on PATH: on a computer without Node an
  // agent's `node` / `npm run dev` still works; an installed Node still wins.
  try { nextPath = require('./paths').appendBundledNode({ PATH: nextPath }).PATH; } catch (_) {}
  return { ...process.env, ...extraEnv, NODE_PATH: nextNodePath, ...(nextPath ? { PATH: nextPath } : {}) };
}

/** Item 58 (b): the variables a command in `dir` gets from its project, or null when none. */
function projectEnvFor(dir) {
  try { const e = require('./project-lookup').envFor(dir); return Object.keys(e).length ? e : null; } catch (_) { return null; }
}

const MAX_OUTPUT = 120000; // chars

function clampReplTimeout(t) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return 30000;
  return Math.min(Math.max(n, 1000), 600000);
}

// A cut must not split a UTF-16 surrogate pair (an emoji): a lone half becomes U+FFFD or breaks
// strict JSON/UTF-8 encoding of the tool result (re-hunt 41).
function wholeChars(s) {
  let out = String(s);
  if (/^[\uDC00-\uDFFF]/.test(out)) out = out.slice(1);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return out;
}

function truncate(s) {
  if (!s) return s;
  s = String(s);
  if (s.length > MAX_OUTPUT) return wholeChars(s.slice(0, MAX_OUTPUT)) + '\n…[truncated]';
  return s;
}

// ---------- Bash helpers ----------
const BASH_DEFAULT_TIMEOUT = 120000;
const BASH_MAX_TIMEOUT = 600000;
const BASH_OUTPUT_LIMIT = 30000; // chars returned to the model (head + tail)
// Item 81: the most output one live-terminal event carries (a flood keeps its newest end).
const BASH_STREAM_CHUNK_MAX = 64 * 1024;

function clampBashTimeout(t) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return BASH_DEFAULT_TIMEOUT;
  // The schema says milliseconds, but free models often send seconds
  // ("timeout": 60). Anything under 1000 is read as seconds.
  const ms = n < 1000 ? n * 1000 : n;
  return Math.min(Math.max(Math.round(ms), 1000), BASH_MAX_TIMEOUT);
}

// Keep the first half and the last half of a stream without ever holding more
// than ~limit chars in memory. The tail matters most: that's where compilers
// and test runners print the actual error.
function boundedOutput(limit) {
  const half = Math.floor(limit / 2);
  let head = '';
  let tail = '';
  let dropped = 0;
  return {
    push(d) {
      let s = String(d);
      if (head.length < half) {
        const take = Math.min(half - head.length, s.length);
        head += s.slice(0, take);
        s = s.slice(take);
      }
      if (!s) return;
      tail += s;
      if (tail.length > half) {
        dropped += tail.length - half;
        tail = tail.slice(tail.length - half);
      }
    },
    text() {
      if (!dropped) return head + tail;
      return wholeChars(head) + `\n\n…[${dropped} characters of output truncated]…\n\n` + wholeChars(tail);
    },
  };
}

const { READ_DEFAULT_LINES, READ_MAX_LINE, READ_MAX_CHARS, IMAGE_EXT, RASTER_IMAGE_MIME, quickSyntaxDiagnostic, isBinaryBuffer, renderNotebook, formatNumbered } = require('./tools/fs-helpers');

// ---------- Edit helpers ----------
// Claude Code semantics: old_string must match exactly once unless
// replace_all is set. A whitespace-tolerant fallback is allowed only when it
// identifies exactly ONE region (and that region isn't wildly longer than
// old_string). Returns { raw, count, fuzzy } or { error }.
function countOccurrences(hay, needle) {
  if (!needle) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  // Overlapping matches count (step 1): in "a\n\n\nb", "\n\n" sits at two places, so the edit is ambiguous
  // and must not silently change the first (re-hunt 41).
  while (i !== -1) { n++; i = hay.indexOf(needle, i + 1); }
  return n;
}

// Above this size the whitespace-tolerant search (and the quick syntax check) would block the main process.
const FUZZY_MAX_BYTES = 2 * 1024 * 1024;

function fuzzyMatches(raw, oldStr) {
  if (raw.length > FUZZY_MAX_BYTES) return [];
  const target = oldStr.replace(/\s+/g, ' ').trim();
  if (!target) return [];
  let normBuf = '';
  const map = [];
  let prevSpace = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      if (!prevSpace && normBuf.length) { map[normBuf.length] = i; normBuf += ' '; }
      prevSpace = true;
    } else {
      map[normBuf.length] = i;
      normBuf += ch;
      prevSpace = false;
    }
  }
  const spans = [];
  const startsNonWord = /\W/.test(target[0]);
  const endsNonWord = /\W/.test(target[target.length - 1]);
  let at = normBuf.indexOf(target);
  while (at !== -1) {
    const start = map[at];
    const lastIdx = map[at + target.length - 1];
    const end = lastIdx == null ? raw.length : lastIdx + 1;
    // A fuzzy hit must sit on a token boundary: `x = 1;` must not match inside `max = 1;`.
    // Only a split word counts: `bar, baz` inside `foo(bar,  baz)` is fine (round 10).
    const headOk = startsNonWord || start === 0 || !/\w/.test(raw[start - 1]);
    const tailOk = endsNonWord || end >= raw.length || !/\w/.test(raw[end]);
    if (headOk && tailOk) spans.push({ start, end });
    at = normBuf.indexOf(target, at + 1);
  }
  return spans;
}

// A file that is not UTF-8 (Latin-1, Windows-1252) read as UTF-8 and written back turns every accented
// byte into U+FFFD for good, so such files are refused instead (hunt, 12 Dec 2026).
function notUtf8(fp, raw) {
  if (typeof raw !== 'string' || !raw.includes('\uFFFD')) return false;
  try { return !Buffer.from(raw, 'utf8').equals(fs.readFileSync(fp)); } catch (_) { return false; }
}
function notUtf8Text(fp) {
  return `Error: ${fp} is not UTF-8 text (for example Latin-1 or Windows-1252). Editing it here would damage its accented characters, so it was not changed. Use Bash with a tool that keeps the encoding (for example iconv), or convert the file to UTF-8 first.`;
}

function applyEdit(raw, oldString, newString, replaceAll) {
  if (typeof oldString !== 'string' || oldString === '') return { error: 'empty' };
  const ns0 = newString == null ? '' : String(newString);
  if (oldString === ns0) return { error: 'same' };
  // Keep the file's line endings: a CRLF file gets CRLF in both strings.
  // By majority: one pasted CRLF line in an LF file turned the whole new text into CRLF (hunt, 12 Dec 2026).
  const crlf = (raw.match(/\r\n/g) || []).length > (raw.match(/(?<!\r)\n/g) || []).length;
  const toFile = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  let os = toFile(oldString);
  let ns = toFile(ns0);
  let count = countOccurrences(raw, os);
  if (!count && os !== oldString) { // mixed endings: try the string verbatim
    const c2 = countOccurrences(raw, oldString);
    if (c2) { os = oldString; ns = ns0; count = c2; }
  }
  if (count > 1 && !replaceAll) return { error: 'multiple', count };
  if (count >= 1) {
    if (replaceAll) { const parts = raw.split(os); return { raw: parts.join(ns), count: parts.length - 1, fuzzy: false }; }
    const idx = raw.indexOf(os);
    return { raw: raw.slice(0, idx) + ns + raw.slice(idx + os.length), count: 1, fuzzy: false };
  }
  if (replaceAll) return { error: 'notfound' };
  const spans = fuzzyMatches(raw, oldString);
  if (spans.length > 1) return { error: 'multiple', count: spans.length, fuzzy: true };
  if (spans.length === 1) {
    const { start, end } = spans[0];
    const nlSpan = (raw.slice(start, end).match(/\n/g) || []).length;
    const nlOld = (oldString.match(/\n/g) || []).length;
    // Collapsing whitespace must not stretch one line of old_string over a
    // big chunk of unrelated code.
    if (nlSpan <= nlOld * 2 + 2) {
      // The span starts at the first non-space character and stops before the trailing whitespace of old_string,
      // so new_string loses the same leading/trailing whitespace, and later lines are shifted to the file's indent.
      let ins = ns.replace(/^\s+/, '').replace(/\s+$/, '');
      // Shift later lines by the DELTA between the model's indentation and the file's, measured on the first
      // non-empty later line of old_string against the matching raw file line (the first line is placed at the
      // file's own column already). Undeterminable -> no shift. Single-line edits are never re-indented.
      const eol = crlf ? '\r\n' : '\n';
      const oldLines = oldString.replace(/^\s+/, '').replace(/\s+$/, '').split(/\r?\n/);
      const spanLines = raw.slice(start, end).split(/\r?\n/);
      if (oldLines.length > 1 && oldLines.length === spanLines.length) {
        let j = 1;
        while (j < oldLines.length && !oldLines[j].trim()) j++;
        if (j < oldLines.length && spanLines[j].trim()) {
          const oldInd = (oldLines[j].match(/^[ \t]*/) || [''])[0];
          const fileInd = (spanLines[j].match(/^[ \t]*/) || [''])[0];
          if (oldInd !== fileInd) {
            const lines = ins.split(eol);
            if (fileInd.startsWith(oldInd)) {
              const add = fileInd.slice(oldInd.length);
              ins = lines.map((l, i) => (i === 0 || !l.trim() ? l : add + l)).join(eol);
            } else if (oldInd.startsWith(fileInd)) {
              const cut = oldInd.slice(fileInd.length);
              ins = lines.map((l, i) => (i === 0 || !l.startsWith(cut) ? l : l.slice(cut.length))).join(eol);
            } else {
              // Different indent styles (tabs vs spaces): map the model's first-line indent onto the file's.
              const lead = (oldString.match(/^\s*/) || [''])[0];
              const modelIndent = lead.slice(lead.lastIndexOf('\n') + 1);
              const ls = raw.lastIndexOf('\n', start - 1) + 1;
              const fileIndent = /^[ \t]*$/.test(raw.slice(ls, start)) ? raw.slice(ls, start) : null;
              if (fileIndent !== null && modelIndent && /^[ \t]*$/.test(modelIndent)) {
                ins = lines.map((l, i) => (i === 0 || !l.trim() ? l : (l.startsWith(modelIndent) ? fileIndent + l.slice(modelIndent.length) : l))).join(eol);
              }
            }
          }
        }
      }
      return { raw: raw.slice(0, start) + ins + raw.slice(end), count: 1, fuzzy: true };
    }
  }
  return { error: 'notfound' };
}

function editErrorText(r, fp, raw, label) {
  const where = label ? `${label}: ` : '';
  if (r.error === 'empty') return `Error: ${where}old_string must be a non-empty string copied exactly from the file (use Read first).`;
  if (r.error === 'same') return `Error: ${where}old_string and new_string are identical — there is nothing to change.`;
  if (r.error === 'multiple') {
    return `Error: ${where}old_string matches ${r.count} times in ${fp}${r.fuzzy ? ' (ignoring whitespace)' : ''}; add surrounding context to make it unique, or set replace_all:true to replace every occurrence. The file is unchanged.`;
  }
  return `Error: ${where}old_string not found in ${fp}. The file is unchanged. Read the file first and copy old_string exactly (including indentation).\n\n${fileHead(fp, raw)}\n\nRe-copy old_string exactly from the lines above (or use Write to replace the whole file).`;
}

// ---------- Glob helpers ----------
const GLOB_MAX_DEPTH = 20;
const GLOB_MAX_RESULTS = 1000;
const GLOB_MAX_VISITS = 200000;
const GLOB_SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn']);

// `{a,b}` → ['a','b'] (nested braces supported).
function expandBraces(p) {
  const s = String(p);
  let depth = 0;
  let open = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') { if (depth === 0) open = i; depth++; }
    else if (c === '}' && depth > 0) {
      depth--;
      if (depth === 0) {
        const body = s.slice(open + 1, i);
        const parts = [];
        let d = 0; let last = 0;
        for (let j = 0; j < body.length; j++) {
          if (body[j] === '\\') { j++; continue; }
          if (body[j] === '{') d++;
          else if (body[j] === '}') d--;
          else if (body[j] === ',' && d === 0) { parts.push(body.slice(last, j)); last = j + 1; }
        }
        parts.push(body.slice(last));
        if (parts.length < 2) continue; // `{x}` is literal
        const pre = s.slice(0, open);
        const post = s.slice(i + 1);
        const out = [];
        for (const part of parts) for (const e of expandBraces(pre + part + post)) out.push(e);
        return out;
      }
    }
  }
  return [s];
}

function globToRegExp(pattern) {
  const p = String(pattern).replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        const atSegStart = i === 0 || p[i - 1] === '/';
        if (atSegStart && p[i + 2] === '/') { re += '(?:.*/)?'; i += 2; continue; }
        if (atSegStart && i + 2 === p.length) { re += '.*'; i += 1; continue; }
        re += '[^/]*'; i += 1; continue;
      }
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '[') {
      const close = p.indexOf(']', i + 2);
      if (close === -1) { re += '\\['; continue; }
      let body = p.slice(i + 1, close);
      if (body[0] === '!') body = '^' + body.slice(1);
      re += '[' + body.replace(/\\/g, '\\\\') + ']';
      i = close;
    } else {
      re += c.replace(/[.+^${}()|[\]\\/]/g, '\\$&');
    }
  }
  return new RegExp('^' + re + '$');
}

function resolvePath(p, cwd) {
  if (!p) throw new Error('path required');
  // A path that exists as written wins over an expanded one (`$` and `~` can be part of a real name).
  if (/[$~]/.test(String(p))) {
    try {
      const lit = path.resolve(expandPath(cwd) || process.cwd(), String(p).trim());
      if (!String(p).trim().startsWith('~') && fs.existsSync(lit)) return lit;
    } catch (_) {}
  }
  const expanded = expandPath(p);
  if (path.isAbsolute(expanded)) return path.normalize(expanded);
  return path.resolve(expandPath(cwd) || process.cwd(), expanded);
}

// Expand a directory string the way the shell would (`~`, $HOME, $VAR).
function resolveDir(d) {
  if (!d) return process.cwd();
  return path.resolve(expandPath(d));
}

// ---------- slash commands registry ----------
const SLASH_COMMANDS = {
  help: 'Show available slash commands and capabilities.',
  clear: 'Clear the current conversation history.',
  compact: 'Summarize the conversation to save context and continue in a fresh window.',
  model: 'Show or switch the active model.',
  review: 'Review the current working tree / recent changes for bugs and issues.',
  memory: 'Show the contents of long-term memory.',
  reset: 'Reset Akron Code to a clean state (clear memory + conversations).',
  status: 'Show provider, model, and tool configuration status.',
};

// Longest a Grep search may run before rg is killed (re-hunt 41; AKRON_GREP_TIMEOUT_MS overrides it).
const GREP_TIMEOUT_MS = 60000;

// The run and chat a background job belongs to (bg.stopOwnedBy stops them on cancel / chat delete, re-hunt 41).
function jobOwner(ctx) {
  const c = ctx || {};
  return { convId: c.convId || '', runId: c.runId || '' };
}

// ---------- executors ----------
// The permission mode a scheduled task may get from a chat: the one asked for, never looser than the chat's own.
// Same ranking as the settings gate (ipc-confirm.js); a scheduler mode is auto, default or plan.
const SCHED_MODE_RANK = { plan: 0, planMode: 0, manual: 1, default: 1, ask: 1, acceptEdits: 2, auto: 3, bypass: 4, bypassPermissions: 4, yolo: 4 };
const schedModeRank = (m) => (Object.prototype.hasOwnProperty.call(SCHED_MODE_RANK, m) ? SCHED_MODE_RANK[m] : 4);
function scheduledModeFor(ctx, requested) {
  const chat = ctx && ctx.permissionMode ? String(ctx.permissionMode) : 'default'; // no chat known: the careful mode
  const chatSched = schedModeRank(chat) === 0 ? 'plan' : schedModeRank(chat) >= 3 ? 'auto' : 'default';
  if (requested == null || requested === '') return chatSched;
  const want = String(requested);
  if (!Object.prototype.hasOwnProperty.call(SCHED_MODE_RANK, want)) return want; // unknown: the scheduler rejects it
  return schedModeRank(want) > schedModeRank(chat) ? chatSched : want;
}

// Hunt 53: a character or block device (/dev/zero, /dev/stdin, /dev/random), a socket or any other
// non-regular file has size 0 and a synchronous read of it never returns, which hung the main process.
// The file tools refuse everything that is not a regular file (directories and FIFOs have their own paths).
function specialFileError(fp, st) {
  if (!st || typeof st.isFile !== 'function' || st.isFile() || st.isDirectory() || (st.isFIFO && st.isFIFO())) return '';
  const kind = (st.isCharacterDevice && st.isCharacterDevice()) ? 'a character device'
    : (st.isBlockDevice && st.isBlockDevice()) ? 'a block device'
      : (st.isSocket && st.isSocket()) ? 'a socket' : 'not a regular file';
  return `Error: ${fp} is ${kind}, not a regular file. Read, Edit and Grep work on regular files only; use Bash with a byte limit (e.g. \`head -c 64 ${fp} | xxd\`) if you need its bytes.`;
}
function specialPathError(fp) {
  try { return specialFileError(fp, fs.statSync(fp)); } catch (_) { return ''; }
}

const executors = {
  async bash({ command, cwd, timeout, description, run_in_background, dangerouslyDisableSandbox }, execCtx) {
    if (!command) return 'Error: command required';
    const canonical = osSandbox.checkCanonicalCommand(command, {
      profile: 'workspace-write',
      protectCredentials: true,
    });
    if (!canonical.ok) return `Sandbox blocked: ${canonical.reason}`;
    // Example's Bash runs either to completion or detached. A detached job must
    // outlive the tool call and be addressable by TaskOutput / KillShell.
    if (run_in_background) {
      const bgDir = resolveDir(cwd);
      const job = bg.startShell({ command, cwd: bgDir, dangerouslyDisableSandbox, owner: jobOwner(execCtx), ...(projectEnvFor(bgDir) ? { env: { ...bundledNodePathEnv(), ...projectEnvFor(bgDir) } } : {}) });
      const label = description ? ` (${description})` : '';
      return `Started background shell ${job.id}${label}.\nPoll: TaskOutput {"task_id":"${job.id}","block":true,"timeout":30000}\nStop:  KillShell {"shell_id":"${job.id}"}`;
    }
    // Claude Code semantics: `timeout` is in MILLISECONDS (default 2 min, max 10 min).
    const t = clampBashTimeout(timeout);
    const dir = resolveDir(cwd);
    const abortSignal = execCtx && execCtx.signal;
    if (abortSignal && abortSignal.aborted) return '[aborted before start]';
    return new Promise((resolve) => {
      // `-l` login shell → inherits ~/.zprofile / ~/.zshenv so brew, npm, pip,
      // and other toolchain binaries are on PATH exactly as they are in Terminal.
      // (spawn /bin/zsh with `-l -c` rather than exec `shell:'/bin/zsh -l'`,
      //  which Node would treat as a single executable name and ENOENT on.)
      const buf = boundedOutput(BASH_OUTPUT_LIMIT);
      let flushStream = null; // set once output streaming is wired; sends the last chunk at the end
      let stopQuietWatch = null; // set with the quiet-command watcher; stopped when the command ends
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let wrapped;
      try {
        wrapped = sandbox.wrapShell(command, { dangerouslyDisableSandbox, cwd: dir });
        // Item 58 (b): the project's environment variables (and its workspace's PORT) go under the sandbox's own.
        const projEnv = projectEnvFor(dir);
        if (projEnv) wrapped = { ...wrapped, env: { ...projEnv, ...(wrapped.env || {}) } };
      } catch (e) {
        return resolve(`Error: ${e.message}`);
      }
      let child;
      try {
        // detached → on POSIX the command gets its own process group so timeout/abort can
        // kill the whole tree. On Windows use windowsHide + taskkill /T /F.
        child = spawn(wrapped.file, wrapped.args, {
          cwd: dir,
          // The Windows sandbox points TEMP/TMP and npm's cache at a folder a
          // low-integrity command may write (wrapped.env).
          env: { ...bundledNodePathEnv(), ...(wrapped.env || {}) },
          detached: process.platform !== 'win32',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        return resolve(`Error (${e.code || 'spawn'}): ${e.message}`);
      }
      const note = wrapped.note ? `[${wrapped.note}]\n` : '';
      const killGroup = () => {
        if (process.platform === 'win32' && child && child.pid) {
          try {
            spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            return;
          } catch (_) {}
        }
        try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {
          try { child.kill('SIGKILL'); } catch (__) { /* already gone */ }
        }
      };
      let timer = null;
      let graceTimer = null;
      const onAbort = () => { if (settled) return; aborted = true; killGroup(); armGrace(); };
      const cleanup = () => {
        clearTimeout(timer); clearTimeout(graceTimer);
        if (abortSignal) { try { abortSignal.removeEventListener('abort', onAbort); } catch (_) {} }
      };
      const finish = (code, sig, spawnErr) => {
        if (settled) return; settled = true;
        cleanup();
        if (flushStream) { try { flushStream(); } catch (_) {} }
        if (stopQuietWatch) { try { stopQuietWatch(); } catch (_) {} }
        let out = buf.text();
        if (spawnErr && !out) out = `Error (${spawnErr.code || 'spawn'}): ${spawnErr.message}`;
        out = note + out;
        const tail = [];
        if (timedOut) tail.push(`[timed out after ${Math.round(t / 1000)}s — process killed]`);
        else if (aborted) tail.push('[aborted — process killed]');
        else if (sig) tail.push(`[killed by ${sig}]`);
        else if (code != null && code !== 0) tail.push(`[exit code ${code}]`);
        if (!out.trim() && !tail.length) out = '(no output)';
        resolve(out + (tail.length ? (out && !out.endsWith('\n') ? '\n' : '') + tail.join('\n') : ''));
        try { child.stdout.destroy(); child.stderr.destroy(); } catch (_) {}
      };
      // After a kill, `close` can stall if a grandchild escaped the group and
      // still holds the pipes; never let that hang the tool call.
      const armGrace = () => {
        if (graceTimer) return;
        graceTimer = setTimeout(() => finish(null, 'SIGKILL'), 2000);
      };
      timer = setTimeout(() => { timedOut = true; killGroup(); armGrace(); }, t);
      if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });
      let lastOutStreamAt = 0;
      // Item 81: each agent's terminal shows the command's real output, so every event also
      // carries `chunk`, the output since the previous event (capped; a flood keeps its end),
      // and a trailing flush sends what arrived during the 150 ms pause.
      let pendingChunk = '';
      let chunkDropped = 0;
      let flushTimer = null;
      const streamCallId = (execCtx && execCtx.currentToolId) || '';
      const emitBashStream = (force) => {
        if (!execCtx || typeof execCtx.emit !== 'function') return;
        const now = Date.now();
        if (!force && now - lastOutStreamAt < 150) {
          if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; emitBashStream(); }, 150 - (now - lastOutStreamAt));
          return;
        }
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        if (force && !pendingChunk && !chunkDropped) return;
        lastOutStreamAt = now;
        const txt = buf.text();
        const lines = txt ? txt.split('\n').length : 0;
        const target = String(description || command || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const chunk = (chunkDropped ? `…[${chunkDropped} characters skipped]…\n` : '') + pendingChunk;
        pendingChunk = ''; chunkDropped = 0;
        try {
          execCtx.emit({
            type: 'toolStream',
            id: streamCallId || execCtx.currentToolId || '',
            name: 'Bash',
            bytes: Buffer.byteLength(txt, 'utf8'),
            lines,
            target,
            preview: txt.slice(-600),
            chunk,
            phase: 'stdout',
          });
        } catch (_) {}
      };
      // Owner, 7 Dec 2026: a quiet command (a model download) said nothing for minutes.
      // quiet-watch reports how long it has been quiet, what is growing and the CPU in use.
      let lastOutAt = Date.now();
      let stopQuiet = null;
      if (execCtx && typeof execCtx.emit === 'function' && child.pid) {
        try {
          stopQuiet = require('./quiet-watch').start({
            pid: child.pid,
            command,
            cwd: dir,
            lastOutputAt: () => lastOutAt,
            onNote: (text) => {
              if (settled) return;
              try {
                execCtx.emit({ type: 'toolStream', id: streamCallId || execCtx.currentToolId || '', name: 'Bash', target: String(description || command || '').replace(/\s+/g, ' ').trim().slice(0, 80), note: text, phase: 'quiet' });
              } catch (_) {}
            },
          });
        } catch (_) { stopQuiet = null; }
      }
      stopQuietWatch = () => { if (stopQuiet) { stopQuiet(); stopQuiet = null; } };
      const onOut = (d) => {
        lastOutAt = Date.now();
        buf.push(d);
        pendingChunk += String(d);
        if (pendingChunk.length > BASH_STREAM_CHUNK_MAX) { chunkDropped += pendingChunk.length - BASH_STREAM_CHUNK_MAX; pendingChunk = pendingChunk.slice(-BASH_STREAM_CHUNK_MAX); }
        emitBashStream();
      };
      flushStream = () => { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } emitBashStream(true); };
      // Decode per stream so a UTF-8 character split across two pipe chunks is not turned into two U+FFFD.
      try { child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); } catch (_) {}
      child.stdout.on('data', onOut);
      child.stderr.on('data', onOut);
      child.on('error', (e) => finish(null, null, e));
      // `exit` fires when zsh is done; `close` waits for every holder of the
      // pipes. A backgrounded `server &` keeps them open forever, so settle a
      // moment after exit even if close never comes.
      child.on('exit', (code, sig) => {
        setTimeout(() => finish(code, timedOut || aborted ? null : sig), 300);
      });
      child.on('close', (code, sig) => finish(code, timedOut || aborted ? null : sig));
    });
  },

  async read_file({ path: p, file_path: _fp, cwd, offset, limit, pages, _readMtimes, _allowRichRead }) {
    const target = p || _fp;
    if (!target) return 'Error: Read requires a "path" argument (alias: file_path).';
    const fp = resolvePath(target, cwd);
    const rd = sandbox.isReadAllowed(fp);
    if (rd !== true) return 'Error: ' + rd.reason;
    // Documents / Office / PDF / Archives: delegate cleanly to zero-install ReadDocument engine.
    if (docStudio.isDocumentPath(fp)) {
      if (!fs.existsSync(fp)) return `Error reading file: ${fp} does not exist.`;
      try {
        const big = docStudio.documentSizeProblem(fp);
        if (big) return 'Error: ' + big;
        const docRes = await docStudio.readDocument(fp, { pages, cwd });
        const out = docRes.markdown || docRes.text || '';
        if (_readMtimes instanceof Map) { try { _readMtimes.set(fp, Math.floor(fs.statSync(fp).mtimeMs)); } catch (_) {} }
        return formatNumbered(out, fp, offset, limit, pages ? '(empty PDF page range)' : '(document has no extractable text)');
      } catch (e) {
        if (/\.pdf$/i.test(fp) && pages) return `Error reading PDF: could not extract pages ${pages} (${e.message})`;
        return `Error reading document ${path.basename(fp)}: ${e.message}`;
      }
    }
    try {
      let st;
      try { st = fs.statSync(fp); } catch (e) {
        return `Error reading file: ${fp} does not exist (${e.code || e.message}).`;
      }
      if (st.isDirectory()) return `Error: ${fp} is a directory, not a file. Use Glob or Bash \`ls\` to list it.`;
      if (st.isFIFO && st.isFIFO()) {
        const fifoRes = await require('./loop-guard').readFifoNonBlocking(fp, { timeoutMs: 20000 });
        return fifoRes.ok
          ? formatNumbered(fifoRes.content, fp, offset, limit, '(empty FIFO)')
          : fifoRes.error;
      }
      { const sp = specialFileError(fp, st); if (sp) return sp; }
      editGuard.recordFileRead(_readMtimes, fp, null, st);
      if (IMAGE_EXT.test(fp)) {
        const ext = path.extname(fp).toLowerCase();
        const mime = RASTER_IMAGE_MIME[ext];
        if (_allowRichRead && mime && st.size <= 5 * 1024 * 1024) {
          const imgBuf = fs.readFileSync(fp);
          return {
            content: `Image file: ${fp} (${st.size} bytes, ${ext.slice(1)}) — loaded for visual inspection.`,
            imageDataUrl: `data:${mime};base64,${imgBuf.toString('base64')}`,
          };
        }
        return `Image file: ${fp} (${st.size} bytes, ${ext.slice(1)}). Image contents cannot be shown as text.`;
      }
      const LARGE_READ_LIMIT = 20 * 1024 * 1024;
      if (st.size > LARGE_READ_LIMIT) {
        const startLine = Math.max(1, parseInt(offset, 10) || 1);
        const maxLines = Math.min(Math.max(1, parseInt(limit, 10) || 400), 2000);
        const sampleBytes = Math.min(st.size, 1024 * 1024);
        const fd = fs.openSync(fp, 'r');
        const headBuf = Buffer.alloc(sampleBytes);
        let bytesRead = 0;
        try { bytesRead = fs.readSync(fd, headBuf, 0, sampleBytes, 0); } finally { fs.closeSync(fd); }
        const slice = headBuf.slice(0, bytesRead);
        if (isBinaryBuffer(slice)) return `Binary file: ${fp} (${st.size} bytes) — not shown.`;
        if (startLine === 1) {
          return formatNumbered(slice.toString('utf8'), fp, 1, maxLines, '(empty file)')
            + `\n[File is ${(st.size / (1024 * 1024)).toFixed(1)} MB — showing initial bounded slice. Use Bash (sed/head/tail/rg) for deeper offsets.]`;
        }
        return `Error: ${fp} is ${(st.size / (1024 * 1024)).toFixed(1)} MB (>20 MB read guard) at offset ${startLine}. Use Bash (\`sed -n '${startLine},${startLine + maxLines}p'\` or \`rg\`) to inspect specific line ranges.`;
      }
      const buf = fs.readFileSync(fp);
      editGuard.recordFileRead(_readMtimes, fp, buf, st);
      if (isBinaryBuffer(buf)) {
        return `Binary file: ${fp} (${buf.length} bytes) — not shown. Use Bash (e.g. \`file\`, \`xxd | head\`) to inspect it.`;
      }
      const raw = buf.toString('utf8');
      if (/\.ipynb$/i.test(fp)) {
        const nb = renderNotebook(raw);
        if (nb != null) return formatNumbered(nb, fp, offset, limit, '(empty notebook)');
      }
      if (raw === '') return `(${fp} exists but is empty)`;
      return formatNumbered(raw, fp, offset, limit, '(empty file)');
    } catch (e) {
      return 'Error reading file: ' + e.message;
    }
  },

  async write_file({ path: p, file_path: _fp, content, cwd, _readMtimes }) {
    const target = p || _fp;
    if (!target) return 'Error: Write requires a "path" argument, e.g. {"path":"index.html","content":"..."}. Point the file at the project folder with a relative path.';
    if (content === undefined || content === null) {
      return 'Error: Write requires a "content" argument with the COMPLETE file contents. For an empty file pass content: "".';
    }
    let fp;
    try { fp = resolvePath(target, cwd); } catch (e) { return 'Error writing file: ' + e.message; }
    const wr = sandbox.isWriteAllowed(fp);
    if (wr !== true) return 'Error: ' + wr.reason;
    return editGuard.withFileLock(fp, async () => {
      try {
        let before = '';
        // A link (even a dangling one) is resolved first and the checked target is what gets written, so a
        // project link cannot carry the write onto a protected file (re-hunt 7).
        let wp = fp; // where the bytes go; the read record stays keyed by the path the model used
        const real = sandbox.realpathOrResolved(fp);
        if (real !== fp) {
          const wr2 = sandbox.isWriteAllowed(real);
          if (wr2 !== true) return 'Error: ' + wr2.reason;
          wp = real;
        }
        let beforeRaw = '';
        if (fs.existsSync(fp)) {
          const stale = editGuard.checkStaleRead(_readMtimes, fp, { requireRead: true });
          if (!stale.ok) return stale.error;
          try { beforeRaw = fs.readFileSync(wp, 'utf8'); } catch (_) { beforeRaw = ''; }
          before = beforeRaw;
        }
        fs.mkdirSync(path.dirname(wp), { recursive: true });
        let body = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
        const kept = [];
        // Read shows the model text without \r and without the BOM, so keep the old file's line endings and BOM.
        if (beforeRaw && typeof body === 'string') {
          const nCrlf = (beforeRaw.match(/\r\n/g) || []).length;
          const nLf = (beforeRaw.match(/(?<!\r)\n/g) || []).length;
          if (nCrlf > nLf && !body.includes('\r\n')) { body = body.replace(/\n/g, '\r\n'); kept.push('Windows line endings'); }
          if (beforeRaw.charCodeAt(0) === 0xFEFF && body.charCodeAt(0) !== 0xFEFF) { body = '\uFEFF' + body; kept.push('byte-order mark'); }
        }
        // Guard against the classic "model wrote a fragment" failure: a file that
        // only contains a placeholder is worse than no file at all.
        fs.writeFileSync(wp, body, 'utf8');
        const st = fs.statSync(fp);
        editGuard.recordFileRead(_readMtimes, fp, body, st);
        const size = st.size;
        const warn = /(\/\/\s*rest of (the )?(code|file)|\.\.\.\s*(rest|omitted)|<placeholder>)/i.test(body)
          ? ' WARNING: content contains a placeholder — rewrite the file with its COMPLETE contents.'
          : '';
        const diag = quickSyntaxDiagnostic(fp) || editGuard.collectPostEditDiagnostics(fp, cwd);
        const keptNote = kept.length ? `\nNote: kept the file's ${kept.join(' and ')} (re-applied automatically).` : '';
        return `Wrote ${size} bytes to ${fp}.${warn}${keptNote}${diag}${require('./tripwires').report(fp, before, body)}`;
      } catch (e) {
        return 'Error writing file (path=' + (p || '?') + '): ' + e.message;
      }
    });
  },

  async edit_file({ path: p, file_path: _fp, old_string, new_string, cwd, replace_all, _readMtimes }) {
    const target = p || _fp;
    if (!target) return 'Error: Edit requires a "path" argument (alias: file_path).';
    let fp;
    try { fp = resolvePath(target, cwd); } catch (e) { return 'Error editing file: ' + e.message; }
    const we = sandbox.isWriteAllowed(fp);
    if (we !== true) return 'Error: ' + we.reason;
    return editGuard.withFileLock(fp, async () => {
      try {
        const stale = editGuard.checkStaleRead(_readMtimes, fp);
        if (!stale.ok) return stale.error;
        { const sp = specialPathError(fp); if (sp) return sp; }
        let raw;
        try { raw = fs.readFileSync(fp, 'utf8'); }
        catch (e) {
          raw = null;
          // Claude Code: an empty old_string on a missing file creates it.
          if (e.code === 'ENOENT' && old_string === '' && new_string != null) {
            const real = sandbox.realpathOrResolved(fp);
            if (real !== fp) { const w2 = sandbox.isWriteAllowed(real); if (w2 !== true) return 'Error: ' + w2.reason; }
            fs.mkdirSync(path.dirname(real), { recursive: true });
            fs.writeFileSync(real, String(new_string), 'utf8');
            editGuard.recordFileRead(_readMtimes, fp, String(new_string));
            return `Created ${fp}${quickSyntaxDiagnostic(fp) || editGuard.collectPostEditDiagnostics(fp, cwd)}`;
          }
          return `Error editing file: cannot read ${fp} (${e.code || e.message}). Use the Write tool to create it first.`;
        }
        if (notUtf8(fp, raw)) return notUtf8Text(fp);
        if (old_string === undefined || old_string === null || old_string === '') {
          return 'Error: Edit requires a non-empty "old_string" copied exactly from the file (use Read first), plus "new_string".';
        }
        const r = applyEdit(raw, String(old_string), new_string, !!replace_all);
        if (r.error) return editErrorText(r, fp, raw);
        fs.writeFileSync(fp, r.raw, 'utf8');
        editGuard.recordFileRead(_readMtimes, fp, r.raw);
        const diag = (quickSyntaxDiagnostic(fp) || editGuard.collectPostEditDiagnostics(fp, cwd)) + require('./tripwires').report(fp, raw, r.raw);
        if (replace_all) return `Replaced ${r.count} occurrence${r.count === 1 ? '' : 's'} in ${fp}${diag}`;
        return (r.fuzzy
          ? `Replaced 1 occurrence in ${fp} (matched after ignoring whitespace differences).`
          : `Replaced 1 occurrence in ${fp}`) + diag;
      } catch (e) {
        return 'Error editing file: ' + e.message;
      }
    });
  },

  async multi_edit({ path: p, file_path: _fp, edits, cwd, _readMtimes }) {
    const target = p || _fp;
    if (!target) return 'Error: MultiEdit requires a "path" argument (alias: file_path).';
    let fp;
    try { fp = resolvePath(target, cwd); } catch (e) { return 'Error multi-editing file: ' + e.message; }
    const we = sandbox.isWriteAllowed(fp);
    if (we !== true) return 'Error: ' + we.reason;
    return editGuard.withFileLock(fp, async () => {
      try {
        if (!Array.isArray(edits) || !edits.length) {
          return 'Error: MultiEdit requires a non-empty "edits" array of {old_string, new_string} pairs.';
        }
        const stale = editGuard.checkStaleRead(_readMtimes, fp);
        if (!stale.ok) return stale.error;
        { const sp = specialPathError(fp); if (sp) return sp; }
        let raw;
        try { raw = fs.readFileSync(fp, 'utf8'); }
        catch (e) {
          return `Error multi-editing file: cannot read ${fp} (${e.code || e.message}). Use the Write tool to create it first.`;
        }
        if (notUtf8(fp, raw)) return notUtf8Text(fp);
        const original = raw;
        // Sequential and all-or-nothing: each edit sees the result of the
        // previous ones, and nothing is written unless every edit applies.
        for (let i = 0; i < edits.length; i++) {
          const e = edits[i];
          const label = `edit #${i + 1} of ${edits.length}`;
          if (!e || typeof e.old_string !== 'string' || e.old_string === '') {
            return `Error: ${label} is missing a non-empty "old_string". No changes were applied.`;
          }
          const r = applyEdit(raw, e.old_string, e.new_string, !!e.replace_all);
          if (r.error) {
            const msg = editErrorText(r, fp, original, label);
            return msg.replace('The file is unchanged.', 'No changes were applied (MultiEdit is all-or-nothing).')
              + (/No changes were applied/.test(msg) ? '' : ' No changes were applied (MultiEdit is all-or-nothing).');
          }
          raw = r.raw;
        }
        fs.writeFileSync(fp, raw, 'utf8');
        editGuard.recordFileRead(_readMtimes, fp, raw);
        return `Applied ${edits.length} edit${edits.length === 1 ? '' : 's'} to ${fp}${quickSyntaxDiagnostic(fp) || editGuard.collectPostEditDiagnostics(fp, cwd)}${require('./tripwires').report(fp, original, raw)}`;
      } catch (e) {
        return 'Error multi-editing file: ' + e.message;
      }
    });
  },

  async glob({ pattern, path: basePath, cwd }) {
    if (!pattern) return 'Error: Glob requires a "pattern".';
    let pat = String(pattern).replace(/\\/g, '/');
    let base = basePath ? resolvePath(basePath, cwd) : resolveDir(cwd);
    // An absolute pattern (`/repo/src/**/*.ts`): its literal leading segments
    // become the search root.
    if (path.isAbsolute(expandPath(pat))) {
      // Windows: expandPath joins `~/src/*.ts` onto the home folder with backslashes, so splitting on `/` gave one
      // segment, the search root became `/` and the pattern a backslash path that matched nothing.
      const segs = expandPath(pat).replace(/\\/g, '/').split('/');
      const lit = [];
      while (segs.length > 1 && !/[*?[\]{}]/.test(segs[0])) lit.push(segs.shift());
      base = lit.join('/') || '/';
      // `C:/*.ts` leaves the bare drive `C:`, which means "the current folder on drive C": search the drive root (hunt 44).
      if (/^[A-Za-z]:$/.test(base)) base += '/';
      pat = segs.join('/');
    }
    const gs = sandbox.isReadAllowed(base);
    if (gs !== true) return 'Error: ' + gs.reason;
    if (!fs.existsSync(base)) return `Error: path does not exist: ${base}`;
    let res;
    // Hunt 61: `app/[id]/page.tsx` names a real folder in Next.js and SvelteKit projects, but `[id]` was only read as
    // "one letter, i or d": the file was reported as not there. Brackets are now also tried as plain characters.
    const literalBrackets = (p) => new RegExp(globToRegExp(p.replace(/\[/g, '\uE000').replace(/\]/g, '\uE001')).source.replace(/\uE000/g, '\\[').replace(/\uE001/g, '\\]'));
    try {
      const pats = expandBraces(pat);
      res = pats.map(globToRegExp).concat(pats.filter((p) => p.includes('[')).map(literalBrackets));
    } catch { return 'Error: invalid pattern'; }
    // Skip node_modules/.git unless the pattern names them; only descend into
    // other dot-dirs when the pattern targets dot paths.
    const wantsDot = /(^|\/)\./.test(pat);
    const named = (d) => pat.includes(d);
    const matches = [];
    let visits = 0;
    let truncatedWalk = false;
    const pathOk = (f) => { try { return sandbox.isReadAllowed(f) === true; } catch (_) { return false; } };
    const walk = (dir, depth) => {
      if (depth > GLOB_MAX_DEPTH) { truncatedWalk = true; return; }
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (++visits > GLOB_MAX_VISITS) { truncatedWalk = true; return; }
        const full = path.join(dir, e.name);
        const rel = path.relative(base, full).split(path.sep).join('/');
        let isDir = e.isDirectory();
        if (e.isSymbolicLink()) { try { isDir = false; if (!fs.statSync(full).isFile()) continue; } catch { continue; } } // never follow dir links (cycles)
        if (isDir) {
          if (GLOB_SKIP_DIRS.has(e.name) && !named(e.name)) continue;
          if (e.name.startsWith('.') && !wantsDot) continue;
          if (!pathOk(full)) continue; // ~/.ssh, ~/.aws, denyRead folders: never descend or list inside
          walk(full, depth + 1);
        } else if (res.some((re) => re.test(rel)) && pathOk(full)) { // isReadAllowed resolves symlinks
          matches.push({ rel, full });
        }
      }
    };
    walk(base, 0);
    if (!matches.length) return truncatedWalk ? '(no matches — search was cut short; narrow `path` or the pattern)' : '(no matches)';
    // Claude Code orders Glob results by modification time, newest first.
    for (const m of matches) { try { m.mtime = fs.statSync(m.full).mtimeMs; } catch { m.mtime = 0; } }
    matches.sort((a, b) => (b.mtime - a.mtime) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    let out = matches.slice(0, GLOB_MAX_RESULTS).map((m) => m.rel).join('\n');
    if (matches.length > GLOB_MAX_RESULTS || truncatedWalk) {
      out += `\n(Results are truncated: showing ${Math.min(matches.length, GLOB_MAX_RESULTS)} of ${matches.length}${truncatedWalk ? '+' : ''} matches. Use a more specific path or pattern.)`;
    }
    return out;
  },

  async grep(rawArgs = {}, execCtx) {
    // Re-hunt 41: a search ends with the run (Stop aborts it) and never runs longer than a sane limit.
    const grepSignal = (execCtx && execCtx.signal) || null;
    const grepTimeoutMs = Math.max(100, Number(process.env.AKRON_GREP_TIMEOUT_MS) || GREP_TIMEOUT_MS);
    if (grepSignal && grepSignal.aborted) return 'Error: Grep was cancelled.';
    const { pattern, path: p, file_path: fp, cwd, glob: g, output_mode = 'content', context, type, head_limit = 250, offset = 0, multiline } = rawArgs;
    const ignoreCase = Boolean(rawArgs['-i'] || rawArgs.case_insensitive || rawArgs.ignoreCase);
    if (!pattern) return 'Error: Grep requires a "pattern".';
    const target = (p || fp) ? resolvePath(p || fp, cwd) : resolveDir(cwd);
    const gp = sandbox.isReadAllowed(target);
    if (gp !== true) return 'Error: ' + gp.reason;
    { const sp = specialPathError(target); if (sp) return sp; }
    // `path` may be a FILE (Example accepts either). rg's cwd must be a real
    // directory, so search from the file's parent and match just that file.
    let searchCwd = target;
    let onlyFile = null;
    try {
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        searchCwd = path.dirname(target);
        onlyFile = target;
      }
    } catch (_) {}
    const mode = ['content', 'files_with_matches', 'count'].includes(output_mode) ? output_mode : 'content';
    // --null: a NUL follows every printed file path, so each matched file can be checked below (round 25).
    const args = ['-n', '--no-heading', '--color', 'never', '--null'];
    if (ignoreCase) args.push('-i');
    if (multiline) args.push('-U');
    if (mode === 'files_with_matches') args.push('--files-with-matches');
    if (mode === 'count') args.push('--count');
    if (context) args.push('-C', String(Math.max(0, parseInt(context, 10) || 0)));
    if (g) args.push('-g', String(g));
    if (type) args.push('-t', String(type));
    args.push('--', String(pattern), onlyFile || target);
    // grep is the fallback only when ripgrep is missing. A bad pattern (rg exit 2) used to fall back to
    // grep too, which searched node_modules/.git and read the regex differently (hunt, 12 Dec 2026).
    let rgError = '';
    const runRg = () => new Promise((resolve) => {
      let out = '';
      let err = '';
      let child;
      try {
        child = spawn('rg', args, { cwd: searchCwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (_) { resolve(null); return; }
      let killed = '';
      const kill = (why) => { if (killed) return; killed = why; try { child.kill('SIGKILL'); } catch (_) {} };
      const timer = setTimeout(() => kill('timeout'), grepTimeoutMs);
      const onAbort = () => kill('aborted');
      if (grepSignal && typeof grepSignal.addEventListener === 'function') grepSignal.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => { clearTimeout(timer); if (grepSignal && typeof grepSignal.removeEventListener === 'function') grepSignal.removeEventListener('abort', onAbort); };
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => { if (out.length < 8 * 1024 * 1024) out += d; });
      child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
      child.on('error', () => { cleanup(); resolve(null); });
      child.on('close', (code) => {
        cleanup();
        if (killed === 'aborted') { rgError = 'Grep was cancelled.'; resolve(''); return; }
        if (killed === 'timeout') { rgError = `Grep timed out after ${Math.round(grepTimeoutMs / 1000)} s and was stopped: narrow the path, glob or pattern.`; resolve(''); return; }
        if (code === 0 || code === 1) resolve(out);
        else if (out) resolve(out);
        else { rgError = err.trim().split('\n').slice(0, 6).join('\n') || `ripgrep exited with code ${code}`; resolve(''); }
      });
    });
    let out = await runRg();
    if (rgError) return 'Error: ' + rgError;
    if (out === null) {
      // No ripgrep on PATH — same semantics with grep.
      const gargs = ['-rInE', '--null']; // -E: the same regex flavour ripgrep takes, so a bad pattern is an error here too
      if (ignoreCase) gargs.push('-i');
      if (mode === 'files_with_matches') gargs.push('-l');
      if (mode === 'count') gargs.push('-c');
      if (context) gargs.push('-C', String(Math.max(0, parseInt(context, 10) || 0)));
      if (g) gargs.push('--include', String(g));
      gargs.push('--', String(pattern), target);
      let grepError = '';
      out = await new Promise((resolve) => {
        // No shell: JSON.stringify quoting left $(...) and backticks in a pattern live (hunt, 12 Dec 2026).
        require('child_process').execFile('grep', gargs, { maxBuffer: 8 * 1024 * 1024, windowsHide: true, timeout: grepTimeoutMs, killSignal: 'SIGKILL', ...(grepSignal ? { signal: grepSignal } : {}) }, (e, so, se) => {
          if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) { grepError = 'Grep was cancelled.'; resolve(''); return; }
          if (e && e.killed && !so) { grepError = `Grep timed out after ${Math.round(grepTimeoutMs / 1000)} s and was stopped: narrow the path, glob or pattern.`; resolve(''); return; }
          if (e && e.code === 2 && !so) grepError = String(se || '').trim().split('\n').slice(0, 6).join('\n') || 'grep exited with code 2';
          resolve(so || '');
        });
      });
      if (grepError) return 'Error: ' + grepError;
    }
    // The root passing the read check does not make every file under it readable (round 25): a search of `~`
    // with a glob reached ~/.ssh keys and denyRead folders. Every matched file is checked like a Read.
    const okCache = new Map();
    const fileOk = (f) => {
      if (!okCache.has(f)) { let ok = false; try { ok = sandbox.isReadAllowed(path.isAbsolute(f) ? f : path.resolve(searchCwd, f)) === true; } catch (_) { ok = false; } okCache.set(f, ok); }
      return okCache.get(f);
    };
    let all;
    if (mode === 'files_with_matches') {
      all = String(out || '').split(/[\0\n]/).filter(Boolean).filter((f) => onlyFile || fileOk(f));
    } else {
      all = [];
      for (const line of String(out || '').split('\n')) {
        if (!line) continue;
        const i = line.indexOf('\0');
        if (i < 0) { if (onlyFile || line === '--') all.push(line); continue; }
        const f = line.slice(0, i);
        if (onlyFile || fileOk(f)) all.push(f + ':' + line.slice(i + 1));
      }
      while (all.length && all[all.length - 1] === '--') all.pop();
    }
    const skip = Math.max(0, parseInt(offset, 10) || 0);
    const cap = Math.max(1, Math.min(parseInt(head_limit, 10) || 250, 10000));
    const shown = all.slice(skip, skip + cap);
    if (!shown.length) return all.length ? `(no results at offset ${skip}; ${all.length} total)` : '(no matches)';
    let text = truncate(shown.join('\n'));
    const rest = all.length - (skip + shown.length);
    if (rest > 0) text += `\n…[${rest} more matches — increase head_limit or set offset ${skip + shown.length}]`;
    return text;
  },

  async web_fetch({ url, prompt }, execCtx) {
    { const np = require('./net-policy'); if (!np.allowed('webFetch')) return { content: np.offMessage('webFetch'), isError: true }; }
    const webSearchMod = require('./tools/web-search');
    return webSearchMod.webFetch({ url, prompt, sandbox, truncate, signal: execCtx && execCtx.signal });
  },

  async web_search({ query, allowed_domains, blocked_domains }) {
    const np = require('./net-policy');
    if (!np.allowed('webSearch')) return { content: np.offMessage('webSearch') + ' Ask the user to turn it on, or answer from what you know and say so.', isError: true };
    const webSearchMod = require('./tools/web-search');
    return webSearchMod.webSearch({ query, allowed_domains, blocked_domains });
  },

  async todo_write({ todos }) {
    if (!Array.isArray(todos)) return 'Error: todos array required';
    const lines = todos.map((t) => {
      const box = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[-]' : '[ ]';
      const active = t.status === 'in_progress' && t.activeForm ? ` (${t.activeForm})` : '';
      return `${box} ${t.content || t.title || ''}${active}`;
    });
    return 'TODOS:\n' + lines.join('\n');
  },

  // ---- Notebooks (.ipynb real file editing + legacy stored notebooks) ----
  async notebook_read({ name, notebook_path, path: p, file_path: fpAlias, filePath, cwd }) {
    const candidate = notebook_path || p || fpAlias || filePath;
    const targetPath = candidate && (/\.ipynb$/i.test(candidate) || (!name && /[\\/.]/.test(String(candidate)))) ? candidate : '';
    if (targetPath) {
      const fp = resolvePath(targetPath, cwd);
      const rd = sandbox.isReadAllowed(fp);
      if (rd !== true) return 'Error: ' + rd.reason;
      { const sp = specialPathError(fp); if (sp) return sp; }
      const nb = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
      const cells = Array.isArray(nb.cells) ? nb.cells : [];
      return cells.map((c, i) => `### Cell ${i} [id=${c.id || i}] (${c.cell_type || 'code'})\n${Array.isArray(c.source) ? c.source.join('') : (c.source || '')}`).join('\n\n') || '(empty notebook)';
    }
    if (!name) return 'Error: notebook_path or notebook name required';
    const nb = store.getNotebook(name);
    if (!nb.cells || !nb.cells.length) return `Notebook "${name}" is empty.`;
    return nb.cells.map((c, i) => `### Cell ${i} (${c.language || 'text'})\n${c.source || ''}`).join('\n\n');
  },

  async notebook_edit({ notebook_path, path: p, cell_id, new_source, cell_type, edit_mode = 'replace', name, cells, cwd, _readMtimes, _takeCheckpoint }) {
    const targetPath = notebook_path || (p && /\.ipynb$/i.test(p) ? p : '');
    if (targetPath) {
      let fp;
      try { fp = resolvePath(targetPath, cwd); } catch (e) { return 'Error editing notebook: ' + e.message; }
      const we = sandbox.isWriteAllowed(fp);
      if (we !== true) return 'Error: ' + we.reason;
      return editGuard.withFileLock(fp, async () => {
        const stale = editGuard.checkStaleRead(_readMtimes, fp);
        if (!stale.ok) return stale.error;
        if (typeof _takeCheckpoint === 'function') {
          try { _takeCheckpoint('NotebookEdit', { file_path: fp }); } catch (_) {}
        }
        let nb;
        let hadBom = false;
        if (fs.existsSync(fp)) {
          const rawNb = fs.readFileSync(fp, 'utf8');
          hadBom = rawNb.charCodeAt(0) === 0xFEFF;
          nb = JSON.parse(hadBom ? rawNb.slice(1) : rawNb);
        } else {
          if (edit_mode === 'delete') return `Error: notebook not found: ${fp}`;
          nb = { cells: [], metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } }, nbformat: 4, nbformat_minor: 5 };
        }
        if (!Array.isArray(nb.cells)) nb.cells = [];
        const mode = String(edit_mode || 'replace').toLowerCase();
        const findIdx = () => {
          if (cell_id == null || cell_id === '') return -1;
          const byId = nb.cells.findIndex((c) => c && String(c.id || '') === String(cell_id));
          if (byId >= 0) return byId;
          const numIdx = Number(cell_id);
          if (Number.isInteger(numIdx) && numIdx >= 0 && numIdx < nb.cells.length) return numIdx;
          return -1;
        };
        const toSourceLines = (txt) => {
          const s = String(txt == null ? '' : txt);
          if (!s) return [];
          const parts = s.split('\n');
          return parts.map((line, i) => (i < parts.length - 1 ? line + '\n' : line));
        };
        if (mode === 'delete') {
          const idx = findIdx();
          if (idx < 0) return `Error: cell_id "${cell_id}" not found in ${fp}`;
          nb.cells.splice(idx, 1);
        } else if (mode === 'insert') {
          if (new_source === undefined || new_source === null) return 'Error: new_source required for insert';
          const ctype = cell_type || 'code';
          // Cell ids exist from nbformat 4.5 on; older notebooks fail validation with one (hunt, 12 Dec 2026).
          const nbWantsIds = Number(nb.nbformat) > 4 || (Number(nb.nbformat) === 4 && Number(nb.nbformat_minor) >= 5);
          const newCell = {
            ...(nbWantsIds ? { id: `cell-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}` } : {}),
            cell_type: ctype,
            metadata: {},
            source: toSourceLines(new_source),
            ...(ctype === 'code' ? { execution_count: null, outputs: [] } : {}),
          };
          const afterIdx = findIdx();
          if (afterIdx < 0 && cell_id != null && cell_id !== '') return `Error: cell_id ${cell_id} not found in ${fp}`;
          const insertAt = afterIdx >= 0 ? afterIdx + 1 : 0;
          nb.cells.splice(insertAt, 0, newCell);
        } else {
          if (new_source === undefined || new_source === null) return 'Error: new_source required for replace';
          let idx = findIdx();
          if (idx < 0) {
            if (nb.cells.length === 0) {
              nb.cells.push({
                id: cell_id || `cell-${Date.now().toString(36)}`,
                cell_type: cell_type || 'code',
                metadata: {},
                source: [],
                ...((cell_type || 'code') === 'code' ? { execution_count: null, outputs: [] } : {}),
              });
              idx = 0;
            } else if (cell_id == null || cell_id === '') {
              // Replacing cell 0 when the model forgot cell_id silently destroyed that cell (re-hunt, 12 Dec 2026).
              return `Error: cell_id is required to replace a cell in ${fp} (it has ${nb.cells.length} cells).`;
            } else {
              return `Error: cell_id "${cell_id}" not found in ${fp}`;
            }
          }
          const cell = nb.cells[idx];
          if (cell_type) cell.cell_type = cell_type;
          cell.source = toSourceLines(new_source);
          // Markdown/raw cells may not carry outputs or execution_count (Jupyter refused the notebook).
          if (cell.cell_type !== 'code') { delete cell.outputs; delete cell.execution_count; }
          if (cell.cell_type === 'code') {
            if (!Array.isArray(cell.outputs)) cell.outputs = [];
            if (!('execution_count' in cell)) cell.execution_count = null;
          }
        }
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        const serialized = (hadBom ? '\uFEFF' : '') + JSON.stringify(nb, null, 2) + '\n';
        fs.writeFileSync(fp, serialized, 'utf8');
        editGuard.recordFileRead(_readMtimes, fp, serialized);
        return `Edited notebook ${fp} (${mode}, ${nb.cells.length} cells).`;
      });
    }
    if (!name) return 'Error: notebook_path (or legacy notebook name) required';
    if (!Array.isArray(cells)) return 'Error: cells array required';
    let nb;
    try { nb = store.writeNotebook(name, cells); } catch (err) { return 'Error: ' + err.message; }
    return `Saved notebook "${nb.name}" with ${nb.cells.length} cells.`;
  },

  async list_notebooks() {
    const names = store.listNotebooks();
    return names.length ? 'NOTEBOOKS:\n' + names.map((n) => `- ${n}`).join('\n') : '(no notebooks)';
  },

  // ---- Memory ----
  async memory_add({ content, category, scope, cwd }, execCtx) {
    if (!content) return 'Error: content required';
    // The folder is the chat's workspace; a model-supplied cwd counts only when it is inside it.
    const ws = execCtx && execCtx.workspaceCwd ? path.resolve(expandPath(execCtx.workspaceCwd)) : '';
    let projCwd = ws;
    if (ws && cwd) {
      const c = path.resolve(expandPath(String(cwd)));
      const rel = path.relative(ws, c);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        // Lexically inside is not enough: a repo symlink ws/link -> /outside must not pass.
        let realOk = false;
        try {
          const cc = require('./claudeconfig');
          realOk = cc.isInsideDir(cc.realOrResolved(c), cc.realOrResolved(ws));
          if (realOk && fs.lstatSync(c).isSymbolicLink()) realOk = false;
        } catch (_) { realOk = false; }
        if (realOk) projCwd = c;
      }
    }
    const res = skillLearner.addStructuredMemory({ content, category, scope, cwd: projCwd || undefined });
    if (!res.ok) return 'Error: ' + (res.error || 'failed to save memory');
    if (res.deduplicated) return `Updated existing [${res.category}] memory entry.`;
    let out = `Saved [${res.category}] memory${res.projectMemoryPath ? ` (also updated ${res.projectMemoryPath})` : ''}.`;
    if (scope === 'project' && !res.projectMemoryPath) {
      out += ' ' + (res.warning || (projCwd ? 'The project memory file was not written; saved to user memory only.' : 'No project folder open, saved to user memory only.'));
    }
    return out;
  },

  async memory_list(_args, execCtx) {
    // Hunt 53: this project's facts plus user-wide ones (never another project's), newest first.
    return 'MEMORY:\n' + store.memoryAsText({ cwd: (execCtx && execCtx.workspaceCwd) || '' });
  },

  async memory_delete({ index }) {
    const r = store.deleteMemory(index);
    if (r.ok) return `Deleted memory entry at index ${index}.`;
    return r.error || 'Failed to delete memory entry.';
  },

  // ---- Teammates (item 66): the work a teammate owes the user, kept in its own folder ----
  async teammate_item(args = {}) { return require('./teammate-tools').item(args); },
  async teammate_ask(args = {}) { return require('./teammate-tools').ask(args); },
  async teammate_remember(args = {}) { return require('./teammate-tools').remember(args); },
  async teammate_worker(args = {}) { return require('./teammate-tools').worker(args); },
  // Item 46j: replay a recorded desktop workflow (gated as Computer Use by its computer_ name).
  // A whole job on the screen by the live computer agent (gated as Computer Use, full control, by its computer_ name).
  async computer_deepdive_run(args = {}, execCtx = {}) { return require('./deepdive-tool').execute(args, execCtx); },
  async computer_replay_desktop_skill(args = {}, execCtx = {}) { return require('./desktop-skill-tools').execute(args, execCtx); },

  // ---- Skills ----
  async list_skills({ cwd } = {}) {
    const skills = store.getSkills(cwd).filter((s) => s.enabled !== false);
    if (!skills.length) return 'SKILLS:\n(no skills enabled)';
    return 'SKILLS:\n' + skills.map((s) => `- ${s.name}: ${s.description}`).join('\n');
  },

  async load_skill({ name, skill, cwd } = {}) {
    const wanted = String(name || skill || '').trim();
    if (!wanted) return 'Error: skill name is required.';
    let text = store.loadSkill(wanted, cwd);
    let resolved = wanted;
    if (!text) {
      // Plugin-style names (Claude Code: "plugin:skill"): an imported Git pack stores its
      // skills as git-<pack>-<skill>, so "social-agents:schedule-posts" must find them.
      const slug = wanted.toLowerCase().replace(/[:/]+/g, '-').replace(/[^a-z0-9-]+/g, '-');
      const names = store.getSkills(cwd).filter((s) => s.enabled !== false).map((s) => s.name);
      const tail = wanted.toLowerCase().split(/[:/]/).pop();
      const pick = names.find((n) => n.toLowerCase() === slug)
        || names.find((n) => n.toLowerCase() === 'git-' + slug)
        || (wanted.includes(':') || wanted.includes('/') ? names.find((n) => n.toLowerCase().endsWith('-' + tail) && n.toLowerCase().includes(slug.split('-' + tail)[0])) : null);
      if (pick) { text = store.loadSkill(pick, cwd); resolved = pick; }
    }
    if (text) return `SKILL "${resolved}":\n${text}`;
    const available = store.getSkills(cwd).filter((s) => s.enabled !== false).map((s) => s.name).slice(0, 20).join(', ');
    return `Skill "${wanted}" not found.${available ? ` Available skills: ${available}` : ''}`;
  },

  async skill({ name, skill, args: skillArgs, cwd } = {}) {
    const out = await executors.load_skill({ name, skill, cwd });
    if (skillArgs && typeof out === 'string' && out.startsWith('SKILL ')) {
      return `${out}\n\n[Skill Arguments]: ${String(skillArgs)}`;
    }
    return out;
  },

  // ---- Custom skill authoring ----
  async create_skill({ name, content }) {
    const r = store.addCustomSkill(name, content);
    if (!r.ok) return 'Error: ' + r.error;
    return `Created custom skill "${r.name}" (saved to ${r.file}). It is now available via list_skills and Skill.`;
  },

  async extract_skill({ name, description, triggers, steps, pitfalls, verification, content, scope, cwd }) {
    const r = skillLearner.extractSkillToDisk({ name, description, triggers, steps, pitfalls, verification, content, scope, cwd });
    if (!r.ok) return { content: 'Error: ' + (r.error || 'Failed to extract skill.'), isError: true };
    return `Extracted reusable skill "${r.name}" to ${r.file} (${r.bytes} bytes). Available via list_skills and Skill.`;
  },

  async delete_skill({ name }) {
    const r = store.deleteCustomSkill(name);
    if (!r.ok) return 'Error: ' + r.error;
    return `Deleted custom skill "${r.name}".`;
  },

  // ---- Plugins & connectors ----
  async plugins_list_plugins({ type, category, installedOnly } = {}) {
    const list = pluginsDir.listPlugins({ type, category, installedOnly: !!installedOnly });
    return pluginsDir.formatList(list, 'PLUGINS & CONNECTORS (' + list.length + ')');
  },
  async plugins_search_plugins({ query, limit } = {}) {
    const list = pluginsDir.search(query, { type: 'plugin', limit });
    return pluginsDir.formatList(list, 'PLUGIN SEARCH: ' + (query || ''));
  },
  async plugins_search_connectors({ query, limit } = {}) {
    const list = pluginsDir.search(query, { type: 'connector', limit });
    return pluginsDir.formatList(list, 'CONNECTOR SEARCH: ' + (query || ''));
  },
  async plugins_suggest_plugin_install({ goal, limit } = {}) {
    return pluginsDir.formatSuggest(pluginsDir.suggest(goal, { limit }), goal);
  },
  async plugins_install({ id } = {}) {
    const r = pluginsDir.install(id);
    if (!r.ok) return 'Error: ' + r.error;
    return `Installed ${r.entry.name} (${r.entry.id}).${r.entry.auth !== 'none' || r.entry.secretLabel ? ' It needs a sign-in/credential before its tools work — open Plugins in the sidebar to connect it.' : ' Its MCP server starts before your next turn; its tools appear as mcp__' + require('./connector-runtime').serverIdFor(r.entry.id) + '__<tool>.'}`;
  },
  async plugins_uninstall({ id } = {}) {
    const r = pluginsDir.uninstall(id);
    if (!r.ok) return 'Error: ' + r.error;
    return `Uninstalled ${id}.`;
  },

  async plugins_directory_stats() {
    const st = pluginsDir.stats();
    const r = st.registry || {};
    return [
      'PLUGINS & CONNECTORS DIRECTORY',
      `- total: ${st.total}`,
      `- connectors: ${st.connectors}`,
      `- plugins: ${st.plugins}`,
      `- categories: ${st.categories}`,
      `- with MCP endpoint: ${st.withEndpoint}`,
      `- live MCP registry: ${r.count || 0} entries${r.stale ? ' (stale)' : ''}${r.refreshing ? ' (syncing…)' : ''}`,
    ].join('\n');
  },
  async plugins_refresh_registry({ maxPages } = {}) {
    const r = await pluginsDir.refreshRegistry({ maxPages });
    if (!r.ok) return 'Registry refresh failed: ' + r.error + ' (cached entries still available)';
    return `Refreshed the MCP registry: ${r.count} connectors from ${r.pages} page(s).`;
  },

  // ---- MCP registry (connector view of the same catalog) ----
  async mcp_registry_list_connectors({ installedOnly } = {}) {
    const list = pluginsDir.listPlugins({ type: 'connector', installedOnly: !!installedOnly });
    return pluginsDir.formatList(list, 'MCP CONNECTORS (' + list.length + ')');
  },
  async mcp_registry_search_mcp_registry({ query, limit } = {}) {
    const list = pluginsDir.search(query, { type: 'connector', limit });
    return pluginsDir.formatList(list, 'MCP REGISTRY SEARCH: ' + (query || ''));
  },
  async mcp_registry_suggest_connectors({ goal, limit } = {}) {
    const list = pluginsDir.suggest(goal, { limit });
    return pluginsDir.formatSuggest(list, goal);
  },

  // ---- Scheduled tasks ----
  async scheduled_tasks_create_scheduled_task({ _ctx, ...args } = {}) {
    // A scheduled run is unattended: it never gets more freedom than the chat that created it (default: the chat's own mode).
    args.permissionMode = scheduledModeFor(_ctx, args.permissionMode);
    const r = scheduler.create(args);
    if (!r.ok) return 'Error: ' + r.error;
    return `Created scheduled task "${r.task.id}" ("${r.task.name}") [${r.task.schedule}] with permission mode "${r.task.permissionMode || args.permissionMode}"${r.task.filePath ? `\nTask file: ${r.task.filePath}` : ''}.`;
  },
  async scheduled_tasks_list_scheduled_tasks() {
    return scheduler.formatList(scheduler.list());
  },
  async scheduled_tasks_update_scheduled_task({ id, taskId, _ctx, ...patch } = {}) {
    if ('permissionMode' in patch) patch.permissionMode = scheduledModeFor(_ctx, patch.permissionMode);
    const r = scheduler.update(id || taskId, patch);
    if (!r.ok) return 'Error: ' + r.error;
    return `Updated scheduled task ${r.task.id} [${r.task.schedule}]${'permissionMode' in patch ? ` (permission mode "${patch.permissionMode}")` : ''}.`;
  },
  async scheduled_tasks_delete_scheduled_task({ id, taskId, keepSkillFile } = {}) {
    const target = id || taskId;
    const purge = keepSkillFile !== true;
    const r = scheduler.remove(target, { purge });
    if (!r.ok) return 'Error: ' + r.error;
    return `Deleted scheduled task ${target}.${r.purged ? ' Removed its SKILL.md folder.' : (r.skillPath ? ` Its SKILL.md was preserved at ${r.skillPath}.` : '')}`;
  },
  async scheduled_tasks_run_scheduled_task({ id, taskId } = {}) {
    const target = id || taskId;
    const r = await scheduler.runNow(target);
    if (!r.ok) return 'Error: ' + r.error;
    return `Ran scheduled task ${target}: ` + (r.result.ok ? String(r.result.output || '').slice(0, 1200) : 'ERROR ' + r.result.error);
  },
  async scheduled_tasks_list_task_runs({ id, taskId, limit } = {}) {
    const r = scheduler.listRuns(id || taskId || '', { limit });
    if (!r.ok) return 'Error: ' + r.error;
    return JSON.stringify(r, null, 2);
  },

  // ---- Slash commands ----
  async slash_command({ command }) {
    if (!command) return 'Error: command required';
    const key = String(command).replace(/^\//, '');
    if (SLASH_COMMANDS[key]) return `Slash command "/${key}": ${SLASH_COMMANDS[key]}`;
    return `Unknown slash command "/${key}". Available: ${Object.keys(SLASH_COMMANDS).map((c) => '/' + c).join(', ')}`;
  },

  async list_slash_commands() {
    return 'SLASH COMMANDS:\n' + Object.entries(SLASH_COMMANDS).map(([c, d]) => `/${c} — ${d}`).join('\n');
  },

  // ---- Code execution (REPL / JavaScript) ----
  async javascript({ code, cwd }) {
    if (!code) return 'Error: code required';
    return runCode('javascript', code, cwd, 60000);
  },

  async repl({ language, code, cwd, description, timeout, reset }) {
    if (!code) return 'Error: code required';
    const lang = (language || 'javascript').toLowerCase();
    if (lang === 'javascript' || lang === 'js' || lang === 'node') {
      const r = await replSession.evalJS({
        code,
        timeout,
        cwd: resolveDir(cwd),
        sessionId: resolveDir(cwd),
        reset: reset === true,
      });
      return r.ok ? r.output : { content: r.output, isError: true };
    }
    return runCode(lang, code, cwd, clampReplTimeout(timeout));
  },

  // ---- Tool search ----
  async tool_search({ query }) {
    const q = String(query || '').toLowerCase();
    const matches = toolDefinitions.filter(
      (t) => !q || t.name.toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q)
    );
    if (!matches.length) return '(no matching tools). An MCP server\'s tools are not searched here: use find_mcp_tools when it is offered, or call mcp__<server>__<tool> by its exact name.';
    return 'TOOLS:\n' + matches.slice(0, 25).map((t) => `- ${t.name}: ${t.description}`).join('\n');
  },

  // ---- Jira / Linear integrations (config-gated) ----
  async jira({ action, jql, issueKey, project, summary, description, idempotency_key }) {
    const base = process.env.JIRA_BASE_URL || '';
    const email = process.env.JIRA_EMAIL || '';
    const token = process.env.JIRA_API_TOKEN || '';
    if (!base || !email || !token) {
      return 'Jira integration not configured. Set JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN to enable (search / get / create issues).';
    }
    const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');
    const act = (action || 'search').toLowerCase();
    const idemKey = act === 'create' ? (idempotency_key || `jira:create:${project || ''}:${summary || ''}`) : null;
    if (idemKey) {
      const gate = sideEffectsGuard.beginExecution(idemKey, { tool: 'Jira', action: act, project });
      if (!gate.allowed) {
        return `Skipped duplicate Jira create (idempotency state: ${gate.state}).`;
      }
    }
    try {
      let url, method = 'GET', body;
      if (act === 'search' || act === 'list') {
        url = `${base.replace(/\/$/, '')}/rest/api/3/search?jql=${encodeURIComponent(jql || 'order by created DESC')}&maxResults=10`;
      } else if (act === 'get') {
        url = `${base.replace(/\/$/, '')}/rest/api/3/issue/${encodeURIComponent(issueKey || '')}`;
      } else if (act === 'create') {
        method = 'POST';
        url = `${base.replace(/\/$/, '')}/rest/api/3/issue`;
        body = JSON.stringify({ fields: { project: { key: project || '' }, summary: summary || '', description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: description || '' }] }] } } });
      } else {
        return 'Unsupported Jira action. Use search, get, or create.';
      }
      const res = await fetch(url, { method, headers: { authorization: auth, 'content-type': 'application/json', accept: 'application/json' }, body, signal: AbortSignal.timeout(30000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (idemKey) sideEffectsGuard.finishExecution(idemKey, 'uncertain', `HTTP ${res.status}`);
        return `Jira error ${res.status}: ${JSON.stringify(data).slice(0, 500)}`;
      }
      if (idemKey) {
        sideEffectsGuard.finishExecution(idemKey, 'completed', data.key || 'created');
        try { auditLedger.appendAuditEntry({ type: 'side_effect', tool: 'Jira', action: act, key: data.key || null }); } catch (_) {}
      }
      if (act === 'search' || act === 'list') {
        const issues = data.issues || [];
        if (!issues.length) return '(no Jira issues found)';
        return untrusted.wrapUntrusted(issues.map((i) => `- ${i.key}: ${(i.fields && i.fields.summary) || ''}`).join('\n'), { source: 'Jira' });
      }
      return untrusted.wrapUntrusted(truncate(JSON.stringify(data, null, 2)), { source: 'Jira' });
    } catch (e) {
      if (idemKey) sideEffectsGuard.finishExecution(idemKey, 'uncertain', e.message);
      return 'Jira error: ' + e.message;
    }
  },

  // Linear (electron/linear-api.js): list, search and read issues; create and update issues; comment;
  // hand an issue to Akron (assign it to the Linear user set in Settings → Git → Linear).
  async linear(args = {}) {
    const la = require('./linear-agent');
    const lin = require('./linear-api');
    let cfg = {};
    try { cfg = la.loadConfig(); } catch (_) { cfg = {}; }
    const key = cfg.apiKey || process.env.LINEAR_API_KEY || '';
    if (!key) return 'Linear is not connected. Add a Linear API key in Settings → Git → Linear (or set LINEAR_API_KEY).';
    const client = lin.createLinearClient({ apiKey: key });
    const act = String(args.action || 'issues').toLowerCase().replace(/-/g, '_');
    const id = String(args.id || args.issue || args.identifier || '').trim();
    const wrap = (text) => untrusted.wrapUntrusted(text, { source: 'Linear' });
    const issueLine = (i) => `${i.identifier}: ${i.title}${i.state && i.state.name ? ` [${i.state.name}]` : ''}${i.assignee && i.assignee.name ? ` (assigned to ${i.assignee.name})` : ''}${i.url ? `\n${i.url}` : ''}`;
    const WRITES = new Set(['create', 'update', 'comment', 'assign_to_akron']);
    let idemKey = null;
    if (WRITES.has(act)) {
      idemKey = args.idempotency_key || `linear:${act}:${id}:${args.team || args.teamId || ''}:${args.title || ''}:${String(args.body || args.description || '').slice(0, 200)}:${args.stateId || ''}:${args.assigneeId || ''}`;
      const gate = sideEffectsGuard.beginExecution(idemKey, { tool: 'Linear', action: act, id });
      if (!gate.allowed) return `Skipped a duplicate Linear ${act} (idempotency state: ${gate.state}).`;
    }
    const done = (detail) => {
      if (!idemKey) return;
      sideEffectsGuard.finishExecution(idemKey, 'completed', detail || act);
      try { auditLedger.appendAuditEntry({ type: 'side_effect', tool: 'Linear', action: act, key: detail || null }); } catch (_) {}
    };
    try {
      if (act === 'issues' || act === 'list') {
        const nodes = await client.listIssues({ first: args.limit || 10 });
        return nodes.length ? wrap(lin.formatIssues(nodes)) : '(no Linear issues found)';
      }
      if (act === 'search') {
        const nodes = await client.searchIssues(args.query || '', { first: args.limit || 10 });
        return nodes.length ? wrap(lin.formatIssues(nodes)) : '(no Linear issues found)';
      }
      if (act === 'teams') {
        const teams = await client.teams();
        return teams.length ? teams.map((t) => `- ${t.key}: ${t.name} (${t.id})`).join('\n') : '(no Linear teams)';
      }
      if (act === 'get') {
        const i = await client.getIssue(id);
        const comments = ((i.comments && i.comments.nodes) || []).map((c) => `- ${(c.user && c.user.name) || 'someone'}: ${String(c.body || '').slice(0, 1500)}`).join('\n');
        return wrap(`${issueLine(i)}\nTeam: ${(i.team && i.team.key) || ''}${i.project && i.project.name ? ` · Project: ${i.project.name}` : ''}\n\n${i.description || '(no description)'}${comments ? `\n\nComments:\n${comments}` : ''}`);
      }
      if (act === 'create') {
        const i = await client.createIssue({ team: args.team || args.teamId || args.teamKey, title: args.title, description: args.description, assigneeId: args.assigneeId, stateId: args.stateId, priority: args.priority, projectId: args.projectId });
        done(i.identifier);
        return `Created ${issueLine(i)}`;
      }
      if (act === 'update') {
        const i = await client.updateIssue(id, { title: args.title, description: args.description, assigneeId: args.assigneeId, stateId: args.stateId, priority: args.priority, projectId: args.projectId });
        done(i.identifier);
        return `Updated ${issueLine(i)}`;
      }
      if (act === 'comment') {
        const c = await client.createComment(id, args.body || args.comment || '');
        done(id);
        return `Commented on ${id}${c.url ? `: ${c.url}` : '.'}`;
      }
      if (act === 'assign_to_akron') {
        if (!cfg.akronUserId) { if (idemKey) sideEffectsGuard.finishExecution(idemKey, 'uncertain', 'not set up'); return 'Choose Akron\'s Linear user first (Settings → Git → Linear).'; }
        const i = await client.updateIssue(id, { assigneeId: cfg.akronUserId });
        done(i.identifier);
        return `Assigned ${i.identifier} to ${cfg.akronUserName || 'Akron'}.${cfg.enabled ? ' Akron starts on it at the next check.' : ' Turn on "Work on issues assigned to Akron" in Settings → Git → Linear for Akron to start on it.'}`;
      }
      if (idemKey) sideEffectsGuard.finishExecution(idemKey, 'uncertain', 'unsupported');
      return 'Unsupported Linear action. Use issues, search, get, teams, create, update, comment or assign_to_akron.';
    } catch (e) {
      if (idemKey) sideEffectsGuard.finishExecution(idemKey, 'uncertain', e.message);
      return 'Linear error: ' + ((e && e.message) || e);
    }
  },

  async paradev_workspaces({ action, workspaceId, environment, name, agent, prompt, organizationId }) {
    const paradev = require('./paradev-client');
    const act = String(action || 'list').toLowerCase();
    let res;
    if (act === 'list') res = await paradev.listWorkspaces({ organizationId });
    else if (act === 'get' || act === 'retrieve') res = await paradev.getWorkspace(workspaceId);
    else if (act === 'create') res = await paradev.createWorkspace({ organizationId, environment, name, agent, prompt });
    else if (act === 'delete') res = await paradev.deleteWorkspace(workspaceId);
    else return { content: `Unsupported ParadevWorkspaces action "${act}". Expected list | get | create | delete.`, isError: true };
    if (!res || !res.ok) return { content: (res && res.error) || 'Paradev request failed', isError: true };
    return untrusted.wrapUntrusted(truncate(JSON.stringify(res.data, null, 2)), { source: 'ParadevWorkspaces' });
  },

  async paradev_tasks({ action, id, title, description, priority, statusId, tracker, team, assigneeId, prUrl, labels }) {
    const paradev = require('./paradev-client');
    const act = String(action || 'list').toLowerCase();
    let res;
    if (act === 'list') res = await paradev.listTasks();
    else if (act === 'statuses') res = await paradev.listTaskStatuses({ tracker, team });
    else if (act === 'create') res = await paradev.createTask({ title, description, priority, statusId, tracker, team, assigneeId, labels });
    else if (act === 'update') res = await paradev.updateTask({ id, title, description, priority, statusId, tracker, assigneeId, prUrl, labels });
    else if (act === 'delete') res = await paradev.deleteTask({ id, tracker });
    else return { content: `Unsupported ParadevTasks action "${act}". Expected list | statuses | create | update | delete.`, isError: true };
    if (!res || !res.ok) return { content: (res && res.error) || 'Paradev task request failed', isError: true };
    return untrusted.wrapUntrusted(truncate(JSON.stringify(res.data, null, 2)), { source: 'ParadevTasks' });
  },

  ...require('./tools/browser-executors')({ truncate }),

  async apply_patch({ patch, input, cwd, _readMtimes, _takeCheckpoint }) {
    const dir = resolveDir(cwd);
    return editGuard.withFileLock(dir + '::__apply_patch__', async () => {
      const res = applyPatchMod.applyPatchToWorkspace({
        patch: patch || input || '',
        cwd: dir,
        resolvePath: (p, d) => resolvePath(p, d),
        readMtimes: _readMtimes || null,
        sandboxMod: sandbox,
        editGuard,
        takeCheckpoint: _takeCheckpoint || null,
      });
      if (!res.ok) return { content: 'Error: ' + res.error, isError: true };
      return res.content;
    });
  },

  async shadow_check({ cwd, path: targetPath, file_path: targetFilePath, files, timeout } = {}) {
    const baseDir = resolveDir(cwd);
    const chosenPath = targetPath || targetFilePath;
    const resolvedTarget = chosenPath ? resolvePath(chosenPath, baseDir) : undefined;
    const resolvedFiles = Array.isArray(files)
      ? files.map((f) => resolvePath(String(f), baseDir)).filter(Boolean)
      : undefined;
    const res = await editGuard.runShadowCheck(baseDir, {
      path: resolvedTarget,
      files: resolvedFiles,
      timeoutMs: timeout || 30000,
    });
    if (!res.ok) return { content: res.summary, isError: true };
    return res.summary;
  },

  async codebase_search({ query, limit, cwd, mode, symbol, file }, execCtx) {
    // Re-hunt 41: never index the whole disk or the home folder. With no project folder the old fallback was
    // process.cwd(), which is `/` in the packaged app, so a CodebaseSearch could walk every file on the disk.
    const where = cwd || (execCtx && execCtx.workspaceCwd) || '';
    if (!where) return { content: 'CodebaseSearch error: no project folder is open. Open a project folder first.', isError: true };
    const root = resolveDir(where);
    {
      let real = root;
      try { real = fs.realpathSync(root); } catch (_) {}
      const home = path.resolve(os.homedir());
      let realHome = home;
      try { realHome = fs.realpathSync(home); } catch (_) {}
      const isRootOrHome = (p) => p === path.parse(p).root || p === home || p === realHome;
      if (isRootOrHome(root) || isRootOrHome(real)) return { content: `CodebaseSearch error: ${root} is the ${root === path.parse(root).root || real === path.parse(real).root ? 'whole disk' : 'home folder'}, not a project. Open a project folder first.`, isError: true };
      let isDir = false;
      try { isDir = fs.statSync(root).isDirectory(); } catch (_) { isDir = false; }
      if (!isDir) return { content: `CodebaseSearch error: ${root} is not an existing folder.`, isError: true };
    }
    try { require('./code-index-live').startLiveIndex(root, { force: true }); } catch (_) {} // keep it current from now on
    const m = String(mode || 'search').toLowerCase();
    if (m !== 'search') {
      // Relations over the stored symbols, imports and calls (code-relations.js).
      const target = String(symbol || file || query || '').trim();
      const index = await codebaseIndex.readIndex(root);
      return require('./code-relations').describe(index, m, target);
    }
    const embedSettings = (() => { try { return store.getSettings().codebaseEmbed || null; } catch (_) { return null; } })();
    const res = await codebaseIndex.searchCodebase(root, query, { limit: limit || 12, embedConfig: 'auto', embedSettings });
    if (!res.ok) return { content: 'CodebaseSearch error: ' + (res.error || 'unknown'), isError: true };
    if (!res.hits || !res.hits.length) return 'No matches in codebase index.';
    return res.hits.map((h) => {
      const syms = h.symbols && h.symbols.length ? ' [' + h.symbols.map((s) => `${s.kind}:${s.name}`).join(', ') + ']' : '';
      return `${h.file}:${h.startLine}-${h.endLine} (score ${h.score})${syms}\n${h.snippet}`;
    }).join('\n---\n');
  },

  async run_tool_script({ code, timeout, cwd, _ctx }) {
    const baseCtx = _ctx || { cwd };
    const callHostTool = async (method, mArgs) => {
      const coerceArgs = (m, raw) => {
        if (typeof raw === 'string') {
          if (m === 'glob') return { pattern: raw };
          if (m === 'grep' || m === 'codebaseSearch') return { query: raw, pattern: raw };
          return { path: raw };
        }
        return raw && typeof raw === 'object' ? { ...raw } : {};
      };
      const a = { ...coerceArgs(method, mArgs), cwd: (mArgs && typeof mArgs === 'object' && mArgs.cwd) || cwd };
      const map = {
        read: 'Read',
        glob: 'Glob',
        grep: 'Grep',
        codebaseSearch: 'CodebaseSearch',
        write: 'Write',
        edit: 'Edit',
        multiEdit: 'MultiEdit',
      };
      const toolName = map[method];
      if (!toolName) throw new Error('Disallowed bridge method: ' + method);
      if ((toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') && typeof baseCtx.takeCheckpoint === 'function') {
        try { baseCtx.takeCheckpoint(toolName, a); } catch (_) {}
      }
      const out = await runTool(toolName, a, baseCtx);
      return out && out.content != null ? out.content : String(out || '');
    };
    const res = await codemode.runToolScript({
      code,
      cwd: resolveDir(cwd),
      timeoutMs: timeout || 15000,
      callHostTool,
    });
    if (!res.ok) return { content: res.error, isError: true };
    return truncate(res.output);
  },

  ...mediaDocExecutors,
};

// Run a snippet of code in a language via a local runtime and return output.
function runCode(lang, code, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const t = Math.min(timeoutMs || 60000, 120000);
    const src = String(code == null ? '' : code);
    const pathsMod = require('./paths');
    let bin, argv;
    if (lang === 'javascript' || lang === 'js' || lang === 'node') {
      bin = pathsMod.resolveNodeBinary() || 'node';
      argv = ['-e', src];
    } else if (lang === 'python' || lang === 'py' || lang === 'python3') {
      bin = process.platform === 'win32' ? 'python' : 'python3';
      argv = ['-c', src];
    } else if (lang === 'bash' || lang === 'sh' || lang === 'shell') {
      if (process.platform === 'win32') {
        bin = 'powershell.exe';
        argv = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', src];
      } else {
        bin = pathsMod.defaultPosixShell();
        argv = ['-c', src];
      }
    } else {
      resolve(`Unsupported REPL language "${lang}". Supported: javascript/node, python, bash/shell.`);
      return;
    }
    execFile(bin, argv, { cwd: resolveDir(cwd), env: bundledNodePathEnv(), timeout: t, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      let out = '';
      if (stdout) out += stdout;
      if (stderr) out += (out ? '\n[stderr]\n' : '') + stderr;
      if (err && !out) out = 'Error: ' + err.message;
      // A failed or cut-off run that printed something looked like a success (hunt 61).
      else if (err) out += err.killed ? `\n[stopped after ${Math.round(t / 1000)}s: timed out or too much output]` : (Number.isInteger(err.code) ? `\n[exit code ${err.code}]` : `\n[${err.message}]`);
      resolve(truncate(out || '(no output)'));
    });
  });
}

// ---------- tool definitions (OpenAI function-calling schema) ----------
// Names/descriptions mirror Claude Code's tool surface 1:1 where applicable.
const toolDefinitions = [
  { name: 'Bash', description: 'Run a shell command in zsh (run code, git, install deps, list/inspect files). Do NOT create or edit files with heredocs, echo, tee or sed -i — use Write/Edit for file content. Set run_in_background:true for long jobs (servers, builds, watches) and poll them with TaskOutput or stop them with KillShell.', parameters: { type: 'object', properties: { command: { type: 'string', description: 'The command to execute' }, description: { type: 'string', description: 'Short human label shown in the UI (3–5 words)' }, cwd: { type: 'string', description: 'Working directory' }, timeout: { type: 'number', description: 'Timeout in milliseconds (default 120000, max 600000)' }, run_in_background: { type: 'boolean', description: 'Run detached; returns a shell id for TaskOutput/KillShell' }, dangerouslyDisableSandbox: { type: 'boolean', description: 'Ignored unless the user allows unsandboxed commands in settings; even then the user is asked first' } }, required: ['command'] } },
  { name: 'Read', description: 'Read a text file from disk. Output is numbered like `cat -n` (line number, tab, line). Returns up to `limit` lines starting at 1-based `offset` (default 2000 lines; lines over 2000 chars are cut). For PDFs, pass `pages` (e.g. "1-10") to extract a page range. Binary files are detected and not dumped. Always Read a file before editing it; never copy the line-number prefix into old_string.', parameters: { type: 'object', properties: { path: { type: 'string' }, file_path: { type: 'string', description: 'Alias for path' }, offset: { type: 'number', description: '1-based line to start at' }, limit: { type: 'number', description: 'Max lines to return (default 2000)' }, pages: { type: 'string', description: 'PDF page range, e.g. "1-10"' }, cwd: { type: 'string' } }, required: ['path'] } },
  { name: 'Write', description: 'Create a new file or fully overwrite an existing one. Provide the COMPLETE final contents (no placeholders, no elisions). Relative paths resolve inside the project folder. This is the only correct way to create files — never use bash heredocs.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'File path, relative to the project folder' }, file_path: { type: 'string', description: 'Alias for path' }, content: { type: 'string', description: 'The complete file contents' }, cwd: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'Edit', description: 'Make a targeted change to an existing file: replace old_string with new_string. old_string must match exactly ONE place in the file (include surrounding lines to make it unique) unless replace_all is true. Read the file first and copy old_string exactly, including indentation (without the Read line-number prefix).', parameters: { type: 'object', properties: { path: { type: 'string' }, file_path: { type: 'string', description: 'Alias of path (Example-style)' }, old_string: { type: 'string', description: 'Exact text to replace (copy from Read output)' }, new_string: { type: 'string', description: 'Replacement text' }, replace_all: { type: 'boolean', description: 'Replace every occurrence' }, cwd: { type: 'string' } }, required: ['path', 'old_string', 'new_string'] } },
  { name: 'MultiEdit', description: 'Apply several {old_string,new_string} replacements to one file in a single call, in order (each sees the previous result), all-or-nothing. Each old_string must be unique unless that edit sets replace_all. Use instead of many separate Edits.', parameters: { type: 'object', properties: { path: { type: 'string' }, file_path: { type: 'string', description: 'Alias of path' }, edits: { type: 'array', items: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['old_string', 'new_string'] } }, cwd: { type: 'string' } }, required: ['path', 'edits'] } },
  { name: 'ApplyPatch', description: 'Atomically apply multi-file Add/Update/Delete changes in Codex V4A patch format (`*** Begin Patch` ... `*** End Patch`, with fuzzy line matching and post-edit diagnostics).', parameters: { type: 'object', properties: { patch: { type: 'string', description: 'Patch text starting with *** Begin Patch and ending with *** End Patch' }, input: { type: 'string', description: 'Alias for patch' }, cwd: { type: 'string' } }, required: ['patch'] } },
  { name: 'ShadowCheck', description: 'Run fast background typecheck/lint/syntax verification on the workspace (or an explicit path/files list) before finishing a coding turn.', parameters: { type: 'object', properties: { cwd: { type: 'string' }, path: { type: 'string', description: 'Optional single file or directory path to syntax-check' }, file_path: { type: 'string', description: 'Alias for path' }, files: { type: 'array', items: { type: 'string' }, description: 'Optional explicit list of file paths to syntax-check' }, timeout: { type: 'number' } } } },
  { name: 'CodebaseSearch', description: 'Hybrid symbol + BM25 + semantic trigram search over the live, incremental SQLite workspace index (respects .gitignore and .akronignore). mode "callers" / "callees" / "references" { symbol } and "importers" { file } answer code-relation questions from the stored calls and imports.', parameters: { type: 'object', properties: { query: { type: 'string', description: 'Symbol name, concept, or natural-language code query' }, mode: { type: 'string', enum: ['search', 'callers', 'callees', 'references', 'importers'], description: 'search (default) | callers | callees | references | importers' }, symbol: { type: 'string', description: 'For callers / callees / references: the function, method or class name' }, file: { type: 'string', description: 'For importers: the file (relative to the project) or module name' }, limit: { type: 'number', description: 'Max ranked hits (default 12)' }, cwd: { type: 'string' } } } },
  { name: 'RunToolScript', description: 'The default for work across 3 or more files: one isolated async JavaScript script that reads, searches and edits them in a single step (`await tools.read({path})`, `tools.glob({pattern})`, `tools.grep({pattern})`, `tools.codebaseSearch({query})`, `tools.write({path, content})`, `tools.edit({path, old_string, new_string})`, `tools.multiEdit({path, edits})`). Only what you console.log or return comes back, so print a short report (files changed, counts), not whole files.', parameters: { type: 'object', properties: { code: { type: 'string', description: 'Async JS body using `await tools.*` and `return`' }, timeout: { type: 'number', description: 'Timeout in ms (default 15000, max 60000)' }, cwd: { type: 'string' } }, required: ['code'] } },
  { name: 'Glob', description: 'Find files matching a glob pattern (supports **, *, ?, [abc], {a,b}), e.g. "**/*.{ts,tsx}". Results are sorted by modification time (newest first); node_modules and .git are skipped. Use `path` to set the search root.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Directory to search from (default: cwd)' }, cwd: { type: 'string' } }, required: ['pattern'] } },
  { name: 'Grep', description: 'Search file contents for a regex pattern recursively. output_mode: content (default) | files_with_matches | count. Filter with glob/type, add context lines, and page results with offset/head_limit.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'File or directory to search' }, glob: { type: 'string', description: 'Only files matching this glob, e.g. "*.js"' }, type: { type: 'string', description: 'File type filter, e.g. js, py, rust' }, output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] }, context: { type: 'number', description: 'Lines of context around each match' }, head_limit: { type: 'number', description: 'Max results (default 250)' }, offset: { type: 'number', description: 'Skip first N results' }, multiline: { type: 'boolean', description: 'Allow patterns to span lines' }, '-i': { type: 'boolean', description: 'Case-insensitive' }, cwd: { type: 'string' } }, required: ['pattern'] } },
  { name: 'WebFetch', description: 'Fetch the contents of a URL, convert the page to readable markdown, and then answer the given prompt about it. Prefer this over shelling out to curl when you need to understand a web page.', parameters: { type: 'object', properties: { url: { type: 'string', description: 'Absolute http(s) URL to fetch' }, prompt: { type: 'string', description: 'What to extract/answer from the page' } }, required: ['url', 'prompt'] } },
  { name: 'WebSearch', description: 'Search the web and return top results (titles + URLs). Optionally restrict to or exclude specific domains.', parameters: { type: 'object', properties: { query: { type: 'string' }, allowed_domains: { type: 'array', items: { type: 'string' }, description: 'Only return results from these domains' }, blocked_domains: { type: 'array', items: { type: 'string' }, description: 'Exclude results from these domains' } }, required: ['query'] } },
  { name: 'TodoWrite', description: 'Create/update a structured todo list to track multi-step work.', parameters: { type: 'object', properties: { todos: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }, activeForm: { type: 'string', description: 'Present-participle label while status is in_progress (e.g. "Running tests")' }, priority: { type: 'string', enum: ['low', 'medium', 'high'] } } } } }, required: ['todos'] } },
  { name: 'Task', description: 'Spawn a sub-agent to complete a self-contained, multi-step task and return its result. Use for parallelizable or independent work. Multiple Task/Agent blocks in one message run concurrently. Supports subagent_type (general-purpose, Explore, Plan, Bash, verifier, code-reviewer, etc.), resume by agentId, fork_context, max_turns, tier/model pinning, run_in_background, team_name, and worktree isolation.', parameters: { type: 'object', properties: { description: { type: 'string', description: 'Short label (3–5 words)' }, prompt: { type: 'string', description: 'The full instructions for the sub-agent' }, subagent_type: { type: 'string', description: 'Agent type/persona, e.g. general-purpose, Explore, Plan, verifier, code-reviewer' }, model: { type: 'string', description: 'Optional model id to run this sub-agent on' }, tier: { type: 'string', enum: ['small', 'heavy', 'critical'], description: 'Optional complexity tier; picks the matching model from the provider pool' }, resume: { type: 'string', description: 'Agent ID from a prior Task/Agent call to resume with full conversation history preserved' }, fork_context: { type: 'boolean', description: 'Include condensed parent conversation context so the sub-agent inherits prior discoveries' }, max_turns: { type: 'number', description: 'Optional max tool-use turns for this sub-agent' }, run_in_background: { type: 'boolean', description: 'Run detached; returns an id and output_file for TaskOutput' }, name: { type: 'string', description: 'Teammate name for team coordination' }, team_name: { type: 'string', description: 'Team to join' }, mode: { type: 'string', description: 'Sub-agent permission mode' }, isolation: { type: 'string', enum: ['worktree'], description: 'Isolate in a git worktree' }, cwd: { type: 'string' } }, required: ['description', 'prompt'] } },
  { name: 'Agent', description: 'Spawn a sub-agent (alias of Task) to delegate a self-contained piece of work. Multiple Agent blocks in one message run concurrently.', parameters: { type: 'object', properties: { description: { type: 'string', description: 'Short label (3–5 words)' }, prompt: { type: 'string' }, subagent_type: { type: 'string' }, model: { type: 'string' }, tier: { type: 'string', enum: ['small', 'heavy', 'critical'] }, resume: { type: 'string', description: 'Agent ID from a prior Task/Agent call to resume with full conversation history preserved' }, fork_context: { type: 'boolean', description: 'Include condensed parent conversation context' }, max_turns: { type: 'number', description: 'Optional max tool-use turns for this sub-agent' }, run_in_background: { type: 'boolean', description: 'Run detached; returns an id and output_file for TaskOutput' }, name: { type: 'string' }, team_name: { type: 'string' }, mode: { type: 'string' }, isolation: { type: 'string', enum: ['worktree'] }, cwd: { type: 'string' } }, required: ['description', 'prompt'] } },
  { name: 'Swarm', description: 'Run a user-enabled supervisor-led team on FRONTIER models only. The supervisor decomposes the goal into subtasks, tags each with a complexity tier, every subtask runs CONCURRENTLY on a frontier model, then the supervisor reviews and merges the results into one answer. Use for large builds or any task that splits into independent parts.', parameters: { type: 'object', properties: { goal: { type: 'string', description: 'The overall objective for the team' }, tasks: { type: 'array', description: 'Optional explicit subtasks; omit to let the supervisor plan', items: { type: 'object', properties: { title: { type: 'string' }, prompt: { type: 'string' }, tier: { type: 'string', enum: ['small', 'heavy', 'critical'] }, model: { type: 'string' }, owns: { type: 'array', items: { type: 'string' } }, isolation: { type: 'string', enum: ['inherit', 'worktree'] }, tools: { type: 'array', items: { type: 'string' }, description: 'Optional: the smallest set of capabilities this subtask needs — read, edit, shell, web, browser, computer, media, docs, delegate, memory, skills, mcp:<server>, or exact tool names. Omit for the default full toolset.' } } } }, concurrency: { type: 'number', description: 'Max subtasks running at once (default 4)' }, budgetUsd: { type: 'number', description: 'Optional most dollars this run may spend (priced per model); overrides Settings' }, resume: { type: 'string', description: 'Id of a stopped Swarm run to resume from its saved plan (finished work kept)' }, maxTasks: { type: 'number', description: 'Max subtasks the supervisor may create. Omit it: the plan is sized to the goal (one subtask per independent deliverable or domain, up to 24); agents past the concurrency limit run in waves.' }, isolation: { type: 'string', enum: ['inherit', 'auto', 'worktree'], description: 'Use "auto" or "worktree" to isolate concurrent overlapping writers in Git worktrees' }, critique: { type: 'boolean', description: 'Run the supervisor review/merge step (default true)' }, preset: { type: 'string', enum: ['security-audit', 'autoresearch', 'best-of-n'], description: 'Optional fixed team. "best-of-n": 2–4 models each do the whole goal in their own worktree, Akron runs the project tests in each, a judge from another vendor picks one; nothing lands until you call again with apply. "security-audit": Cloudflare security-audit-skill — isolated read-only hunters per attack class, the supervisor as coverage critic, fresh-context verifiers that try to disprove each candidate; writes findings.json + REPORT.md under ~/.autobot/security-audit/. "autoresearch": karpathy/autoresearch loop (edit → run → compare val_bpb → keep/discard) in cwd.' }, profile: { type: 'string', enum: ['quick', 'standard'], description: 'security-audit only: quick = ≤4 hunters, one wave; standard (default) = one hunter per attack class, up to two waves' }, experiments: { type: 'number', description: 'autoresearch only: experiments to run this session (default 3)' }, n: { type: 'number', description: 'best-of-n only: candidates, 2 to 4 (default 3)' }, models: { type: 'array', items: { type: 'string' }, description: 'best-of-n only: candidate model ids' }, apply: { type: 'string', description: 'best-of-n only: "winner" or a candidate id (c1…c4) from the last run, to bring its changes into the folder' }, cwd: { type: 'string' } }, required: ['goal'] } },
  { name: 'NotebookRead', description: 'Read the cells of a notebook by path or name.', parameters: { type: 'object', properties: { notebook_path: { type: 'string', description: 'Path to the .ipynb file' }, path: { type: 'string', description: 'Alias for notebook_path' }, name: { type: 'string', description: 'Stored notebook name' } } } },
  { name: 'NotebookEdit', description: 'Edit a Jupyter notebook cell. Provide notebook_path and new_source. edit_mode: replace (default) | insert | delete. For insert, cell_id is the cell to insert AFTER (omit to insert at top); for delete, cell_id identifies the cell. Also accepts the legacy {name, cells} form to rewrite a stored notebook.', parameters: { type: 'object', properties: { notebook_path: { type: 'string', description: 'Path to the .ipynb file' }, cell_id: { type: 'string', description: 'Target cell id (for insert/replace/delete)' }, new_source: { type: 'string', description: 'New cell source' }, cell_type: { type: 'string', enum: ['code', 'markdown', 'raw'], description: 'Cell type (default code)' }, edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'], description: 'Default replace' }, name: { type: 'string', description: 'Legacy: stored notebook name' }, cells: { type: 'array', description: 'Legacy: full cell list', items: { type: 'object', properties: { language: { type: 'string' }, source: { type: 'string' } } } } }, required: ['notebook_path'] } },
  { name: 'AskUserQuestion', description: 'Ask the user one or more structured questions and wait for the answers. Use when you need a decision, clarification, or choice before proceeding. Each question has a header and 2–4 options; the user may also type their own answer.', parameters: { type: 'object', properties: { questions: { type: 'array', description: 'Questions to ask', items: { type: 'object', properties: { question: { type: 'string' }, header: { type: 'string', description: 'Short label (max 12 chars)' }, options: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } } } }, multiSelect: { type: 'boolean' } } } }, answers: { type: 'object', description: 'Pre-filled answers keyed by question (optional)' }, annotations: { type: 'object', description: 'Arbitrary annotations returned alongside' }, metadata: { type: 'object', description: 'Free-form metadata' }, question: { type: 'string', description: 'Legacy: shorthand for a single question' }, options: { type: 'array', description: 'Legacy: shorthand options', items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } } } } } } },
  { name: 'IdeState', description: "See what the user sees in Akron's IDE: the integrated terminal (open tabs, their recent output, finished commands with exit codes and the output of the last failed one) and the debugger (session, paused file:line, call stack, variables, watches, breakpoints, debug console). Read-only. Use it when the user mentions the terminal, an error they ran into, a failing command, a running process or the debugger, before guessing.", parameters: { type: 'object', properties: { section: { type: 'string', enum: ['all', 'terminal', 'debug'], description: 'What to return (default all)' }, lines: { type: 'number', description: 'Terminal output lines per tab (default 60, max 200)' } } } },
  { name: 'IdeDebug', description: "Drive the debug session running in Akron's IDE (the user starts it from Run and Debug). Actions: status; list_breakpoints; set_breakpoint / clear_breakpoint (file, line, optional condition; works with no session too — it is saved and shown in the editor gutter); continue, pause, step_over, step_into, step_out (waits up to wait_ms for the next pause and returns the new location and call stack); evaluate (expression in the paused frame, optional frameId — it runs code in the debugged program); stack (live call stack with frame ids); variables (frameId, or variablesReference to expand an object). Use it to find a bug by stepping instead of adding print statements.", parameters: { type: 'object', properties: { action: { type: 'string', enum: ['status', 'list_breakpoints', 'set_breakpoint', 'clear_breakpoint', 'continue', 'pause', 'step_over', 'step_into', 'step_out', 'evaluate', 'stack', 'variables'], description: 'What to do' }, file: { type: 'string', description: 'Source file for set_breakpoint / clear_breakpoint (absolute or relative to the project)' }, line: { type: 'number', description: '1-based line for set_breakpoint / clear_breakpoint (clear without a line removes every breakpoint in the file)' }, condition: { type: 'string', description: 'Optional breakpoint condition, e.g. i > 10' }, expression: { type: 'string', description: 'Expression for evaluate' }, frameId: { type: 'number', description: 'Frame for evaluate / variables (from stack); default the top paused frame' }, variablesReference: { type: 'number', description: 'Expand this object (from a variables or evaluate result)' }, threadId: { type: 'number', description: 'Thread for stepping / stack (default the paused thread)' }, wait_ms: { type: 'number', description: 'How long continue / step waits for the next pause (default 3000, continue 5000, max 30000)' } }, required: ['action'] } },
  { name: 'IdeProcesses', description: "List the processes running in Akron's IDE terminals: for each terminal tab, the commands started from it that are still running (dev servers, watchers, test runs), with pid, how long they have run, CPU and memory. Read-only. Use it before starting a server (one may already run) or when the user asks what is running.", parameters: { type: 'object', properties: { include_shells: { type: 'boolean', description: 'Also list the terminals\' own shells (default false)' } } } },
  { name: 'NotepadRead', description: "Read the user's notepads (reusable markdown notes they keep in Akron's Notepads panel, per project and global; they attach one to a message with @notepad:<name>). Read-only. With no name: list the notepads (or those matching query). With a name: its text (this project's notepad first, then the global one; long ones in pages with offset).", parameters: { type: 'object', properties: { name: { type: 'string', description: 'Notepad name; omit to list them' }, query: { type: 'string', description: 'With no name: only notepads whose name or text contains these words' }, scope: { type: 'string', enum: ['project', 'global'], description: 'Only this scope (default: project, then global)' }, offset: { type: 'number', description: 'Start at this character (long notepads)' }, limit: { type: 'number', description: 'Characters to return (default 20000, max 50000)' } } } },
  { name: 'KillShell', description: 'Kill a running background shell or job by its id (shell_id/task_id).', parameters: { type: 'object', properties: { shell_id: { type: 'string', description: 'Background shell/job id' }, task_id: { type: 'string', description: 'Alias for shell_id' } }, required: ['shell_id'] } },
  { name: 'SlashCommand', description: 'Invoke a slash command by name (e.g. /help, /clear, /compact, /model, /review).', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
  { name: 'ExitPlanMode', description: 'Exit plan mode — present a plan for user approval before execution. Mark the tool call denied to stay in plan mode and refine the plan; approve it to leave plan mode and implement.', parameters: { type: 'object', properties: { plan: { type: 'string', description: 'The plan to execute, in markdown' }, allowedPrompts: { type: 'array', description: 'Prompt-based permissions the plan needs (e.g. run tests, install deps)', items: { type: 'object', properties: { tool: { type: 'string' }, prompt: { type: 'string' } } } } }, required: ['plan'] } },
  { name: 'Skill', description: 'Load the full instructions for a skill by name (e.g. "akron-code-guide", "akron-browser-bot", "akron-swarm-orchestration", "akron-desktop-computer", "reverse-engineer-anything", "automation").', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Exact skill name (no leading slash)' }, skill: { type: 'string', description: 'Alias for name' }, args: { type: 'string', description: 'Optional arguments for the skill' }, cwd: { type: 'string' } } } },
  { name: 'ListMcpResources', description: 'List resources exposed by a connected MCP server.', parameters: { type: 'object', properties: { server: { type: 'string' } } } },
  { name: 'ReadMcpResource', description: 'Read a resource from a connected MCP server by URI.', parameters: { type: 'object', properties: { server: { type: 'string' }, uri: { type: 'string' } }, required: ['uri'] } },
  { name: 'memory_add', description: 'Persist a categorized, deduplicated fact/note to long-term memory. In a teammate\'s own chat, save lessons with teammate_remember instead.', parameters: { type: 'object', properties: { content: { type: 'string' }, category: { type: 'string', enum: ['architecture', 'build-test', 'style', 'pitfalls', 'workflow', 'general'] }, scope: { type: 'string', enum: ['user', 'project'] }, cwd: { type: 'string' } }, required: ['content'] } },
  { name: 'ExtractSkill', description: 'Persist a solved debugging/build workflow into a reusable SKILL.md (with triggers, steps, pitfalls, and verification).', parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, triggers: { type: 'array', items: { type: 'string' } }, steps: { type: 'array', items: { type: 'string' } }, pitfalls: { type: 'array', items: { type: 'string' } }, verification: { type: 'string' }, content: { type: 'string' }, scope: { type: 'string', enum: ['user', 'project'] }, cwd: { type: 'string' } }, required: ['name'] } },
  { name: 'memory_list', description: 'List everything saved to long-term memory.', parameters: { type: 'object', properties: {} } },
  { name: 'memory_delete', description: 'Delete a memory entry by its index.', parameters: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'] } },
  ...require('./teammate-tools').DEFS,
  ...require('./desktop-skill-tools').DEFS,
  ...require('./deepdive-tool').DEFS,
  { name: 'list_skills', description: 'List available skills.', parameters: { type: 'object', properties: {} } },
  { name: 'list_notebooks', description: 'List available notebooks.', parameters: { type: 'object', properties: {} } },
  { name: 'list_slash_commands', description: 'List available slash commands.', parameters: { type: 'object', properties: {} } },
  { name: 'REPL', description: 'Run JavaScript in a persistent isolated Node session. Supports top-level await. JS state survives across calls; Python and Bash run fresh per call.', parameters: { type: 'object', properties: { code: { type: 'string', description: 'JavaScript to evaluate (top-level await allowed)' }, description: { type: 'string', description: 'What this snippet does (3–5 words)' }, timeout: { type: 'number', description: 'Timeout in ms (default 30000, max 600000)' }, language: { type: 'string', description: 'Language: javascript (default), python, or bash' }, reset: { type: 'boolean', description: 'Start a fresh session' }, cwd: { type: 'string' } }, required: ['code'] } },
  { name: 'JavaScript', description: 'Execute a JavaScript snippet with Node.js and return its stdout/stderr.', parameters: { type: 'object', properties: { code: { type: 'string' }, cwd: { type: 'string' } }, required: ['code'] } },
  { name: 'Cd', description: 'Change the current working directory for subsequent Bash/Read/Write/Glob/Grep tools.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'TaskStop', description: 'Stop a running background task, sub-agent, monitor or shell by its id.', parameters: { type: 'object', properties: { task_id: { type: 'string', description: 'Id of the background task/agent to stop' }, shell_id: { type: 'string', description: 'Alias: id of a background shell to stop' }, name: { type: 'string', description: 'Legacy: sub-agent label to stop' } } } },
  { name: 'ListAgents', description: 'List currently running sub-agents/tasks.', parameters: { type: 'object', properties: {} } },
  { name: 'SendUserMessage', description: 'Send a message/notification to the user outside the normal assistant reply.', parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] } },
  { name: 'SetGoal', description: 'Set or update the current task/goal being worked on.', parameters: { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'] } },
  { name: 'ToolSearch', description: 'Find and load tools that are not loaded yet (see <deferred_tools>). Give keywords, or "select:Name1,Name2" for exact names; the matches become callable on the next step.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'Artifact', description: "Create or update a named artifact that appears in the Artifacts panel and can open in its own window. `language` selects the renderer: html | svg | mermaid | react | markdown | text, plus the two canvas types — 'design' (a board of live artboards) and 'slides' (a navigable deck). For 'design' pass JSON: {\"title\":\"...\",\"artboards\":[{\"name\":\"Mobile\",\"width\":390,\"height\":844,\"html\":\"<div>…</div>\",\"notes\":\"…\"}]}. For 'slides' pass JSON: {\"title\":\"...\",\"slides\":[{\"title\":\"Intro\",\"html\":\"<p>…</p>\",\"bullets\":[\"…\"],\"notes\":\"speaker notes\"}]} (markdown separated by --- also works).", parameters: { type: 'object', properties: { name: { type: 'string' }, language: { type: 'string', description: 'html | svg | mermaid | react | markdown | text | design | slides' }, content: { type: 'string' } }, required: ['name', 'content'] } },
  { name: 'Jira', description: 'Interact with Jira (search/list/get/create issues) if JIRA_BASE_URL/JIRA_EMAIL/JIRA_API_TOKEN are configured.', parameters: { type: 'object', properties: { action: { type: 'string', description: 'search | get | create' }, jql: { type: 'string' }, issueKey: { type: 'string' }, project: { type: 'string' }, summary: { type: 'string' }, description: { type: 'string' } }, required: ['action'] } },
  { name: 'Linear', description: 'Work with Linear once it is connected (Settings → Git → Linear, or LINEAR_API_KEY): list, search and read issues (with comments), list teams, create and update issues, comment on an issue, or assign an issue to Akron so Akron works on it and opens a pull request.', parameters: { type: 'object', properties: {
    action: { type: 'string', enum: ['issues', 'search', 'get', 'teams', 'create', 'update', 'comment', 'assign_to_akron'], description: 'issues | search | get | teams | create | update | comment | assign_to_akron' },
    query: { type: 'string', description: 'search: the words to look for' },
    id: { type: 'string', description: 'get / update / comment / assign_to_akron: the issue identifier (ENG-12) or id' },
    team: { type: 'string', description: 'create: the team key (ENG) or id' },
    title: { type: 'string' },
    description: { type: 'string', description: 'create / update: the issue description (Markdown)' },
    body: { type: 'string', description: 'comment: the comment text (Markdown)' },
    assigneeId: { type: 'string', description: 'create / update: the assignee user id' },
    stateId: { type: 'string', description: 'update: the workflow state id' },
    priority: { type: 'number', description: '0 none, 1 urgent, 2 high, 3 medium, 4 low' },
    projectId: { type: 'string' },
    limit: { type: 'number' },
  } } },
  { name: 'ParadevWorkspaces', description: 'Manage Paradev/Superset cloud sandboxes when Paradev API key is configured (list/get/create/delete).', parameters: { type: 'object', properties: { action: { type: 'string', description: 'list | get | create | delete' }, workspaceId: { type: 'string' }, environment: { type: 'string' }, name: { type: 'string' }, agent: { type: 'string' }, prompt: { type: 'string' }, organizationId: { type: 'string' } } } },
  { name: 'ParadevTasks', description: 'List, create, or update Paradev/Superset tasks when Paradev API key is configured.', parameters: { type: 'object', properties: { action: { type: 'string', description: 'list | create | update' }, id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, priority: { type: 'string' }, statusId: { type: 'string' } } } },
  { name: 'mcp__secrets__request_secret', description: '[secrets] Request a secret value (e.g. API key) by name from the secrets store.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },

  // ---- Virtual built-in MCP namespaces (mirror Claude Code's internal MCP tools 1:1) ----
  { name: 'mcp__workspace__bash', description: '[workspace] Run a shell command.', parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string' }, timeout: { type: 'number' } }, required: ['command'] } },
  { name: 'mcp__workspace__read_file', description: '[workspace] Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, file_path: { type: 'string', description: 'Alias for path' }, cwd: { type: 'string' } }, required: ['path'] } },
  { name: 'mcp__workspace__write_file', description: '[workspace] Write a file.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, cwd: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'mcp__workspace__edit_file', description: '[workspace] Edit a file (string replace).', parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, cwd: { type: 'string' } }, required: ['path', 'old_string', 'new_string'] } },
  { name: 'mcp__workspace__glob', description: '[workspace] Glob for files.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, cwd: { type: 'string' } }, required: ['pattern'] } },
  { name: 'mcp__workspace__grep', description: '[workspace] Grep file contents.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, cwd: { type: 'string' } }, required: ['pattern'] } },
  { name: 'mcp__workspace__web_fetch', description: '[workspace] Fetch a URL.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'mcp__terminal__list_terminal_tabs', description: '[terminal] List open terminal tabs.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__terminal__open_terminal_tab', description: '[terminal] Open a new terminal tab.', parameters: { type: 'object', properties: { cwd: { type: 'string' } } } },
  { name: 'mcp__terminal__read_terminal', description: '[terminal] Read output from a terminal tab.', parameters: { type: 'object', properties: { terminal_id: { type: 'string' } }, required: ['terminal_id'] } },
  { name: 'mcp__terminal__run_in_terminal', description: '[terminal] Run a command in a terminal tab.', parameters: { type: 'object', properties: { terminal_id: { type: 'string' }, command: { type: 'string' }, timeout: { type: 'number' } }, required: ['command'] } },
  { name: 'mcp__terminal__stop_terminal_tab', description: '[terminal] Stop and close a terminal tab.', parameters: { type: 'object', properties: { terminal_id: { type: 'string' } }, required: ['terminal_id'] } },
  { name: 'mcp__memory__memory_add', description: '[memory] Add to long-term memory.', parameters: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] } },
  { name: 'mcp__memory__memory_list', description: '[memory] List long-term memory.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__memory__memory_delete', description: '[memory] Delete a memory entry.', parameters: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'] } },
  { name: 'mcp__skills__list_skills', description: '[skills] List available skills.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__skills__load_skill', description: '[skills] Load a skill by name.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },

  // ---- Visualize (charts) ----
  { name: 'mcp__visualize__visualize', description: '[visualize] Render a chart (bar/line/pie/scatter/area) from data as an SVG artifact.', parameters: { type: 'object', properties: { type: { type: 'string', description: 'bar | line | pie | scatter | area' }, title: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } }, data: { type: 'array', items: { type: 'number' } } } } },

  // ---- Computer Use 2.0 (3-OS Screen + Zoom + App-Scoped + AX + Batch) ----
  { name: 'mcp__computer__screenshot', description: '[computer] Capture the screen to a 1x logical-resolution PNG and attach it visually so (x,y) pixel coords match click(x,y) 1:1.', parameters: { type: 'object', properties: { dir: { type: 'string' }, displayIndex: { type: 'number', description: 'Optional 0-based monitor index' } } } },
  { name: 'mcp__computer__zoom', description: '[computer] Capture a full-resolution cropped screenshot of rectangle [x1,y1,x2,y2] for inspecting small UI text or controls.', parameters: { type: 'object', properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' }, dir: { type: 'string' } }, required: ['x1', 'y1', 'x2', 'y2'] } },
  { name: 'mcp__computer__app_screenshot', description: '[computer] Capture a specific application window without taking over the whole screen.', parameters: { type: 'object', properties: { app: { type: 'string' }, windowId: { type: 'number' }, title: { type: 'string' }, dir: { type: 'string' } } } },
  { name: 'mcp__computer__click', description: '[computer] Click at logical screen coordinates (x, y). button: left|right|middle.', parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string' }, double: { type: 'boolean' }, triple: { type: 'boolean' } }, required: ['x', 'y'] } },
  { name: 'mcp__computer__move', description: '[computer] Move the mouse to (x, y).', parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] } },
  { name: 'mcp__computer__drag', description: '[computer] Drag from (x1,y1) to (x2,y2).', parameters: { type: 'object', properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' }, button: { type: 'string' } }, required: ['x1', 'y1', 'x2', 'y2'] } },
  { name: 'mcp__computer__mouse_down', description: '[computer] Press and hold mouse button at (x, y).', parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string' } }, required: ['x', 'y'] } },
  { name: 'mcp__computer__mouse_up', description: '[computer] Release mouse button at (x, y).', parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string' } }, required: ['x', 'y'] } },
  { name: 'mcp__computer__cursor_position', description: '[computer] Get current cursor (x, y) position.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__computer__scroll', description: '[computer] Scroll (direction: up|down|left|right), optionally moving cursor to (x,y) first.', parameters: { type: 'object', properties: { direction: { type: 'string' }, amount: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' } } } },
  { name: 'mcp__computer__type', description: '[computer] Type text via keystroke (supports Unicode).', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'mcp__computer__key', description: '[computer] Press a key chord (e.g. "cmd+c", "ctrl+v", "enter").', parameters: { type: 'object', properties: { keys: { type: 'string' } }, required: ['keys'] } },
  { name: 'mcp__computer__hold_key', description: '[computer] Hold a key down for durationMs.', parameters: { type: 'object', properties: { keys: { type: 'string' }, durationMs: { type: 'number' } }, required: ['keys'] } },
  { name: 'mcp__computer__wait', description: '[computer] Wait ms (10-30000) for UI animation or load.', parameters: { type: 'object', properties: { ms: { type: 'number' } } } },
  { name: 'mcp__computer__screen_size', description: '[computer] Get the logical screen dimensions and scale.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__computer__switch_display', description: '[computer] Switch target monitor index (0-based).', parameters: { type: 'object', properties: { displayIndex: { type: 'number' } }, required: ['displayIndex'] } },
  { name: 'mcp__computer__open_app', description: '[computer] Launch or open an application by name or path.', parameters: { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] } },
  { name: 'mcp__computer__activate_app', description: '[computer] Focus/activate a running application or window.', parameters: { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] } },
  { name: 'mcp__computer__list_windows', description: '[computer] List all visible desktop windows with windowId, app, title, pos, and size.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__computer__ax_click', description: '[computer] Click a control by its NAME instead of pixel coordinates — preferred for buttons, menu items, checkboxes and fields: finds it in the app\'s live accessibility tree (exact name first), brings the app forward and PRESSES it through Accessibility (macOS AXPress, Windows UI Automation, Linux AT-SPI); only a control with no press action gets a pixel click at its centre. The result says which path ran and whether the screen changed. Examples: { app: "Calculator", query: "Equals" }, { app: "TextEdit", query: "Save", role: "button" }. nth picks among equal matches (0 = first).', parameters: { type: 'object', properties: { app: { type: 'string' }, query: { type: 'string', description: 'The control\'s name, title, value or identifier' }, role: { type: 'string', description: 'Optional: button, checkbox, textfield, menuitem…' }, nth: { type: 'number' }, double: { type: 'boolean' } } } },
  { name: 'mcp__computer__ax_find', description: '[computer] Query native OS Accessibility tree UI elements ({ role, title, x, y, width, height, centerX, centerY }) across all of the app\'s windows. Results are paged: when more exist the reply says so — call again with offset (and a larger budgetMs for a very big tree).', parameters: { type: 'object', properties: { app: { type: 'string' }, query: { type: 'string' }, role: { type: 'string' }, maxResults: { type: 'number' }, offset: { type: 'number', description: 'Skip this many matches (paging)' }, budgetMs: { type: 'number', description: 'Time budget for the walk, 200–15000 ms (default 3000)' } } } },
  { name: 'mcp__computer__app_menu', description: '[computer] Trigger a native application menu bar item by path (e.g. ["File", "Save"]).', parameters: { type: 'object', properties: { app: { type: 'string' }, menuPath: { type: 'array', items: { type: 'string' } } }, required: ['menuPath'] } },
  { name: 'mcp__computer__clipboard_read', description: '[computer] Read system clipboard text.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__computer__clipboard_write', description: '[computer] Write text to the system clipboard.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'mcp__computer__record', description: '[computer] Record the screen (or the rectangle x,y,w,h) to a .mov for `seconds` (1-120). Needs Settings › Permissions & Privacy › "Computer Use — teach & watch/record" and macOS Screen Recording.', parameters: { type: 'object', properties: { seconds: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } } } },
  { name: 'mcp__computer__batch', description: '[computer] Execute a sequence of mouse/key/type/wait actions in one atomic batch, optionally taking a screenshotAfter.', parameters: { type: 'object', properties: { actions: { type: 'array', items: { type: 'object' } }, screenshotAfter: { type: 'boolean' }, dir: { type: 'string' } }, required: ['actions'] } },

  // ---- Chrome (CDP) ----
  { name: 'mcp__chrome__list_tabs', description: '[chrome] List open Chrome tabs (requires Chrome started with --remote-debugging-port=9222).', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__chrome__navigate', description: '[chrome] Navigate a Chrome tab to a URL.', parameters: { type: 'object', properties: { url: { type: 'string' }, targetId: { type: 'string' } }, required: ['url'] } },
  { name: 'mcp__chrome__evaluate', description: '[chrome] Evaluate a JavaScript expression in a Chrome tab and return its value.', parameters: { type: 'object', properties: { expression: { type: 'string' }, targetId: { type: 'string' } }, required: ['expression'] } },
  { name: 'mcp__chrome__screenshot', description: '[chrome] Screenshot a Chrome tab (returns base64 PNG length).', parameters: { type: 'object', properties: { targetId: { type: 'string' } } } },

  // ---- Cowork orchestration ----
  { name: 'mcp__cowork__register_worker', description: '[cowork] Register a cowork worker (a sub-agent). Optionally pin it to its own model endpoint (baseURL + model + apiKey) and tier (small/heavy/critical) so different workers run on different backends (e.g. NVIDIA NIM vs local Ollama Gemma).', parameters: { type: 'object', properties: { name: { type: 'string' }, goal: { type: 'string' }, baseURL: { type: 'string', description: 'OpenAI-compatible base URL, e.g. https://integrate.api.nvidia.com/v1 or http://127.0.0.1:11434/v1' }, model: { type: 'string', description: 'Model id for this worker, e.g. nvidia/nemotron-3.5-bolt-e4b or gemma4:latest' }, apiKey: { type: 'string', description: 'API key for this worker (omit for local endpoints)' }, tier: { type: 'string', enum: ['small', 'heavy', 'critical'] }, supportsTools: { type: 'boolean' }, systemPrompt: { type: 'string' } }, required: ['name'] } },
  { name: 'mcp__cowork__unregister_worker', description: '[cowork] Unregister (remove) a cowork worker by name.', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Registered worker name to remove' } }, required: ['name'] } },
  { name: 'mcp__cowork__list_workers', description: '[cowork] List registered cowork workers.', parameters: { type: 'object', properties: {} } },
  { name: 'mcp__cowork__orchestrate', description: '[cowork] Fan work out to named workers (sub-agents) in parallel and return their results. Pass a single `goal` shared by all workers, or `tasks` with a DISTINCT prompt per worker so each agent does different work. Each entry of `workers` may be a name or an object {name, baseURL, model, apiKey, tier} to run that worker on a specific backend for this call.', parameters: { type: 'object', properties: { goal: { type: 'string', description: 'Shared goal when every worker gets the same prompt' }, tasks: { type: 'array', description: 'Distinct per-worker work: [{worker?, name?, title?, prompt, tier?, model?}]', items: { type: 'object', properties: { worker: { type: 'string' }, name: { type: 'string' }, title: { type: 'string' }, prompt: { type: 'string' }, tier: { type: 'string' }, model: { type: 'string' } } } }, workers: { type: 'array', items: { type: ['string', 'object'] }, description: 'Worker names, or {name, baseURL, model, apiKey, tier} objects' }, concurrency: { type: 'number' }, maxSteps: { type: 'number' } } } },
  { name: 'mcp__ccd_submit', description: '[ccd] Submit a task to the cloud cowork daemon (CCD) queue.', parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'] } },
  { name: 'mcp__ccd_list', description: '[ccd] List tasks in the cloud cowork daemon (CCD) queue.', parameters: { type: 'object', properties: {} } },

  // ---- Bot bridges ----
  { name: 'mcp__botbridge__start', description: '[botbridge] Start the local bot-bridge webhook server (hearthbot/slackbot/teamsbot/webagent).', parameters: { type: 'object', properties: { port: { type: 'number' } } } },
  { name: 'mcp__botbridge__register', description: '[botbridge] Register a webhook route that forwards messages to a sub-agent bot.', parameters: { type: 'object', properties: { route: { type: 'string' }, method: { type: 'string' }, bot: { type: 'string' } }, required: ['route'] } },
  { name: 'mcp__bots__send', description: '[bots] Send a message to a connected bot bridge / notify the user.', parameters: { type: 'object', properties: { bot: { type: 'string' }, message: { type: 'string' } }, required: ['message'] } },

  // ---- Built-in Browser (in-app <webview> pane, mirrors Claude Desktop's browser) ----
  { name: 'browser_open', description: 'Open a URL in the built-in browser pane (in-app webview). Use for browsing the web visually.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'browser_navigate', description: 'Navigate the built-in browser to a URL.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'browser_back', description: 'Go back in the built-in browser history.', parameters: { type: 'object', properties: {} } },
  { name: 'browser_forward', description: 'Go forward in the built-in browser history.', parameters: { type: 'object', properties: {} } },
  { name: 'browser_reload', description: 'Reload the current page in the built-in browser.', parameters: { type: 'object', properties: {} } },
  { name: 'browser_stop', description: 'Stop loading the current page in the built-in browser.', parameters: { type: 'object', properties: {} } },
  { name: 'browser_read', description: 'Read the visible text of the current page in the built-in browser.', parameters: { type: 'object', properties: {} } },
  { name: 'browser_snapshot', description: 'Snapshot the current page as a compact Accessibility Tree (@e1, @e2 refs) with automatic Set-of-Marks fallback for canvas/SVG widgets.', parameters: { type: 'object', properties: { compactAx: { type: 'boolean' }, som: { type: 'boolean' }, maxItems: { type: 'number' } } } },
  { name: 'browser_vault_autofill', description: 'Autofill origin-bound credentials and TOTP into the active browser page from the OS vault without exposing secrets in model context.', parameters: { type: 'object', properties: { origin: { type: 'string' }, selectors: { type: 'object' } } } },
  { name: 'browser_replay_skill', description: 'Deterministically replay a saved self-healing browser skill with zero LLM tokens.', parameters: { type: 'object', properties: { name: { type: 'string' }, skipStartUrl: { type: 'boolean' } }, required: ['name'] } },
  { name: 'browser_click', description: 'Click an element in the built-in browser by @e12 ref or CSS selector.', parameters: { type: 'object', properties: { selector: { type: 'string' }, index: { type: 'number' } }, required: ['selector'] } },
  { name: 'browser_type', description: 'Type text into an element (input/textarea) in the built-in browser by @e12 ref or CSS selector.', parameters: { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' } }, required: ['selector', 'text'] } },
  { name: 'browser_press', description: 'Press a key (e.g. "Enter", "Escape") in the built-in browser.', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { name: 'browser_js', description: 'Execute a JavaScript expression in the built-in browser page and return its value.', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } },
  { name: 'browser_hover', description: 'Hover an element in the built-in browser by CSS selector (opens CSS/JS menus and tooltips).', parameters: { type: 'object', properties: { selector: { type: 'string' }, index: { type: 'number' } }, required: ['selector'] } },
  { name: 'browser_select', description: 'Choose an option in a <select> dropdown in the built-in browser, by option value or visible label.', parameters: { type: 'object', properties: { selector: { type: 'string' }, value: { type: 'string' } }, required: ['selector', 'value'] } },
  { name: 'browser_scroll', description: 'Scroll the built-in browser page (or a scrollable element) up/down/left/right by pixels.', parameters: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'number' }, selector: { type: 'string' } } } },
  { name: 'browser_wait_for', description: 'Wait until an element matching a CSS selector exists in the built-in browser (default 5s, max 30s).', parameters: { type: 'object', properties: { selector: { type: 'string' }, timeoutMs: { type: 'number' } }, required: ['selector'] } },
  { name: 'browser_screenshot', description: 'Capture a PNG screenshot of the built-in browser viewport (or the full page) and save it to a temp file.', parameters: { type: 'object', properties: { fullPage: { type: 'boolean' } } } },
  { name: 'browser_tabs', description: 'Manage built-in browser tabs: list open tabs, open a new tab, switch to a tab by index, or close a tab by index (index is the 1-based number as shown by list).', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'new', 'switch', 'close'] }, url: { type: 'string' }, index: { type: 'number' } }, required: ['action'] } },
  require('./verify-ui').TOOL_DEF,
  require('./preview-deploy').TOOL_DEF, // plan item 42: a preview URL through the official Netlify / Vercel CLI

  // ---- Plugins & Connectors directory ----
  { name: 'plugins__list_plugins', description: 'List available plugins and connectors, optionally filtered by type (connector|plugin), category, or installed-only.', parameters: { type: 'object', properties: { type: { type: 'string', description: 'connector | plugin' }, category: { type: 'string' }, installedOnly: { type: 'boolean' } } } },
  { name: 'plugins__search_plugins', description: 'Search the plugin directory by keyword.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } },
  { name: 'plugins__search_connectors', description: 'Search the connector (integration) directory by keyword.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } },
  { name: 'plugins__suggest_plugin_install', description: 'Suggest connectors/plugins worth installing for a user goal.', parameters: { type: 'object', properties: { goal: { type: 'string' }, limit: { type: 'number' } }, required: ['goal'] } },
  { name: 'plugins__install', description: 'Install a plugin or connector by id from the directory.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'plugins__uninstall', description: 'Uninstall a plugin or connector by id.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },

  // ---- MCP Registry ----
  { name: 'mcp-registry__list_connectors', description: 'List all connectors in the MCP registry (installed and available).', parameters: { type: 'object', properties: { installedOnly: { type: 'boolean' } } } },
  { name: 'mcp-registry__search_mcp_registry', description: 'Search the MCP registry for connectors by keyword.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } },
  { name: 'plugins__directory_stats', description: 'Report plugin/connector directory size, categories and live MCP registry status.', parameters: { type: 'object', properties: {} } },
  { name: 'plugins__refresh_registry', description: 'Refresh the connector list from the live Model Context Protocol registry.', parameters: { type: 'object', properties: { maxPages: { type: 'number' } } } },
  { name: 'mcp-registry__suggest_connectors', description: 'Suggest MCP connectors that match a described task or goal.', parameters: { type: 'object', properties: { goal: { type: 'string' }, limit: { type: 'number' } }, required: ['goal'] } },

  // ---- Scheduled tasks ----
  { name: 'scheduled-tasks__create_scheduled_task', description: 'Create a scheduled task persisted as SKILL.md on a cadence (daily | weekdays | weekly | hourly | every | once | cron | manual).', parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, prompt: { type: 'string' }, cadence: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'hourly', 'every', 'once', 'cron', 'manual'] }, cronExpression: { type: 'string' }, fireAt: { type: 'string', description: 'ISO time for cadence=once' }, at: { type: 'string', description: 'ISO time for cadence=once' }, everyMinutes: { type: 'number' }, minute: { type: 'number' }, time: { type: 'string', description: 'HH:MM for daily/weekdays/weekly' }, dayOfWeek: { type: 'number', description: '0=Sunday for weekly' }, cwd: { type: 'string' }, model: { type: 'string' }, permissionMode: { type: 'string', enum: ['auto', 'default', 'plan'] }, attentionGate: { type: 'boolean' }, useWorktree: { type: 'boolean' }, durable: { type: 'boolean' }, enabled: { type: 'boolean' } }, required: ['prompt'] } },
  { name: 'scheduled-tasks__list_scheduled_tasks', description: 'List all scheduled tasks with their next run time.', parameters: { type: 'object', properties: {} } },
  { name: 'scheduled-tasks__update_scheduled_task', description: 'Update a scheduled task (name, description, prompt, cadence, schedule, cwd, model, permissionMode, or enabled).', parameters: { type: 'object', properties: { id: { type: 'string' }, taskId: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, prompt: { type: 'string' }, cadence: { type: 'string' }, cronExpression: { type: 'string' }, fireAt: { type: 'string' }, at: { type: 'string' }, everyMinutes: { type: 'number' }, minute: { type: 'number' }, time: { type: 'string' }, dayOfWeek: { type: 'number' }, cwd: { type: 'string' }, model: { type: 'string' }, permissionMode: { type: 'string', enum: ['auto', 'default', 'plan'] }, attentionGate: { type: 'boolean' }, useWorktree: { type: 'boolean' }, durable: { type: 'boolean' }, enabled: { type: 'boolean' } }, required: ['id'] } },
  { name: 'scheduled-tasks__delete_scheduled_task', description: 'Delete a scheduled task by id (preserves {taskId}/SKILL.md on disk).', parameters: { type: 'object', properties: { id: { type: 'string' }, taskId: { type: 'string' } }, required: ['id'] } },
  { name: 'scheduled-tasks__run_scheduled_task', description: 'Run a scheduled task immediately, without waiting for its next fire time.', parameters: { type: 'object', properties: { id: { type: 'string' }, taskId: { type: 'string' } }, required: ['id'] } },
  { name: 'scheduled-tasks__list_task_runs', description: 'List structured execution history (up to 25 runs) for a scheduled task or across all tasks.', parameters: { type: 'object', properties: { id: { type: 'string', description: 'Optional task ID' }, taskId: { type: 'string' }, limit: { type: 'number' } } } },

  // ---- Custom skill authoring ----
  { name: 'create_skill', description: 'Create a new custom skill from Markdown content (the model writes a SKILL.md-style document with name/description frontmatter).', parameters: { type: 'object', properties: { name: { type: 'string' }, content: { type: 'string', description: 'Full Markdown skill document' } }, required: ['name', 'content'] } },
  { name: 'delete_skill', description: 'Delete a custom skill by name.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },

  // ---- Creator Mode: hot-swappable custom runtime tools (DeepSeek Harness parity) ----
  { name: 'CreateCustomTool', description: 'Create and immediately register a reusable runtime tool (node, bash, or python3). The tool receives JSON args on stdin and in env TOOL_ARGS_JSON, and becomes callable on the very next step.', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Lowercase identifier ^[a-z][a-z0-9_]{2,48}$' }, description: { type: 'string' }, runtime: { type: 'string', enum: ['node', 'bash', 'python3'] }, parameters: { type: 'object', description: 'JSON Schema object for tool arguments' }, script: { type: 'string', description: 'Executable source code' }, timeoutMs: { type: 'number' } }, required: ['name', 'description', 'script'] } },
  { name: 'ListCustomTools', description: 'List all saved custom runtime tools.', parameters: { type: 'object', properties: {} } },
  { name: 'RunCustomTool', description: 'Run a saved custom runtime tool by name (useful when the tool was created this turn and is not in your tool list yet).', parameters: { type: 'object', properties: { name: { type: 'string', description: 'Custom tool name' }, args: { type: 'object', description: 'Arguments for the tool' } }, required: ['name'] } },
  { name: 'DeleteCustomTool', description: 'Delete a saved custom runtime tool by name.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },

  // ---- External Browser Control (Akron Browser Bot Chrome Extension) ----
  {
    name: 'ext_browser',
    description: 'Control the user\'s live external Chrome/Brave/Edge browser and Akron Browser Bot side panel (list_tabs, open_tab, close_tab, switch_tab, navigate, read_page, read_text, find, click, type, press_key, scroll, form_input, screenshot, execute_javascript, sidepanel_status, sidepanel_send, sidepanel_stop, sidepanel_history, sidepanel_open).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Extension action, e.g. list_tabs, open_tab, close_tab, switch_tab, navigate, read_page, read_text, find, click, type, press_key, scroll, form_input, screenshot, execute_javascript, sidepanel_status, sidepanel_send, sidepanel_stop, sidepanel_history, sidepanel_open' },
        tabId: { type: 'number', description: 'Optional Chrome tab id' },
        args: { type: 'object', description: 'Optional arguments object passed to the extension tool' },
        url: { type: 'string' },
        active: { type: 'boolean', description: 'For open_tab: bring tab to front (default false when driven by agent)' },
        fullPage: { type: 'boolean', description: 'For screenshot: capture entire scrollable page' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        text: { type: 'string' },
        prompt: { type: 'string', description: 'For sidepanel_send: task/question to start in the Browser Bot side panel' },
        key: { type: 'string' },
        code: { type: 'string', description: 'JavaScript snippet/expression for execute_javascript' },
        expression: { type: 'string', description: 'Alias for code in execute_javascript' },
        activeOnly: { type: 'boolean', description: 'For list_tabs: return only the active tab(s)' },
        currentWindowOnly: { type: 'boolean', description: 'For list_tabs: limit tabs to the active browser window' },
      },
      required: ['action'],
    },
  },

  // ---- Built-in REA (`https://github.com/morluto/rea`, rea-agents 263 MCP tools & CLI) ----
  {
    name: 'rea',
    description: 'Built-in Reverse Engineer Anything (morluto/rea): search or invoke all 263 REA MCP tools (native binaries, Electron/ASAR/JS bundles, Android APKs, Apple bundles, firmware, PCAP/HAR captures, decompile, audit_release_exposure) or run the REA CLI.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'search', 'call', 'cli', 'doctor'], description: 'Action to run (default: search if query given, call if tool given, cli if command given, else status)' },
        query: { type: 'string', description: 'Keywords to search across 263 REA tools (activates matches for direct mcp__rea__* calls)' },
        tool: { type: 'string', description: 'Exact REA MCP tool name to call (e.g. "analyze_javascript_application", "open_binary", "inspect_artifact", "audit_release_exposure", "decompile")' },
        arguments: { type: 'object', description: 'Arguments object for action="call"' },
        command: { description: 'CLI arguments array or string for one-shot REA CLI (e.g. ["analyze-javascript-application", "/abs/path", "--json"])' },
        cwd: { type: 'string' },
      },
    },
  },

  ...mediaDocToolDefinitions,

  // ---- Example-parity surface (see parity.js / parity-defs.js) ----
  ...require('./parity-defs'),
];

// Map tool name -> executor. Names are case-sensitive per above.
const executorsByTool = {
  Bash: 'bash',
  Read: 'read_file',
  Write: 'write_file',
  Edit: 'edit_file',
  MultiEdit: 'multi_edit',
  Glob: 'glob',
  Grep: 'grep',
  WebFetch: 'web_fetch',
  WebSearch: 'web_search',
  TodoWrite: 'todo_write',
  NotebookRead: 'notebook_read',
  NotebookEdit: 'notebook_edit',
  Skill: 'skill',
  SlashCommand: 'slash_command',
  memory_add: 'memory_add',
  ExtractSkill: 'extract_skill',
  memory_list: 'memory_list',
  memory_delete: 'memory_delete',
  teammate_item: 'teammate_item',
  teammate_ask: 'teammate_ask',
  teammate_remember: 'teammate_remember',
  teammate_worker: 'teammate_worker',
  list_skills: 'list_skills',
  load_skill: 'load_skill',
  list_notebooks: 'list_notebooks',
  list_slash_commands: 'list_slash_commands',
  JavaScript: 'javascript',
  REPL: 'repl',
  ApplyPatch: 'apply_patch',
  ShadowCheck: 'shadow_check',
  CodebaseSearch: 'codebase_search',
  RunToolScript: 'run_tool_script',
  ToolSearch: 'tool_search',
  Jira: 'jira',
  Linear: 'linear',
  ParadevWorkspaces: 'paradev_workspaces',
  ParadevTasks: 'paradev_tasks',

  // ---- Virtual built-in MCP namespaces (reuse existing executors) ----
  mcp__workspace__bash: 'bash',
  mcp__workspace__read_file: 'read_file',
  mcp__workspace__write_file: 'write_file',
  mcp__workspace__edit_file: 'edit_file',
  mcp__workspace__glob: 'glob',
  mcp__workspace__grep: 'grep',
  mcp__workspace__web_fetch: 'web_fetch',
  mcp__memory__memory_add: 'memory_add',
  mcp__memory__memory_list: 'memory_list',
  mcp__memory__memory_delete: 'memory_delete',
  mcp__skills__list_skills: 'list_skills',
  mcp__skills__load_skill: 'load_skill',

  // ---- Computer Use 2.0 / Chrome ----
  mcp__computer__screenshot: 'computer_screenshot',
  mcp__computer__zoom: 'computer_zoom',
  mcp__computer__app_screenshot: 'computer_app_screenshot',
  mcp__computer__click: 'computer_click',
  mcp__computer__move: 'computer_move',
  mcp__computer__drag: 'computer_drag',
  mcp__computer__mouse_down: 'computer_mouse_down',
  mcp__computer__mouse_up: 'computer_mouse_up',
  mcp__computer__cursor_position: 'computer_cursor_position',
  mcp__computer__scroll: 'computer_scroll',
  mcp__computer__type: 'computer_type',
  mcp__computer__key: 'computer_key',
  mcp__computer__hold_key: 'computer_hold_key',
  mcp__computer__wait: 'computer_wait',
  mcp__computer__screen_size: 'computer_screen_size',
  mcp__computer__switch_display: 'computer_switch_display',
  mcp__computer__open_app: 'computer_open_app',
  mcp__computer__activate_app: 'computer_activate_app',
  mcp__computer__list_windows: 'computer_list_windows',
  mcp__computer__ax_find: 'computer_ax_find',
  mcp__computer__ax_click: 'computer_ax_click',
  mcp__computer__app_menu: 'computer_app_menu',
  mcp__computer__clipboard_read: 'computer_clipboard_read',
  mcp__computer__clipboard_write: 'computer_clipboard_write',
  mcp__computer__record: 'computer_record',
  mcp__computer__batch: 'computer_batch',
  mcp__computer__replay_desktop_skill: 'computer_replay_desktop_skill',
  mcp__computer__deepdive: 'computer_deepdive_run',
  mcp__chrome__list_tabs: 'chrome_list_tabs',
  mcp__chrome__navigate: 'chrome_navigate',
  mcp__chrome__evaluate: 'chrome_evaluate',
  mcp__chrome__screenshot: 'chrome_screenshot',

  // ---- Built-in Browser ----
  browser_open: 'browser_open',
  browser_navigate: 'browser_navigate',
  browser_back: 'browser_back',
  browser_forward: 'browser_forward',
  browser_reload: 'browser_reload',
  browser_stop: 'browser_stop',
  browser_read: 'browser_read',
  browser_snapshot: 'browser_snapshot',
  browser_vault_autofill: 'browser_vault_autofill',
  browser_replay_skill: 'browser_replay_skill',
  browser_click: 'browser_click',
  browser_type: 'browser_type',
  browser_press: 'browser_press',
  browser_js: 'browser_js',
  browser_hover: 'browser_hover',
  browser_select: 'browser_select',
  browser_scroll: 'browser_scroll',
  browser_wait_for: 'browser_wait_for',
  browser_tabs: 'browser_tabs',

  // ---- Plugins / MCP registry / scheduled tasks / custom skills ----
  plugins__list_plugins: 'plugins_list_plugins',
  plugins__search_plugins: 'plugins_search_plugins',
  plugins__search_connectors: 'plugins_search_connectors',
  plugins__suggest_plugin_install: 'plugins_suggest_plugin_install',
  plugins__install: 'plugins_install',
  plugins__uninstall: 'plugins_uninstall',
  'mcp-registry__list_connectors': 'mcp_registry_list_connectors',
  'mcp-registry__search_mcp_registry': 'mcp_registry_search_mcp_registry',
  'mcp-registry__suggest_connectors': 'mcp_registry_suggest_connectors',
  plugins__directory_stats: 'plugins_directory_stats',
  plugins__refresh_registry: 'plugins_refresh_registry',
  'scheduled-tasks__create_scheduled_task': 'scheduled_tasks_create_scheduled_task',
  'scheduled-tasks__list_scheduled_tasks': 'scheduled_tasks_list_scheduled_tasks',
  'scheduled-tasks__update_scheduled_task': 'scheduled_tasks_update_scheduled_task',
  'scheduled-tasks__delete_scheduled_task': 'scheduled_tasks_delete_scheduled_task',
  'scheduled-tasks__run_scheduled_task': 'scheduled_tasks_run_scheduled_task',
  'scheduled-tasks__list_task_runs': 'scheduled_tasks_list_task_runs',
  scheduled_tasks_list_task_runs: 'scheduled_tasks_list_task_runs',
  create_skill: 'create_skill',
  delete_skill: 'delete_skill',
  ...mediaDocExecutorsByTool,
};

function fileHead(fp, raw, lines) {
  const head = raw.split('\n').slice(0, lines || 60).map((l, i) => String(i + 1).padStart(4) + '| ' + l).join('\n');
  return `First ${lines || 60} lines of ${path.basename(fp)}:\n${head}`;
}

// Claude Code's file tools use `file_path` / `file_text`; other models copy
// that convention. Accepting it here means a Example-shaped Write from any
// backend actually lands on disk instead of "path argument required".
const FILE_TOOLS = new Set([
  'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'NotebookRead',
  'ReadDocument', 'read_document', 'EditImage', 'edit_image', 'EditVideo', 'edit_video', 'SendUserFile',
  'mcp__workspace__write_file', 'mcp__workspace__edit_file', 'write_file', 'edit_file',
]);
const FILE_ARG_ALIASES = {
  path: ['file_path', 'filePath', 'filename', 'file', 'input_path'],
  input_path: ['path', 'file_path', 'filePath', 'file'],
  notebook_path: ['path', 'file_path', 'filePath', 'file'],
  content: ['file_text', 'contents'],
  old_string: ['old_str', 'oldString'],
  new_string: ['new_str', 'newString'],
};
// Hunt 53: the one answer to "which file does this call touch?", shared by the executors (normalizeFileArgs
// fills the canonical key from the same table, in the same order), the agent loop's checkpoint and its plan-mode
// gate. The gate used to read `path || file_path || filePath || file` while the executor took `filename` first
// and NotebookEdit `notebook_path`, so {file:'PLAN.md', filename:'src/a.js'} passed plan mode and wrote src/a.js.
// The key list and pathArgValues live in path-args.js (hunt 58 d2), shared with auto-review.js.
const { pathArgValues } = require('./path-args');
const NOTEBOOK_TOOLS = new Set(['NotebookEdit', 'NotebookRead', 'notebook_edit', 'notebook_read']);
/** The path the executor of `toolName` will use for `args` ('' when none): the canonical key, then its aliases. */
function resolveTargetPath(toolName, args) {
  if (!args || typeof args !== 'object') return '';
  const canonical = NOTEBOOK_TOOLS.has(String(toolName || '')) ? 'notebook_path' : 'path';
  for (const k of [canonical, ...(FILE_ARG_ALIASES[canonical] || [])]) {
    const v = args[k];
    if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') return String(v);
  }
  return '';
}
function normalizeFileArgs(args) {
  for (const [canonical, aliases] of Object.entries(FILE_ARG_ALIASES)) {
    if (args[canonical] !== undefined && args[canonical] !== null && args[canonical] !== '') continue;
    for (const alias of aliases) {
      if (args[alias] !== undefined && args[alias] !== null && args[alias] !== '') {
        args[canonical] = args[alias];
        break;
      }
    }
  }
  // MultiEdit payloads arrive as `edits: [{old_string,new_string}]` — same aliasing.
  if (Array.isArray(args.edits)) args.edits.forEach((e) => { if (e && typeof e === 'object') normalizeFileArgs(e); });
  return args;
}

// A tool that never resolves used to freeze the whole run forever: the spinner
// kept ticking, the composer stayed locked and no result ever arrived. Example's
// tools fail fast and let the model recover, so give every executor a deadline.
const LONG_RUNNING = new Set([
  'Task', 'Agent', 'Swarm', 'mcp__cowork__orchestrate', 'mcp__botbridge__register',
  'mcp__ccd_submit', 'mcp__bots__send', 'mcp__visualize__visualize',
  // Example's own long-lived tools: a Workflow script can run for minutes, a
  // Monitor blocks up to an hour, TaskOutput waits on a background task, and a
  // REPL evaluation can take 10 minutes.
  'Workflow', 'Monitor', 'TaskOutput', 'REPL', 'RemoteTrigger',
  'mcp__computer__deepdive', // works until the job has ended (10 minutes at most)
  'mcp__computer__replay_desktop_skill', // waits while the user types a secret step themselves (item 46j)
]);
function toolTimeoutMs(name, args) {
  if (LONG_RUNNING.has(name)) return 30 * 60 * 1000;
  // Bash enforces its own (ms) timeout and kills the process group; give it
  // 10s of grace so its own message wins.
  if (name === 'Bash' || name === 'mcp__workspace__bash') return Math.min(clampBashTimeout(args && args.timeout) + 10000, 610000);
  if (name === 'mcp__terminal__run_in_terminal') return 130 * 1000;
  if (name === 'browser_wait_for') return 45 * 1000;
  // These may wait for the user to approve a final payment or a page script (browser-executors checkoutGuard).
  // One approval waits up to 2 min (askApproval) plus the probe and one 30 s page step: 4 min covers one card.
  if (name === 'browser_click' || name === 'browser_press' || name === 'browser_select') return 4 * 60 * 1000;
  // browser_js can ask twice (vault script, then pay) and still run: 6 min.
  if (name === 'browser_js') return 6 * 60 * 1000;
  // A replay checks every step: up to ~2.5 min per click/key/select step, capped at 30 min (the skill's own length decides).
  if (name === 'browser_replay_skill') {
    let n = 0;
    try { const sk = require('./browser-skills').loadSkill(args && args.name); n = sk && Array.isArray(sk.steps) ? sk.steps.length : 0; } catch (_) { n = 0; }
    return Math.min(30 * 60 * 1000, Math.max(4 * 60 * 1000, 60 * 1000 + (n || 8) * 150 * 1000));
  }
  if (name === 'browser_type') return (args && /[\r\n]/.test(String(args.text == null ? '' : args.text))) ? 4 * 60 * 1000 : 30 * 1000; // a line break may ask the user first
  if (name === 'ext_browser') {
    // Two approval waits (script + pay) plus bridge calls for one action; a batch is run step by step and each step can ask.
    const steps = args && /^browser_batch$/.test(String(args.action || args.tool || '')) && Array.isArray((args.args || args).actions) ? (args.args || args).actions.length : 1;
    return Math.min(30 * 60 * 1000, 8 * 60 * 1000 + Math.max(0, steps - 1) * 5 * 60 * 1000);
  }
  if (/^browser_/.test(name)) return 30 * 1000;
  if (name === 'WebFetch') return 60 * 1000;
  return 5 * 60 * 1000;
}
function withTimeout(promise, ms, label, signal = null, onTimeoutAbort = null) {
  if (signal && signal.aborted) return Promise.reject(new Error('aborted'));
  let timer = null;
  let abortTimer = null;
  let onAbort = null;
  const guard = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      if (typeof onTimeoutAbort === 'function') { try { onTimeoutAbort(); } catch (_) {} }
      resolve({
        content: `Tool error: ${label} did not respond within ${Math.round(ms / 1000)}s and was abandoned. The run continues — retry with a narrower or simpler call.`,
        isError: true,
        timedOut: true,
      });
    }, ms);
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => {
        if (abortTimer) return;
        abortTimer = setTimeout(() => reject(new Error('aborted')), 40);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  return Promise.race([Promise.resolve(promise), guard]).finally(() => {
    clearTimeout(timer);
    clearTimeout(abortTimer);
    if (signal && onAbort && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  });
}

// Swarm can run for hours (dozens of agents in waves): a fixed deadline
// abandoned a healthy 14-agent run at 30 min. It is abandoned only after
// IDLE_MS with no progress event at all (planning, worker tools, board posts,
// merges all count), which only a genuine hang produces.
const SWARM_IDLE_MS = 15 * 60 * 1000;
function withIdleTimeout(start, idleMs, label, signal = null, onTimeoutAbort = null) {
  if (signal && signal.aborted) return Promise.reject(new Error('aborted'));
  let timer = null;
  let fire = null;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => fire && fire(), idleMs); };
  const guard = new Promise((resolve, reject) => {
    fire = () => {
      if (typeof onTimeoutAbort === 'function') { try { onTimeoutAbort(); } catch (_) {} }
      resolve({ content: `Tool error: ${label} showed no progress for ${Math.round(idleMs / 60000)} min and was stopped.`, isError: true, timedOut: true });
    };
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  arm();
  const work = Promise.resolve().then(() => start(arm));
  return Promise.race([work, guard]).finally(() => clearTimeout(timer));
}

// B8 Claude Code mode: require user approval before mutating tools. (Module level so other files can ask the same question.)
const MUTATING = new Set([
  'Bash', 'Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'ExtractSkill', 'RunToolScript', 'NotebookEdit', 'JavaScript', 'REPL',
  'GenerateImage', 'create_image', 'EditImage', 'edit_image', 'GenerateVideo', 'generate_video', 'EditVideo', 'edit_video', 'GenerateDocument', 'generate_document',
  'Artifact', 'KillShell', 'Jira', 'Linear', 'ParadevWorkspaces', 'ParadevTasks', 'POST', 'CreateCustomTool', 'DeleteCustomTool', 'RunCustomTool',
  'mcp__workspace__write_file', 'mcp__workspace__edit_file',
  'mcp__workspace__bash', // the Bash executor under a second name: it ran in every mode without a prompt (hunt 61)
  'mcp__terminal__run_in_terminal', 'mcp__terminal__open_terminal_tab',
  'teammate_worker', // opens a worker chat that changes code: asked like a write (item 66)
  // Re-hunt 41: these run shell commands or schedule work too, and used to run with no prompt.
  'PowerShell', 'Monitor', 'CronCreate', 'CronDelete', 'RemoteTrigger',
]);
// Tools that run a shell command: the Bash deny rules apply to their command too (re-hunt 41).
const SHELL_ALIASES = new Set(['PowerShell', 'Monitor', 'mcp__workspace__bash', 'mcp__terminal__run_in_terminal']);
// Any MCP tool whose name implies a state change is gated too, and every
// Computer Use tool is gated regardless of whether it mutates: a screenshot
// reads the user's screen, so read-only is not the same as harmless. The
// model calls them as `mcp__computer__*`, so gate on the resolved executor
// name as well as the raw one. The consent tier itself is enforced in
// main.js's approveTool.
function isMutatingTool(name) {
  const exec = executorsByTool[name] || name;
  return MUTATING.has(name) ||
    /^computer_/.test(exec) ||
    (/^mcp__/.test(name) && mcpToolMutates(name));
}
// Only the tool segment (after the last "__") counts, split into whole word tokens on _ - and camelCase,
// so mcp__autosana__get_run_status / list_runs, or any tool on a server named *editor*/*runway*, stay read-only.
const MCP_MUTATING_VERBS = new Set(['write', 'edit', 'create', 'delete', 'remove', 'run', 'exec', 'execute', 'move', 'rename', 'upload', 'patch',
  'update', 'set', 'send', 'post', 'put', 'insert', 'drop', 'kill', 'install', 'push', 'merge', 'deploy', 'terminate', 'terminal', 'trash', 'archive', 'publish', 'uninstall', 'append', 'overwrite']);
const MCP_READ_VERBS = new Set(['get', 'list', 'read', 'search', 'find', 'query', 'show', 'describe', 'fetch', 'view', 'check', 'whoami', 'lookup', 'count', 'inspect']);
function mcpToolMutates(name) {
  const seg = String(name).split('__').pop() || '';
  const tokens = seg.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_\-.]+/).map((t) => t.toLowerCase()).filter(Boolean);
  // A leading read verb (get_run_status, list_runs, read_file) makes most of the rest nouns: "run" there is a thing, not an action.
  // Destructive verbs still count after it (get_and_delete, read_then_write), and a one-word name that starts with a
  // mutating verb (deletefile, writeconfig) counts too.
  if (tokens.length && MCP_READ_VERBS.has(tokens[0])) return tokens.slice(1).some((t) => MCP_DESTRUCTIVE_VERBS.has(t));
  if (tokens.some((t) => MCP_MUTATING_VERBS.has(t))) return true;
  return tokens.length === 1 && MCP_COMPOUND_PREFIX.test(tokens[0]);
}
const MCP_DESTRUCTIVE_VERBS = new Set(['delete', 'remove', 'drop', 'kill', 'write', 'overwrite', 'trash', 'terminate', 'uninstall', 'exec', 'execute',
  'send', 'create', 'insert', 'append', 'rename', 'publish', 'and', 'then']);
const MCP_COMPOUND_PREFIX = /^(write|create|delete|remove|execute|rename|upload|insert|terminate|uninstall|overwrite)[a-z]/; // long verbs only: settings, sender, postal stay read-only

// Args objects whose approval the agent loop already asked for (PreToolUse "ask"), so gateToolCall prompts once.
const PRE_APPROVED = new WeakSet();
function markPreApproved(args) { if (args && typeof args === 'object') PRE_APPROVED.add(args); }

async function runTool(name, args, ctx) {
  ctx = ctx || {};
  const toolAc = new AbortController();
  const parentSignal = ctx.signal || null;
  const onParentAbort = () => { try { toolAc.abort(); } catch (_) {} };
  if (parentSignal) {
    if (parentSignal.aborted) toolAc.abort();
    else if (typeof parentSignal.addEventListener === 'function') parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const childCtx = { ...ctx, signal: toolAc.signal, _toolAbort: () => { try { toolAc.abort(); } catch (_) {} } };
  try {
    return await runToolInner(name, args, childCtx);
  } catch (e) {
    if (toolAc.signal.aborted || (parentSignal && parentSignal.aborted)) throw e;
    return { content: 'Tool error: ' + (e && e.message ? e.message : String(e)), isError: true };
  } finally {
    if (parentSignal && typeof parentSignal.removeEventListener === 'function') {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

// ctx.checkDeny(name, args) → falsy to proceed; true / 'reason' / { reason } /
// { decision: 'deny', reason } to block. Applies to EVERY tool, read-only ones
// included (settings.json `deny: ["Read(./.env)"]`).
function denyReason(v) {
  if (!v) return null;
  if (v === true) return 'denied by permission rules';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    if (v.decision && v.decision !== 'deny') return null;
    if (v.deny === false || v.denied === false) return null;
    return v.reason || (v.rule ? `Denied by rule ${v.rule}` : 'denied by permission rules');
  }
  return null;
}

// Shared permission gate for EVERY tool call, built-in and external MCP (mcp__<server>__<tool>):
// permissions.deny rules, plan lock, org policy, then approval (ask/auto/plan review).
// Returns { ok: true } to proceed or { ok: false, result, reason }: result is the tool result for the model.
async function gateToolCall(name, args, ctx) {
  ctx = ctx || {};
  // A PreToolUse hook "ask" already prompted for this exact call (beforeTool marks the args): no second prompt.
  // Deny rules, locks and org policy below still run.
  // Only an args object the loop itself marked (a private WeakSet) skips the prompt; a model-written "__approved" key means nothing.
  const approveTool = (args && typeof args === 'object' && PRE_APPROVED.has(args)) ? null : ctx.approveTool;
  if (typeof ctx.checkDeny === 'function') {
    const why = denyReason(await ctx.checkDeny(name, args || {}))
      || (SHELL_ALIASES.has(name) && args && args.command ? denyReason(await ctx.checkDeny('Bash', { command: String(args.command) })) : '');
    if (why) { const result = { content: `Blocked: ${name} — ${why}.`, isError: true, denied: true }; return { ok: false, result, reason: result.content }; }
  }
  // Phase 10: tool groups the organisation switched off (signed licence, electron/org-policy.js).
  {
    let blocked = '';
    try { blocked = require('./org-policy').blockedTool(name, args); } catch (_) { blocked = ''; }
    if (blocked) { const result = { content: blocked, isError: true, denied: true, policy: true }; return { ok: false, result, reason: result.content }; }
  }

  // B8 Claude Code mode: isMutatingTool is defined at module level.
  // A read of a key or token store (~/.ssh, ~/.aws, private keys, saved browser passwords) asks
  // like a write does, so Auto mode reviews it (plan item 26; reads used to skip approval entirely).
  const readsSecretStore = (n, a) => {
    if (isMutatingTool(n)) return false;
    try { return require('./auto-review').ruleStage(n, a || {}, { cwd: ctx.cwd || process.cwd() }).category === 'credentials'; } catch (_) { return false; }
  };
  if (approveTool && (isMutatingTool(name) || readsSecretStore(name, args))) {
    const verdict = await approveTool(name, args);
    const ok = typeof verdict === 'boolean' ? verdict : !!(verdict && (verdict.allow ?? verdict.approved));
    if (!ok) {
      const fb = verdict && typeof verdict === 'object' && verdict.feedback ? String(verdict.feedback).trim() : '';
      const msg = fb
        ? `User declined this tool call (${name}) with guidance: ${fb}`
        : `Blocked: permission not granted for ${name} (denied or disallowed in the current permission mode).`;
      { const result = { content: msg, isError: true, denied: true, feedback: fb || undefined }; return { ok: false, result, reason: result.content }; }
    }
  }
  return { ok: true };
}

async function runToolInner(name, args, ctx) {
  // A provider that mangled the tool arguments used to look like a generic
  // "Unknown tool"/"path required" error, which made models give up and fall
  // back to bash heredocs. Tell them exactly what went wrong so they retry
  // with clean JSON.
  if (args && args._parse_error) {
    return {
      content: `Error: could not parse arguments for ${name}: ${args._parse_error}. Re-send the call with a single valid JSON object of arguments (no wrapping string, no arrays). Raw: ${String(args._raw == null ? '' : args._raw).slice(0, 300)}`,
      isError: true,
    };
  }
  const { shell, askUser, runSubagent, exitPlanMode, mcpListResources, mcpReadResource, setCwd, listAgents, stopTask, sendUserMessage, setGoal, createArtifact, requestSecret, approveTool } = ctx;

  {
    const gate = await gateToolCall(name, args, ctx);
    if (!gate.ok) return gate.result;
  }

  // Special tools handled via context
  if (name === 'Task' || name === 'Agent') {
    if (!runSubagent) return 'Sub-agents unavailable (no subagent runner).';
    // Example's AgentInput.run_in_background: the agent keeps working after the
    // tool call returns, and the model polls it with TaskOutput / stops it with
    // TaskStop. Same job registry as background shells and monitors.
    if (args && args.run_in_background) {
      const label = args.description || args.name || 'sub-agent';
      const agentsDir = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'agents');
      try { fs.mkdirSync(agentsDir, { recursive: true }); } catch (_) {}
      const emitFn = typeof ctx.emit === 'function' ? ctx.emit : (() => {});
      let jobRef = null;
      let outputFile = '';
      const job = bg.startAgent({
        label,
        description: args.description,
        model: args.model || args.tier || null,
        owner: jobOwner(ctx),
        // TaskStop aborts the signal; runSubagent honours args.signal as an
        // extra parent signal.
        run: async (signal) => {
          await Promise.resolve();
          const id = jobRef ? jobRef.id : ('bg_' + Date.now().toString(36));
          outputFile = outputFile || path.join(agentsDir, `${id}.txt`);
          try {
            const res = await runSubagent({ ...args, run_in_background: false, signal });
            const outText = res == null ? '(completed with no text output)' : String(res);
            try { fs.writeFileSync(outputFile, outText, 'utf8'); } catch (_) {}
            emitFn({ type: 'subagent', id, name: label, status: 'done', role: 'worker', background: true });
            emitFn({ type: 'notice', text: `Background agent "${label}" (${id}) finished.` });
            return outText;
          } catch (e) {
            const errText = 'Error: ' + (e && e.message ? e.message : String(e));
            try { fs.writeFileSync(outputFile, errText, 'utf8'); } catch (_) {}
            emitFn({ type: 'subagent', id, name: label, status: 'error', role: 'worker', background: true });
            throw e;
          }
        },
      });
      jobRef = job;
      outputFile = path.join(agentsDir, `${job.id}.txt`);
      job.outputFile = outputFile;
      // Its result comes back to this chat as a turn (task-notify.js) unless TaskOutput read it first.
      require('./task-notify').watch(job, { label, emit: emitFn });
      emitFn({ type: 'subagent', id: job.id, name: label, status: 'started', role: 'worker', background: true });
      return `Started background agent "${label}" (${job.id}). output_file: ${outputFile}\nIts result comes back to this chat as a message when it finishes, so do not wait or poll for it: continue with other work or end your turn. To read it earlier: TaskOutput({task_id:"${job.id}"}); to stop it: TaskStop({task_id:"${job.id}"}).`;
    }
    const subOut = await withTimeout(runSubagent({ ...args, signal: ctx.signal }), toolTimeoutMs(name, args), name, ctx.signal, ctx._toolAbort);
    return (subOut == null || subOut === '') ? '(sub-agent completed with no text output)' : subOut;
  }
  if (name === 'Swarm') {
    if (!ctx.runAgent) return 'Swarm unavailable (no agent runner wired).';
    // Resume a stopped swarm from its saved plan (swarm-state.js): finished work is kept.
    const resumeState = args.resume ? require('./swarm-state').load(String(args.resume)) : null;
    if (args.resume && !resumeState) return `No saved Swarm run "${args.resume}" to resume.`;
    const goal = args.goal || args.objective || args.task || (resumeState && resumeState.goal) || '';
    if (!goal) return 'Error: goal required.';
    let explicitTasks = Array.isArray(args.tasks) ? args.tasks
      : (Array.isArray(args.subtasks) ? args.subtasks : undefined);
    if (!explicitTasks && typeof (args.tasks || args.subtasks) === 'string') {
      try {
        const parsedTasks = JSON.parse(String(args.tasks || args.subtasks));
        if (Array.isArray(parsedTasks)) explicitTasks = parsedTasks;
      } catch (_) {}
    }
    try {
      const swarmOpts = {
        runAgent: ctx.runAgent,
        provider: ctx.provider,
        orchestrator: ctx.orchestrator,
        supervisor: ctx.swarmSupervisor || undefined,
        steer: ctx.steer || null,
        autoRouterConfig: ctx.autoRouterConfig || null,
        emit: ctx.emit || (() => {}),
        tasks: explicitTasks && explicitTasks.length ? explicitTasks : undefined,
        concurrency: Math.min(Number(args.concurrency) || 4, 8),
        maxTasks: Number(args.maxTasks) || undefined, // undefined: sized to the goal (swarm.planBudget)
        signal: ctx.signal,
        poolOrchestrator: ctx.poolOrchestrator,
        depth: ctx.depth,
        permissionMode: ctx.permissionMode,
        worktreeIsolation: args.isolation || args.worktreeIsolation || undefined,
        critique: args.critique !== false,
        allowTrivialFastPath: true,
        filterConnectedCli: true,
        cwd: args.cwd || ctx.cwd,
        maxSteps: Number(args.maxSteps) || 0,
        // Lets the supervisor give each worker only the tools its subtask needs.
        mcpTools: Array.isArray(ctx.extraTools) ? ctx.extraTools : [],
        builtinToolNames: toolDefinitions.map((t) => t.name),
        // Workers' changes land uncommitted unless the user opted in.
        swarmAutoCommit: (() => { try { return require('./store').getFeatures().swarmAutoCommit === true; } catch (_) { return false; } })(),
        // Settings › Orchestrator & Swarm › Swarm budget (0 = no limit); a tool call may tighten it.
        budget: (() => {
          let f = {}; try { f = require('./store').getFeatures() || {}; } catch (_) {}
          // The model may only tighten the user's limits (swarm-cost.tightenLimit), never raise or lift them.
          const tl = require('./swarm-cost').tightenLimit;
          return { tokens: tl(f.swarmBudgetTokens, args.budgetTokens), minutes: tl(f.swarmBudgetMinutes, args.budgetMinutes), usd: tl(f.swarmBudgetUsd, args.budgetUsd) };
        })(),
        ...(resumeState ? { resume: resumeState, resumeTasks: Array.isArray(args.resumeTasks) ? args.resumeTasks.map(String) : undefined, tasks: undefined, cwd: resumeState.cwd || args.cwd || ctx.cwd } : {}),      };
      // Saved with the run's state: a resume after an app restart runs in this chat with its tools (swarm-resume.js).
      swarmOpts.chat = require('./swarm-state').chatInfo({ convId: ctx.convId, title: ctx.chatTitle, provider: ctx.provider, swarm: ctx.swarmOn === true, permissionMode: ctx.permissionMode })
        || (resumeState && resumeState.chat) || null;
      // The board's Resume for a swarm that is no longer running uses this chat's
      // models and tools (swarm-control.js); a fresh signal, the chat's turn is over by then.
      try {
        // Keyed by this chat: Resume on another chat's board never runs with this chat's provider and tools.
        const swarmControlMod = require('./swarm-control');
        if (swarmOpts.chat && swarmOpts.chat.convId) {
          swarmControlMod.setLauncher((state, o = {}) => swarm.swarm(String(state.goal || goal), {
            ...swarmOpts, tasks: undefined, preset: undefined, steer: null, resume: state, resumeTasks: o.onlyTasks, cwd: state.cwd || swarmOpts.cwd,
            emit: typeof o.emit === 'function' ? o.emit : () => {}, signal: o.signal, allowTrivialFastPath: false,
            // The swarm's saved budget may only be tightened by the current one, never loosened.
            budget: (() => { const sb = (state.opts && state.opts.budget) || {}; const cb = swarmOpts.budget || {}; const tl = require('./swarm-cost').tightenLimit; return { tokens: tl(sb.tokens, cb.tokens), minutes: tl(sb.minutes, cb.minutes), usd: tl(sb.usd, cb.usd) }; })(),
            // The stricter of the permission mode the swarm was saved with and this chat's current one.
            permissionMode: swarmControlMod.stricterPermissionMode(state.chat && state.chat.mode && state.chat.mode.permissions, swarmOpts.permissionMode),
          }), swarmOpts.chat.convId);
        }
      } catch (_) {}
      if (args.preset) {
        const pre = await withIdleTimeout((touch) => {
          const emitOut = swarmOpts.emit;
          return require('./swarm-presets').run(String(args.preset), String(goal), { ...swarmOpts, emit: (e) => { touch(); return emitOut(e); } }, {
            profile: args.profile, experiments: args.experiments, folder: swarmOpts.cwd,
            n: args.n, models: Array.isArray(args.models) ? args.models : undefined, apply: args.apply,
          });
        }, SWARM_IDLE_MS, name, ctx.signal, ctx._toolAbort);
        if (pre && pre.timedOut) return pre;
        if (pre && pre.ok === false && pre.refused) return `SWARM PRESET ${pre.preset} NOT STARTED\n\n${pre.text}`;
        return `SWARM PRESET ${pre.preset} COMPLETE\n\n${pre.text}`;
      }
      const out = await withIdleTimeout((touch) => {
        const emitOut = swarmOpts.emit;
        return swarm.swarm(String(goal), { ...swarmOpts, emit: (e) => { touch(); return emitOut(e); } });
      }, SWARM_IDLE_MS, name, ctx.signal, ctx._toolAbort);
      if (out && out.timedOut) return out;
      const table = out.results
        .map((r) => `- ${r.title} — ${r.tier} · ${r.model || 'model'} · ${r.status} (${r.ms}ms)`)
        .join('\n');
      // The board is how workers coordinated; a short tail of it is the cheapest
      // way for the lead to see who handed off what (and who needed a re-brief).
      const posts = Array.isArray(out.board) ? out.board : [];
      const feed = posts.length
        ? `\n\nBOARD (${posts.length} messages)\n` + posts.slice(-12)
          .map((m) => `- #${m.seq} ${m.from}${m.to ? ' → @' + m.to : ''}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 160)}`)
          .join('\n')
        : '';
      const textOut = `SWARM COMPLETE — ${out.results.length} agents, supervisor ${out.supervisor.model}, ${Math.round(out.ms / 1000)}s\n\nROSTER\n${table}${feed}\n\nFINAL ANSWER\n${out.answer}`;
      if (out.usage && typeof ctx.emit === 'function') {
        ctx.emit({ type: 'usage', subrun: true, usage: out.usage, model: out.supervisor.model });
      }
      return textOut;
    } catch (e) {
      if (ctx.signal && ctx.signal.aborted) throw e;
      return 'Swarm error: ' + (e && e.message ? e.message : String(e));
    }
  }
  if (name === 'AskUserQuestion') {
    if (!askUser) return 'Error: interactive questions unavailable.';
    return await askUser(args);
  }
  if (name === 'ExitPlanMode') {
    if (!exitPlanMode) return 'Plan approval unavailable.';
    return await exitPlanMode(args);
  }
  if (name === 'IdeState') {
    return require('./ide/agent-snapshot').format(undefined, { section: args && args.section, lines: args && args.lines });
  }
  if (name === 'IdeDebug') {
    return await withTimeout(require('./ide/agent-debug').runDebug(args || {}, { cwd: ctx.cwd }), 45000, name, ctx.signal, ctx._toolAbort);
  }
  if (name === 'IdeProcesses') {
    return await require('./ide/agent-debug').listProcesses(args || {});
  }
  if (name === 'NotepadRead') {
    return require('./notepads').toolRead(args || {}, { cwd: ctx.cwd || '' });
  }
  if (name === 'verify_ui') {
    return await withTimeout(require('./verify-ui').verifyUi(args || {}, { cwd: args.cwd || ctx.cwd, provider: ctx.provider, signal: ctx.signal }), 180000, name, ctx.signal, ctx._toolAbort);
  }
  if (name === 'preview_deploy') {
    const r = await withTimeout(require('./preview-deploy').previewDeploy(args || {}, { cwd: ctx.cwd, signal: ctx.signal }), 900000, name, ctx.signal, ctx._toolAbort);
    return String((r && r.text) || 'The deploy returned nothing.');
  }
  if (name === 'KillShell') {
    const id = args.shell_id || args.task_id || args.id;
    // Hunt 60 r22: only this chat's background jobs (or ones with no owner): another chat's id is not found here.
    if (bg && id && bg.getJob(id, jobOwner(ctx).convId)) {
      const ok = bg.stopJob(id, jobOwner(ctx).convId);
      return ok ? `Killed background shell ${id}.` : `Could not kill background shell ${id}.`;
    }
    // A job id that belongs to another chat never falls through to the shell manager either.
    if (bg && id && bg.getJob(id)) return `No shell with id "${id}".`;
    if (!shell) return 'Error: no shell manager.';
    return shell.kill(id) ? `Killed shell ${id}.` : `No shell with id "${id}".`;
  }
  if (name === 'ListMcpResources') {
    if (!mcpListResources) return 'No MCP resources available.';
    return await mcpListResources(args.server);
  }
  if (name === 'ReadMcpResource') {
    if (!mcpReadResource) return 'MCP resource reading unavailable.';
    return await mcpReadResource(args.server, args.uri);
  }
  if (name === 'Cd') {
    const p = args.path || args.dir || '.';
    const newCwd = resolvePath(p, ctx.cwd || process.cwd());
    try {
      if (!fs.statSync(newCwd).isDirectory()) return `Not a directory: ${newCwd}`;
    } catch {
      return `Directory does not exist: ${newCwd}`;
    }
    if (setCwd) setCwd(newCwd);
    return `Changed working directory to ${newCwd}`;
  }
  if (name === 'TaskStop' || name === 'StopTask') {
    const want = args.task_id || args.shell_id || args.id || args.name || args.description || '';
    if (bg && want && bg.getJob(want, jobOwner(ctx).convId)) {
      const ok = bg.stopJob(want, jobOwner(ctx).convId);
      return ok ? `Stopped background task ${want}.` : `Could not stop background task ${want}.`;
    }
    if (!stopTask) return 'Task stopping unavailable.';
    if ((args.task_id || args.shell_id) && !args.name && !args.description) {
      const id = String(args.task_id || args.shell_id);
      // an agent id/exact name is still allowed; anything else is a job id that no longer exists
      const r = stopTask(id);
      return /^Stopped agent/.test(r) ? r : `No running task with id ${id}`;
    }
    return stopTask(args.name || args.description || want);
  }
  if (name === 'ListAgents') {
    if (!listAgents) return '(no agents running)';
    return listAgents();
  }
  if (name === 'SendUserMessage') {
    const text = args.message || args.text || args.content || '';
    if (sendUserMessage) sendUserMessage(text);
    return 'Message sent to user.';
  }
  if (name === 'SetGoal') {
    const goal = args.goal || args.text || '';
    if (setGoal) setGoal(goal);
    return 'Goal updated.';
  }
  if (name === 'ToolSearch') {
    // Hunt 53: only the tools this session may use are searched (ctx.allowedToolNames from agent-loop: the
    // user's disabled tools and plan mode's exclusions are not in it). Before, every definition matched and
    // the reply said "now active and callable" for tools activateTools then refused.
    const allowed = ctx && ctx.allowedToolNames instanceof Set ? ctx.allowedToolNames : null;
    const defs = allowed ? toolDefinitions.filter((t) => allowed.has(t.name)) : toolDefinitions;
    const query = String((args && (args.query || args.q)) || '');
    const top = require('./tool-surface').searchTools(defs, query);
    let unavailable = [];
    if (allowed && /^select:/i.test(query.trim())) {
      const have = new Set(top.map((t) => String(t.name).toLowerCase()));
      unavailable = query.trim().slice(7).split(',').map((s) => s.trim()).filter((s) => s && !have.has(s.toLowerCase()) && toolDefinitions.some((t) => String(t.name).toLowerCase() === s.toLowerCase()));
    }
    const notAvailable = unavailable.length ? `\nNot available in this session (disabled or excluded by the current mode): ${unavailable.join(', ')}.` : '';
    if (!top.length) return '(no matching tools). An MCP server\'s tools are not searched here: use find_mcp_tools when it is offered, or call mcp__<server>__<tool> by its exact name.' + notAvailable; // 46g round 8: a model looking for an MCP tool here hit a dead end
    if (typeof ctx.activateTools === 'function') {
      try { ctx.activateTools(top.map((t) => t.name)); } catch (_) {}
    }
    return 'TOOLS (now active and callable):\n' + top.map((t) => `- ${t.name}: ${t.description}\n  parameters: ${JSON.stringify(t.parameters || {})}`).join('\n') + notAvailable;
  }
  if (name === 'CreateCustomTool') {
    try {
      const spec = customtools.saveTool(args, { toolDefinitions, executorsByTool, executors });
      if (typeof ctx.activateTools === 'function') {
        try { ctx.activateTools([spec.name]); } catch (_) {}
      }
      return ctx && ctx.viaBridge
        ? `Created custom tool "${spec.name}" (${spec.runtime}). Call it now with RunCustomTool {"name":"${spec.name}","args":{...}}; it also appears as its own tool from the next session.`
        : `Created and activated custom tool "${spec.name}" (${spec.runtime}). You can call ${spec.name} directly on the next step.`;
    } catch (e) {
      return { content: 'Error creating custom tool: ' + e.message, isError: true };
    }
  }
  if (name === 'RunCustomTool') {
    const target = String((args && args.name) || '').trim();
    const spec = customtools.listTools().find((t) => t.name === target);
    if (!spec) return { content: `No custom tool "${target}". ListCustomTools shows the saved ones.`, isError: true };
    return customtools.makeExecutor(spec)((args && typeof args.args === 'object' && args.args) || {}, { cwd: ctx.cwd, signal: ctx.signal });
  }
  if (name === 'ListCustomTools') {
    const list = customtools.listTools();
    return list.length
      ? 'CUSTOM TOOLS:\n' + list.map((t) => `- ${t.name} [${t.runtime}]: ${t.description}`).join('\n')
      : '(no custom tools registered)';
  }
  if (name === 'DeleteCustomTool') {
    const r = customtools.deleteTool(args && args.name, { toolDefinitions, executorsByTool, executors });
    return r.ok ? (r.deleted ? `Deleted custom tool "${r.name}".` : `No custom tool "${r.name}" found.`) : { content: 'Error: ' + r.error, isError: true };
  }
  if (name === 'Artifact') {
    if (!createArtifact) return 'Artifact creation unavailable.';
    return createArtifact(args);
  }
  if (name === 'mcp__secrets__request_secret') {
    if (!requestSecret) return 'No secrets store configured. Ask the user to provide the secret directly.';
    return await requestSecret(args.name || '');
  }

  // ---- Example-parity tools (parity.js owns LS/Search/task board/teams/
  // Workflow/plan mode/worktrees/Mcp/cron/monitor/notify/etc). Returns null
  // when the name is not one of ours, so normal dispatch continues.
  {
    const handled = await parity.handle(name, args, ctx);
    if (handled != null) return handled;
  }

  // ---- Virtual terminal MCP namespace (mirrors Claude Code's mcp__terminal__*) ----
  if (name === 'mcp__terminal__list_terminal_tabs') {
    if (!shell) return 'No shell manager available.';
    const tabs = await shell.list();
    return tabs.length ? 'TERMINAL TABS:\n' + tabs.map((t) => `- ${t.id} [${t.running ? 'running' : 'exited'}] (${t.cwd})`).join('\n') : '(no terminal tabs)';
  }
  if (name === 'mcp__terminal__open_terminal_tab') {
    if (!shell) return 'No shell manager available.';
    const t = shell.start({ cwd: resolveDir(args.cwd || ctx.cwd) });
    return `Opened terminal tab "${t.id}" in ${t.cwd}.`;
  }
  if (name === 'mcp__terminal__read_terminal') {
    if (!shell) return 'No shell manager available.';
    const id = args.terminal_id || args.id;
    const out = shell.read(id);
    return out || '(no output)';
  }
  if (name === 'mcp__terminal__run_in_terminal') {
    if (!shell) return 'No shell manager available.';
    const id = args.terminal_id || args.id;
    try {
      const rawT = Number(args.timeout) || 60;
      const timeoutMs = rawT >= 1000 ? Math.min(rawT, 120000) : Math.min(rawT, 120) * 1000;
      const out = await shell.run(id, args.command, { timeoutMs });
      return out;
    } catch (e) {
      return 'Terminal error: ' + e.message;
    }
  }
  if (name === 'mcp__terminal__stop_terminal_tab') {
    if (!shell) return 'No shell manager available.';
    const id = args.terminal_id || args.id;
    return shell.kill(id) ? `Stopped terminal tab "${id}".` : `No terminal tab with id "${id}".`;
  }

  // ---- Visualize (charts) ----
  if (name === 'mcp__visualize__visualize') {
    const chart = visualize.render(args);
    const rawTitle = String(chart.title || 'chart').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'chart';
    const artName = args && args.path
      ? String(args.path)
      : path.join('.autobot', 'artifacts', `${rawTitle}.svg`);
    let savedMsg = '';
    if (createArtifact) {
      const r = createArtifact({ name: artName, language: 'svg', content: chart.svg });
      if (typeof r === 'string' && r.trim()) savedMsg = ` ${r}`;
    } else if (ctx.cwd) {
      // Same rule as an Artifact (agent-loop resolveArtifactTarget): a path that leaves the project folder
      // lands in <project>/.autobot/artifacts/, and the write sandbox still decides (5 Dec 2026 audit).
      const dir = path.resolve(expandPath(ctx.cwd));
      let outFp = path.resolve(dir, artName.replace(/\\/g, '/').replace(/^\/+/, ''));
      if (!require('./safe-path').isInside(dir, outFp)) {
        const base = path.basename(artName.replace(/\\/g, '/'));
        outFp = path.join(dir, '.autobot', 'artifacts', !base || base.startsWith('.') ? `${rawTitle}.svg` : base);
      }
      const wr = sandbox.isWriteAllowed(outFp);
      if (wr !== true) return `Rendered ${chart.type} chart "${chart.title}" but did not save it: ${wr.reason}`;
      fs.mkdirSync(path.dirname(outFp), { recursive: true });
      fs.writeFileSync(outFp, chart.svg, 'utf8');
      try { require('./debug-logger').ensureWorkspaceGitignore(dir); } catch (_) {}
      savedMsg = ` Saved to ${outFp}.`;
    }
    return `Rendered ${chart.type} chart "${chart.title}" as an SVG artifact (${chart.svg.length} chars).${savedMsg}`;
  }

  // ---- Cowork orchestration (needs agent runner + provider) ----
  if (name === 'mcp__cowork__register_worker') {
    if (!ctx.runAgent) return 'Cowork unavailable (no agent runner wired).';
    if (!args.name) return 'Error: worker name required.';
    const w = cowork.registerWorker(args.name, {
      runAgent: ctx.runAgent,
      provider: ctx.provider,
      goal: args.goal || '',
      baseURL: args.baseURL,
      model: args.model,
      apiKey: args.apiKey,
      tier: args.tier,
      supportsTools: args.supportsTools,
      systemPrompt: args.systemPrompt,
    });
    const pin = w.model ? ` pinned to ${w.model} @ ${w.baseURL}` : ' (uses the active provider)';
    return `Registered cowork worker "${args.name}"${pin}${w.tier ? ' [' + w.tier + ' tier]' : ''}.`;
  }
  if (name === 'mcp__cowork__unregister_worker') {
    if (!args.name) return 'Error: worker name required.';
    return cowork.unregisterWorker(args.name)
      ? `Unregistered cowork worker "${args.name}".`
      : `No cowork worker named "${args.name}".`;
  }
  if (name === 'mcp__cowork__list_workers') {
    const ws = cowork.listWorkers();
    return ws.length
      ? 'COWORK WORKERS:\n' + ws.map((w) => `- ${w.name} [${w.status}]${w.model ? ' ' + w.model + ' @ ' + w.baseURL : ''}${w.goal ? ' goal="' + w.goal + '"' : ''}`).join('\n')
      : '(no cowork workers registered)';
  }
  if (name === 'mcp__cowork__orchestrate') {
    if (!ctx.runAgent) return 'Cowork unavailable (no agent runner wired).';
    const hasTasks = Array.isArray(args.tasks) && args.tasks.length;
    if (!args.goal && !hasTasks) return 'Error: goal (or tasks) required.';
    const results = await cowork.orchestrate(args.goal || '', args.workers, {
      runAgent: ctx.runAgent,
      provider: ctx.provider,
      orchestrator: ctx.orchestrator,
      poolOrchestrator: ctx.poolOrchestrator,
      tasks: hasTasks ? args.tasks : undefined,
      concurrency: Number(args.concurrency) || 4,
      maxSteps: Number(args.maxSteps) || 0,
      emit: ctx.emit,
      signal: ctx.signal,
    });
    const lines = results.map((r) => {
      const who = r.provider ? `${r.title || r.name} (${r.provider.model} @ ${r.provider.baseURL})` : (r.title || r.name);
      return `--- ${who} [${r.tier || 'n/a'}${r.status ? ', ' + r.status : ''}${r.ms != null ? ', ' + r.ms + 'ms' : ''}] ---\n${r.result}`;
    });
    return 'ORCHESTRATION RESULTS:\n' + lines.join('\n\n') + '\n\n(JSON)\n' + JSON.stringify(results, null, 2);
  }

  // ---- CCD (cloud cowork daemon) ----
  if (name === 'mcp__ccd_submit') {
    const e = cowork.ccdSubmit(args.task || args.goal || '');
    return `CCD task queued (id=${e.id}).`;
  }
  if (name === 'mcp__ccd_list') {
    const q = cowork.ccdList();
    return q.length
      ? 'CCD QUEUE:\n' + q.map((t) => `- [${t.id}] ${t.status}: ${t.task}`).join('\n')
      : '(CCD queue empty)';
  }

  // ---- Bot bridges ----
  if (name === 'mcp__botbridge__start') {
    const r = await cowork.startBridge(Number(args.port) || 0);
    return `Bot bridge running at ${r.url}${r.alreadyRunning ? ' (already running)' : ''}. Callers must send the header x-akron-token: ${r.token} (web pages are refused).`;
  }
  if (name === 'mcp__botbridge__register') {
    if (!ctx.runAgent) return 'Bot bridge requires an agent runner.';
    if (!args.route) return 'Error: route required.';
    cowork.registerBridge(args.route, args.method, async ({ body }) => {
      const msg = (body && (body.message || body.text || body.prompt)) || JSON.stringify(body || {});
      // Each request gets its own signal (hunt 44): the registering turn's signal is aborted once that turn
      // ends, which made every later bridge request fail at once. The request is stopped when the bridge
      // is stopped, or after 30 minutes.
      const reqAc = new AbortController();
      const stopReq = () => { try { reqAc.abort(); } catch (_) {} };
      const deadline = setTimeout(stopReq, 30 * 60 * 1000);
      const watch = setInterval(() => { try { if (!cowork.bridgePort()) stopReq(); } catch (_) {} }, 2000);
      if (deadline.unref) deadline.unref();
      if (watch.unref) watch.unref();
      try {
        const out = await ctx.runAgent({
          messages: [{ role: 'user', content: String(msg) }],
          maxSteps: 40,
          signal: reqAc.signal,
          emit: (evt) => {
            if (!evt || evt.type === 'done' || evt.type === 'complete') return;
            if (typeof ctx.emit === 'function') ctx.emit({ ...evt, subagent: `bridge:${args.route}` });
          },
        });
        const last = [...(out || [])].reverse().find((m) => m && m.role === 'assistant' && m.content);
        return { reply: last ? last.content : '(bot completed)' };
      } finally {
        clearTimeout(deadline);
        clearInterval(watch);
      }
    });
    return `Registered bot bridge route ${(args.method || 'POST').toUpperCase()} ${args.route}.`;
  }
  if (name === 'mcp__bots__send') {
    const bot = args.bot || args.channel || 'user';
    const text = args.message || args.text || '';
    if (sendUserMessage) sendUserMessage(`${bot && bot !== 'user' ? '[' + bot + '] ' : ''}${text}`);
    return `Message sent to ${bot}.`;
  }

  if (name === 'ext_browser') {
    // The whole call (preflight asks included) runs under the tool deadline; when it passes, ctx.signal aborts so a
    // late "Yes" on a card never runs the action (re-hunt 11).
    return await withTimeout((async () => {
    try {
      const bridge = require('./extbridge');
      const action = String((args && (args.action || args.tool)) || '').trim();
      if (!action) return { content: 'ext_browser requires `action` (e.g. list_tabs, open_tab, close_tab, navigate, read_page, read_text, click, type, execute_javascript, screenshot, sidepanel_send).', isError: true };
      const { action: _a, tool: _t, tabId: rawTab, args: nested, cwd: _c, ...rest } = args || {};
      const mergedArgs = { ...(nested && typeof nested === 'object' ? nested : {}), ...rest };
      const rawCandTab = rawTab !== undefined ? rawTab : mergedArgs.tabId;
      const numTab = Number(rawCandTab);
      const tabId = (rawCandTab !== undefined && rawCandTab !== null && rawCandTab !== '' && Number.isInteger(numTab) && numTab > 0)
        ? numTab
        : undefined;
      if (action === 'execute_javascript' || action === 'javascript_tool') {
        const jsSrc = mergedArgs.code ?? mergedArgs.expression ?? mergedArgs.script;
        if (jsSrc != null && String(jsSrc).trim()) mergedArgs.code = String(jsSrc);
      }
      if (tabId !== undefined && mergedArgs.tabId === undefined) mergedArgs.tabId = tabId;
      // Same guards as the in-app pane (re-hunt 10): no vault value in a navigation URL, the user approves page
      // scripts while a vault value sits in the browser, and the final pay action on a checkout page asks the user.
      const askCtx = { askUser: ctx.askUser, signal: ctx.signal, interactive: ctx.interactive, nonInteractive: ctx.nonInteractive, scheduled: ctx.scheduled, headless: ctx.headless };
      const bx = require('./tools/browser-executors');
      let out;
      if (action === 'browser_batch' && Array.isArray(mergedArgs.actions)) {
        // One step at a time, each checked right before it runs against the page as it is then.
        const br = await bx.runExtBatch(mergedArgs, tabId, askCtx, { callTool: bridge.callTool });
        if (br.blocked) {
          let partial = '';
          try { partial = JSON.stringify(br.results || []); partial = require('./browser-bot-v2').scrubVaultValues(partial, { key: 'ext' }); } catch (_) {}
          return { content: br.blocked + (br.results && br.results.length ? `\nSteps already done: ${partial}` : ''), isError: true };
        }
        out = br.results;
      } else {
        const blocked = await bx.extBrowserPreflight(action, mergedArgs, tabId, askCtx, { callTool: bridge.callTool });
        if (blocked) return { content: blocked, isError: true };
        if (bx.isStopped(askCtx)) return { content: 'BLOCKED: the tool timed out or the run was stopped before this action ran, so it was not done.', isError: true };
        out = await bridge.callTool(action, mergedArgs, tabId);
      }
      // Values the vault filled into a page never come back to the model (re-hunt 9; every action's result, not only JS).
      if (action !== 'screenshot') {
        try { out = require('./browser-bot-v2').scrubVaultValues(out, { key: 'ext' }); } catch (_) {}
      }
      if (action === 'screenshot') {
        const rawDataUrl = (out && typeof out === 'object' && (out.dataUrl || out.imageDataUrl || out.data_url || out.screenshot || out.image))
          || (typeof out === 'string' && out.startsWith('data:image/') ? out : '');
        const rawB64 = !rawDataUrl && out && typeof out === 'object' ? (out.base64 || out.data || '') : '';
        const b64Match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s.exec(String(rawDataUrl || ''));
        const b64Data = b64Match ? b64Match[2] : (typeof rawB64 === 'string' ? rawB64.replace(/\s+/g, '') : '');
        if (b64Data) {
          const buf = Buffer.from(b64Data, 'base64');
          const mime = b64Match ? b64Match[1] : 'image/png';
          const ext = /jpeg|jpg/i.test(mime) ? 'jpg' : (/webp/i.test(mime) ? 'webp' : 'png');
          const savedPath = mergedArgs.path
            ? resolvePath(mergedArgs.path, ctx.cwd)
            : path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'media-cache', `ext-screenshot-${Date.now()}.${ext}`);
          // The same check as Write: `path` could name any file, the credential stores included (hunt 61).
          const we = sandbox.isWriteAllowed(savedPath);
          if (we !== true) return { content: 'Error: ' + we.reason, isError: true };
          fs.mkdirSync(path.dirname(savedPath), { recursive: true });
          fs.writeFileSync(savedPath, buf);
          let width = (out && typeof out === 'object' && Number(out.width)) || 0;
          let height = (out && typeof out === 'object' && Number(out.height)) || 0;
          if (!width && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
            width = buf.readUInt32BE(16);
            height = buf.readUInt32BE(20);
          }
          const dataUrl = b64Match ? rawDataUrl : `data:${mime};base64,${b64Data}`;
          if (typeof ctx.emit === 'function') {
            try {
              ctx.emit({
                type: 'mediaArtifact',
                kind: 'image',
                files: [savedPath],
                cachePath: savedPath,
                previewDataUrl: dataUrl,
                width,
                height,
                format: ext,
              });
            } catch (_) {}
          }
          return {
            content: JSON.stringify({
              ok: true,
              path: savedPath,
              width,
              height,
              tabId: tabId != null ? tabId : (out && out.tabId != null ? out.tabId : null),
              summary: `Screenshot saved to ${savedPath}`,
            }, null, 2),
            imageDataUrl: dataUrl,
          };
        }
      }
      const textOut = (out && typeof out === 'object' && typeof out.text === 'string')
        ? out.text
        : (typeof out === 'string' ? out : JSON.stringify(out, null, 2));
      if (/^(read_|find|list_tabs|execute_javascript|get_|wait_for|snapshot)/.test(action)) {
        return untrusted.wrapUntrusted(textOut, { source: `ChromeBot:${action}` });
      }
      return textOut;
    } catch (e) {
      let emsg = String((e && e.message) || e);
      try { emsg = require('./browser-bot-v2').scrubVaultValues(emsg, { key: 'ext' }); } catch (_) {}
      return { content: 'External browser error: ' + emsg, isError: true };
    }
    })(), toolTimeoutMs(name, args), name, ctx.signal, ctx._toolAbort);
  }

  if (name === 'rea') {
    const reaMod = require('./rea');
    const getReaClient = () => {
      if (ctx.mcpClient) return ctx.mcpClient;
      if (!runTool._fallbackReaClient) {
        const { MCPClient } = require('./mcp');
        runTool._fallbackReaClient = new MCPClient();
      }
      return runTool._fallbackReaClient;
    };
    const a = args || {};
    const inferredAction = a.action
      || (a.tool ? 'call' : (a.query || a.q ? 'search' : (a.command || a.args ? 'cli' : 'status')));
    try {
      if (inferredAction === 'status') {
        const client = getReaClient();
        try { await reaMod.ensureConnected(client); } catch (_) {}
        return JSON.stringify(reaMod.status(client), null, 2);
      }
      if (inferredAction === 'doctor') {
        const d = await reaMod.doctor(getReaClient(), { cwd: a.cwd || ctx.cwd });
        return JSON.stringify(d, null, 2);
      }
      if (inferredAction === 'search') {
        const client = getReaClient();
        const { total, hits } = await reaMod.searchReaTools(client, a.query || a.q || '', 10);
        if (typeof ctx.activateTools === 'function' && hits.length) {
          try {
            // Register matches cleanly into ctx.activateTools when caller has mcp__* defs loaded;
            // either way the model can call them via rea(action="call") or direct mcp__rea__* when deferred.
            ctx.activateTools(hits.map((h) => h.name));
          } catch (_) {}
        }
        if (!hits.length) return `REA (${total} tools loaded): no tool matched ${JSON.stringify(a.query || '')}. Try another keyword or call rea(action="cli", command=[...]).`;
        return `REA (${total} tools loaded) matching ${JSON.stringify(a.query || '')} — invoke via rea(action="call", tool="<name>", arguments={...}) or directly as mcp__rea__<name>:\n`
          + hits.map((h) => `\n### ${h.name.replace(/^mcp__rea__/, '')} (${h.name})\n${h.description}\n${JSON.stringify(h.inputSchema)}`).join('\n');
      }
      if (inferredAction === 'call') {
        const toolName = String(a.tool || a.name || '').trim();
        if (!toolName) return { content: 'rea action="call" requires `tool` (e.g. "analyze_javascript_application", "open_binary", "inspect_artifact", "audit_release_exposure", "decompile").', isError: true };
        const { action: _a, tool: _t, arguments: callArgs, args: legacyArgs, cwd: _c, query: _q, command: _cmd, ...rest } = a;
        const merged = { ...(legacyArgs && typeof legacyArgs === 'object' ? legacyArgs : {}), ...(callArgs && typeof callArgs === 'object' ? callArgs : {}), ...rest };
        const out = await reaMod.callReaTool(getReaClient(), toolName, merged);
        if (out && typeof out === 'object' && out.isError) return { content: String(out.content || 'The REA tool failed.'), isError: true }; // an MCP tool error stays an error
        return typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      }
      if (inferredAction === 'cli') {
        const rawCmd = a.command !== undefined ? a.command : a.args;
        if (!rawCmd || (Array.isArray(rawCmd) && !rawCmd.length)) {
          return { content: 'rea action="cli" requires `command` (array or string, e.g. ["analyze-javascript-application", "/abs/path", "--json"]).', isError: true };
        }
        const r = await reaMod.runCli(rawCmd, { cwd: a.cwd || ctx.cwd, signal: ctx.signal });
        const text = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
        return r.ok ? (text || '(rea completed with exit 0)') : { content: `REA CLI exit ${r.exitCode}:\n${text}`, isError: true };
      }
      return { content: `Unknown rea action "${inferredAction}". Expected status | search | call | cli | doctor.`, isError: true };
    } catch (e) {
      return { content: 'REA error: ' + String((e && e.message) || e), isError: true };
    }
  }

  const execName = executorsByTool[name] || name;
  const fn = executors[execName];
  if (!fn) return { content: `Unknown tool: ${name}` };
  try {
    let finalArgs = { ...(args || {}) };
    // Last-ditch unwrap: a `_raw` string that still parses to a JSON object.
    if (finalArgs._raw !== undefined && typeof finalArgs._raw === 'string') {
      try {
        const parsed = JSON.parse(finalArgs._raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) finalArgs = { ...parsed };
      } catch { /* leave as-is; the executor's own validation will explain */ }
    }
    if (FILE_TOOLS.has(name) || FILE_TOOLS.has(execName)) {
      normalizeFileArgs(finalArgs);
      if (ctx.readMtimes instanceof Map) finalArgs._readMtimes = ctx.readMtimes;
      if (ctx.allowRichRead) finalArgs._allowRichRead = true;
    }
    if (!finalArgs.cwd && ctx.cwd) finalArgs.cwd = ctx.cwd;
    if (execName === 'notebook_edit') {
      if (ctx.readMtimes instanceof Map) finalArgs._readMtimes = ctx.readMtimes;
      if (typeof ctx.takeCheckpoint === 'function') finalArgs._takeCheckpoint = ctx.takeCheckpoint;
    }
    if (execName === 'apply_patch') {
      if (ctx.readMtimes instanceof Map) finalArgs._readMtimes = ctx.readMtimes;
      if (typeof ctx.takeCheckpoint === 'function') finalArgs._takeCheckpoint = ctx.takeCheckpoint;
    }
    if (execName === 'run_tool_script' || execName === 'scheduled_tasks_create_scheduled_task' || execName === 'scheduled_tasks_update_scheduled_task') finalArgs._ctx = ctx;
    if (!(ctx && ctx.forceLocal) && ['bash', 'read_file', 'write_file', 'edit_file', 'multi_edit', 'glob', 'grep'].includes(execName)) {
      try {
        const environments = require('./environments');
        if (environments.isRemoteActive()) {
          // ctx.cwd is this computer's folder for the run; on the remote host the
          // environment's own folder applies (a /Users/… path does not exist there).
          const remoteArgs = { ...finalArgs };
          if (remoteArgs.cwd === ctx.cwd) delete remoteArgs.cwd;
          // Stop and the tool deadline reach the remote call too: the fetch is aborted / the SSH command killed (hunt 44).
          const remoteOut = await withTimeout(environments.runActiveTool(execName, remoteArgs, { signal: ctx.signal }), toolTimeoutMs(name, finalArgs), name, ctx.signal, ctx._toolAbort);
          return { content: String(remoteOut == null ? '' : remoteOut) };
        }
        // Dev container / WSL (exec-env.js): files stay local, the shell runs inside.
        const execEnv = execName === 'bash' ? require('./exec-env').active() : null;
        if (execEnv) {
          const out = await withTimeout(execEnv.runBash(String(finalArgs.command || ''), finalArgs.cwd || ctx.cwd, { timeout: clampBashTimeout(finalArgs.timeout), signal: ctx.signal }), toolTimeoutMs(name, finalArgs), name, ctx.signal, ctx._toolAbort);
          return { content: String(out == null ? '' : out) };
        }
      } catch (remErr) {
        if (ctx.signal && ctx.signal.aborted) throw remErr; // Stop ends the call like a local tool does
        return { content: 'Remote environment error: ' + (remErr && remErr.message ? remErr.message : String(remErr)), isError: true };
      }
    }
    const content = await withTimeout(fn(finalArgs, { signal: ctx.signal, workspaceCwd: ctx.cwd, cwd: finalArgs.cwd, emit: ctx.emit, currentToolId: ctx.currentToolId, provider: ctx.provider, orchestrator: ctx.orchestrator, askUser: ctx.askUser, interactive: ctx.interactive, nonInteractive: ctx.nonInteractive, scheduled: ctx.scheduled, headless: ctx.headless, convId: ctx.convId, runId: ctx.runId }), toolTimeoutMs(name, finalArgs), name, ctx.signal, ctx._toolAbort);
    if (content && typeof content === 'object' && (content.isError || typeof content.content === 'string')) {
      if (content.isError) {
        try { require('./debug-logger').record('error', 'tool', name, String(content.content || '').slice(0, 600)); } catch (_) {}
      }
      return content;
    }
    return { content: String(content) };
  } catch (e) {
    if (ctx.signal && ctx.signal.aborted) throw e;
    const msg = 'Tool error: ' + (e && e.message ? e.message : String(e));
    try { require('./debug-logger').record('error', 'tool', name, msg.slice(0, 600)); } catch (_) {}
    return { content: msg, isError: true };
  }
}

// Load persisted custom runtime tools (Creator Mode) at startup.
try { customtools.registerAll(toolDefinitions, executorsByTool, executors); } catch (_) {}

module.exports = { wholeChars, boundedOutput, truncate, bundledNodePathEnv, executors, toolDefinitions, runTool, gateToolCall, markPreApproved, isMutatingTool, executorsByTool, SLASH_COMMANDS, toolTimeoutMs, withTimeout, withIdleTimeout, applyEdit, globToRegExp, expandBraces, formatNumbered, resolveTargetPath, pathArgValues, normalizeFileArgs };
