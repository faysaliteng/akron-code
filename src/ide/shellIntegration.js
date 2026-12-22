// Terminal shell integration: OSC 133 (FinalTerm) / OSC 633 (VS Code) parsing and per-command tracking.
// Pure functions only, so TerminalPanel can wire them to xterm and tests can run them in Node.

export const OSC_FINAL_TERM = 133;
export const OSC_VSCODE = 633;
export const MAX_OUTPUT_BYTES = 8 * 1024;

/** Reverses the shell-side escaping: \\ -> \, \xHH -> char. */
export function unescapeOscValue(value) {
  const s = String(value == null ? '' : value);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      const nx = s[i + 1];
      if (nx === '\\') { out += '\\'; i++; continue; }
      if (nx === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) {
        out += String.fromCharCode(parseInt(s.slice(i + 2, i + 4), 16));
        i += 3;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function parseExitCode(raw) {
  if (raw == null || raw === '') return undefined;
  const n = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Parses the payload of an OSC 133 / 633 sequence (the part after "133;" / "633;").
 * Returns { type, ... } or null when the sequence is not one we understand.
 *   promptStart | commandStart | executed | finished{exitCode} | commandLine{commandLine} | property{key,value}
 */
export function parseShellIntegrationOsc(ident, data, nonce) {
  const id = Number(ident);
  if (id !== OSC_FINAL_TERM && id !== OSC_VSCODE) return null;
  // Every genuine sequence ends with this terminal's secret nonce as its last ';' field. Program output
  // (cat of a file) cannot know it, so a forged "command finished" / command line is dropped. A terminal
  // without a nonce (no shell integration) tracks nothing.
  if (typeof nonce !== 'string' || !nonce) return null;
  const whole = String(data == null ? '' : data);
  const last = whole.lastIndexOf(';');
  if (last === -1 || whole.slice(last + 1) !== nonce) return null;
  const s = whole.slice(0, last);
  const semi = s.indexOf(';');
  const cmd = semi === -1 ? s : s.slice(0, semi);
  const rest = semi === -1 ? '' : s.slice(semi + 1);
  switch (cmd) {
    case 'A': return { type: 'promptStart' };
    case 'B': return { type: 'commandStart' };
    case 'C': return { type: 'executed' };
    case 'D': {
      // "D;<exit>" possibly followed by ";key=value" options (FinalTerm allows extras).
      const code = rest.split(';')[0];
      return { type: 'finished', exitCode: parseExitCode(code) };
    }
    case 'E': {
      if (id !== OSC_VSCODE) return null;
      // "E;<cmdline>" — the command line itself never contains a raw ';' (escaped as \x3b).
      const line = rest.split(';')[0];
      return { type: 'commandLine', commandLine: unescapeOscValue(line) };
    }
    case 'P': {
      const eq = rest.indexOf('=');
      if (eq <= 0) return null;
      return { type: 'property', key: rest.slice(0, eq), value: unescapeOscValue(rest.slice(eq + 1)) };
    }
    default:
      return null;
  }
}

/** Which events need a buffer position (marker) recorded by the caller. */
export function eventNeedsAnchor(evt) {
  return !!evt && (evt.type === 'commandStart' || evt.type === 'executed' || evt.type === 'finished' || evt.type === 'promptStart');
}

/**
 * Per-terminal command state machine. `handle(evt, anchor)` returns a finished command record
 * ({ commandLine, cwd, exitCode, durationMs, startedAt, finishedAt, anchors }) when a D arrives.
 * `anchor` is opaque to the tracker (TerminalPanel passes xterm markers + cursor columns).
 */
export function createCommandTracker(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  let cwd = options.cwd || '';
  let current = null;
  let seq = 0;
  return {
    get cwd() { return cwd; },
    get current() { return current; },
    handle(evt, anchor = null) {
      if (!evt) return null;
      switch (evt.type) {
        case 'promptStart':
          // A prompt without D for a running command means the shell lost it (e.g. Ctrl-C in some shells).
          current = { id: ++seq, promptAnchor: anchor };
          return null;
        case 'commandStart':
          if (!current) current = { id: ++seq };
          current.commandAnchor = anchor;
          return null;
        case 'commandLine':
          if (!current) current = { id: ++seq };
          current.commandLine = evt.commandLine;
          return null;
        case 'executed':
          if (!current) current = { id: ++seq };
          current.startedAt = now();
          current.outputAnchor = anchor;
          current.cwd = cwd;
          return null;
        case 'finished': {
          if (!current || current.startedAt == null) { current = null; return null; }
          const finishedAt = now();
          const rec = {
            id: current.id,
            commandLine: current.commandLine || '',
            cwd: current.cwd || cwd,
            exitCode: evt.exitCode,
            startedAt: current.startedAt,
            finishedAt,
            durationMs: Math.max(0, finishedAt - current.startedAt),
            anchors: { prompt: current.promptAnchor || null, command: current.commandAnchor || null, output: current.outputAnchor || null, end: anchor },
          };
          current = null;
          return rec;
        }
        case 'property':
          if (evt.key === 'Cwd' && evt.value) cwd = evt.value;
          return null;
        default:
          return null;
      }
    },
  };
}

export function formatDuration(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return `${Math.max(0, Math.round(n))}ms`;
  if (n < 59500) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}s`;
  const total = Math.round(n / 1000); // rounded first: 119.6 s was "1m 60s" (hunt 61)
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}m${s ? ` ${s}s` : ''}`;
}

export function stripAnsi(text) {
  return String(text == null ? '' : text)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/** Caps output at ~maxBytes (UTF-8), keeping the tail where errors usually are. */
export function capOutput(text, maxBytes = MAX_OUTPUT_BYTES) {
  const s = String(text == null ? '' : text).replace(/\s+$/, '');
  if (utf8Length(s) <= maxBytes) return { text: s, truncated: false, omittedChars: 0 };
  let lo = 0;
  let hi = s.length;
  // Binary search the smallest start index whose tail fits.
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (utf8Length(s.slice(mid)) <= maxBytes) hi = mid; else lo = mid + 1;
  }
  let start = lo;
  const nl = s.indexOf('\n', start);
  if (nl !== -1 && nl - start < 200) start = nl + 1; // start on a line boundary
  return { text: s.slice(start), truncated: true, omittedChars: start };
}

export function isFailure(rec) {
  return !!rec && typeof rec.exitCode === 'number' && rec.exitCode !== 0;
}

/** Text for the agent composer when the user clicks "Fix Error with Agent". */
export function buildFixErrorPrompt(rec = {}) {
  const cap = capOutput(stripAnsi(rec.output || ''), MAX_OUTPUT_BYTES);
  const cmd = String(rec.commandLine || '').trim() || '(command line unavailable)';
  const lines = [
    'This terminal command failed. Find the cause and fix it.',
    '',
    `Command: \`${cmd.replace(/`/g, '\\`')}\``,
    `Working directory: ${rec.cwd || '(unknown)'}`,
    `Exit code: ${rec.exitCode == null ? 'unknown' : rec.exitCode}`,
  ];
  if (rec.shell) lines.push(`Shell: ${rec.shell}`);
  if (rec.durationMs != null) lines.push(`Duration: ${formatDuration(rec.durationMs)}`);
  lines.push('', cap.truncated ? `Output (last ${MAX_OUTPUT_BYTES / 1024}KB, earlier output omitted):` : 'Output:');
  lines.push('```', cap.text || '(no output)', '```');
  return lines.join('\n');
}

