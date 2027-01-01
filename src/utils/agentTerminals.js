// Item 81 (owner, 4 Dec 05:00): "if you open terminal then 4 different terminals with the exact input
// and output will show live, because the terminal and chat belong to that conversation". One live,
// read-only terminal per agent working for a conversation: the chat's own agent, the Supervisor and
// each Swarm worker. It is fed by the same events the chat draws from (useAutobotEventStream), so
// the chat and the terminals always show the same work. The text is kept here, outside React state:
// output arrives many times a second and only an open terminal needs it.

export const AGENT_TERMINAL_MAX = 256 * 1024; // characters kept per agent, to draw a terminal again
const MAX_CONVS = 24; // conversations remembered at once (the oldest is forgotten first)
const COMMAND_TOOLS = new Set(['bash', 'run_command', 'run_terminal_cmd', 'shell', 'exec_command', 'execute_command', 'terminal', 'command']);
const RESULT_MAX = 64000; // a command's output that did not stream (CLI providers send it at the end): shown whole up to 64 KB, then its end

const ESC = '\x1b[';
export const TERM_STYLE = {
  prompt: `${ESC}1;32m`, bold: `${ESC}1m`, dim: `${ESC}2m`, red: `${ESC}31m`, cyan: `${ESC}36m`, yellow: `${ESC}33m`, reset: `${ESC}0m`,
};
const S = TERM_STYLE;

const convs = new Map(); // convKey -> { agents: Map(agentKey -> rec), listeners: Set(fn) }

const crlf = (s) => String(s == null ? '' : s).replace(/\r?\n/g, '\r\n');

export function isCommandTool(name) {
  return COMMAND_TOOLS.has(String(name || '').toLowerCase());
}

/**
 * The terminal an event belongs to: a Swarm worker by its id (the key of its card), another
 * helper or the Supervisor by its name, else the chat's own agent.
 */
export function agentKeyOf(evt) {
  if (!evt || typeof evt !== 'object') return 'main';
  const sub = evt.agentId != null ? String(evt.agentId) : (evt.subagent != null ? String(evt.subagent) : '');
  // A Claude Code sub-agent's calls carry its Agent call's id, which is its card's key.
  return sub || (evt.parentToolUseId ? String(evt.parentToolUseId) : '') || 'main';
}

function convRec(convKey, create) {
  const k = String(convKey || '');
  if (!k) return null;
  let c = convs.get(k);
  if (c) { convs.delete(k); convs.set(k, c); return c; } // most recent last
  if (!create) return null;
  c = { agents: new Map(), listeners: new Set() };
  convs.set(k, c);
  while (convs.size > MAX_CONVS) {
    const oldest = convs.keys().next().value;
    const o = convs.get(oldest);
    if (o && o.listeners.size) { convs.delete(oldest); convs.set(oldest, o); break; } // an open terminal stays
    convs.delete(oldest);
  }
  return c;
}

function agentRec(c, key) {
  let a = c.agents.get(key);
  if (!a) {
    a = { key, text: '', trimmed: 0, atLineStart: true, tools: new Map(), lastToolId: '', updatedAt: Date.now(), startedAt: Date.now() };
    c.agents.set(key, a);
  }
  return a;
}

function write(c, a, s) {
  if (!s) return;
  a.ended = false; // set again by an end line (endLine)
  a.text += s;
  if (a.text.length > AGENT_TERMINAL_MAX) {
    // Keep the newest three quarters, cut at a line so the redraw starts cleanly.
    let cut = a.text.length - Math.floor(AGENT_TERMINAL_MAX * 0.75);
    const nl = a.text.indexOf('\n', cut);
    if (nl > 0 && nl - cut < 4096) cut = nl + 1;
    const mark = a.text.lastIndexOf(AGENT_TABLE_MARK, cut); // never start inside a table's mark
    if (mark >= 0) { const close = a.text.indexOf('\u0007', mark); if (close >= cut) cut = close + 1; }
    a.trimmed += cut;
    a.text = a.text.slice(cut);
  }
  a.atLineStart = /\n$/.test(s);
  a.updatedAt = Date.now();
  for (const fn of c.listeners) { try { fn(a.key, s); } catch (_) {} }
}