/** The badge when a row has little room: just the mark ("✓", "•"), or "✗ Fix ▸" for a failure. */
export function badgeShortLabel(rec, failed = false) {
  if (failed) return '✗ Fix ▸';
  if (!rec || rec.exitCode == null) return '•';
  return rec.exitCode === 0 ? '✓' : `✗ ${rec.exitCode}`;
}

/**
 * Where a command's status badge goes, at the right end of a row (owner's check, 4 Dec: it was
 * drawn over a long command). cmdRows: the command's rows with their free cells, first to last;
 * out: the first output row with its free cells, or null when the command printed nothing.
 * The full label on the first command row with room; else the short one on a command row with
 * room; else the full label on the first output row with room; else the short one on the last
 * command row, on a solid background (tight).
 */
export function placeBadge(cmdRows, out, full, short) {
  const rows = (cmdRows || []).filter(Boolean);
  const fits = (r, label) => !!r && r.room >= String(label).length + 2;
  for (const r of rows) if (fits(r, full)) return { row: r.row, label: full, tight: false };
  for (const r of rows) if (fits(r, short)) return { row: r.row, label: short, tight: false };
  if (fits(out, full)) return { row: out.row, label: full, tight: false };
  const last = rows[rows.length - 1] || out;
  return last ? { row: last.row, label: short, tight: true } : null;
}

/** Short badge label: "✓ 1.2s" / "✗ 2 · 340ms". */
export function badgeLabel(rec) {
  const d = formatDuration(rec && rec.durationMs);
  if (!rec || rec.exitCode == null) return `• ${d}`;
  return rec.exitCode === 0 ? `✓ ${d}` : `✗ ${rec.exitCode} · ${d}`;
}