// An agent's words are markdown. Its terminal shows them as a terminal program does: **bold** in bold
// and `code` in colour, without the marks; fenced code blocks stay as written (hand test of item 81,
// 4 Dec 13:16: the card read "a count of **5**"). Text arrives in pieces, so marks at a piece's end
// wait for the next piece (or the next event); an open style ends at the end of its line.
// Item 81 F24 (hand test 4 Dec, 13:40): a table in the agent's words showed as its markdown lines
// ("| Helper | Model | Answer |", "|---|---|---|") with ragged columns. Lines that start with "|"
// are held until the table ends (the next other line, a call, the turn's end), then drawn as a
// terminal program draws one: columns padded to line up, the header bold, a dim rule under it and
// "│" between columns, bold and code styled inside cells. Lines that turn out not to be a table
// (no dash row under the first) are written as they came.
// Item 81 F25 (hand test 4 Dec, 13:50): in the side panel's card (about 46 columns) that table was
// wider than the card, so each row wrapped and its last column fell onto the next line. A table is
// kept as a mark in the terminal's text and drawn when the card shows it, at the card's width: as a
// table when it fits, otherwise each row as "Header  value" lines (values wrapped under themselves),
// rows apart by a dim rule. A card that changes width draws its tables again.
const MD_TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const mdCells = (line) => line.replace(/\\\|/g, '\u0002').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim().replace(/\u0002/g, '|'));
// A cell's words as runs of one style each (bold, code, both, none), without the marks.
function mdRuns(t) {
  const runs = []; let cur = ''; let bold = false; let code = false;
  const push = () => { if (cur) runs.push({ text: cur, sgr: (bold ? S.bold : '') + (code ? S.cyan : '') }); cur = ''; };
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '*' && t[i + 1] === '*' && !code) { push(); bold = !bold; i += 1; continue; }
    if (t[i] === '`') { push(); code = !code; continue; }
    cur += t[i];
  }
  push();
  return runs;
}
const runsStyled = (runs) => runs.map((r) => (r.sgr ? r.sgr + r.text + S.reset : r.text)).join('');
function mdInline(t) {
  const runs = mdRuns(t);
  return { runs, text: runs.map((r) => r.text).join(''), styled: runsStyled(runs) };
}
// Runs broken into lines of at most `width` characters, at spaces where it can (a longer word is cut).
function wrapRuns(runs, width) {
  const lines = []; let line = []; let len = 0; let space = null;
  const flush = () => { lines.push(line); line = []; len = 0; };
  for (const r of runs) {
    for (const tok of r.text.split(/( +)/)) {
      if (!tok) continue;
      if (tok[0] === ' ') { if (len) space = { text: tok, sgr: r.sgr }; continue; }
      let word = tok;
      if (len && len + (space ? space.text.length : 0) + word.length > width) { flush(); space = null; }
      if (space && len) { line.push(space); len += space.text.length; }
      space = null;
      while (!len && word.length > width) { line.push({ text: word.slice(0, width), sgr: r.sgr }); flush(); word = word.slice(width); }
      if (word) { line.push({ text: word, sgr: r.sgr }); len += word.length; }
    }
  }
  if (line.length || !lines.length) flush();
  return lines.map((l) => ({ styled: runsStyled(l), len: l.reduce((n, p) => n + p.text.length, 0) }));
}
/** A held table drawn for a terminal `cols` wide (as a table when it fits, else row by row). */
export function mdTableText(rows, cols = Infinity) {
  const head = mdCells(rows[0] || '');
  if (rows.length < 2 || !MD_TABLE_SEP.test(rows[1]) || mdCells(rows[1]).length !== head.length) {
    return rows.map((r) => mdInline(r).styled).join('\n') + '\n';
  }
  const grid = [head, ...rows.slice(2).map(mdCells)].map((r) => head.map((_, k) => mdInline(r[k] || '')));
  const w = head.map((_, k) => Math.max(...grid.map((r) => r[k].text.length)));
  if (grid.length < 2 || w.reduce((n, x) => n + x, 0) + 3 * (w.length - 1) <= cols) {
    const line = (r, h) => r.map((x, k) => (h ? S.bold + x.styled + S.reset : x.styled) + ' '.repeat(w[k] - x.text.length)).join(` ${S.dim}│${S.reset} `).replace(/ +$/, '');
    const rule = `${S.dim}${w.map((n) => '─'.repeat(n)).join('─┼─')}${S.reset}`;
    return [line(grid[0], true), rule, ...grid.slice(1).map((r) => line(r, false))].join('\n') + '\n';
  }
  const lw = Math.max(...grid[0].map((x) => x.text.length));
  const vw = Math.max(8, cols - lw - 2);
  let widest = 0;
  const records = grid.slice(1).map((r) => r.flatMap((x, k) => wrapRuns(x.runs, vw).map((p, j) => {
    widest = Math.max(widest, lw + 2 + p.len);
    const label = j ? ' '.repeat(lw + 2) : S.bold + grid[0][k].styled + S.reset + ' '.repeat(lw - grid[0][k].text.length + 2);
    return (label + p.styled).replace(/ +$/, '');
  })));
  const rule = `${S.dim}${'─'.repeat(Math.min(cols, widest))}${S.reset}`;
  return records.map((rec) => rec.join('\n')).join(`\n${rule}\n`) + '\n';
}
// The mark a held table leaves in the terminal's text (an escape a terminal ignores), drawn by
// drawTables when a card shows the text.
export const AGENT_TABLE_MARK = '\u001b]7717;akron-table;';
const TABLE_MARK_RE = /\u001b\]7717;akron-table;([^\u0007]*)\u0007/g;
const tableMark = (rows) => `${AGENT_TABLE_MARK}${encodeURIComponent(rows.join('\n'))}\u0007`;
/** A terminal's text with its tables drawn for a terminal `cols` wide. */
export function drawTables(text, cols = Infinity) {
  const s = String(text == null ? '' : text);
  if (!s.includes(AGENT_TABLE_MARK)) return s;
  return s.replace(TABLE_MARK_RE, (_, p) => {
    let rows;
    try { rows = decodeURIComponent(p).split('\n'); } catch (_) { return ''; }
    return crlf(mdTableText(rows, cols).replace(/\n$/, ''));
  });
}

// Item 81 F27 (hand test 4 Dec, 14:17): in the side panel's card the agent's sentences broke in the
// middle of words at the card's edge ("for t" / "his request", "wc" / "-l"), as a terminal breaks
// any long line. A card now writes its text through wordWrap: a word that would cross the card's
// edge starts on the next line instead; a word longer than a whole line is left for the terminal to
// break. Text arrives in pieces, so a word still arriving at a piece's end is held for the next
// piece (the card writes it after a moment if nothing comes). The card keeps the column it is at
// (`st.col`) and draws everything again when its width changes.
const WIDE = [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd]];
function cellWidth(cp) {
  if (cp < 0x300) return 1;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  return WIDE.some(([lo, hi]) => cp >= lo && cp <= hi) ? 2 : 1;
}
// An escape sequence starting at i: its end (exclusive). CSI ends at a final byte, OSC at BEL or ST.
function escEnd(s, i) {
  const k = s[i + 1];
  if (k === '[') { let j = i + 2; while (j < s.length && !/[@-~]/.test(s[j])) j++; return Math.min(j + 1, s.length); }
  if (k === ']') { const bel = s.indexOf('\u0007', i); const st = s.indexOf('\u001b\\', i + 2); const e = [bel >= 0 ? bel + 1 : -1, st >= 0 ? st + 2 : -1].filter((x) => x > 0); return e.length ? Math.min(...e) : s.length; }
  return Math.min(i + 2, s.length);
}
const isBlank = (ch) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
/** Text for a terminal `cols` wide with breaks between words; `st` ({ col, hold }) carries on across pieces. */
export function wordWrap(st, text, cols, final = false) {
  let s = st.hold + String(text == null ? '' : text);
  st.hold = '';
  if (!(cols > 0) || cols === Infinity) { if (!final) { const m = s.match(/[^ \t\r\n]+$/); if (m && m[0].length < 512) { st.hold = m[0]; s = s.slice(0, -m[0].length); } } return s; }
  if (!final) { // a word still arriving waits for the rest
    let k = s.length;
    while (k > 0 && !isBlank(s[k - 1])) k--;
    if (k < s.length && s.length - k < 512) { st.hold = s.slice(k); s = s.slice(0, k); }
  }
  let out = '';
  const put = (w) => { if (st.col + w > cols) st.col = 0; st.col += w; }; // the terminal wraps at its edge
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\u001b') { const e = escEnd(s, i); const seq = s.slice(i, e); out += seq; if (/^\u001b\[\d*G$/.test(seq)) st.col = Math.max(0, (parseInt(seq.slice(2), 10) || 1) - 1); i = e; continue; }
    if (ch === '\r') { st.col = 0; out += ch; i++; continue; }
    if (ch === '\n') { out += ch; i++; continue; }
    if (ch === '\t') { st.col = Math.min((Math.floor(st.col / 8) + 1) * 8, cols - 1); out += ch; i++; continue; }
    // A space after a full line would start the next line (" Do not…", hand test 14:27): break there instead.
    if (ch === ' ') { if (st.col >= cols) { out += '\r\n'; st.col = 0; } else { put(1); out += ch; } i++; continue; }
    if (ch < ' ' || ch === '\u007f') { if (ch === '\b') st.col = Math.max(0, st.col - 1); out += ch; i++; continue; }
    // A word: everything up to the next blank, its escapes taking no room.
    let j = i; let w = 0;
    while (j < s.length && !isBlank(s[j])) {
      if (s[j] === '\u001b') { j = escEnd(s, j); continue; }
      const cp = s.codePointAt(j); w += cellWidth(cp); j += cp > 0xffff ? 2 : 1;
    }
    if (st.col > 0 && st.col + w > cols && w <= cols) { out += '\r\n'; st.col = 0; }
    for (let q = i; q < j;) {
      if (s[q] === '\u001b') { const e = escEnd(s, q); out += s.slice(q, e); q = e; continue; }
      const cp = s.codePointAt(q); const n = cp > 0xffff ? 2 : 1;
      if (s[q] >= ' ') put(cellWidth(cp));
      out += s.slice(q, q + n); q += n;
    }
    i = j;
  }
  return out;
}

function mdProse(a, t) {
  const md = a.md || (a.md = { hold: '', bold: false, code: false, fence: false, lineStart: true, rows: null, row: null });
  let s = md.hold + t;
  md.hold = '';
  const tail = s.match(/[*`]{1,3}$/);
  if (tail) { md.hold = tail[0]; s = s.slice(0, -tail[0].length); }
  const style = () => (md.bold ? S.bold : '') + (md.code ? S.cyan : '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (md.row != null) { // inside a table line: held whole
      if (ch === '\n') { md.rows.push(md.row); md.row = null; md.lineStart = true; } else md.row += ch;
      continue;
    }
    if (md.lineStart && md.rows && ch !== '|') { out += tableMark(md.rows) + '\n'; md.rows = null; } // the table ended
    if (md.lineStart && !md.fence && ch === '|') { md.row = '|'; md.rows = md.rows || []; md.lineStart = false; continue; }
    if (md.lineStart && s.startsWith('```', i)) {
      md.fence = !md.fence;
      const nl = s.indexOf('\n', i);
      const end = nl < 0 ? s.length : nl + 1;
      out += s.slice(i, end);
      md.lineStart = nl >= 0;
      i = end - 1;
      continue;
    }
    if (ch === '\n') {
      if (md.bold || md.code) { out += S.reset; md.bold = false; md.code = false; }
      out += ch;
      md.lineStart = true;
      continue;
    }
    if (ch !== '\r') md.lineStart = false;
    if (md.fence) { out += ch; continue; }
    if (ch === '*' && s[i + 1] === '*' && !md.code) {
      const next = s[i + 2];
      if (md.bold || (next && !/\s/.test(next))) {
        md.bold = !md.bold;
        out += S.reset + style();
        i += 1;
        continue;
      }
    }
    if (ch === '`') {
      md.code = !md.code;
      out += S.reset + style();
      continue;
    }
    out += ch;
  }
  return out;
}

// The marks held back at a piece's end are written as they are once something else comes. A table
// being held is drawn when the terminal gets something else to show (a call, the turn's end); an
// event that writes nothing (usage, status) leaves it waiting for its next rows.
function mdFlush(c, a, end, table) {
  const md = a.md;
  if (!md) return;
  let s = '';
  if (md.row != null) { md.row += md.hold; md.hold = ''; }
  if ((table || end) && md.rows) {
    if (md.row != null) { md.rows.push(md.row); md.row = null; }
    s += tableMark(md.rows) + '\n';
    md.rows = null; md.lineStart = true;
  }
  s += md.hold;
  md.hold = '';
  if (md.bold || md.code) s += S.reset;
  md.bold = false; md.code = false;
  if (end) { md.fence = false; md.lineStart = true; md.rows = null; md.row = null; }
  if (s) write(c, a, crlf(s));
}

const newline = (c, a) => { if (!a.atLineStart) write(c, a, '\r\n'); };
// A line that ends the agent's work ("finished", "stopped", an error). Two in a row are never written.
const endLine = (c, a, s) => { newline(c, a); write(c, a, s); a.ended = true; };

/** Keys of terminals moved aside from an earlier team run of the chat. */
export const EARLIER_PREFIX = 'earlier:';
/**
 * A worker key (t1, t2…) and the Supervisor's come back in the chat's next team run for other work.
 * The finished terminal moves aside under "earlier:<its name>" and the new agent starts on a clean
 * one, so a card never shows another agent's output (item 81 F14). Listeners hear the new key with ''
 * and the reused key with null (draw it again from the start).
 */
function retire(c, a) {
  const base = EARLIER_PREFIX + (a.label || (a.key === 'supervisor' ? 'Supervisor' : a.key));
  let k = base;
  for (let n = 2; c.agents.has(k); n++) k = `${base} (${n})`;
  c.agents.delete(a.key);
  c.agents.set(k, { ...a, key: k });
  const fresh = agentRec(c, a.key);
  for (const fn of c.listeners) { try { fn(k, ''); fn(a.key, null); } catch (_) {} }
  return fresh;
}

// The Supervisor's plan arrives as JSON ({"subtasks": [...], "synthesis": "..."}). Its terminal shows
// it as lines a person reads: each task with its worker size and brief, then how the answers combine
// (item 81 F18). Anything else it writes shows as written.
const PLAN_HEAD = '{"subtasks"';
function jsonEnd(s) {
  let depth = 0; let inStr = false; let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}
function planLines(plan) {
  const tasks = plan.subtasks.filter((x) => x && typeof x === 'object');
  let out = `${S.cyan}${S.bold}Plan ›${S.reset} ${S.cyan}${tasks.length} task${tasks.length === 1 ? '' : 's'}${S.reset}\r\n`;
  for (const t of tasks) {
    const size = [t.tier, t.role].filter(Boolean).join(', ');
    out += `  ${S.bold}${crlf(String(t.id || ''))}${S.reset}  ${crlf(String(t.title || t.name || 'task'))}${size ? `${S.dim} · ${crlf(size)}${S.reset}` : ''}\r\n`;
    const brief = String(t.prompt || t.brief || '').replace(/\s+/g, ' ').trim();
    if (brief) out += `      ${S.dim}${crlf(brief.length > 240 ? brief.slice(0, 239) + '…' : brief)}${S.reset}\r\n`;
  }
  const syn = String(plan.synthesis || '').replace(/\s+/g, ' ').trim();
  if (syn) out += `${S.cyan}${S.bold}Then ›${S.reset} ${S.cyan}${crlf(syn.length > 400 ? syn.slice(0, 399) + '…' : syn)}${S.reset}\r\n`;
  return out;
}
function flushPlan(c, a) {
  const buf = a.planBuf;
  a.planBuf = null;
  if (buf) write(c, a, crlf(buf));
}
function supervisorDelta(c, a, t) {
  if (a.planBuf == null) {
    if (!(a.atLineStart && /^\s*\{/.test(t))) { write(c, a, crlf(t)); return; }
    a.planBuf = '';
  }
  a.planBuf += t;
  const head = a.planBuf.replace(/\s+/g, '');
  const maybePlan = head.length < PLAN_HEAD.length ? PLAN_HEAD.startsWith(head) : head.startsWith(PLAN_HEAD);
  if (!maybePlan || a.planBuf.length > 64 * 1024) { flushPlan(c, a); return; }
  const end = jsonEnd(a.planBuf);
  if (end < 0) return; // the plan is still arriving
  const raw = a.planBuf.slice(0, end);
  const rest = a.planBuf.slice(end);
  a.planBuf = null;
  let plan = null;
  try { plan = JSON.parse(raw); } catch (_) { plan = null; }
  write(c, a, plan && Array.isArray(plan.subtasks) ? planLines(plan) : crlf(raw));
  if (rest) supervisorDelta(c, a, rest);
}

function shortArg(args) {
  const x = args && typeof args === 'object' ? args : {};
  // Argument names differ by CLI (Antigravity: TargetFile, AbsolutePath, DirectoryPath, Query, Url).
  return String(x.path || x.file_path || x.filePath || x.TargetFile || x.AbsolutePath || x.DirectoryPath || x.SearchPath
    || x.pattern || x.Pattern || x.query || x.Query || x.url || x.Url || x.text || x.description
    || (x.question || (Array.isArray(x.questions) && x.questions.map((q) => q && q.question).filter(Boolean).join(' · ')) || '')).replace(/\s+/g, ' ').trim().slice(0, 120); // item 95 F5: every question the call asks
}

function commandOf(args) {
  const x = args && typeof args === 'object' ? args : {};
  return String(x.command || x.cmd || x.script || x.CommandLine || x.commandLine || '').trim(); // Antigravity: CommandLine
}

/** A tool call's one-line argument for a worker card and its saved log: the command, else the path,
 *  pattern, query or URL, whatever the CLI calls it (Antigravity's run_command sends CommandLine). */
// Item 82 F42: a call the user (or a rule) declined never ran, so its row must not read "Ran …".
// Only the wording Akron and the CLIs use for a refusal counts, never an OS "Permission denied".
const DECLINED_RE = /\buser (?:declined|denied|rejected)\b|declined in Akron|doesn't want to proceed|tool use was rejected|rejected by (?:the )?user|blocked by (?:the )?(?:user|settings|policy|your rules)|permission not granted for |skipped the question/i;
export function declinedResult(text) {
  return DECLINED_RE.test(String(text || '').slice(0, 600));
}

export function toolArgText(args, max = 80) {
  return (commandOf(args) || shortArg(args)).replace(/\s+/g, ' ').trim().slice(0, max);
}

function printHeader(c, a, t) {
  if (t.printed) return;
  t.printed = true;
  newline(c, a);
  if (t.isCmd) {
    const cmd = t.command || '(a command)';
    write(c, a, `${S.prompt}$${S.reset} ${S.bold}${crlf(cmd)}${S.reset}\r\n`);
  } else {
    write(c, a, `${S.dim}› ${t.name}${t.arg ? ' ' + t.arg : ''}${S.reset}\r\n`);
  }
}

function resultText(r) {
  if (r == null) return '';
  if (typeof r === 'string') return r;
  if (typeof r === 'object') {
    if (typeof r.content === 'string') return r.content;
    if (Array.isArray(r.content)) return r.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
    if (typeof r.output === 'string') return r.output;
    if (typeof r.text === 'string') return r.text;
  }
  return '';
}

/**
 * Feed one agent event of a conversation into that agent's terminal. Events the terminal does
 * not show are ignored. Returns the agent key written to, or '' when nothing was written.
 */
export function feedAgentTerminal(convKey, evt) {
  if (!convKey || !evt || typeof evt !== 'object') return '';
  const type = evt.type;
  if (!/^(delta|tool|toolStream|toolResult|done|complete|error|cancelled|steer_receipt|paused)$/.test(type)) return '';
  if (type === 'paused') {
    // A message sent to the chat's agent while it works (from the chat or its terminal).
    const note = String(evt.steeringNote || '').trim();
    if (!note) return '';
    noteAgentTerminal(convKey, 'main', note, { label: 'You, while it worked' });
    return 'main';
  }
  if (type === 'steer_receipt') {
    // The user's note reached a worker: say so in that worker's terminal.
    if (evt.state !== 'delivered' || !(evt.key || evt.worker)) return '';
    const c = convRec(convKey, true);
    const a = agentRec(c, String(evt.key || evt.worker));
    newline(c, a);
    write(c, a, `${S.yellow}› Your note reached it at step ${evt.step || '?'}${evt.text ? ': ' + crlf(String(evt.text).slice(0, 300)) : ''}${S.reset}\r\n`);
    return a.key;
  }
  const key = agentKeyOf(evt);
  const c = convRec(convKey, true);
  let a = agentRec(c, key);
  // The Supervisor of the chat's next team run starts on a clean terminal (F14).
  if (key === 'supervisor' && a.ended && a.text && /^(delta|tool|toolStream)$/.test(type)) a = retire(c, a);
  if (key === 'supervisor') {
    // Each team run's Supervisor terminal opens with its name, as a worker's does (item 81 F18).
    if (!a.text && /^(delta|tool|toolStream)$/.test(type) && (type !== 'delta' || evt.text)) write(c, a, `${S.dim}── Supervisor${evt.model ? ' · ' + evt.model : ''} ──${S.reset}\r\n`);
    if (type !== 'delta' && a.planBuf != null) flushPlan(c, a);
  }
  if (type !== 'delta') mdFlush(c, a, /^(done|complete|cancelled|error)$/.test(type), /^(tool|toolStream|toolResult)$/.test(type));
  switch (type) {
    case 'delta': {
      const t = String(evt.text || '');
      if (!t) return '';
      if (key === 'supervisor') supervisorDelta(c, a, t);
      else write(c, a, crlf(mdProse(a, t)));
      return key;
    }
    case 'tool': {
      const id = String(evt.id || '');
      const existing = id ? a.tools.get(id) : null;
      const command = commandOf(evt.args);
      const arg = shortArg(evt.args);
      // CLI providers announce a call twice, first without its arguments: the line waits for them
      // (item 81 F8: Claude Code's Write showed as a bare "› Write", without its file).
      const hasArgs = Boolean(evt.args && typeof evt.args === 'object' && Object.keys(evt.args).length);
      if (existing) {
        if (command && !existing.command) existing.command = command;
        if (arg && !existing.arg) existing.arg = arg;
        if (!existing.printed && (existing.isCmd ? existing.command : (existing.arg || hasArgs))) printHeader(c, a, existing);
        return existing.printed ? key : '';
      }
      const t = { id, name: String(evt.name || 'tool'), isCmd: isCommandTool(evt.name), command, arg, printed: false, streamed: false };
      if (id) a.tools.set(id, t);
      if (a.tools.size > 400) a.tools.delete(a.tools.keys().next().value);
      a.lastToolId = id;
      // Wait for the second announcement (or the result) when the first has no arguments yet.
      if ((t.isCmd ? command : (arg || hasArgs)) || !id) printHeader(c, a, t);
      return key;
    }
    case 'toolStream': {
      if (evt.phase && evt.phase !== 'stdout') return '';
      const chunk = typeof evt.chunk === 'string' ? evt.chunk : '';
      if (!chunk) return '';
      const id = String(evt.id || '');
      let t = id ? a.tools.get(id) : null;
      if (!t) {
        t = { id, name: String(evt.name || 'Bash'), isCmd: true, command: '', arg: '', printed: false, streamed: false };
        if (id) a.tools.set(id, t);
      }
      printHeader(c, a, t);
      t.streamed = true;
      write(c, a, crlf(chunk));
      return key;
    }
    case 'toolResult': {
      const id = String(evt.id || '');
      let t = id ? a.tools.get(id) : null;
      if (!t && !id && a.lastToolId) t = a.tools.get(a.lastToolId);
      if (!t) t = { id, name: String(evt.name || 'tool'), isCmd: isCommandTool(evt.name), command: '', arg: '', printed: false, streamed: false };
      if (t.done) return '';
      t.done = true;
      printHeader(c, a, t);
      const body = resultText(evt.result != null ? evt.result : evt.content);
      if (t.isCmd && !t.streamed && body) {
        const cut = body.length > RESULT_MAX ? `…[${body.length - RESULT_MAX} characters before]…\n` + body.slice(-RESULT_MAX) : body;
        write(c, a, crlf(cut));
      }
      if (evt.isError) {
        newline(c, a);
        const first = t.isCmd ? '' : String(body || '').split('\n').find((l) => l.trim()) || '';
        write(c, a, `${S.red}✗ ${t.name} failed${first ? ': ' + crlf(first.slice(0, 200)) : ''}${S.reset}\r\n`);
      } else {
        newline(c, a);
      }
      return key;
    }
    case 'done':
    case 'complete':
      if (a.ended) return '';
      endLine(c, a, `${S.dim}── finished ──${S.reset}\r\n`);
      return key;
    case 'cancelled':
      if (a.ended) return '';
      endLine(c, a, `${S.dim}── stopped ──${S.reset}\r\n`);
      return key;
    case 'error':
      endLine(c, a, `${S.red}✗ ${crlf(String(evt.message || evt.error || 'error').slice(0, 400))}${S.reset}\r\n`);
      return key;
    default:
      return '';
  }
}

/**
 * A team member's state from its card's event ('subagent'): its task when it starts, and how it ended.
 * Written once per change of state.
 */
export function feedAgentStatus(convKey, evt) {
  if (!convKey || !evt || evt.type !== 'subagent') return '';
  const key = String(evt.id || evt.name || '');
  if (!key) return '';
  const st = String(evt.status || '');
  const c = convRec(convKey, true);
  let a = agentRec(c, key);
  // The same key in the chat's next team run is another worker: its own clean terminal (F14).
  if ((st === 'running' || st === 'started') && evt.task && a.taskShown && (a.ended || ['done', 'error', 'stopped', 'killed'].includes(a.lastStatus))) a = retire(c, a);
  if (a.lastStatus === st && !(st === 'running' && evt.task && !a.taskShown)) return '';
  const was = a.lastStatus;
  a.lastStatus = st;
  if ((st === 'running' || st === 'started') && evt.task && !a.taskShown) {
    a.taskShown = true;
    a.label = String(evt.name || key);
    newline(c, a);
    write(c, a, `${S.dim}── ${String(evt.name || key)}${evt.model ? ' · ' + evt.model : ''} ──${S.reset}\r\n${S.cyan}${S.bold}Task ›${S.reset} ${S.cyan}${crlf(String(evt.task).trim())}${S.reset}\r\n`);
    return key;
  }
  if (st === 'done' && was !== 'done') { endLine(c, a, `${S.dim}── finished${evt.ms ? ' in ' + Math.max(1, Math.round(evt.ms / 1000)) + ' s' : ''} ──${S.reset}\r\n`); return key; }
  if ((st === 'error' || st === 'killed' || st === 'stopped') && was !== st) {
    if (st === 'stopped' && a.ended) return '';
    endLine(c, a, `${st === 'error' ? S.red : S.dim}── ${st}${evt.error || evt.reason ? ': ' + crlf(String(evt.error || evt.reason).slice(0, 300)) : ''} ──${S.reset}\r\n`);
    return key;
  }
  return '';
}

/**
 * The user stopped the chat: every terminal of it still at work says so. The window stops listening
 * to the run when it stops it, so the run's own "cancelled" event may never reach the terminals.
 */
export function stopAgentTerminals(convKey) {
  const c = convRec(convKey, false);
  if (!c) return 0;
  let n = 0;
  for (const a of c.agents.values()) {
    if (a.ended || !a.text) continue;
    endLine(c, a, `${S.dim}── stopped ──${S.reset}\r\n`);
    n += 1;
  }
  return n;
}

const SEED_MAX = 40; // saved messages replayed into an empty terminal (the rest stay in the chat)
const FAIL_NOTE = '⚠️ **This reply failed:**';

function msgTextOf(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  return typeof m.text === 'string' ? m.text : '';
}

/**
 * Item 81 F4: the chat agent's terminal starts from the chat's saved messages, so after a restart (or
 * for a chat that worked before the panel was first opened) it shows the same work as the chat: each
 * message as "You ›", each saved call with its command and output, the answer, and how the turn
 * ended. Done once per chat and only while its terminal is empty; later work appends live.
 */
export function seedAgentTerminal(convKey, messages, { max = SEED_MAX } = {}) {
  if (!convKey || !Array.isArray(messages)) return false;
  const c = convRec(convKey, true);
  const a = agentRec(c, 'main');
  if (a.seeded) return false;
  if (a.text) { a.seeded = true; return false; } // live this session already
  const list = messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
  if (!list.length) return false;
  a.seeded = true;
  const shown = list.slice(-max);
  if (list.length > shown.length) {
    const n = list.length - shown.length;
    write(c, a, `${S.dim}…${n} earlier message${n === 1 ? ' is' : 's are'} in the chat…${S.reset}\r\n`);
  }
  let n = 0;
  for (const m of shown) {
    if (m.role === 'user') { noteAgentTerminal(convKey, 'main', msgTextOf(m)); continue; }
    const tools = Array.isArray(m.tools) ? m.tools.filter(Boolean) : [];
    const byId = new Map(tools.map((t) => [String(t.id || ''), t]));
    const done = new Set();
    const replay = (t) => {
      if (!t || done.has(t)) return;
      done.add(t);
      n += 1;
      const id = `saved:${n}`;
      feedAgentTerminal(convKey, { type: 'tool', id, name: t.name, args: t.args || t.input || {} });
      feedAgentTerminal(convKey, { type: 'toolResult', id, name: t.name, result: t.result, isError: t.status === 'error' });
    };
    const text = (x) => {
      let t = String(x || '');
      if (m.error && t.includes(FAIL_NOTE)) t = t.slice(0, t.indexOf(FAIL_NOTE)).replace(/\s+$/, '');
      if (t) feedAgentTerminal(convKey, { type: 'delta', text: t });
    };
    const segs = Array.isArray(m.segments) && m.segments.length ? m.segments : null;
    if (segs) {
      for (const sg of segs) {
        if (!sg) continue;
        if (sg.type === 'tools') (sg.ids || []).forEach((id) => replay(byId.get(String(id))));
        else if (sg.type === 'text') text(sg.text);
      }
      tools.forEach(replay); // a call no segment names
    } else {
      tools.forEach(replay);
      text(msgTextOf(m));
    }
    feedAgentTerminal(convKey, m.error ? { type: 'error', message: m.error } : { type: 'done' });
  }
  return true;
}

export const TEAM_SEED_NOTE = 'Saved: its commands and the end of what it wrote (live output is not kept after a restart).';

/**
 * Item 81 (round 7): after a restart the team's cards came back "finished" with empty terminals
 * ("Nothing yet…"). The chat keeps, for each worker and the Supervisor, the calls it made (failures
 * marked) and the end of what it wrote, so their terminals start from that, with a line saying the
 * live output was not kept. Once per agent, and only while its terminal is empty.
 */
export function seedTeamTerminals(convKey, subAgents, swarmInfo) {
  if (!convKey) return 0;
  const c = convRec(convKey, true);
  let n = 0;
  const one = (key, label, model, prog, state, ms) => {
    if (!key) return;
    const a = agentRec(c, key);
    if (a.seeded) return;
    if (a.text) { a.seeded = true; return; } // live this session already
    const log = prog && Array.isArray(prog.log) ? prog.log.filter((x) => x && x.kind === 'tool') : [];
    const last = prog && typeof prog.last === 'string' ? prog.last.trim() : '';
    if (!log.length && !last) return;
    a.seeded = true;
    a.label = String(label || key);
    n += 1;
    write(c, a, `${S.dim}── ${crlf(label)}${model ? ' · ' + model : ''} ──${S.reset}\r\n${S.dim}${TEAM_SEED_NOTE}${S.reset}\r\n`);
    for (const t of log) {
      const name = String(t.name || 'tool');
      const arg = String(t.arg || '').replace(/\s+/g, ' ').trim();
      write(c, a, isCommandTool(name)
        ? `${S.prompt}$${S.reset} ${S.bold}${crlf(arg || '(a command)')}${S.reset}\r\n`
        : `${S.dim}› ${name}${arg ? ' ' + crlf(arg.slice(0, 120)) : ''}${S.reset}\r\n`);
      if (t.isError) write(c, a, `${S.red}✗ ${name} failed${S.reset}\r\n`);
    }
    if (last) write(c, a, `${S.dim}…${S.reset}${crlf(last)}\r\n`);
    const st = String(state || '');
    if (st === 'done') endLine(c, a, `${S.dim}── finished${ms ? ' in ' + Math.max(1, Math.round(ms / 1000)) + ' s' : ''} ──${S.reset}\r\n`);
    else if (st === 'error') endLine(c, a, `${S.red}── error ──${S.reset}\r\n`);
    else if (st === 'stopped' || st === 'killed') endLine(c, a, `${S.dim}── stopped ──${S.reset}\r\n`);
  };
  const sup = swarmInfo && swarmInfo.supervisor;
  if (sup) one('supervisor', 'Supervisor', sup.model, sup.progress, swarmInfo.supervisorState || swarmInfo.phase, swarmInfo.ms);
  for (const w of Array.isArray(subAgents) ? subAgents : []) {
    if (!w) continue;
    one(w.termKey || terminalKeyForAgent(convKey, w), String(w.name || w.key || 'worker'), w.model, w.progress, w.status, w.ms);
  }
  return n;
}

/** A line of the user's own (their message, or a note to one agent), written into that agent's terminal. */
export function noteAgentTerminal(convKey, agentKey, text, { label = 'You' } = {}) {
  const t = String(text || '').trim();
  if (!convKey || !t) return;
  const c = convRec(convKey, true);
  const a = agentRec(c, String(agentKey || 'main'));
  newline(c, a);
  write(c, a, `${S.cyan}${S.bold}${label} ›${S.reset} ${S.cyan}${crlf(t)}${S.reset}\r\n`);
}

/** The terminals a conversation has so far: [{ key, chars, updatedAt, startedAt }], oldest first. */
export function listAgentTerminals(convKey) {
  const c = convRec(convKey, false);
  if (!c) return [];
  return [...c.agents.values()].map((a) => ({ key: a.key, label: a.label || '', chars: a.text.length + a.trimmed, updatedAt: a.updatedAt, startedAt: a.startedAt }));
}

/** Everything kept for one agent, to draw its terminal from the start. */
export function agentTerminalText(convKey, agentKey) {
  const c = convRec(convKey, false);
  const a = c && c.agents.get(String(agentKey || 'main'));
  if (!a) return '';
  return (a.trimmed ? `${S.dim}…[earlier output not kept]…${S.reset}\r\n` : '') + a.text;
}

/** Hear what is written to a conversation's terminals: fn(agentKey, text). Returns an unsubscribe. */
export function subscribeAgentTerminals(convKey, fn) {
  if (!convKey || typeof fn !== 'function') return () => {};
  const c = convRec(convKey, true);
  c.listeners.add(fn);
  return () => { c.listeners.delete(fn); };
}

/** Which terminal key shows a worker card (its key, its name or its handle). */
const TOOL_CALL_KEY_RE = /^(toolu_|srvtoolu_|call_)/;

export function terminalKeyForAgent(convKey, agent) {
  if (!agent) return '';
  const c = convRec(convKey, false);
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  const candidates = [agent.key, agent.name, agent.handle].filter(Boolean).map(String);
  if (c) {
    for (const k of candidates) if (c.agents.has(k)) return k;
    for (const k of c.agents.keys()) if (agent.handle && norm(k) === norm(agent.handle)) return k;
  }
  // A helper started by a tool call (Claude Code's Agent) is fed under that call's id from its first event (F19).
  if (agent.key && TOOL_CALL_KEY_RE.test(String(agent.key))) return String(agent.key);
  return String(agent.name || agent.key || '');
}

const TEAM_KEY_RE = /^[th]\d+$/i;
const isTeamAnswer = (m) => Boolean(m && m.role === 'assistant' && (m.swarmInfo || (Array.isArray(m.subAgents) && m.subAgents.length)));

/**
 * Which of a chat's saved agents answered its latest turn and which worked in earlier turns
 * (item 81 F15). A chat keeps every turn's workers and helper calls, and team workers reuse
 * their keys (t1, t2) in every run, so the Terminal panel sorts its cards by turn with this.
 * Returns null when nothing is saved yet (a first turn, or while a turn runs).
 *   latest:       keys of the latest answer's workers and helper calls (Agent/Task call ids)
 *   team:         'latest' | 'earlier' | null, where the chat's last team run belongs
 *   teamKeys:     the last team run's worker keys
 *   earlierTeams: the Supervisor and workers of each older team run, oldest first, each with its
 *                 own terminal key (the same "earlier:<name>" a live run moves it to)
 */
export function chatTurns(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let last = -1;
  for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].role === 'assistant') { last = i; break; }
  if (last < 0) return null;
  let team = -1;
  for (let i = list.length - 1; i >= 0; i--) if (isTeamAnswer(list[i])) { team = i; break; }
  const latest = new Set();
  for (const a of list[last].subAgents || []) if (a && a.key) latest.add(String(a.key));
  for (const t of list[last].tools || []) if (t && t.id) latest.add(String(t.id));
  const teamKeys = new Set(team >= 0 ? (list[team].subAgents || []).filter((a) => a && a.key).map((a) => String(a.key)) : []);
  const used = new Set();
  const keyFor = (label) => { const base = EARLIER_PREFIX + label; let k = base; for (let n = 2; used.has(k); n++) k = `${base} (${n})`; used.add(k); return k; };
  const earlierTeams = [];
  for (let i = 0; i < list.length; i++) {
    if (i === team || !isTeamAnswer(list[i])) continue;
    const m = list[i];
    const sup = m.swarmInfo && m.swarmInfo.supervisor;
    if (sup) earlierTeams.push({ termKey: keyFor('Supervisor'), name: 'Supervisor', role: 'supervisor', model: sup.model, progress: sup.progress, status: m.swarmInfo.supervisorState || m.swarmInfo.phase, ms: m.swarmInfo.ms });
    for (const w of m.subAgents || []) if (w) earlierTeams.push({ ...w, termKey: keyFor(String(w.name || w.key || 'worker')) });
  }
  return { latest, team: team < 0 ? null : (team === last ? 'latest' : 'earlier'), teamKeys, earlierTeams };
}

/**
 * The Terminal panel's cards: the agents of the turn being worked on (the chat's agent, the
 * Supervisor, each worker, cowork and bridge helpers), and those of earlier turns, which fold
 * under "Earlier in this chat" (item 81 F13, F15). `turns` is chatTurns(messages), or null while
 * a turn runs (then every worker passed in is this turn's).
 */
export function agentCards(convKey, { subAgents = [], swarmInfo = null, turns = null, mainLabel = '' } = {}) {
  const list = [{ key: 'main', label: mainLabel || 'Akron', role: "this chat's agent" }];
  const earlier = [];
  const seen = new Set(['main']);
  const terms = listAgentTerminals(convKey);
  const has = new Set(terms.map((t) => t.key));
  const old = (card) => earlier.push({ ...card, role: 'earlier turn', earlier: true });
  if (swarmInfo || has.has('supervisor')) {
    const sup = { key: 'supervisor', steerTo: 'supervisor', label: 'Supervisor', role: 'plans and combines', model: swarmInfo && swarmInfo.supervisor && swarmInfo.supervisor.model, state: (swarmInfo && (swarmInfo.supervisorState || swarmInfo.phase)) || '' };
    if (turns && turns.team === 'earlier') old(sup); else list.push(sup);
    seen.add('supervisor');
  }
  for (const a of turns ? turns.earlierTeams : []) {
    if (!has.has(a.termKey) || seen.has(a.termKey)) continue;
    seen.add(a.termKey);
    old({ key: a.termKey, steerTo: a.termKey, label: a.name || a.key || 'worker', model: a.model, state: a.status });
  }
  for (const a of subAgents || []) {
    const key = terminalKeyForAgent(convKey, a);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const k = String(a.key || '');
    const card = { key, steerTo: String(a.key || a.name || key), label: a.name || key, role: a.jobRole || a.tier || 'worker', model: a.model, state: a.status };
    // F21: a helper a CLI started with its own Agent tool is run by that CLI and takes no notes of its own.
    if (TOOL_CALL_KEY_RE.test(k)) card.noNotes = true;
    if (!turns || turns.latest.has(k)) list.push(card);
    else if (!TEAM_KEY_RE.test(k)) old(card); // a helper call of an earlier answer
    else if (turns.team === 'earlier' && turns.teamKeys.has(k)) old(card); // the last team, before a plain turn
    // else: a worker key an older run used; that run's own "earlier:" card shows it
  }
  for (const t of terms) {
    if (seen.has(t.key)) continue;
    seen.add(t.key);
    if (/^(cowork|bridge):/.test(t.key)) { list.push({ key: t.key, steerTo: t.key, label: t.key.replace(/^(cowork|bridge):/, ''), role: 'helper', state: '' }); continue; }
    if (turns && (t.key === 'supervisor' || TEAM_KEY_RE.test(t.key))) continue; // an older run's place; shown by its "earlier:" card
    const label = t.key.startsWith(EARLIER_PREFIX) ? t.key.slice(EARLIER_PREFIX.length).replace(/ \(\d+\)$/, '') : (t.label || t.key);
    old({ key: t.key, steerTo: t.key, label, state: 'done' });
  }
  return { list, earlier };
}

// Item 81 F29 (hand test 4 Dec, 15:13): a helper's command waited on "Allow running this command?"
// for two minutes while its card and the chat's agent's card both said "working"; only the status
// bar said "1 needs you". The card whose call waits (found by the call's id, which Claude Code sends
// with its approval request, else by the command) and the chat's agent, whose turn waits too, say
// that the person is needed.
const bareCommand = (s) => String(s || '').replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/, '').replace(/\s+/g, ' ').trim();

/**
 * Which cards wait on the person: Map of agent key → 'ok' (a call waits for their OK) or 'answer'
 * (a question waits for their answer). `permissions` and `questions` are this chat's pending
 * Allow cards ({ toolUseId, tool, args }) and questions.
 */
export function waitingAgents(convKey, { permissions = [], questions = [] } = {}) {
  const out = new Map();
  const c = convRec(convKey, false);
  const agents = c ? [...c.agents.values()] : [];
  for (const p of permissions || []) {
    if (!p) continue;
    out.set('main', 'ok');
    const id = p.toolUseId ? String(p.toolUseId) : '';
    let owner = id ? agents.find((a) => { const t = a.tools.get(id); return t && !t.done; }) : null;
    const cmd = bareCommand(commandOf(p.args));
    if (!owner && cmd) {
      owner = agents.find((a) => [...a.tools.values()].some((t) => {
        if (t.done || !t.isCmd || !t.command) return false;
        const tc = bareCommand(t.command);
        return tc === cmd || tc.endsWith(cmd) || cmd.endsWith(tc);
      }));
    }
    if (owner) out.set(owner.key, 'ok');
  }
  if ((questions || []).some(Boolean) && !out.has('main')) out.set('main', 'answer');
  return out;
}

/** Tests only. */
export function _resetAgentTerminals() { convs.clear(); }
