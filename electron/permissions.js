'use strict';
// Permission rules engine — Example's settings.json `permissions` block.
//
//   permissions: {
//     allow: ["Bash(git diff:*)", "Read", "Edit(src/**)"],
//     deny:  ["Bash(rm:*)", "Read(./.env)"],
//     ask:   ["Bash(git push:*)"],
//     defaultMode: "auto" | "manual" | "acceptEdits" | "plan" | "bypass",
//     additionalDirectories: ["/abs/path"]
//   }
//
// A rule is `Tool` (matches every use of the tool) or `Tool(specifier)`. The
// specifier is matched against the tool's primary argument:
//   Bash(cmd:*)      → command starts with `cmd`
//   Bash(cmd *)      → same, with blocklist-style wildcards
//   Edit(src/**)     → file path glob (gitignore-style)
//   Read(./.env)     → exact path (relative to cwd)
//
// Precedence (matches Claude Code): deny > ask > allow > defaultMode.
// Everything here is pure so the parity gate can exercise it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const same = require('./same-file');
const cc = require('./claudeconfig');

const MODES = ['auto', 'manual', 'acceptEdits', 'plan', 'bypass', 'planMode'];

// The argument a specifier is matched against, per tool.
const PRIMARY_ARG = {
  Bash: ['command', 'cmd'],
  // Re-hunt 41: these run a shell command too; Bash(...) rules apply to them (decide/denyMatch below).
  PowerShell: ['command'],
  Monitor: ['command'],
  // Hunt 61: the workspace and terminal aliases, and the CLI bridge's names for the same shells.
  mcp__workspace__bash: ['command', 'cmd'],
  mcp__terminal__run_in_terminal: ['command'],
  mcp__akron__mcp__terminal__run_in_terminal: ['command'],
  mcp__akron__remote_bash: ['command'],
  REPL: ['code'],
  BashOutput: ['bash_id', 'shell_id'],
  KillShell: ['shell_id', 'bash_id'],
  Read: ['file_path', 'path'],
  Write: ['file_path', 'path'],
  Edit: ['file_path', 'path'],
  MultiEdit: ['file_path', 'path'],
  NotebookEdit: ['notebook_path', 'file_path'],
  NotebookRead: ['notebook_path', 'file_path'],
  Glob: ['pattern'],
  Grep: ['pattern'],
  WebFetch: ['url'],
  WebSearch: ['query'],
  Task: ['description', 'prompt'],
  Agent: ['description', 'prompt'],
  Skill: ['skill', 'name'],
};

function primaryArg(toolName, args) {
  const keys = PRIMARY_ARG[toolName] || [];
  for (const k of keys) {
    if (args && args[k] != null) return String(args[k]);
  }
  // Hunt 61: the executors also take `filename`, `file`, `filePath` and `input_path`. A Write with `filename` had
  // no value here, so "always allow" suggested (and saved) the bare rule `Write`: every file.
  if (FILE_RULE_TOOLS.has(toolName)) return filePathArgs(args)[0] || '';
  return '';
}

// The tools whose rules carry a file path (`Read(./.env)`, `Write(src/**)`).
const FILE_RULE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'NotebookRead']);
/** Every non-empty path argument of a file tool call, under any of the names the executors accept. */
function filePathArgs(args) {
  const out = [];
  for (const k of require('./path-args').PATH_ARG_KEYS) {
    const v = args && args[k];
    if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') out.push(String(v));
  }
  return out;
}
/**
 * Hunt 61: the paths a file rule is judged on. The rule used to read `file_path || path` as written while the
 * executor (tools.js) opens `path` first, takes four more names, expands `~` and `$VAR` and resolves against the
 * call's own `cwd`: `Read {path:'~/.ssh/id'}` or `{filename:'.env'}` passed a deny rule, and
 * `Write {file_path:'src/a.js', path:'other'}` was covered by an allow for src/**. A deny or ask rule meets every
 * form (one hit is enough); an allow rule has to cover every path the call names, in the form the executor opens.
 */
function fileRuleValues(args, cwd, allow) {
  const { expandPath } = require('./paths');
  const own = args && typeof args.cwd === 'string' && args.cwd.trim() ? path.resolve(cwd || path.sep, expandPath(args.cwd)) : '';
  const out = new Set();
  for (const v of filePathArgs(args)) {
    const expanded = String(expandPath(v) || '');
    const forms = [expanded];
    // tools.js resolvePath keeps a name with `$` or `~` inside it as written when such a file exists.
    if (!allow || (/[$~]/.test(v) && !v.trim().startsWith('~'))) forms.push(allow ? v.trim() : v);
    for (const f of forms) out.add(own && !/^file:\/\//i.test(f) ? path.resolve(own, f) : f);
  }
  return out.size ? [...out] : [''];
}

// Split a shell command into the simple commands it would run, so a rule
// like `Bash(git diff:*)` can't be used to smuggle `git diff && rm -rf ~`.
// Separators (outside quotes): && || ; | |& & and newlines. Command and
// process substitutions — $(…), `…`, <(…), >(…) — are executed too, so their
// bodies are split recursively and added as extra segments (they are also
// expanded inside double quotes, like the shell does). Redirections such as
// 2>&1 or &> are not separators.
// ---------------------------------------------------------------------------------------------------------
// Here-documents. `cat <<EOF ... EOF`: the body is data (an apostrophe in it is not a quote, a line in it is not
// a command), unless the delimiter is unquoted, when only $( ) and backticks in it run. Without this the body
// was parsed as shell: `it's` hid the next line from every deny rule, and a body line `rm old files` was denied.
// A heredoc whose delimiter line is never found is NOT treated as data (the body is parsed as shell, which
// fails closed), and `<<` inside arithmetic is not a heredoc (the callers check that).
// ---------------------------------------------------------------------------------------------------------
function heredocOp(str, j) { // str[j] and str[j+1] are '<'. -> { delim, quoted, strip, end } or null
  let k = j + 2;
  let strip = false;
  if (str[k] === '-') { strip = true; k++; }
  while (str[k] === ' ' || str[k] === '\t') k++;
  let delim = '';
  let quoted = false;
  while (k < str.length) {
    const c = str[k];
    if (/[\s;&|()<>]/.test(c)) break;
    if (c === '$' && (str[k + 1] === "'" || str[k + 1] === '"')) { k++; continue; } // $'EOF' / $"EOF": the $ is not part of the word
    if (c === "'" || c === '"') {
      const e = str.indexOf(c, k + 1);
      if (e < 0) return null;
      delim += str.slice(k + 1, e); quoted = true; k = e + 1; continue;
    }
    if (c === '\\') { if (k + 1 >= str.length) break; delim += str[k + 1]; quoted = true; k += 2; continue; }
    delim += c; k++;
  }
  if (!delim || (!quoted && /^\d+$/.test(delim))) return null; // `1<<2` is arithmetic
  return { delim, quoted, strip, end: k };
}

// `from` is the index just after the newline that ends the operator line.
function heredocBody(str, from, h) { // -> { body, after, found }
  let p = from;
  while (p <= str.length) {
    const e = str.indexOf('\n', p);
    const lineEnd = e < 0 ? str.length : e;
    const line = str.slice(p, lineEnd);
    if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) return { body: str.slice(from, p), after: e < 0 ? str.length : e + 1, found: true };
    if (e < 0) return { body: str.slice(from), after: str.length, found: false };
    p = e + 1;
  }
  return { body: '', after: str.length, found: false };
}

// The command and process substitutions that run inside an UNQUOTED heredoc body.
function heredocBodySubs(body) {
  const out = [];
  let k = 0;
  while (k < body.length) {
    const c = body[k];
    if (c === '\\') { k += 2; continue; }
    if (c === '$' && body[k + 1] === '(' && body[k + 2] !== '(') { const e = findClosing(body, k + 2); out.push(body.slice(k + 2, e)); k = e + 1; continue; }
    if (c === '`') {
      let e = k + 1;
      while (e < body.length && body[e] !== '`') { if (body[e] === '\\') e++; e++; }
      out.push(body.slice(k + 1, e)); k = e + 1; continue;
    }
    k++;
  }
  return out;
}

// Skip the pending heredoc bodies that start at `from` (just after a newline). -> index after them, or -1 if one is unterminated.
function skipHeredocBodies(str, from, pending) {
  let p = from;
  for (const h of pending) {
    const r = heredocBody(str, p, h);
    if (!r.found) return -1;
    p = r.after;
  }
  return p;
}

// meta (optional, hunt 47): an array that receives one entry per segment: { before, after } (the operator on each
// side: '', ';', '\n', '&&', '||', '|', '&'), { open, close } (subshell parens taken off it) and { sub } (it came from a
// command substitution). protectedShellTargets uses it to know when a `cd` really changes the folder.
function splitCommand(command, meta) {
  const src = String(command || '');
  const segs = [];
  const subs = [];
  let cur = '';
  let lastOp = '';
  let lastIdx = -1;
  let carryOpen = 0;
  const opAfter = (o) => { if (meta && lastIdx >= 0) meta[lastIdx].after = o; lastOp = o; lastIdx = -1; };
  let i = 0;
  let q = null; // "'" | '"'
  let pending = []; // heredocs whose bodies start after the next newline
  const parenDepth = (t) => { let d = 0; for (const ch of t) { if (ch === '(') d++; else if (ch === ')' && d > 0) d--; } return d; };
  const push = () => {
    let t = cur.trim();
    // strip subshell / group wrappers: `( a; b )`, `{ a; }` — only unbalanced
    // ones, so `cat <(ls)` / `echo $(x)` stay intact.
    // Counted once and updated as characters come off (a long run of `{` was quadratic: 46 s).
    const cnt = (str, ch) => str.split(ch).length - 1;
    const cn = { '(': cnt(t, '('), ')': cnt(t, ')'), '{': cnt(t, '{'), '}': cnt(t, '}') };
    let opens = 0;
    let closes = 0;
    for (;;) {
      let n = t;
      if (/^[({]/.test(n)) { const o = n[0]; const cl = o === '(' ? ')' : '}'; if (cn[o] > cn[cl]) { cn[o]--; n = n.slice(1).trim(); if (o === '(') opens++; } }
      const last = n.slice(-1);
      if (last === ')' || last === '}') { const op = last === ')' ? '(' : '{'; if (cn[last] > cn[op]) { cn[last]--; n = n.slice(0, -1).trim(); if (last === ')') closes++; } }
      if (n === t) break;
      t = n;
    }
    if (t) {
      segs.push(t);
      if (meta) { meta.push({ before: lastOp, after: '', open: opens + carryOpen, close: closes, sub: false }); lastIdx = meta.length - 1; carryOpen = 0; }
    } else if (meta) {
      carryOpen += opens;
      if (closes && meta.length) meta[meta.length - 1].close += closes;
    }
    cur = '';
  };
  const readParen = (from) => { // returns index of the matching ')'
    let depth = 1;
    let j = from;
    let qq = null;
    let hp = [];
    while (j < src.length) {
      const c = src[j];
      if (!qq && c === '<' && src[j + 1] === '<' && src[j + 2] !== '<' && src[j - 1] !== '<' && depth === 1) {
        const h = heredocOp(src, j);
        if (h) { hp.push(h); j = h.end; continue; }
      }
      if (!qq && c === '\n' && hp.length) {
        const after = skipHeredocBodies(src, j + 1, hp);
        hp = [];
        if (after >= 0) { j = after; continue; }
      }
      if (qq) {
        if (c === '\\' && (qq === '"' || qq === 'ansi')) { j += 2; continue; }
        if (c === (qq === 'ansi' ? "'" : qq)) qq = null;
      } else if (c === '\\') { j += 2; continue; }
      else if (c === '#' && (j === from || /[\s;&|(]/.test(src[j - 1]))) { while (j < src.length && src[j] !== '\n') j++; continue; }
      else if (c === '$' && src[j + 1] === "'") { qq = 'ansi'; j += 2; continue; }
      else if (c === "'" || c === '"') qq = c;
      else if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) return j; }
      j++;
    }
    return src.length;
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (q === "'") { cur += c; if (c === "'") q = null; i++; continue; }
    if (c === '\\') { cur += c + (n || ''); i += 2; continue; }
    // Bash ANSI-C quoting $'...': a backslash escapes the next character, so \' does not end it. Read as a
    // plain '...' string it hid `; rm -rf ~` inside a quote (hunt, 12 Dec 2026).
    if (!q && c === '$' && n === "'") {
      let j = i + 2;
      while (j < src.length && src[j] !== "'") j += src[j] === '\\' ? 2 : 1;
      cur += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    // substitutions (also live inside double quotes)
    if ((c === '$' || ((c === '<' || c === '>') && !q)) && n === '(' && src[i + 2] !== '(') {
      const end = readParen(i + 2);
      subs.push(src.slice(i + 2, end));
      cur += src.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (c === '`') {
      let end = i + 1;
      while (end < src.length && src[end] !== '`') { if (src[end] === '\\') end++; end++; }
      subs.push(src.slice(i + 1, end));
      cur += src.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (q === '"') { cur += c; if (c === '"') q = null; i++; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; i++; continue; }
    if (c === '<' && n === '<' && src[i + 2] !== '<' && src[i - 1] !== '<' && parenDepth(cur) < 2) {
      const h = heredocOp(src, i);
      if (h) { pending.push(h); cur += src.slice(i, h.end); i = h.end; continue; }
    }
    // A `#` that starts a word is a comment up to the newline: its quotes and `$(` mean nothing (an apostrophe
    // in `ls # it's` swallowed the newline and hid the next command).
    if (c === '#' && (cur === '' || /[\s(]$/.test(cur))) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '\n' && pending.length) {
      const after = skipHeredocBodies(src, i + 1, pending);
      if (after >= 0) {
        let p = i + 1;
        for (const h of pending) {
          const r = heredocBody(src, p, h);
          if (!h.quoted) for (const sb of heredocBodySubs(r.body)) subs.push(sb);
          p = r.after;
        }
        pending = [];
        push(); opAfter('\n'); i = after; continue;
      }
      pending = []; // unterminated: the rest is parsed as shell
    }
    if (c === '\n' || c === ';') { push(); opAfter(c); i++; continue; }
    if (c === '&' && n === '&') { push(); opAfter('&&'); i += 2; continue; }
    if (c === '|' && n === '|') { push(); opAfter('||'); i += 2; continue; }
    // `>|` is the clobbering redirect, not a pipe (an unescaped > right before it).
    if (c === '|' && cur.slice(-1) === '>' && /(^|[^\\])(\\\\)*>$/.test(cur)) { cur += c; i++; continue; }
    if (c === '|') { push(); opAfter('|'); i += (n === '&' ? 2 : 1); continue; }
    if (c === '&') {
      const prev = cur.slice(-1);
      if (prev === '>' || prev === '<' || n === '>') { cur += c; i++; continue; } // 2>&1, &>, >&
      push(); opAfter('&'); i++; continue;
    }
    cur += c;
    i++;
  }
  push();
  for (const s of subs) {
    const sm = meta ? [] : undefined;
    for (const x of splitCommand(s, sm)) segs.push(x);
    if (meta) for (const m of sm) meta.push(Object.assign(m, { sub: true }));
  }
  return segs;
}

// ---------------------------------------------------------------------------------------------------------
// Shell-aware analysis of ONE simple command (hunt re-test, 12 Dec 2026). A deny/ask rule is matched against
// every command a segment really runs, not its raw text: the segment is tokenized the way a shell does it
// (quotes and backslashes removed, redirections taken out, leading VAR=value skipped), a balanced ( ) / { }
// group is opened, and wrappers are unwrapped with their options parsed (bash -c, eval, xargs, find -exec,
// env, sudo, nice, timeout, stdbuf, setsid, busybox, exec, nohup, command, builtin, time ...).
//
// Fail closed: if the command word is only known at run time (a $variable, $(...) or `...`, a glob, a brace
// expansion, an ANSI-C string, an unbalanced quote), or eval / source / . gets a non-literal argument, the
// analysis reports dyn=true. decide() then answers at least 'ask' (never a silent allow) whenever the
// permissions hold a deny or ask rule for Bash, because such a command cannot be matched against it.
// ---------------------------------------------------------------------------------------------------------
// The platform the command will run on. decide() sets it for the call (opts.platform overrides process.platform
// so tests can pretend to be Linux or Windows). macOS and Windows file systems ignore case, so `RM x` runs rm there.
let CUR_PLATFORM = process.platform;
const platformFolds = () => CUR_PLATFORM !== 'linux';
// Windows executable names and paths: their case never matters, on any platform.
const WINEXE_RE = /\.(exe|cmd|bat|com)$/i;
const WINPATH_RE = /^[A-Za-z]:[\\/]|\\/;
// Windows paths written without quotes lose their backslashes in the tokenizer (`C:\Windows\System32\cmd.exe`,
// `C:\Program Files\Git\bin\bash.exe`, `%SystemRoot%\System32\cmd.exe`): quote the command word first.
function quoteWinPath(t) {
  const m = /^(?:([A-Za-z]:\\|\\\\)|\.{1,2}\\|%[A-Za-z_][^%\s]*%\\)/.exec(t);
  if (!m) return t;
  let end = -1;
  if (m[1]) { const ex = /^[^"'<>|;&]*?\.(?:exe|cmd|bat|com)(?=\s|$)/i.exec(t); if (ex) end = ex[0].length; }
  if (end < 0) { end = t.search(/\s/); if (end < 0) end = t.length; }
  const first = t.slice(0, end);
  if (/['"]/.test(first)) return t;
  return `'${first}'` + t.slice(end);
}

function findClosing(str, from) { // index of the ')' matching an already-opened '(' (quote and heredoc aware), or str.length
  let depth = 1;
  let j = from;
  let qq = null;
  let hp = [];
  while (j < str.length) {
    const c = str[j];
    if (!qq && c === '<' && str[j + 1] === '<' && str[j + 2] !== '<' && str[j - 1] !== '<' && depth === 1) {
      const h = heredocOp(str, j);
      if (h) { hp.push(h); j = h.end; continue; }
    }
    if (!qq && c === '\n' && hp.length) {
      const after = skipHeredocBodies(str, j + 1, hp);
      hp = [];
      if (after >= 0) { j = after; continue; }
    }
    if (qq) {
      if (c === '\\' && qq === '"') { j += 2; continue; }
      if (c === qq) qq = null;
    } else if (c === '\\') { j += 2; continue; }
    else if (c === '#' && (j === from || /[\s;&|(]/.test(str[j - 1]))) { while (j < str.length && str[j] !== '\n') j++; continue; }
    else if (c === "'" || c === '"') qq = c;
    else if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return j; }
    j++;
  }
  return str.length;
}

const DYN_AFTER_DOLLAR = /[A-Za-z_{(0-9@*#?!$-]/;

// Split a simple command into words and redirections. Words carry their unquoted text and flags.
function shellTokenize(seg) {
  const s = String(seg || '');
  const n = s.length;
  const words = [];
  const redirs = [];
  let unbalanced = false;
  let i = 0;
  const readWord = (start) => {
    let j = start;
    let text = '';
    let dyn = false;
    let glob = false;
    let brace = false;
    let brk = false;
    while (j < n) {
      const c = s[j];
      if (/\s/.test(c)) break;
      if ((c === '<' || c === '>') && s[j + 1] === '(') { const e = findClosing(s, j + 2); text += s.slice(j, e + 1); dyn = true; j = e + 1; continue; }
      if (c === '<' || c === '>') break;
      if (c === '&' && s[j + 1] === '>') break;
      if (c === "'") {
        const e = s.indexOf("'", j + 1);
        if (e < 0) { unbalanced = true; text += s.slice(j + 1); j = n; break; }
        text += s.slice(j + 1, e); j = e + 1; continue;
      }
      if (c === '"') {
        j++;
        for (;;) {
          if (j >= n) { unbalanced = true; break; }
          const d = s[j];
          if (d === '"') { j++; break; }
          if (d === '\\' && j + 1 < n) { const e = s[j + 1]; if ('$`"\\\n'.includes(e)) { if (e !== '\n') text += e; } else text += '\\' + e; j += 2; continue; }
          if (d === '$' && s[j + 1] === '(' && s[j + 2] !== '(') { const e = findClosing(s, j + 2); text += s.slice(j, e + 1); dyn = true; j = e + 1; continue; }
          if (d === '$' && DYN_AFTER_DOLLAR.test(s[j + 1] || '')) dyn = true;
          if (d === '`') dyn = true;
          text += d; j++;
        }
        continue;
      }
      if (c === '$' && s[j + 1] === "'") {
        let e = j + 2;
        while (e < n && s[e] !== "'") e += s[e] === '\\' ? 2 : 1;
        if (e >= n) unbalanced = true;
        const inner = s.slice(j + 2, e);
        if (inner.includes('\\')) dyn = true; // escapes (\x72m) are not decoded here
        text += inner; j = e + 1; continue;
      }
      if (c === '$' && s[j + 1] === '(') { const e = findClosing(s, j + 2); text += s.slice(j, e + 1); dyn = true; j = e + 1; continue; }
      if (c === '$' && s[j + 1] === '{') { let e = s.indexOf('}', j + 2); if (e < 0) { e = n - 1; unbalanced = true; } text += s.slice(j, e + 1); dyn = true; j = e + 1; continue; }
      if (c === '$') { if (DYN_AFTER_DOLLAR.test(s[j + 1] || '')) dyn = true; text += c; j++; continue; }
      if (c === '`') {
        let e = j + 1;
        while (e < n && s[e] !== '`') e += s[e] === '\\' ? 2 : 1;
        if (e >= n) unbalanced = true;
        text += s.slice(j, e + 1); dyn = true; j = e + 1; continue;
      }
      if (c === '\\') { if (j + 1 < n && s[j + 1] !== '\n') text += s[j + 1]; j += 2; continue; }
      if (c === '*' || c === '?') glob = true;
      if (c === '[') brk = true;
      if (c === '{') brace = true;
      text += c; j++;
    }
    if (brk && /\[.+\]/.test(text)) glob = true;
    if (brace && /\{.*(,|\.\.).*\}/.test(text)) dyn = true;
    return { text, dyn, glob, end: j };
  };
  while (i < n) {
    if (/\s/.test(s[i])) { i++; continue; }
    const rest = s.slice(i);
    const m = /^(\d*)(>>|>\||>&|<<<|<<-|<<|<&|<>|>|<)/.exec(rest) || (/^&>>?/.test(rest) ? [rest.match(/^&>>?/)[0], '', rest.match(/^&>>?/)[0]] : null);
    if (m && !(rest[m[0].length - 1] && (m[2] === '>' || m[2] === '<') && rest[m[0].length] === '(')) {
      const op = m[2];
      i += m[0].length;
      while (i < n && /\s/.test(s[i])) i++;
      const t = readWord(i);
      i = t.end;
      const dup = (op === '>&' || op === '<&') && /^(\d+|-)$/.test(t.text);
      redirs.push({ op, target: t.text, dyn: t.dyn || t.glob, dup, write: /[>]/.test(op) && !dup });
      continue;
    }
    const w = readWord(i);
    if (w.end === i) { i++; continue; }
    words.push(w);
    i = w.end;
  }
  return { words, redirs, unbalanced };
}

const BARE_LEAD = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '(']);
const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash', 'mksh', 'rbash', 'pwsh', 'powershell']);
// A path that is the command's own standard input (or another open descriptor): the script it names is not on disk.
const STDIN_PATH_RE = /^(\/dev\/(stdin|fd\/\d+)|\/proc\/(self|\d+)\/fd\/\d+|-)$/;
const ENV_ARG_OPTS = new Set(['-u', '--unset', '-C', '--chdir']);
const SUDO_ARG_OPTS = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T', '-R', '--user', '--group', '--host', '--prompt', '--chdir']);
const XARGS_ARG_OPTS = new Set(['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '-l', '-J', '--max-args', '--max-procs', '--max-lines', '--delimiter', '--arg-file', '--replace', '--max-chars', '--eof']);
const GIT_ARG_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source', '--exec-path']);
const PARALLEL_ARG_OPTS = new Set(['-j', '-n', '-N', '-L', '-S', '-a', '-I', '-E', '-d', '-s', '--jobs', '--max-args', '--max-replace-args', '--max-lines', '--sshlogin', '--arg-file', '--replace', '--delimiter', '--colsep', '--results', '--joblog', '--tag-string', '--eta-string', '--workdir', '--timeout', '--retries', '--load', '--delay']);
const WRAP_ARG_OPTS = {
  pkexec: new Set(['--user']),
  strace: new Set(['-e', '-o', '-p', '-s', '-u', '-E', '-P', '-b', '-I', '-O', '-a', '-X', '-U', '-S', '-Z']),
  ltrace: new Set(['-e', '-o', '-p', '-s', '-u', '-n', '-l', '-a', '-A', '-w', '-F']),
  torsocks: new Set(['-a', '-p', '-u', '-P', '-i']),
  proxychains: new Set(['-f']),
  proxychains4: new Set(['-f']),
  nsenter: new Set(['-t', '-S', '-G', '-w', '--target', '--setuid', '--setgid', '--wd']),
  unshare: new Set(['-R', '-w', '-S', '-G', '--root', '--wd', '--setuid', '--setgid', '--propagation', '--monotonic', '--boottime']),
  'systemd-run': new Set(['-p', '-u', '-E', '-H', '-M', '-G', '--property', '--unit', '--description', '--slice', '--uid', '--gid', '--setenv', '--working-directory', '--host', '--machine', '--on-active', '--on-calendar', '--service-type', '--nice']),
};
const SH_ARG_OPTS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);

function skipOpts(args, argOpts) { // index of the first argument that is not an option (or an option's value)
  let k = 0;
  while (k < args.length) {
    const t = args[k].text;
    if (t === '--') { k++; break; }
    if (!t.startsWith('-') || t === '-') break;
    k += argOpts.has(t) ? 2 : 1;
  }
  return k;
}

function addForms(texts, out) {
  if (!texts.length) return;
  out.forms.add(texts.join(' '));
  if (out.cmds && out.cmds.length < 200) out.cmds.push(texts.slice()); // hunt 45: the words, for shell write targets
  const first = texts[0];
  let base = first;
  if (first.includes('/') || first.includes('\\')) {
    base = first.split(/[\\/]/).pop();
    if (base) out.forms.add([base, ...texts.slice(1)].join(' '));
  }
  // names inside a cmd / PowerShell string, with .exe, or from a Windows path ignore case
  if (base && (out.ctx || platformFolds() || WINEXE_RE.test(base) || WINPATH_RE.test(first))) {
    out.forms.add([base.replace(WINEXE_RE, '').toLowerCase(), ...texts.slice(1)].join(' '));
  }
}

const PWSH_VALUE_OPTS = ['executionpolicy', 'windowstyle', 'workingdirectory', 'configurationname', 'version', 'inputformat', 'outputformat', 'psconsolefile', 'custompipename', 'encodedarguments', 'settingsfile'];
const PS_ALIASES = new Set(['%', '?', 'foreach', 'where', 'icm', 'iex', 'saps', 'start']);
const START_PROCESS_SWITCHES = new Set(['wait', 'passthru', 'nonewwindow', 'usenewenvironment', 'loaduserprofile', 'ws']);
const START_PROCESS_VALUED = ['workingdirectory', 'verb', 'windowstyle', 'redirectstandardinput', 'redirectstandardoutput', 'redirectstandarderror', 'credential', 'environment'];
// Start-Process / saps / start: the program (-FilePath or the first bare word) plus its -ArgumentList, as one command line.
// Returns null when no program can be read off.
function startProcessLine(args, out) {
  let file = null; let list = null; let pos = 0;
  for (let k = 0; k < args.length; k++) {
    const t = args[k].text;
    const m = /^-([A-Za-z]+)(?::([\s\S]*))?$/.exec(t);
    if (!m) {
      if (pos === 0 && file == null) file = args[k]; else if (pos <= 1 && list == null) list = [args[k]]; else if (list) list.push(args[k]);
      pos++;
      continue;
    }
    const name = m[1].toLowerCase();
    const inline = m[2];
    const take = () => (inline != null ? [{ text: inline, dyn: args[k].dyn }] : (args[++k] ? [args[k]] : []));
    if (name === 'f' || name === 'fi' || (name.length > 1 && 'filepath'.startsWith(name))) { file = take()[0] || null; continue; }
    if (name === 'args' || name === 'a' || (name.length > 1 && 'argumentlist'.startsWith(name))) {
      const v = take();
      list = (list || []).concat(v);
      // `-ArgumentList a,b`: the words of one comma list
      continue;
    }
    if (START_PROCESS_SWITCHES.has(name)) continue;
    if (name.length > 1 && START_PROCESS_VALUED.some((o) => o.startsWith(name))) { take(); continue; }
  }
  if (!file || (!file.text && !(list && list.length))) return null;
  if (file.dyn || (list && list.some((a) => a.dyn))) out.dyn = true;
  const argText = list ? list.map((a) => a.text.replace(/,/g, ' ')).join(' ') : '';
  return (file.text + ' ' + argText).trim();
}

// Inner text of every outermost `( )`, `@( )` or `$( )` group in a PowerShell string (an unclosed group runs to the end).
function psGroups(str) {
  const res = [];
  let depth = 0;
  let from = -1;
  for (let j = 0; j < str.length; j++) {
    const c = str[j];
    if (c === '(') { if (depth === 0) from = j + 1; depth++; }
    else if (c === ')' && depth > 0) { depth--; if (depth === 0) res.push(str.slice(from, j)); }
  }
  if (depth > 0) res.push(str.slice(from));
  return res.filter((x) => x.trim());
}

// A git configuration value that git runs as a command (config key lower-cased, value as typed): the command string, or null.
const GIT_CMD_KEY_RE = /^(core\.(fsmonitor|sshcommand|pager|editor|askpass|gitproxy)|sequence\.editor|diff\.external|diff\..+\.(textconv|command)|.+\.cmd|core\.alternaterefscommand|gpg\.ssh\.defaultkeycommand|trailer\..+\.command|submodule\..+\.update|gpg\.program|gpg\..+\.program|filter\..+\.(clean|smudge|process)|merge\..+\.driver|credential\.(.+\.)?helper|pager\..+|web\.browser|interactive\.difffilter|uploadpack\.packobjectshook|remote\..+\.(uploadpack|receivepack|vcs))$/;
function gitConfigCommand(key, value) {
  const k = String(key).trim().toLowerCase();
  if (!GIT_CMD_KEY_RE.test(k)) return null;
  const v = String(value).trim();
  if (!v || /^(true|false|yes|no|on|off|0|1)$/i.test(v)) return null;
  if (/^credential\.(.+\.)?helper$/.test(k)) {
    if (v[0] === '!') return v.slice(1);
    return v.includes('/') || v.includes('\\') ? v : 'git-credential-' + v; // an absolute path is the program itself, a name is git-credential-<name>
  }
  if (/^remote\..+\.vcs$/.test(k)) return 'git-remote-' + v;
  if (/^submodule\..+\.update$/.test(k)) return v[0] === '!' ? v.slice(1) : null; // only the `!command` form runs a program
  return v[0] === '!' && /\.cmd$/.test(k) ? v.slice(1) : v;
}

// A configuration setting that makes git run a program whose text cannot be read here (`ext::` remotes): true when it must ask.
function gitConfigDyn(key, value) {
  const k = String(key).trim().toLowerCase();
  const v = String(value).trim();
  if (k === 'protocol.ext.allow') return /^(always|user)$/i.test(v);
  if (/^url\..+\.(push)?insteadof$/.test(k)) return /^ext::/i.test(v);
  return false;
}

function walkWords(words, depth, out) {
  if (depth > 8) { out.dyn = true; return; }
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(w.text)) { i++; continue; }
    if (BARE_LEAD.has(w.text) && !w.dyn) { i++; continue; }
    break;
  }
  if (i >= words.length) return;
  if (out.ctx === 'cmd' && /^@./.test(words[i].text)) { words = words.slice(); words[i] = Object.assign({}, words[i], { text: words[i].text.slice(1) }); } // cmd: @del x
  const cmd = words[i];
  const args = words.slice(i + 1);
  const isComspec = /^(%comspec%|\$env:comspec|\$\{env:comspec\})$/i.test(cmd.text); // the command interpreter by variable
  const again = (ws) => walkWords(ws, depth + 1, out);
  const runString = (str) => { for (const sg of splitCommand(str)) analyzeInto(sg, depth + 1, out); };
  // a string for cmd.exe (^ escapes) or PowerShell ({ } blocks, call operators), where names ignore case
  const runCtx = (ctx, str) => {
    const prev = out.ctx;
    out.ctx = ctx;
    try {
      if (ctx === 'cmd') str = str.replace(/\^([\s\S]?)/g, '$1').replace(/^\s*@/, '');
      else {
        if (/(^|[;&|{]\s*)[&.]\s+[$(]/.test(str)) out.dyn = true; // `& $cmd args`: the command is only known at run time
        str = str.replace(/(^|[;&|]\s*)&\s+/g, '$1').replace(/[{}]/g, ';').replace(/(^|[;&|]\s*)[.&](?=\s|$)/g, '$1');
      }
      runString(str);
    } finally { out.ctx = prev; }
  };
  const runPs = (str) => runCtx('ps', str);
  if (out.ctx === 'ps') {
    // PowerShell sub-expressions run their inside: `(rm x)`, `@(rm x)`, `$(rm x)`, `$x = (Remove-Item y)`, `Write-Output (rm x)`
    const whole = words.map((w) => w.text).join(' ');
    if (/\[scriptblock\]\s*::\s*create\s*\(|\.\s*invoke(returnasis)?\s*\(|\.\s*createnewscriptblock\s*\(|\bnew-?scriptblock\b/i.test(whole)) out.dyn = true; // a script block built at run time
    for (const inner of psGroups(whole)) runPs(inner);
  }
  if (out.ctx === 'ps' && /^\$/.test(cmd.text) && !isComspec) {
    // a PowerShell statement that starts with a variable: `$x = Remove-Item y` runs the right-hand side, `$_.Name` is only an expression
    if (args[0] && /^[-+*/]?=$/.test(args[0].text)) { if (args.length > 1) again(args.slice(1)); }
    return;
  }
  if ((cmd.dyn || cmd.glob) && !isComspec) out.dyn = true;
  if (out.ctx === 'cmd' && /%/.test(cmd.text) && !isComspec) out.dyn = true; // `%x% args` / `%i args`: the program is a variable
  addForms(words.slice(i).map((w) => w.text), out);
  let base = isComspec ? 'cmd' : cmd.text.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|com)$/i, '');
  const baseL = base.toLowerCase();
  // case: the platform's file system, a cmd / PowerShell string, .exe, a Windows path, or a hyphenated cmdlet
  if (platformFolds() || out.ctx || WINEXE_RE.test(cmd.text) || WINPATH_RE.test(cmd.text) || /^[A-Za-z]+-[A-Za-z]+$/.test(base)) base = baseL;
  if (baseL === 'cmd') {
    // cmd /c "del x", cmd /k ..., cmd /d /s /c ...: the rest of the line is the command string
    for (let k = 0; k < args.length; k++) {
      const m = /^\/[ckr]/i.exec(args[k].text);
      if (!m) continue;
      const str = [args[k].text.slice(2), ...args.slice(k + 1).map((a) => a.text)].join(' ').trim();
      if (args.slice(k).some((a) => a.dyn)) out.dyn = true;
      if (str) runCtx('cmd', str); else out.dyn = true;
      return;
    }
    return;
  }
  if (baseL === 'pwsh' || baseL === 'powershell') {
    for (let k = 0; k < args.length; k++) {
      const m = /^[-/]([A-Za-z]+)(?::([\s\S]*))?$/.exec(args[k].text);
      if (!m) continue;
      const name = m[1].toLowerCase();
      const isCmd = name[0] === 'c' && 'command'.startsWith(name);
      const isEnc = name === 'ec' || (name[0] === 'e' && 'encodedcommand'.startsWith(name)); // -e -ec -en -enc ... all mean -EncodedCommand
      if (!isCmd && !isEnc) continue;
      const vals = m[2] != null ? [m[2], ...args.slice(k + 1).map((a) => a.text)] : args.slice(k + 1).map((a) => a.text);
      if (args.slice(k).some((a) => a.dyn)) out.dyn = true;
      if (!vals.length || (vals[0] === '-' && isCmd)) { out.dyn = true; return; }
      if (isEnc) {
        let dec = '';
        if (/^[A-Za-z0-9+/]+={0,2}$/.test(vals[0])) { try { dec = Buffer.from(vals[0], 'base64').toString('utf16le'); } catch (_) { dec = ''; } }
        if (!dec.trim() || /[\uFFFD\u0000]/.test(dec)) { out.dyn = true; return; }
        vals.length = 0; vals.push(dec);
      }
      runPs(vals.join(' '));
      return;
    }
    // no -Command: a bare argument after the options is the command (`powershell Remove-Item x`); -File runs a script
    let k = 0;
    let file = false;
    while (k < args.length) {
      const m = /^[-/]([A-Za-z]+)(?::[\s\S]*)?$/.exec(args[k].text);
      if (!m) break;
      const name = m[1].toLowerCase();
      if (name === 'f' || (name.length > 1 && 'file'.startsWith(name))) file = true;
      k += !/:/.test(args[k].text) && PWSH_VALUE_OPTS.some((o) => name.length > 1 && o.startsWith(name) || name === 'ep' || name === 'w' || name === 'wd') ? 2 : 1;
    }
    if (!file && k < args.length && args[k].text !== '-') {
      if (args.slice(k).some((a) => a.dyn)) out.dyn = true;
      runPs(args.slice(k).map((a) => a.text).join(' '));
      return;
    }
  }
  if (SHELL_NAMES.has(baseL)) {
    let k = 0;
    let c = false;
    while (k < args.length) {
      const t = args[k].text;
      if (t === '--') { k++; break; }
      if (!/^[-+]/.test(t) || t === '-' || t === '+') break;
      if (/^-[A-Za-z]*c/.test(t)) c = true;
      k += SH_ARG_OPTS.has(t) ? 2 : 1;
    }
    if (c && args[k]) { if (args[k].dyn) out.dyn = true; runString(args[k].text); }
    else if (c) out.dyn = true;
    else {
      // No -c: the shell runs a script FILE, or reads its commands from standard input (`echo rm x | sh`,
      // `sh <<< 'rm x'`, `sh -s`, `bash /dev/stdin`, `bash <(echo rm x)`). Those commands cannot be matched
      // against a rule, so they count as run-time commands.
      const opts = args.slice(0, k).map((a) => a.text);
      const info = opts.some((t) => /^(--version|--help|-h|-n)$/.test(t));
      const script = args[k];
      if (!info) {
        if (/^(pwsh|powershell)$/i.test(base)) {
          if (!args.length || args.some((a) => a.text === '-' || /^-e(nc|ncodedcommand)?$/i.test(a.text))) out.dyn = true;
        } else if (!script || opts.some((t) => /^-[A-Za-z]*[si]/.test(t) && !/^-[A-Za-z]*c/.test(t)) || opts.includes('--stdin')) out.dyn = true;
        else if (STDIN_PATH_RE.test(script.text) || /^[<>]\(/.test(script.text)) out.dyn = true;
      }
    }
    return;
  }
  // PowerShell script blocks ({ ... }) after a cmdlet or alias run their body: ForEach-Object { Remove-Item $_ },
  // Invoke-Command -ScriptBlock { ... }, % { ... }, . { ... }
  if (out.ctx === 'ps' || /^[A-Za-z]+-[A-Za-z]+$/.test(base) || PS_ALIASES.has(baseL) || base === '.' || base === '&') {
    const b = args.findIndex((a) => a.text.startsWith('{'));
    if (b >= 0) { runPs(args.slice(b).map((a) => a.text).join(' ')); if (base === '.' || base === '&') return; }
  }
  switch (base) {
    case 'iex': case 'invoke-expression': {
      if (!args.length || args.some((a) => a.dyn || a.glob || /^[(@&]|[$`]/.test(a.text))) out.dyn = true;
      runPs(args.map((a) => a.text).join(' '));
      return;
    }
    case 'start-process': case 'saps': case 'start': {
      const cmdStyle = base === 'start' && (out.ctx === 'cmd' || !out.ctx || /^\//.test((args[0] || {}).text || ''));
      if (base === 'start' && !args.length) return;
      if (cmdStyle) {
        // cmd's start: [/options] ["title"] program params
        const sk = (arr) => { let k = 0; while (k < arr.length && /^\/[A-Za-z]/.test(arr[k].text)) k += /^\/(d|node|affinity)$/i.test(arr[k].text) ? 2 : 1; return arr.slice(k); };
        const rest = sk(args);
        if (rest.some((a) => a.dyn)) out.dyn = true;
        if (rest.length) {
          again(rest);
          if (rest.length > 1) again(sk(rest.slice(1))); // the first word may be the window title
        }
      }
      if (base !== 'start' || out.ctx !== 'cmd') {
        const line = startProcessLine(args, out);
        if (line) runPs(line); else if (base !== 'start') out.dyn = true;
      }
      return;
    }
    case 'call': { again(args); return; }
    case 'wsl': {
      const k = skipOpts(args, new Set(['-d', '--distribution', '-u', '--user', '--cd', '--shell-type', '--distribution-id']));
      if (k < args.length) again(args.slice(k));
      return;
    }
    case 'eval': {
      if (args.some((a) => a.dyn || a.glob)) out.dyn = true;
      runString(args.map((a) => a.text).join(' '));
      return;
    }
    case 'source': case '.': {
      if (args[0] && args[0].text.startsWith('{')) return; // PowerShell `. { block }`, analysed above
      if (!args[0] || args[0].dyn || args[0].glob || STDIN_PATH_RE.test(args[0].text) || /^[<>]\(/.test(args[0].text)) out.dyn = true;
      return;
    }
    case 'command': case 'builtin': case 'nohup': case 'setsid': case 'time': case 'exec': case 'caffeinate': case 'arch': {
      if (base === 'command' && args.some((a) => /^-[a-zA-Z]*[vV]/.test(a.text))) return; // only looks the name up
      const k = skipOpts(args, base === 'exec' ? new Set(['-a']) : base === 'time' ? new Set(['-f', '-o', '--format', '--output']) : base === 'caffeinate' ? new Set(['-t', '-w']) : new Set());
      again(args.slice(k));
      return;
    }
    case 'busybox': { again(args); return; }
    case 'git': {
      // Global options come before the subcommand: `git -C . push`, `git --no-pager push`, `git -c x=y push`.
      let k = 0;
      const aliases = [];
      const cmds = []; // command strings that git runs through its configuration: { cmd, dyn }
      const addCfg = (key, value, dyn) => {
        const c = gitConfigCommand(key, value);
        if (c) cmds.push({ cmd: c, dyn: !!dyn });
        if (gitConfigDyn(key, value)) out.dyn = true;
      };
      while (k < args.length) {
        const t = args[k].text;
        if (!t.startsWith('-') || t === '-') break;
        // `git -c alias.x=!rm x x`: a shell alias runs its command (with the words after the alias name appended)
        const am = (t === '-c' && args[k + 1]) ? /^alias\.([^=]+)=!([\s\S]*)$/i.exec(args[k + 1].text) : null;
        if (am) aliases.push({ name: am[1], cmd: am[2], dyn: args[k + 1].dyn });
        if (t === '-c' && args[k + 1]) {
          const eq = args[k + 1].text.indexOf('=');
          if (eq > 0) addCfg(args[k + 1].text.slice(0, eq), args[k + 1].text.slice(eq + 1), args[k + 1].dyn); 
        }
        // `--config-env=core.pager=VAR`: the value comes from an environment variable, which cannot be read here
        const ce = t === '--config-env' ? (args[k + 1] ? args[k + 1].text : '') : (t.startsWith('--config-env=') ? t.slice(13) : null);
        if (ce != null) { const eq = ce.indexOf('='); if (eq > 0 && (gitConfigCommand(ce.slice(0, eq), 'x') || /^(protocol\.ext\.allow|url\..+\.(push)?insteadof)$/i.test(ce.slice(0, eq).trim()))) out.dyn = true; }
        k += GIT_ARG_OPTS.has(t) ? 2 : 1;
      }
      if (k > 0 && k < args.length) addForms(['git', ...args.slice(k).map((a) => a.text)], out);
      for (const al of aliases) {
        if (al.dyn) out.dyn = true;
        const extra = k < args.length && args[k].text === al.name ? args.slice(k + 1).map((a) => a.text).join(' ') : '';
        const line = (al.cmd + ' ' + extra).trim();
        if (!line) { out.dyn = true; continue; }
        runString(line);
      }
      // options and subcommands that run a command
      const sub = k < args.length ? args[k].text.toLowerCase() : '';
      const rest = args.slice(k + 1);
      // value of `--name=v`, `--name v`, any unambiguous prefix of the long name (`--exe`), `-x v`, `-xv`, and the short flag inside a bundle (`-ix v`, `-qu v`)
      const optVal = (names, shortNames) => {
        for (let j = 0; j < rest.length; j++) {
          const t = rest[j].text;
          if (t === '--') break;
          let v = null;
          const next = () => rest[j + 1] || { text: '', dyn: true };
          if (t.startsWith('--')) {
            const eq = t.indexOf('=');
            const nm = eq >= 0 ? t.slice(0, eq) : t;
            if (nm.length >= 5 && names.some((n) => n.startsWith(nm))) v = eq >= 0 ? { text: t.slice(eq + 1), dyn: rest[j].dyn } : next();
          } else if (shortNames.length) {
            const bm = /^-[A-Za-z]+/.exec(t);
            if (bm) {
              for (let q = 1; q < bm[0].length && !v; q++) {
                if (shortNames.includes('-' + bm[0][q])) { const r = t.slice(q + 1); v = r ? { text: r, dyn: rest[j].dyn } : next(); }
              }
            }
          }
          if (v) cmds.push({ cmd: v.text, dyn: !!v.dyn });
        }
      };
      // `-c k=v`, `-ck=v`, `--config k=v`, `--config=k=v` after the subcommand (clone, submodule)
      const subConfig = () => {
        for (let j = 0; j < rest.length; j++) {
          const t = rest[j].text;
          if (t === '--') break;
          let kv = null;
          if (t === '-c' || t === '--config') kv = rest[j + 1];
          else if (t.startsWith('--config=')) kv = { text: t.slice(9), dyn: rest[j].dyn };
          else if (/^-c[A-Za-z][\w.-]*\./.test(t) || /^-c[^-=\s][^=]*\.[^=]*=/.test(t)) kv = { text: t.slice(2), dyn: rest[j].dyn };
          if (kv) { const eq = kv.text.indexOf('='); if (eq > 0) addCfg(kv.text.slice(0, eq), kv.text.slice(eq + 1), kv.dyn); }
        }
      };
      // `git config [opts] key value` writes a setting that git runs later
      const configWrite = () => {
        const skipArg = new Set(['-f', '--file', '--blob', '--type', '-t', '--default', '--comment', '--fixed-value']);
        const readOnly = /^(--get|--get-all|--get-regexp|--get-urlmatch|--unset|--unset-all|--remove-section|--rename-section|--list|-l|--edit|-e|--show-origin|--show-scope|--get-color|--get-colorbool)$/;
        const pos = [];
        for (let j = 0; j < rest.length; j++) {
          const t = rest[j].text;
          if (readOnly.test(t) || t === 'get' || t === 'unset' || t === 'list') return;
          if (skipArg.has(t)) { j++; continue; }
          if (t.startsWith('-') && t !== '-') continue;
          pos.push(rest[j]);
        }
        if (pos[0] && pos[0].text.toLowerCase() === 'set') pos.shift();
        if (pos.length >= 2) addCfg(pos[0].text, pos[1].text, pos[1].dyn);
      };
      if (sub === 'clone' || sub === 'submodule') subConfig();
      if (sub === 'config') configWrite();
      if (sub === 'rebase') optVal(['--exec'], ['-x']);
      else if (sub === 'difftool') optVal(['--extcmd'], ['-x']);
      else if (sub === 'filter-branch') optVal(['--tree-filter', '--index-filter', '--msg-filter', '--env-filter', '--commit-filter', '--parent-filter', '--tag-name-filter'], []);
      else if (sub === 'bisect' && rest[0] && rest[0].text === 'run') again(rest.slice(1));
      else if (sub === 'submodule') {
        const f = rest.findIndex((a) => a.text === 'foreach');
        if (f >= 0) {
          let j = f + 1;
          while (j < rest.length && /^--?[A-Za-z-]+$/.test(rest[j].text)) j++;
          const line = rest.slice(j);
          if (!line.length || line.some((a) => a.dyn)) out.dyn = true;
          if (line.length) cmds.push({ cmd: line.map((a) => a.text).join(' '), dyn: false });
        }
      }
      if (['fetch', 'pull', 'push', 'clone', 'ls-remote', 'send-pack', 'fetch-pack', 'archive'].includes(sub)) optVal(['--upload-pack', '--receive-pack', '--exec'], sub === 'clone' ? ['-u'] : []);
      for (const c of cmds) {
        if (c.dyn) out.dyn = true;
        if (c.cmd.trim()) runString(c.cmd);
      }
      return;
    }
    case 'flock': {
      // flock [options] file|dir command...   or   flock [options] file -c 'string'
      let k = 0;
      let seenFile = false;
      while (k < args.length) {
        const t = args[k].text;
        if (t === '-c' || t === '--command' || t.startsWith('--command=')) {
          const str = t.startsWith('--command=') ? t.slice(10) : (args[k + 1] ? args[k + 1].text : null);
          if (str == null || (args[k + 1] && args[k + 1].dyn)) out.dyn = true;
          if (str != null) runString(str);
          return;
        }
        if (t === '--') { k++; if (!seenFile) { seenFile = true; k++; } break; }
        if (t.startsWith('-') && t !== '-') { k += (t === '-w' || t === '--timeout' || t === '-E' || t === '--conflict-exit-code') ? 2 : 1; continue; }
        if (!seenFile) { seenFile = true; k++; continue; }
        break;
      }
      again(args.slice(k));
      return;
    }
    case 'watch': {
      const rest = args.slice(skipOpts(args, new Set(['-n', '--interval'])));
      if (rest.some((a) => a.dyn)) out.dyn = true;
      again(rest); // watch -x cmd
      runString(rest.map((a) => a.text).join(' ')); // watch 'cmd string' (run by sh -c)
      return;
    }
    case 'su': case 'runuser': case 'script': {
      let found = false;
      if (base === 'runuser') {
        const u = args.findIndex((a) => a.text === '-u' || a.text === '--user');
        if (u >= 0) { let r = u + 2; if (args[r] && args[r].text === '--') r++; again(args.slice(r)); return; }
      }
      for (let k = 0; k < args.length; k++) {
        const t = args[k].text;
        if (t.startsWith('--command=')) { runString(t.slice(10)); found = true; continue; }
        if (t === '--command' || /^-[A-Za-z]*c$/.test(t)) {
          found = true;
          if (!args[k + 1] || args[k + 1].dyn) out.dyn = true;
          if (args[k + 1]) runString(args[k + 1].text);
          k++;
        }
      }
      if (!found && base === 'script') { // BSD/macOS: script [-q] file command...
        let k = 0;
        while (k < args.length && args[k].text.startsWith('-') && args[k].text !== '-') k += /^-[Ft]$/.test(args[k].text) ? 2 : 1;
        again(args.slice(k + 1));
      }
      return;
    }
    case 'chrt': {
      const k = skipOpts(args, new Set(['--sched-runtime', '--sched-deadline', '--sched-period']));
      if (args.slice(0, k).some((a) => /^-[A-Za-z]*p/.test(a.text) || a.text === '--pid')) return;
      again(args.slice(k + 1)); // k is the priority
      return;
    }
    case 'taskset': {
      let k = 0; let cpu = false; let pid = false;
      while (k < args.length) {
        const t = args[k].text;
        if (!t.startsWith('-') || t === '-') break;
        if (t === '-c' || t === '--cpu-list') { cpu = true; k += 2; continue; }
        if (/^-c./.test(t)) cpu = true;
        if (/^-[A-Za-z]*p/.test(t) || t === '--pid') pid = true;
        k++;
      }
      if (pid) return;
      again(args.slice(cpu ? k : k + 1));
      return;
    }
    case 'unbuffer': { again(args.slice(skipOpts(args, new Set()))); return; }
    case 'coproc': {
      again(args); // coproc rm x
      if (args.length > 1) again(args.slice(1)); // coproc NAME rm x / coproc NAME { rm x; }
      return;
    }
    case 'alias': {
      for (const a of args) { const m = /^[^=\s]+=([\s\S]*)$/.exec(a.text); if (m) runString(m[1]); }
      return;
    }
    case 'env': {
      let k = 0;
      while (k < args.length) {
        const t = args[k].text;
        if (t === '--') { k++; continue; }
        if (t === '-S' || t === '--split-string' || t.startsWith('--split-string=') || /^-S./.test(t)) {
          let str; let j2 = k + 1;
          if (t.startsWith('--split-string=')) str = t.slice(15);
          else if (t.length > 2 && t[1] === 'S') str = t.slice(2);
          else { str = args[k + 1] ? args[k + 1].text : ''; j2 = k + 2; if (!args[k + 1] || args[k + 1].dyn) out.dyn = true; }
          if (args[k].dyn) out.dyn = true;
          runString([str, ...args.slice(j2).map((a) => a.text)].join(' ')); // the rest of the line is appended to the split string
          return;
        }
        if (t.startsWith('-') && t !== '-') { k += ENV_ARG_OPTS.has(t) ? 2 : 1; continue; }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { k++; continue; }
        break;
      }
      again(args.slice(k));
      return;
    }
    case 'trap': {
      let k = 0;
      if (args[0] && args[0].text === '--') k = 1;
      const a = args[k];
      if (!a || /^-[lp]?$/.test(a.text) && a.text !== '-' || a.text === '' || a.text === '-') return;
      if (args.length - k < 2 && /^(\d+|(SIG)?[A-Z0-9]+)$/.test(a.text) && !/^[a-z]/.test(a.text)) return; // signal-only form
      if (a.dyn) out.dyn = true;
      runString(a.text);
      return;
    }
    case 'parallel': {
      const rest = args.slice(skipOpts(args, PARALLEL_ARG_OPTS));
      let e = rest.findIndex((a) => a.text === ':::' || a.text === '::::' || a.text === ':::+' || a.text === '::::+');
      if (e < 0) e = rest.length;
      const tpl = rest.slice(0, e);
      if (tpl.some((a) => a.dyn)) out.dyn = true;
      again(tpl);
      if (tpl.length === 1) runString(tpl[0].text);
      return;
    }
    case 'chronic': case 'catchsegv': case 'proxychains': case 'proxychains4': case 'firejail': case 'valgrind': case 'pkexec': case 'systemd-run': case 'strace': case 'ltrace': case 'torsocks': case 'nsenter': case 'unshare': {
      const opts = WRAP_ARG_OPTS[base] || new Set();
      again(args.slice(skipOpts(args, opts)));
      return;
    }
    case 'chroot': { again(args.slice(skipOpts(args, new Set(['--userspec', '--groups', '-u', '-g'])) + 1)); return; }
    case 'perf': {
      let k = skipOpts(args, new Set());
      k++; // the subcommand (stat, record, trace ...)
      again(args.slice(skipOpts(args.slice(k), new Set(['-e', '-o', '-p', '-C', '-r', '-I', '-G', '-x', '-F', '-t', '-c', '-m'])) + k));
      return;
    }
    case 'sg': {
      let rest = args.slice(1);
      if (rest[0] && rest[0].text === '-c') rest = rest.slice(1);
      if (rest.some((a) => a.dyn)) out.dyn = true;
      if (rest.length) runString(rest.map((a) => a.text).join(' '));
      return;
    }
    case 'sudo': case 'doas': { again(args.slice(skipOpts(args, SUDO_ARG_OPTS))); return; }
    case 'nice': case 'ionice': { again(args.slice(skipOpts(args, new Set(['-n', '--adjustment', '-c', '--class', '-p', '-P'])))); return; }
    case 'timeout': case 'gtimeout': {
      let k = skipOpts(args, new Set(['-s', '--signal', '-k', '--kill-after']));
      if (k < args.length) k++; // the duration
      again(args.slice(k));
      return;
    }
    case 'stdbuf': { again(args.slice(skipOpts(args, new Set(['-i', '-o', '-e', '--input', '--output', '--error'])))); return; }
    case 'xargs': { again(args.slice(skipOpts(args, XARGS_ARG_OPTS))); return; }
    case 'find': {
      for (let k = 0; k < args.length; k++) {
        if (!/^-(exec|execdir|ok|okdir)$/.test(args[k].text)) continue;
        let e = k + 1;
        while (e < args.length && args[e].text !== ';' && args[e].text !== '+') e++;
        again(args.slice(k + 1, e));
        k = e;
      }
      return;
    }
    default:
  }
}

function analyzeInto(seg, depth, out) {
  if (depth > 8) { out.dyn = true; return; }
  let t = String(seg || '').trim();
  for (;;) {
    if (t[0] === '(') {
      const close = findClosing(t, 1);
      if (close < t.length) {
        for (const sg of splitCommand(t.slice(1, close))) analyzeInto(sg, depth + 1, out);
        const rest = t.slice(close + 1);
        const tail = shellTokenize(rest);
        out.redirs.push(...tail.redirs);
        if (rest.trim() && !/^\s*(\d*[<>]|&>)/.test(rest)) analyzeInto(rest, depth + 1, out); // `(pat) cmd` in a case body
        return;
      }
      t = t.slice(1).trim();
      continue;
    }
    if (/^\{(\s|$)/.test(t)) { t = t.slice(1).trim(); continue; }
    if (out.ctx === 'cmd') {
      // cmd.exe `if` / `for` / `else`: drop the condition and analyse what it runs
      const ci = /^if\s+(?:\/i\s+)?(?:not\s+)?(?:(?:exist|defined|errorlevel|cmdextversion)\s+("[^"]*"|[^\s()]+)|("[^"]*"|[^\s()=]+)(?:\s*==\s*|\s+(?:equ|neq|lss|leq|gtr|geq)\s+)("[^"]*"|[^\s()]+))\s*/i.exec(t);
      if (ci) { t = t.slice(ci[0].length).trim(); if (!t) return; continue; }
      if (/^if(\s|$)/i.test(t)) { out.dyn = true; return; } // a condition form that cannot be read
      const fo = /^for\b[^()]*?\sin\s*\(/i.exec(t);
      if (fo) {
        const close = findClosing(t, fo[0].length);
        const dm = close < t.length ? /^\s*do(?:\s+|(?=\())/i.exec(t.slice(close + 1)) : null;
        if (!dm) { out.dyn = true; return; }
        const set = /^\s*['`]([\s\S]*)['`]\s*$/.exec(t.slice(fo[0].length, close)); // for /f ... in ('command')
        if (set) for (const sg of splitCommand(set[1])) analyzeInto(sg, depth + 1, out);
        t = t.slice(close + 1 + dm[0].length).trim();
        if (!t) { out.dyn = true; return; }
        continue;
      }
      if (/^for(\s|$)/i.test(t)) { out.dyn = true; return; }
      const el = /^else(?:\s+|(?=\())/i.exec(t);
      if (el) { t = t.slice(el[0].length).trim(); if (!t) return; continue; }
      // `if x echo a else del b` on one line: the else branch is a second command
      const er = /(?<=\s)else(?:\s+|(?=\())/gi; // lookbehind: one pass, no backtracking over a long run of blanks
      let em;
      let quotes = 0;
      let seen = 0;
      while ((em = er.exec(t))) {
        for (; seen < em.index; seen++) if (t.charCodeAt(seen) === 34) quotes++;
        if (quotes % 2) continue; // inside a quoted string
        analyzeInto(t.slice(0, em.index), depth + 1, out);
        t = t.slice(em.index + em[0].length).trim();
        break;
      }
      if (em) { if (!t) return; continue; }
    }
    const kw = /^(then|do|else|elif|if|while|until|!)\s+/.exec(t);
    if (kw) { t = t.slice(kw[0].length).trim(); continue; }
    if (/(^|\s)\}$/.test(t)) { t = t.slice(0, -1).trim(); continue; }
    // function definitions: `f() { rm x; }`, `function f { rm x; }` run their body when called
    const fd = /^(?:function\s+[^\s(){};&|<>]+\s*(?:\(\s*\))?|[A-Za-z_][^\s(){};&|<>='"$`]*\s*\(\s*\))\s*/.exec(t);
    if (fd) { const body = t.slice(fd[0].length).trim(); if (!body) return; t = body; continue; }
    // case: `case x in x) rm x` and the later `pat) cmd` clauses
    const cs = /^case\s+(?:"[^"]*"|'[^']*'|\S+)\s+in\s*/.exec(t);
    if (cs) { t = t.slice(cs[0].length).trim(); if (!t) return; continue; }
    const pt = /^[^\s()|;&]+(?:\|[^\s()|;&]+)*\)\s*/.exec(t);
    if (pt) { t = t.slice(pt[0].length).trim(); if (!t) return; continue; }
    break;
  }
  const tok = shellTokenize(quoteWinPath(t));
  if (tok.unbalanced) out.dyn = true;
  out.redirs.push(...tok.redirs);
  walkWords(tok.words, depth, out);
}

const SEG_CACHE = new Map();
function analyzeSeg(seg) {
  const key = CUR_PLATFORM + '\0' + String(seg || '');
  const hit = SEG_CACHE.get(key);
  if (hit) return hit;
  const out = { forms: new Set(), dyn: false, redirs: [], cmds: [] };
  try { analyzeInto(String(seg || ''), 0, out); } catch (_) { out.dyn = true; }
  if (SEG_CACHE.size > 500) SEG_CACHE.clear();
  SEG_CACHE.set(key, out);
  return out;
}

// Whole command: every segment's analysis folded together.
function analyzeCommand(command) {
  const all = { forms: new Set(), dyn: false, redirs: [], cmds: [] };
  for (const seg of splitCommand(command)) {
    const a = analyzeSeg(seg);
    for (const f of a.forms) all.forms.add(f);
    if (a.dyn) all.dyn = true;
    all.redirs.push(...a.redirs);
    if (a.cmds) all.cmds.push(...a.cmds);
  }
  return all;
}

const REDIRECT_EXEMPT = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);
// Output redirections that write somewhere real (not /dev/null, not 2>&1).
// Windows: PowerShell's `$null` and the NUL device are its /dev/null. `2>$null` read as a target only known at run
// time, so every such command asked (or lost its allow rule) as soon as any file-write rule existed.
const WIN_NULL_TARGET = /^(?:\$null|nul:?)$/i;
function writeRedirects(redirs) { return (redirs || []).filter((r) => r.write && !(!r.dyn && REDIRECT_EXEMPT.has(r.target)) && !(CUR_PLATFORM === 'win32' && WIN_NULL_TARGET.test(String(r.target || '')))); }

function redirectPath(target, cwd) {
  let t = String(target || '');
  if (t === '~' || t.startsWith('~/')) t = path.join(os.homedir(), t.slice(1));
  return path.resolve(cwd || path.sep, t);
}

// A redirect target written with an obvious variable ($HOME, ${HOME}, $PWD, ${PWD}, ~) as a plain path, or null
// when it is still only known at run time (other variables, command substitution, a glob).
function expandRedirTarget(target, cwd) {
  let t = String(target || '');
  if (t === '~' || t.startsWith('~/')) t = os.homedir() + t.slice(1);
  t = t.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, os.homedir());
  if (cwd) t = t.replace(/\$\{PWD\}|\$PWD(?![A-Za-z0-9_])/g, path.resolve(cwd));
  if (/[$`*?[{]/.test(t)) return null;
  return t;
}

const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);
// Does any deny/ask rule aim at a file write (so a redirect target built at run time cannot be checked)?
function hasFileWriteRestrictions(P) {
  return [...asArray(P.deny), ...asArray(P.ask)].some((rule) => FILE_WRITE_TOOLS.has(parseRule(rule).tool));
}
// A write redirect whose target is still only known at run time after the obvious variables are expanded.
function unresolvedRedirect(redirs, cwd) {
  return writeRedirects(redirs).some((r) => r.dyn && expandRedirTarget(r.target, cwd) === null);
}

// Does a Write/Edit rule with a path specifier (deny or ask list) cover a redirect target?
function redirectFileRule(rules, redirs, cwd) {
  for (const rule of asArray(rules)) {
    const { tool, specifier } = parseRule(rule);
    if (!specifier || !(tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit')) continue;
    for (const r of writeRedirects(redirs)) {
      const target = r.dyn ? expandRedirTarget(r.target, cwd) : r.target;
      if (target === null) continue; // decide() asks for these
      if (ruleMatches(rule, tool, { file_path: redirectPath(target, cwd) }, cwd)) return rule;
    }
  }
  return null;
}

// Is any deny/ask rule aimed at Bash (so a command whose name is only known at run time cannot be checked)?
function hasBashRestrictions(P) {
  const bash = (rule) => { const t = parseRule(rule).tool; return t === 'Bash' || t === '*'; };
  if (asArray(P.deny).some(bash) || asArray(P.ask).some(bash)) return true;
  const crs = Array.isArray(P.customRules) ? P.customRules : (Array.isArray(P.raw && P.raw.customRules) ? P.raw.customRules : []);
  return crs.some((cr) => cr && cr.enabled !== false && cr.pattern && (cr.mode === 'ask' || cr.mode === 'handoff' || !cr.mode) && bash(cr.pattern));
}

// Match a `Bash(...)` specifier against ONE simple command.
//   "git diff:*"  → command === "git diff" or starts with "git diff "
//   "npm:*"       → any npm subcommand
//   "git push *"  → wildcard form
const WIN_CMDS = new Set(['del', 'erase', 'rd', 'rmdir', 'copy', 'xcopy', 'robocopy', 'move', 'ren', 'rename', 'format', 'attrib', 'taskkill', 'reg', 'schtasks', 'icacls', 'takeown', 'cipher', 'diskpart', 'shutdown', 'cmd', 'powershell', 'pwsh']);
function isWinCmd(w) { const l = String(w || '').toLowerCase(); return WIN_CMDS.has(l) || /^[A-Za-z]+-[A-Za-z]+$/.test(w); }
// Commands that do the same thing under different names (PowerShell cmdlets, their built-in aliases, cmd and
// POSIX names). A deny/ask rule written with any one of them covers all the others.
const EQUIV_GROUPS = [
  ['remove-item', 'ri', 'rm', 'rmdir', 'del', 'erase', 'rd'],
  ['invoke-webrequest', 'iwr', 'curl', 'wget', 'invoke-restmethod', 'irm'],
  ['copy-item', 'cp', 'copy', 'cpi'],
  ['move-item', 'mv', 'move', 'mi'],
  ['set-content', 'sc'],
  ['invoke-expression', 'iex'],
  ['start-process', 'saps', 'start'],
];
const EQUIV_OF = new Map();
for (const g of EQUIV_GROUPS) for (const n of g) EQUIV_OF.set(n, g);

function matchBashSegment(spec, command, equiv = false) {
  let cmd = String(command || '').trim();
  let s = String(spec || '').trim();
  if (!cmd) return false;
  // Command names ignore case and an .exe/.cmd/.bat/.com suffix: `DEL x`, `remove-item x`, `rm.exe x`. Case also folds
  // on macOS and Windows (their file systems ignore it) and for names with .exe or a Windows path.
  const cw = /^[^\s]+/.exec(cmd)[0];
  const cs = cw.replace(WINEXE_RE, '');
  const swRaw = (/^[^\s:*]+/.exec(s) || [''])[0];
  const sw = swRaw.replace(WINEXE_RE, '');
  const lowerFirst = (str, w) => w ? w.toLowerCase() + str.slice(w.length) : str;
  if (cs !== cw) cmd = cs + cmd.slice(cw.length);
  if (sw !== swRaw) s = sw + s.slice(swRaw.length);
  const cmdFold = platformFolds() || isWinCmd(cs) || cs !== cw || WINPATH_RE.test(cw); // the command's own name ignores case
  const fold = cmdFold || isWinCmd(sw) || sw !== swRaw;
  if (fold) { cmd = lowerFirst(cmd, cs); s = lowerFirst(s, sw); }
  if (equiv) {
    const g = EQUIV_OF.get(sw.toLowerCase());
    const key = cmdFold ? cs.toLowerCase() : cs;
    if (g && g.includes(key) && key !== sw.toLowerCase()) {
      // same command family: compare the rule under the command's own name
      s = key + s.slice(sw.length);
      cmd = key + cmd.slice(cs.length);
    }
  }
  // `prefix:*` (Example's canonical form)
  let m = /^(.*?):\*$/.exec(s);
  if (m) {
    const prefix = m[1].trim();
    return cmd === prefix || cmd.startsWith(prefix + ' ');
  }
  // `prefix *` wildcard form
  if (/\s\*$/.test(s)) {
    const prefix = s.replace(/\s\*$/, '').trim();
    return cmd === prefix || cmd.startsWith(prefix + ' ');
  }
  // `*suffix` or `pre*suf` glob
  if (s.includes('*')) {
    const re = new RegExp('^' + s.split('*').map(escapeRe).join('.*') + '$');
    return re.test(cmd);
  }
  return cmd === s;
}

// Allow-semantics: a compound command matches only when EVERY simple command
// in it matches the spec.
function matchBash(spec, command) {
  const segs = splitCommand(command);
  if (!segs.length) return false;
  return segs.every((seg) => matchBashSegment(spec, seg));
}

// The forms a deny/ask rule must also see: `FOO=1 rm`, `then rm`, `time rm`, `! rm`, `env rm`, `/bin/rm`,
// `"rm"`, `\rm` all run rm, but only a segment starting with "rm " matched `Bash(rm:*)` (hunt, 12 Dec 2026).
const LEAD_WORDS = new Set(['then', 'do', 'else', 'elif', 'time', '!', 'env', 'command', 'nohup', 'exec', 'builtin', 'sudo', '{', '(']);
function commandForms(seg) {
  const forms = [String(seg || '').trim()];
  let words = forms[0].split(/\s+/).filter(Boolean);
  let guard = 0;
  while (words.length && guard++ < 20) {
    const w = words[0];
    if (LEAD_WORDS.has(w) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || (/^-/.test(w) && guard > 1 && LEAD_WORDS.has('env'))) { words = words.slice(1); continue; }
    break;
  }
  if (!words.length) return forms;
  const first = words[0].replace(/^\\/, '').replace(/^(["'])(.*)\1$/, '$2');
  const rest = words.slice(1).join(' ');
  const join = (w) => (rest ? w + ' ' + rest : w);
  forms.push(join(first));
  const base = first.split(/[\\/]/).pop();
  if (base && base !== first) forms.push(join(base));
  return [...new Set(forms)];
}

// Deny/ask-semantics: ANY simple command (or the whole string) matching wins.
function matchBashAny(spec, command) {
  if (matchBashSegment(spec, command, true)) return true;
  return splitCommand(command).some((seg) => commandForms(seg).concat([...analyzeSeg(seg).forms]).some((f) => matchBashSegment(spec, f, true)));
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Glob match for file paths: supports **, *, ?, and a leading ./ .
function matchGlob(spec, value, ci = false) {
  // Windows: the spec gets the same separators as the value. `~/x/**` expands to `C:\Users\me/x/**` and a spec
  // written `C:\secret\**` holds backslashes, so neither ever matched the slash-normalized value (deny rules
  // silently did nothing there).
  let s = String(spec || '').trim().replace(/\\/g, '/');
  let v = String(value || '').replace(/\\/g, '/');
  if (ci) { s = s.toLowerCase(); v = v.toLowerCase(); }
  if (!s) return true;
  s = s.replace(/^\.\//, '');
  // If the rule is an exact path or has no glob chars, compare directly (also
  // true when the value ends with the rule, so relative rules match absolute paths).
  if (!/[*?]/.test(s)) {
    const sv = v.replace(/^\.\//, '');
    return sv === s || sv.endsWith('/' + s); // a path-component boundary: `config.js` is not `webconfig.js` (hunt, 12 Dec 2026)
  }
  let re = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '*') {
      if (s[i + 1] === '*') { re += '.*'; i += 2; if (s[i] === '/') { re += '/?'; i++; } continue; }
      re += '[^/]*'; i++; continue;
    }
    if (c === '?') { re += '[^/]'; i++; continue; }
    re += escapeRe(c);
    i++;
  }
  const rx = new RegExp('(^|/)' + re + '$');
  return rx.test(v);
}

// Parse `Tool(specifier)` → { tool, specifier|null }. Bare `Tool` → specifier null.
function parseRule(rule) {
  const s = String(rule || '').trim();
  const m = /^([A-Za-z0-9_]+)\s*(?:\((.*)\))?$/.exec(s);
  if (!m) return { tool: s, specifier: null };
  return { tool: m[1], specifier: m[2] == null ? null : m[2].trim() };
}

// realpath of the deepest existing ancestor plus the rest of the path.
function realpathDeep(abs) {
  let cur = abs;
  const tail = [];
  for (let n = 0; n < 64; n++) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch (_) {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.push(path.basename(cur));
    cur = parent;
  }
  return abs;
}

// Path-like arguments of an MCP tool call (what a `mcp__fs__write_file(src/**)` specifier is matched against).
const MCP_PATH_WORDS = new Set(['path', 'paths', 'file', 'files', 'filename', 'filepath', 'dir', 'directory', 'folder', 'dest', 'destination', 'src', 'source', 'target', 'cwd', 'root', 'output', 'outdir', 'outfile', 'uri', 'from', 'to']);
// Directory-like keys: a bare word there ("src") is a real path.
const MCP_DIR_WORDS = new Set(['dir', 'directory', 'folder', 'dest', 'destination', 'cwd', 'root', 'output', 'outdir']);
// Whole key, or its final camelCase / snake_case / kebab-case word ("imagePath", "out_dir"); never a bare suffix ("layout").
function mcpKeyWords(k) {
  const key = String(k);
  const words = key.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+/g) || [key];
  return { whole: key.toLowerCase(), last: String(words[words.length - 1]).toLowerCase(), prev: words.length > 1 ? String(words[words.length - 2]).toLowerCase() : '' };
}
function mcpIsPathKey(k) {
  const w = mcpKeyWords(k);
  if (MCP_PATH_WORDS.has(w.whole) || MCP_PATH_WORDS.has(w.last)) return true;
  return (w.prev === 'out' || w.prev === 'output') && (w.last === 'dir' || w.last === 'file' || w.last === 'path');
}
const mcpIsDirKey = (k) => { const w = mcpKeyWords(k); return MCP_DIR_WORDS.has(w.whole) || MCP_DIR_WORDS.has(w.last) || w.prev === 'out' || w.prev === 'output'; };
const mcpIsUrl = (v) => /^[a-z][a-z0-9+.-]+:\/\//i.test(v) && !/^file:\/\//i.test(v); // http(s):// and other non-file schemes are not paths
const mcpIsBareWord = (v) => /^[a-z][a-z0-9_-]*$/.test(v);
const mcpLooksLikePath = (v) => /^(?:\/|~|\.{1,2}[\\/]|[A-Za-z]:[\\/]|file:\/\/)/i.test(v) || v === '..' || v === '.';
// A string that could name a file: has a separator, an extension, or is a dotfile (used by deny/ask only).
const mcpLooksFileish = (v) => /[\\/]/.test(v) || /^\.[^\s.]/.test(v) || /^[^\s/\\]+\.[A-Za-z0-9]{1,8}$/.test(v);
// { keyed: values under a path-like key (also one level inside arrays / objects),
//   loose: other string values that look like a filesystem path,
//   bare: keyed values that are a bare lowercase word (not a path for allow; kept for deny/ask),
//   extra: every other string value (one level deep) that looks file-like (deny/ask only) }
function mcpPathArgsEx(args) {
  const keyed = [];
  const loose = [];
  const bare = [];
  const extra = [];
  const a = args && typeof args === 'object' ? args : {};
  const addKeyed = (k, v) => {
    if (typeof v !== 'string' || !v || mcpIsUrl(v)) return;
    if (mcpIsBareWord(v) && !mcpIsDirKey(k)) bare.push(v); else keyed.push(v);
  };
  const addOther = (v) => {
    if (typeof v !== 'string' || !v || mcpIsUrl(v)) return;
    if (mcpLooksLikePath(v)) loose.push(v); else if (mcpLooksFileish(v)) extra.push(v);
  };
  const scanObj = (o) => { for (const k2 of Object.keys(o)) { if (mcpIsPathKey(k2)) addKeyed(k2, o[k2]); else addOther(o[k2]); } };
  for (const k of Object.keys(a)) {
    const v = a[k];
    const pk = mcpIsPathKey(k);
    if (typeof v === 'string') { if (pk) addKeyed(k, v); else addOther(v); }
    else if (Array.isArray(v)) {
      for (const x of v) {
        if (typeof x === 'string') { if (pk) addKeyed(k, x); else addOther(x); }
        else if (x && typeof x === 'object') scanObj(x);
      }
    } else if (v && typeof v === 'object') scanObj(v);
  }
  return { keyed, loose, bare, extra };
}
function mcpPathArgs(args) {
  const { keyed, loose } = mcpPathArgsEx(args);
  return keyed.concat(loose);
}

// Static (glob-free) leading part of a spec, realpath'ed, so an absolute allow spec under a symlinked dir
// (macOS /tmp -> /private/tmp) still meets the real location.
function specLead(spec) {
  const parts = spec.split('/');
  const keep = [];
  for (const p of parts) { if (/[*?[{]/.test(p)) break; keep.push(p); }
  return { prefix: keep.join('/'), rest: parts.slice(keep.length) };
}
function realSpec(spec) {
  if (!path.isAbsolute(spec)) return spec;
  const { prefix, rest } = specLead(spec);
  return path.join(realOnce(prefix || '/'), ...rest);
}

let DISK = null; // what the disk said during one decide(), so that many rules ask it once
const once = (what, p, fn) => {
  if (!DISK) return fn(p);
  const key = `${what}\0${p}`;
  if (!DISK.has(key)) DISK.set(key, fn(p));
  return DISK.get(key);
};
const realOnce = (p) => once('real', p, realpathDeep);
// The other names of these files under which a rule, the project folder or the home folder knows them (same-file.js).
function ruleNames(files, spec, cwd) {
  const memo = DISK || new Map();
  const lead = path.resolve(cwd || path.sep, specLead(spec).prefix || (path.isAbsolute(spec) ? path.sep : ''));
  const byId = same.known([lead, realOnce(lead), ...(cwd ? [path.resolve(cwd), realOnce(path.resolve(cwd))] : []), os.homedir()], memo);
  return files.flatMap((f) => { // from the first folder that can be looked at
    for (const c of same.upwards(f)) try { return same.otherNames(f, byId, memo, c); } catch (_) {}
    return [];
  });
}

// One file-like value against a file spec. Deny/ask (`strict`): the lexical, project-relative AND real forms
// each count (stricter: any hit applies the rule). Allow: ONLY where the path really leads counts, so a link
// `src/link -> ~/.ssh` can never borrow an allow rule written for `src/**`.
function fileSpecMatches(specifier, value, cwd, allowIntent) {
  const P_ = path;
  const candidates = [];
  let spec = specifier;
  if (spec === '~' || spec.startsWith('~/') || (process.platform === 'win32' && spec.startsWith('~\\'))) spec = os.homedir() + spec.slice(1);
  else if (/^\/\/[^/]/.test(spec)) spec = spec.slice(1); // Claude Code's `//abs/path` form: an absolute path from the file-system root
  try {
    let v = String(value || '');
    if (/^file:\/\//i.test(v)) v = require('url').fileURLToPath(v); // throws on a malformed / foreign-host URL
    else if (allowIntent && process.platform !== 'win32' && /^[A-Za-z]:[\\/]/.test(v)) throw new Error('drive path');
    const abs = P_.resolve(cwd || P_.sep, v);
    const real = realOnce(abs);
    if (!allowIntent) {
      candidates.push(abs);
      if (cwd) { const rel = P_.relative(cwd, abs); if (rel && !rel.startsWith('..') && !P_.isAbsolute(rel)) candidates.push(rel); }
    }
    if (real !== abs || allowIntent) {
      candidates.push(real);
      if (cwd) { const rc = realOnce(P_.resolve(cwd)); const rel = P_.relative(rc, real); if (rel && !rel.startsWith('..') && !P_.isAbsolute(rel)) candidates.push(rel); }
    }
    // The same file under the names this rule knows. A path that hides its folder is refused by the file tools; here a
    // deny or ask rule applies to it.
    let files = [real];
    if (!allowIntent) {
      try { if (once('hides', abs, (x) => same.hidesName(x, DISK))) return true; } catch (_) {}
      const own = once('own', real, same.spelled);
      files = [...new Set([abs, real, own])];
      if (own !== real) candidates.push(own);
    }
    const names = ruleNames(files, spec, cwd);
    candidates.push(...names);
    for (const c of cwd ? new Set([P_.resolve(cwd), realOnce(P_.resolve(cwd))]) : []) {
      for (const n of names) { const rel = P_.relative(c, n); if (rel && !rel.startsWith('..') && !P_.isAbsolute(rel)) candidates.push(rel); }
    }
  } catch (_) { if (!allowIntent) candidates.push(String(value || '')); }
  const ci = process.platform === 'darwin' || process.platform === 'win32'; // those file systems ignore case
  if (allowIntent) {
    // Hunt 53: a RELATIVE allow spec (`src/**`, `config.js`) is a project rule. matchGlob anchors a relative spec at
    // any path component, so it also met absolute paths outside the project (`/etc/foo/src/a.js`, `~/.ssh/src/x`,
    // `/etc/config.js`). A relative spec is now judged only against the project-relative form of the real path, which
    // exists only for a target inside the project. Absolute, `~/` and `//` specs keep their meaning.
    if (cwd && !path.isAbsolute(spec) && !/^[A-Za-z]:[\\/]/.test(spec)) {
      return candidates.filter((v) => !P_.isAbsolute(v)).some((v) => matchGlob(spec, v, ci));
    }
    const rs = realSpec(spec);
    return candidates.some((v) => matchGlob(spec, v, ci) || (rs !== spec && matchGlob(rs, v, ci)));
  }
  // Hunt 43: deny/ask also match the spec with links resolved, so `Write(/etc/**)` still applies to the real
  // location `/private/etc/hosts` on macOS (and /tmp, /var -> /private/...). The candidates already hold the
  // target's real form, so a spec written as `/private/etc/**` meets `/etc/hosts` too.
  let rsd = spec;
  try { rsd = realSpec(spec); } catch (_) {}
  if (candidates.some((v) => matchGlob(spec, v, ci) || (rsd !== spec && matchGlob(rsd, v, ci)))) return true;
  // A name that is not there yet: letters the Mac's disk takes for the same.
  const letters = same.foldLetters;
  return process.platform === 'darwin' && candidates.some((v) => matchGlob(letters(spec), letters(v)) || (rsd !== spec && matchGlob(letters(rsd), letters(v))));
}

// `allow: true` = the rule is being used to GRANT (allow list, auto/explicit custom rules): its scope must hold
// for the real location; deny/ask rules keep matching on every candidate form.
function ruleMatches(rule, toolName, args, cwd, { any = false, allow = false } = {}) {
  const { tool, specifier } = parseRule(rule);
  // MCP wildcard forms: mcp__server__tool, `mcp__server`, `mcp__server__*`, or `mcp__*`.
  if (toolName.startsWith('mcp__')) {
    const named = tool === toolName
      || (tool.startsWith('mcp__') && (tool === 'mcp' || toolName.startsWith(tool + '__') || tool === 'mcp__*'))
      || (tool.startsWith('mcp__') && tool.endsWith('*') && toolName.startsWith(tool.slice(0, -1)))
      || (!allow && tool === 'mcp__computer__swoopdive' && toolName.startsWith(tool + '_')); // denied or asked by its bare name: its steps are meant as well
    if (named) {
      if (specifier == null) return true;
      // A specifier narrows the rule to the call's path-like arguments; with none, an allow cannot be
      // shown to cover the call (no match) while a deny/ask applies (fail safe).
      const ex = mcpPathArgsEx(args);
      // Bare words under a path key count for allow too (round 21): `{from:'src/a.js', to:'id_rsa'}` must not be
      // covered by an allow for src/** just because one argument is in scope.
      const vals = allow ? ex.keyed.concat(ex.loose, ex.bare) : ex.keyed.concat(ex.loose, ex.bare, ex.extra);
      if (allow && ex.loose.length) return false; // a path-looking argument under a non-path key: the allow cannot cover it
      if (!vals.length) return !allow;
      return allow ? vals.every((v) => fileSpecMatches(specifier, v, cwd, true)) : vals.some((v) => fileSpecMatches(specifier, v, cwd, false));
    }
  }
  if (tool !== toolName && !(tool === '*' && !specifier)) {
    // A rule can name a tool family such as `Edit`; never match a different tool.
    if (tool !== toolName) return false;
  }
  if (specifier == null) return true;
  const value = primaryArg(toolName, args || {});
  if (toolName === 'Bash') return any ? matchBashAny(specifier, value) : matchBash(specifier, value);
  // File-ish tools use glob matching; include cwd so absolute paths match `src/**`.
  if (FILE_RULE_TOOLS.has(toolName)) {
    const vals = fileRuleValues(args, cwd, allow);
    return allow ? vals.every((v) => fileSpecMatches(specifier, v, cwd, true)) : vals.some((v) => fileSpecMatches(specifier, v, cwd, false));
  }
  // Hunt 44: `WebFetch(domain:example.com)` (Claude Code's form) matches a fetch of that host; `domain:*.x.com`
  // its subdomains. Only http(s) URLs with a plain host name count.
  if (toolName === 'WebFetch' && /^domain:/i.test(specifier)) {
    const host = webFetchHost(value);
    if (!host) return false;
    const want = specifier.slice(7).trim().toLowerCase().replace(/\.$/, '');
    if (!want) return false;
    if (want.startsWith('*.')) return host.endsWith(want.slice(1)) && host.length > want.length - 1;
    return host === want;
  }
  // Everything else: glob on the primary arg (urls, queries, patterns).
  return matchGlob(specifier, value);
}

/** The lower-case host of an http(s) URL, or '' (anything else, or a host with odd characters). */
function webFetchHost(url) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const h = u.hostname.toLowerCase().replace(/\.$/, '');
    return /^[a-z0-9.-]+$/.test(h) && !h.startsWith('.') && !h.includes('..') ? h : '';
  } catch (_) {
    return '';
  }
}

function asArray(v) {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return [];
}

// Normalized permissions block for a cwd (merged across settings scopes).
// A folder's own settings files (.claude/settings.json, settings.local.json) can only TIGHTEN on their own: their
// deny/ask rules and ask/hand-off custom rules always apply, but their allow rules, defaultMode,
// additionalDirectories and auto custom rules count only once the user approved them for that folder
// (project-trust.js, kind 'permissions'). A cloned repo's {"allow":["Bash(*)"]} must not turn off the prompts.
function loadPermissions(cwd) {
  const { settings, sources } = cc.loadSettings(null); // user scopes only
  const base = (settings && settings.permissions) || {};
  const p = { ...base };
  const arr = (k) => (Array.isArray(p[k]) ? [...p[k]] : typeof p[k] === 'string' && p[k].trim() ? [p[k].trim()] : []);
  let allow = arr('allow');
  let deny = arr('deny');
  let ask = arr('ask');
  let customRules = Array.isArray(p.customRules) ? [...p.customRules] : [];
  let additionalDirectories = arr('additionalDirectories');
  if (cwd) additionalDirectories = additionalDirectories.concat(require('./extra-folders').dirs(cwd));
  let defaultMode = p.defaultMode;
  if (cwd) {
    let trust = null;
    try { trust = require('./project-trust'); } catch (_) {}
    if (trust) {
      let parts = null;
      try { parts = trust.projectPermissionsParts(cwd); } catch (_) {}
      if (parts) {
        deny = deny.concat(parts.tighten.deny);
        ask = ask.concat(parts.tighten.ask);
        customRules = customRules.concat(parts.tighten.customRules);
        if (parts.block && trust.arePermissionsApproved(cwd, parts.block)) {
          allow = allow.concat(parts.block.allow || []);
          additionalDirectories = additionalDirectories.concat(parts.block.additionalDirectories || []);
          customRules = customRules.concat(parts.block.customRules || []);
          if (parts.block.defaultMode) defaultMode = parts.block.defaultMode;
        }
        for (const f of trust.projectSettingsFiles(cwd)) { try { if (fs.existsSync(f)) sources.push(f); } catch (_) {} }
      }
    }
  }
  allow = asArray(allow).map(renamedRule); deny = asArray(deny).map(renamedRule); ask = asArray(ask).map(renamedRule);
  customRules = customRules.map((cr) => (cr && typeof cr.pattern === 'string' ? { ...cr, pattern: renamedRule(cr.pattern) } : cr));
  p.allow = allow; p.deny = deny; p.ask = ask; p.customRules = customRules; p.additionalDirectories = additionalDirectories;
  if (defaultMode !== undefined) p.defaultMode = defaultMode;
  return {
    allow: asArray(allow),
    deny: asArray(deny),
    ask: asArray(ask),
    customRules,
    defaultMode: MODES.includes(defaultMode) ? defaultMode : null,
    additionalDirectories: asArray(additionalDirectories),
    sources,
    raw: p,
  };
}

// Tools acceptEdits auto-approves (file edits) and tools that never mutate.
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'mcp__workspace__write_file', 'mcp__workspace__edit_file']);
const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite', 'BashOutput', 'TaskOutput', 'ListMcpResources', 'ReadMcpResource', 'IdeProcesses', 'NotepadRead', 'IdeState']);
// IdeDebug changes the debugged program (step, evaluate, breakpoints) except these actions, which only read.
const READ_ONLY_DEBUG_ACTIONS = new Set(['status', 'list_breakpoints', 'stack', 'variables']);
function isReadOnlyCall(toolName, args) {
  return READ_ONLY_TOOLS.has(toolName) || (toolName === 'IdeDebug' && READ_ONLY_DEBUG_ACTIONS.has(String((args && args.action) || 'status')));
}

// Plan mode (read-only): the tools it allows. The same list as the run loop's plan gate (agent-loop.js
// PLAN_SAFE): reading, searching, asking, planning, and research subagents (which run read-only in plan
// mode themselves). Any other tool, including every Bash call, is denied. Writes are allowed only to the
// plan file, matched by its name (the loop checks the exact path; this is the second line).
const PLAN_SAFE_TOOLS = new Set([
  ...READ_ONLY_TOOLS,
  'ReadDocument', 'read_document', 'Search', 'ListDir', 'ListFiles', 'CodebaseSearch',
  'AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode', 'Artifact', 'StructuredOutput',
  'teammate_item', 'teammate_ask', 'teammate_remember',
  'TaskList', 'TaskGet', 'TeamCreate', 'SendMessage', 'ListAgents', 'Skill', 'Brief', 'SendUserFile',
  'PushNotification', 'CronList', 'Task', 'Agent', 'Swarm',
]);
const PLAN_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// A connector (MCP) tool counts as read-only in plan mode when its name has a reading verb as a WORD and no
// changing verb: mcp__github__get_file_contents, mcp__x__listIssues. Words, not substrings: before the 1.8.0
// test round "get" inside widget/budget/target and "list" inside playlist let mcp__x__update_widget,
// mcp__x__update_budget and mcp__x__add_to_playlist through plan mode, and update/add/set/send/post/... were
// not on the changing list at all. The run loop's plan gate (agent-loop.js) uses this same check.
const MCP_READ_WORDS = new Set(['read', 'list', 'get', 'search', 'fetch', 'query', 'describe']);
const MCP_CHANGE_WORDS = new Set([
  'write', 'edit', 'create', 'delete', 'del', 'remove', 'rm', 'run', 'exec', 'execute', 'move', 'rename', 'upload',
  'patch', 'update', 'upsert', 'set', 'add', 'send', 'post', 'put', 'insert', 'merge', 'push', 'commit', 'submit',
  'publish', 'install', 'uninstall', 'approve', 'reject', 'click', 'type', 'fill', 'press', 'kill', 'stop', 'start',
  'close', 'open', 'archive', 'reply', 'comment', 'invite', 'assign', 'cancel', 'drop', 'truncate', 'grant',
  'revoke', 'transfer', 'pay', 'buy', 'purchase', 'order', 'book', 'replace', 'save', 'apply', 'deploy',
  'trigger', 'enable', 'disable', 'subscribe', 'unsubscribe', 'mark', 'toggle', 'reset', 'clear', 'restore',
  'import', 'sync', 'share', 'mutate', 'modify', 'change', 'sign', 'lock', 'unlock', 'invoke', 'call', 'perform',
  'schedule', 'forward', 'resolve', 'transition', 'label', 'tag', 'star', 'like', 'follow', 'block',
]);
function mcpToolWords(name) {
  const m = /^mcp__.+?__(.+)$/.exec(String(name || ''));
  if (!m) return null;
  return m[1].replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
function isReadOnlyMcpTool(name) {
  const words = mcpToolWords(name);
  if (!words || !words.length) return false;
  // One run-together word (getfile, updatelist): judged by the verb it starts with.
  const first = words.length === 1 ? words[0] : '';
  const starts = (set) => Boolean(first) && [...set].some((v) => first.startsWith(v) && first.length > v.length);
  if (words.some((w) => MCP_CHANGE_WORDS.has(w)) || starts(MCP_CHANGE_WORDS)) return false;
  return words.some((w) => MCP_READ_WORDS.has(w)) || starts(MCP_READ_WORDS);
}

// Browser tools that only look (never click, type, navigate or submit on a possibly logged-in page).
const PLAN_SAFE_BROWSER = new Set(['browser_read', 'browser_snapshot', 'browser_screenshot', 'browser_wait_for']);
function isPlanSafeBrowserCall(toolName, args) {
  const name = String(toolName || '');
  if (PLAN_SAFE_BROWSER.has(name)) return true;
  return name === 'browser_tabs' && Boolean(args) && args.action === 'list';
}

function planModeAllows(toolName, args, planFile = 'PLAN.md', cwd = null) {
  const name = String(toolName || '');
  if (PLAN_SAFE_TOOLS.has(name) || isPlanSafeBrowserCall(name, args)) return true;
  if (isReadOnlyMcpTool(name)) return true;
  if (PLAN_WRITE_TOOLS.has(name)) {
    const a = args || {};
    const p = a.file_path || a.path || a.filePath || a.notebook_path || a.file;
    if (!p) return false;
    const base = cwd || process.cwd();
    try { return path.resolve(base, String(p)) === path.resolve(base, String(planFile || 'PLAN.md')); } catch (_) { return false; }
  }
  return false;
}

// First deny rule matching the call (for any tool, read-only ones included),
// or null. Bash: deny if ANY simple command of a compound matches.
function denyMatch(perms, toolName, args, opts = {}) {
  const own = denyMatchOne(perms, toolName, args, opts);
  if (own) return own;
  // Re-hunt 41: PowerShell and Monitor run a shell command: Bash deny rules cover it.
  if (isShellAlias(toolName, args)) {
    const b = denyMatchOne(perms, 'Bash', { command: primaryArg(toolName, args || {}) }, opts);
    if (b) return { ...b, reason: `${b.reason} (${toolName} runs a shell command)` };
  }
  // Hunt 61: the mcp__workspace__* names run the very same executors as Read, Write, Edit..., and Grep and
  // ReadDocument print the file they are pointed at: a deny rule for the real tool covers them too.
  const same = TOOL_ALIASES[toolName] || (READS_A_FILE.has(toolName) && filePathArgs(args).length ? 'Read' : '');
  if (same) {
    const b = denyMatchOne(perms, same, args, opts) || (same === 'Grep' && filePathArgs(args).length ? denyMatchOne(perms, 'Read', args, opts) : null);
    if (b) return { ...b, reason: `${b.reason} (${toolName})` };
  }
  // Re-hunt 41: an ApplyPatch call is a set of file writes: Edit/Write (and, for files it reads, Read) deny rules
  // apply to every file it adds, updates, deletes or moves.
  if (toolName === 'ApplyPatch') {
    const targets = patchTargets(args, opts && opts.cwd);
    for (const t of targets || []) {
      for (const tool of t.read ? ['Edit', 'Write', 'MultiEdit', 'Read'] : ['Edit', 'Write', 'MultiEdit']) {
        const d = denyMatchOne(perms, tool, { file_path: t.abs }, opts);
        if (d) return { ...d, reason: `${d.reason} (ApplyPatch ${t.kind} of ${t.path})` };
      }
    }
  }
  return null;
}

// Tools that run a shell command like Bash does.
const SHELL_ALIAS_TOOLS = new Set(['PowerShell', 'Monitor', 'mcp__workspace__bash', 'mcp__terminal__run_in_terminal',
  'mcp__akron__mcp__terminal__run_in_terminal', 'mcp__akron__remote_bash']);
// A REPL call in a shell language is a shell command as well.
function isShellAlias(toolName, args) {
  return SHELL_ALIAS_TOOLS.has(toolName) || (toolName === 'REPL' && /^(bash|sh|shell)$/i.test(String((args && args.language) || '').trim()));
}
/** The shell command a call runs, or null when the call is not a shell call (used by auto-review.js too). */
function shellCommandOf(toolName, args) {
  return toolName === 'Bash' || isShellAlias(toolName, args) ? primaryArg(toolName, args || {}) : null;
}
// Second names of built-in tools (tools.js executorsByTool).
const TOOL_ALIASES = {
  mcp__workspace__read_file: 'Read', mcp__workspace__write_file: 'Write', mcp__workspace__edit_file: 'Edit',
  mcp__workspace__glob: 'Glob', mcp__workspace__grep: 'Grep', mcp__workspace__web_fetch: 'WebFetch',
};
const READS_A_FILE = new Set(['Grep', 'ReadDocument', 'read_document']);

// The files an ApplyPatch call touches: [{ path, abs, kind, read }], or null when the patch does not parse (then
// apply-patch.js refuses it too, so nothing is written). Move sources and targets both count.
function patchTargets(args, cwd) {
  const a = args || {};
  const text = String(a.patch != null ? a.patch : (a.input != null ? a.input : ''));
  let parsed;
  try { parsed = require('./apply-patch').parsePatch(text); } catch (_) { return null; }
  if (!parsed || !parsed.ok) return null;
  let base = cwd || null;
  if (a.cwd) {
    let c = String(a.cwd);
    if (c === '~' || c.startsWith('~/')) c = os.homedir() + c.slice(1);
    base = path.resolve(cwd || path.sep, c);
  }
  const out = [];
  const add = (p, kind, read) => {
    if (!p) return;
    let v = String(p);
    if (v === '~' || v.startsWith('~/')) v = os.homedir() + v.slice(1);
    out.push({ path: String(p), abs: base ? path.resolve(base, v) : v, kind, read });
  };
  for (const h of parsed.hunks) {
    if (h.type === 'add') add(h.path, 'add', false);
    else if (h.type === 'delete') add(h.path, 'delete', true);
    else { add(h.path, h.moveTo ? 'move' : 'update', true); if (h.moveTo) add(h.moveTo, 'move target', false); }
  }
  return out;
}

function denyMatchOne(perms, toolName, args, { cwd = null } = {}) {
  const P = perms || {};
  for (const rule of asArray(P.deny)) {
    if (ruleMatches(rule, toolName, args, cwd, { any: true })) return { decision: 'deny', reason: `Denied by rule ${rule}`, rule };
  }
  if (toolName === 'Bash') { // `echo x > secret.txt` writes a file: Write/Edit deny rules apply to the redirect target
    const hit = redirectFileRule(P.deny, analyzeCommand(primaryArg('Bash', args || {})).redirs, cwd);
    if (hit) return { decision: 'deny', reason: `Denied by rule ${hit} (shell redirect)`, rule: hit };
  }
  return null;
}

// Every simple command of a Bash call must be covered by SOME allow rule
// (different segments may match different rules).
// A segment that redirects output somewhere real (> >> >| &>, except /dev/null and 2>&1) is never covered by an
// allow rule: `git status > ~/.bashrc` is a file write, not a status call. `ignoreRedirects` is for decide(),
// which asks whether a rule would have covered the command but for its redirects.
function bashAllowRule(allow, args, { ignoreRedirects = false, ignoreDyn = false } = {}) {
  const segs = splitCommand(primaryArg('Bash', args || {}));
  if (!segs.length) return null;
  let first = null;
  for (const seg of segs) {
    const an = analyzeSeg(seg);
    if (!ignoreRedirects && writeRedirects(an.redirs).length) return null;
    if (!ignoreDyn && an.dyn) return null; // a command name only known at run time (or unbalanced quotes) is never covered by an allow rule
    const hit = allow.find((rule) => {
      const { tool, specifier } = parseRule(rule);
      if (tool !== 'Bash') return false;
      return specifier == null || matchBashSegment(specifier, seg);
    });
    if (!hit) return null;
    if (!first) first = hit;
  }
  return first;
}

// Hunt 43: does this ONE allow rule cover this exact call, as strictly as decide() treats an allow rule? Used for
// the "allow in this conversation" rules and to check that an "always allow" rule fits the call it approves.
// Bash: every simple command covered, no write redirect, no command name built at run time (bashAllowRule), so
// a conversation rule for `echo` never covers `echo hi >> ~/.zshrc`. Other shells: the same redirect and
// run-time-name refusal. Everything else: ruleMatches with allow semantics (the real path must be in scope).
function ruleCoversCall(rule, toolName, args, cwd) {
  try {
    const name = String(toolName || '');
    const a = args || {};
    if (name === 'Bash') {
      if (parseRule(rule).tool !== 'Bash') return false;
      return Boolean(bashAllowRule([rule], a));
    }
    if (!ruleMatches(rule, name, a, cwd, { allow: true })) return false;
    if (isShellAlias(name, a)) {
      const an = analyzeCommand(primaryArg(name, a));
      if (an.dyn || writeRedirects(an.redirs).length) return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

// Decide one tool call.
//   → { decision: 'allow'|'deny'|'ask', reason, rule }
// `mode` is the current permission pill (auto/manual/acceptEdits/plan/bypass).
// A rule-less 'ask' (rule: null) means "no rule applies — let the caller apply
// the mode", which is how main.js's approveTool treats it.
const MAX_ANALYSED_COMMAND = 64 * 1024;
const MAX_NEST_DEPTH = 64;
// Deepest nesting of ( and { in the raw text (quotes ignored, so it can only over-count).
function nestDepth(str) {
  let d = 0; let max = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 40 || c === 123) { if (++d > max) max = d; } else if ((c === 41 || c === 125) && d > 0) d--;
  }
  return max;
}

// Hunt 44: the files a write tool would touch that are config which runs later and may be written only with the
// user's yes every time (sandbox.configWriteVerdict kind 'ask'). Every path-like argument counts (tools.js writes
// `path` first, the rules read `file_path` first), resolved like the executors do (~, $VAR, the call's own cwd).
const CONFIG_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'ApplyPatch', 'mcp__workspace__write_file', 'mcp__workspace__edit_file']);
const WRITE_PATH_KEYS = ['path', 'file_path', 'filePath', 'notebook_path', 'filename', 'file', 'input_path'];
// Hunt 45: shell tools write files too (`echo x >> ~/.zshrc`, `tee ~/.zshrc`, `cp x .git/hooks/pre-commit`).
const CONFIG_SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'Monitor', 'mcp__workspace__bash', 'mcp__terminal__run_in_terminal', 'mcp__akron__mcp__terminal__run_in_terminal']);
const SHELL_COPY_CMDS = new Set(['cp', 'mv', 'install', 'ln', 'rsync', 'gcp', 'gmv', 'ginstall', 'copy-item', 'move-item', 'cpi', 'mi', 'copy', 'move']);
const PS_CONTENT_CMDS = new Set(['set-content', 'add-content', 'out-file', 'sc', 'ac', 'new-item', 'ni']);
// Hunt 46: perl's -i is a letter in a switch cluster read before any switch that takes the rest of the word
// (`-MList::Util`, `-Ilib`, `-e`) and before any '=' or ':' (`-MList::Util=sum` is a module, not -i).
function perlInPlaceFlag(x) {
  if (!/^-[A-Za-z]/.test(String(x))) return false;
  for (const c of String(x).slice(1)) {
    if (c === 'i') return true;
    if (!/[A-Za-z]/.test(c) || 'MmIeEdDxlC'.includes(c)) return false;
  }
  return false;
}
// The values of the wanted options of a command with short switch clusters (`-qO file`, `-Ofile`, `--output=f`).
// `noArg`: the short letters that take no value; any other letter is taken to swallow the rest of the word (or
// the next word), so its value is never read as one of ours.
function clusterValues(args, wantShort, wantLong, noArg) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === '--') break;
    const lm = /^(--[A-Za-z0-9-]+)(?:=([\s\S]*))?$/.exec(x);
    if (lm) {
      if (wantLong.includes(lm[1])) { const v = lm[2] != null ? lm[2] : args[++k]; if (v != null) out.push(v); }
      continue;
    }
    if (!/^-[^-]/.test(x)) continue;
    for (let j = 1; j < x.length; j++) {
      const c = x[j];
      if (noArg.includes(c)) continue;
      const rest = x.slice(j + 1);
      const v = rest !== '' ? rest : args[++k];
      if (wantShort[c] && v != null) out.push(v);
      break;
    }
  }
  return out;
}
const CURL_NOARG = '#0123456ajBfgGIiJklLMnNOpqRsSvVZ';
function curlWriteArgs(args) {
  const out = clusterValues(args, { o: 1, D: 1, c: 1 }, ['--output', '--dump-header', '--cookie-jar', '--trace', '--trace-ascii', '--stderr', '--etag-save'], CURL_NOARG)
    .filter((t) => t !== '-').map((t) => ({ t }));
  // -O / --remote-name: the file takes the last part of the address, in --output-dir or the current folder
  const remote = args.some((x) => x === '--remote-name' || x === '--remote-name-all' || (/^-[^-]/.test(x) && /^-[#0-9ajBfgGIiJklLMnNpqRsSvVZ]*O/.test(x)));
  if (remote) {
    const dir = args.reduce((d, x, k) => (x === '--output-dir' ? args[k + 1] : (/^--output-dir=/.test(x) ? x.slice(13) : d)), null);
    for (const u of args) {
      const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/.exec(u);
      if (!m || !m[1]) continue;
      const n = m[1].split('/').pop();
      if (n) out.push({ t: dir ? path.join(dir, n) : n });
    }
  }
  return out;
}
// The files one simple command (its words, quotes removed) writes as a copy/move destination, a tee/dd/out-file
// output or an in-place edit: [{ t, srcs }] (srcs: the sources whose names land in `t` when it is a folder).
function shellCommandWriteArgs(words) {
  const ws = (words || []).map(String);
  if (!ws.length) return [];
  const name = ws[0].split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
  const args = ws.slice(1);
  const operands = () => {
    const out = [];
    let opts = true;
    for (const x of args) {
      if (opts && x === '--') { opts = false; continue; }
      if (opts && /^-/.test(x) && x !== '-') continue;
      out.push(x);
    }
    return out;
  };
  const psValue = (keys) => {
    for (let k = 0; k < args.length; k++) {
      const m = /^-([A-Za-z]+)(?::(.+))?$/.exec(args[k]);
      if (!m || !keys.includes(m[1].toLowerCase())) continue;
      if (m[2] != null) return m[2];
      if (k + 1 < args.length) return args[k + 1];
    }
    return null;
  };
  // positional words of a PowerShell cmdlet: not a -Name and not the value right after one
  const psPositional = (switches) => args.filter((x, k) => !/^-[A-Za-z]/.test(x) && !(k > 0 && /^-[A-Za-z]+$/.test(args[k - 1]) && !switches.includes(args[k - 1].slice(1).toLowerCase())));
  if (name === 'tee') return operands().filter((x) => x !== '-').map((t) => ({ t }));
  if (name === 'dd') return args.filter((x) => /^of=/.test(x)).map((x) => ({ t: x.slice(3) }));
  if ((name === 'sed' || name === 'gsed') && args.some((x) => /^(-i|--in-place)/.test(x) || /^-[a-hj-zA-Z]*i/.test(x))) {
    const ops = operands();
    const scripted = args.some((x) => /^(-e|-f|--expression|--file)/.test(x));
    return (scripted ? ops : ops.slice(1)).map((t) => ({ t }));
  }
  if (name === 'perl' && args.some(perlInPlaceFlag)) {
    const ops = [];
    for (let k = 0; k < args.length; k++) {
      if (/^-[a-zA-Z]*[eE]$/.test(args[k])) { k++; continue; } // -e CODE
      if (!/^-/.test(args[k])) ops.push(args[k]);
    }
    const hasE = args.some((x) => /^-[a-zA-Z]*[eE]$/.test(x));
    return (hasE ? ops : ops.slice(1)).map((t) => ({ t }));
  }
  // Hunt 46: downloads, touch/truncate/chmod and gawk's in-place edit write (or re-mode) files too.
  if (name === 'curl') return curlWriteArgs(args);
  if (name === 'wget') return clusterValues(args, { O: 1, o: 1, a: 1 }, ['--output-document', '--output-file', '--append-output'], 'bqvcNrkpdxSHFE46').filter((t) => t !== '-').map((t) => ({ t }));
  if (name === 'touch' || name === 'truncate') {
    const valued = name === 'touch' ? /^-[rdt]$|^--(reference|date)$/ : /^-[sro]$|^--(size|reference|io-blocks)$/;
    const out = [];
    let opts = true;
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (opts && x === '--') { opts = false; continue; }
      if (opts && valued.test(x)) { k++; continue; }
      if (opts && /^-/.test(x) && x !== '-') continue;
      out.push({ t: x });
    }
    return out;
  }
  if (name === 'chmod' || name === 'chown' || name === 'chgrp') {
    const ops = [];
    let ref = false;
    let opts = true;
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (opts && x === '--') { opts = false; continue; }
      if (opts && /^--reference=/.test(x)) { ref = true; continue; }
      if (opts && x === '--reference') { ref = true; k++; continue; }
      if (opts && (/^--/.test(x) || /^-[RHLPvcfhn]+$/.test(x))) continue;
      ops.push(x); // a mode such as `-x` or `+w` is an operand here
    }
    return (ref ? ops : ops.slice(1)).map((t) => ({ t }));
  }
  if ((name === 'awk' || name === 'gawk') && args.some((x, k) => /^(-iinplace|--include=inplace)(\.awk)?$/.test(x) || (/^(-i|--include)$/.test(x) && /^inplace(\.awk)?$/.test(args[k + 1] || '')))) {
    const ops = [];
    let prog = false;
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (/^(-f|--file|-e|--source)$/.test(x)) { prog = true; k++; continue; }
      if (/^(-v|--assign|-F|--field-separator|-i|--include|-l|--load)$/.test(x)) { k++; continue; }
      if (/^(-f|-e)./.test(x) || /^--(file|source)=/.test(x)) { prog = true; continue; }
      if (/^-/.test(x) && x !== '-') continue;
      ops.push(x);
    }
    return (prog ? ops : ops.slice(1)).filter((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)).map((t) => ({ t }));
  }
  if (PS_CONTENT_CMDS.has(name)) {
    const v = psValue(['path', 'filepath', 'literalpath', 'pspath', 'lp']);
    const pos = psPositional(['force', 'append', 'nonewline', 'noclobber', 'passthru', 'whatif', 'confirm']);
    const t = v != null ? v : (name === 'out-file' || name === 'set-content' || name === 'add-content' || name === 'sc' || name === 'ac' || name === 'new-item' || name === 'ni' ? pos[0] : null);
    return t ? [{ t }] : [];
  }
  if (SHELL_COPY_CMDS.has(name)) {
    if (/-item$|^(cpi|mi|copy|move)$/.test(name)) {
      const v = psValue(['destination']);
      const pos = psPositional(['force', 'recurse', 'passthru', 'container', 'whatif', 'confirm']);
      const src = psValue(['path', 'literalpath']);
      const t = v != null ? v : (src != null ? pos[0] : pos[1]);
      return t ? [{ t, srcs: [src != null ? src : pos[0]].filter(Boolean) }] : [];
    }
    for (let k = 0; k < args.length; k++) {
      const m = /^(?:-t|--target-directory)(?:=(.+))?$/.exec(args[k]) || /^-t(.+)$/.exec(args[k]);
      if (!m) continue;
      const dir = m[1] != null ? m[1] : args[k + 1];
      if (dir) return [{ t: dir, srcs: operands().filter((x) => x !== dir), dir: true }];
    }
    const ops = operands();
    if (ops.length < 2) return [];
    return [{ t: ops[ops.length - 1], srcs: ops.slice(0, -1) }];
  }
  return [];
}
// Every path a shell command writes that can be read off it: redirect targets plus shellCommandWriteArgs. Raw text.
function shellWriteTargets(command) {
  const out = [];
  for (const seg of splitCommand(String(command || ''))) out.push(...segWriteTargets(seg));
  return out;
}
function segWriteTargets(seg) {
  const an = analyzeSeg(seg);
  const out = [];
  for (const r of writeRedirects(an.redirs)) out.push({ t: r.target });
  for (const ws of an.cmds || []) out.push(...shellCommandWriteArgs(ws));
  return out;
}
// Hunt 46: names that are shell start-up code or tool config wherever they sit. A write to one of these whose folder
// (an unreadable `cd`) or name (a variable, a glob) is only known when the command runs asks too.
const PROTECTED_WRITE_NAMES = ['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.bashrc', '.bash_profile',
  '.bash_login', '.bash_logout', '.profile', '.kshrc', '.cshrc', '.tcshrc', '.inputrc', '.gitconfig', 'config',
  'config.toml', 'config.fish', 'hooks.json', 'settings.json', 'settings.local.json', 'permissions.json',
  'features.json', 'project-trust.json', 'extra-folders.json', '.mcp.json'];
const PROTECTED_WRITE_DIRS = /(^|[\\/])(hooks|LaunchAgents|autostart|conf\.d)[\\/]/i;
// Hunt 47: a bare name only counts on its own when it is a dot-file (start-up code like .zshrc, .gitconfig, .mcp.json).
// Plain names (config, settings.json, config.toml ...) count only in a folder known to hold tool config.
const RC_WRITE_NAMES = PROTECTED_WRITE_NAMES.filter((n) => n[0] === '.');
const PROTECTED_DIR_HINT = /(^|[\\/])(\.git|\.claude|\.autobot|\.codex|\.gemini|\.cursor|\.config|fish)([\\/]|$)/i;
const globRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^') + '$');
// Could a write target whose folder or name is only known at run time be protected config? Judged by its literal
// part: `$D/.zshrc`, `$X.bashrc`, `~/.z*`, `.git/hooks/$H`, `$D/.claude/settings.json`. inProtectedDir: the folder is
// known to be a config folder, so every protected name counts.
function namedProtected(text, inProtectedDir = false) {
  const t = String(text || '');
  if (PROTECTED_WRITE_DIRS.test(t)) return true;
  const parts = t.split(/[\\/]/);
  let name = parts.pop();
  const list = inProtectedDir || PROTECTED_DIR_HINT.test(parts.join('/') + '/') ? PROTECTED_WRITE_NAMES : RC_WRITE_NAMES;
  // what follows the last variable or command substitution is literal
  name = name.replace(/^[\s\S]*(\$\{[^}]*\}|\$\([^)]*\)|\$[A-Za-z_0-9]+|`[^`]*`)/, '');
  if (!name) return false;
  if (/[*?[]/.test(name)) {
    let re;
    try { re = globRe(name); } catch (_) { return false; }
    return list.some((n) => re.test(n));
  }
  return list.includes(name);
}
const CD_CMDS = new Set(['cd', 'pushd', 'chdir', 'set-location', 'sl', 'push-location']);
const CD_BACK_CMDS = new Set(['popd', 'pop-location']);
const MAX_CD_DIRS = 24;
// An unreadable `cd` target whose literal part names a hooks or git folder: every relative write after it may be a hook.
const CD_HOOKS_HOT = /(^|[\\/])(hooks|\.git|LaunchAgents|autostart|conf\.d)([\\/]|$)|--git-(dir|common-dir|path)\b/i;
// ... or the home folder or a tool's config folder: a relative write with any protected name asks.
const CD_HOME_HOT = /\$\{?HOME(?![A-Za-z0-9_])|^["']?~|(^|[\\/])\.(claude|autobot|codex|gemini|cursor|config)([\\/]|$)/;
const SHELL_WRAPPERS = new Set(['env', 'sudo', 'doas', 'command', 'exec', 'nohup', 'time', 'builtin', 'nice']);
// `sh -c 'script'` (also bash/zsh/dash/ksh ...): the script, or null.
function nestedShellScript(words) {
  let i = 0;
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
    if (i < words.length && SHELL_WRAPPERS.has(words[i])) { i++; while (i < words.length && /^-/.test(words[i])) i++; continue; }
    break;
  }
  const w = words[i];
  if (!w) return null;
  const base = path.basename(w).toLowerCase();
  if (!SHELL_NAMES.has(base) || base === 'pwsh' || base === 'powershell') return null;
  let k = i + 1;
  let c = false;
  while (k < words.length) {
    const t = words[k];
    if (t === '--') { k++; break; }
    if (!/^[-+]/.test(t) || t === '-' || t === '+') break;
    if (/^-[A-Za-z]*c/.test(t)) c = true;
    k += SH_ARG_OPTS.has(t) ? 2 : 1;
  }
  return c && words[k] != null ? words[k] : null;
}
function protectedShellTargets(toolName, args, cwd, sb) {
  const a = args || {};
  let base = cwd || process.cwd();
  try {
    const { expandPath } = require('./paths');
    base = a.cwd ? path.resolve(expandPath(String(cwd || process.cwd())), expandPath(String(a.cwd))) : path.resolve(expandPath(String(base)));
  } catch (_) {}
  const cmd = primaryArg(toolName, a) || primaryArg('Bash', a);
  if (!cmd || cmd.length > MAX_ANALYSED_COMMAND) return [];
  // The folders the command may be in when each part runs (hunt 46, sharpened in hunt 47). A `cd` in a plain
  // sequence (`&&`, `;`) to a folder that exists replaces the current folder; one that may fail (a missing folder, a
  // condition, before `||`) or that runs in a subshell, a pipe, the background or a command substitution keeps the
  // old folder in view too. `cd -` and popd go back to any earlier folder.
  const st = {
    dirs: new Set([base]),
    history: new Set([base]),
    unknownDir: false, // a cd whose target is only known at run time
    homeHot: false, // ... and whose literal part names the home folder or a tool's config folder
    hooksHot: false, // ... or a hooks or .git folder
    vars: new Map(), // simple `F=value` / `export F=value` in this command: value, or null when not readable
  };
  const expandVars = (t) => String(t).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, x, y) => {
    const v = st.vars.get(x || y);
    return v != null ? v : m;
  });
  const expand = (t, dir) => {
    const s = String(t);
    for (const [n, v] of st.vars) if (v == null && new RegExp('\\$\\{?' + n + '(?![A-Za-z0-9_])').test(s)) return null;
    return expandRedirTarget(expandVars(s), dir);
  };
  const okDir = (p) => { try { if (!fs.statSync(p).isDirectory()) return false; fs.accessSync(p, fs.constants.X_OK); return true; } catch (_) { return false; } };
  const forms = [];
  const unsure = [];
  const addTarget = (it) => {
    const raw = String(it.t);
    let unreadable = false;
    for (const d of st.dirs) {
      const e = expand(raw, d);
      if (e === null) { unreadable = true; break; }
      if (e === '' || REDIRECT_EXEMPT.has(e)) return;
      const p = path.resolve(d, e);
      forms.push(p);
      // `cp hook .git/hooks/`, `cp .zshrc ~`: a folder destination receives each source under its own name
      let isDir = !!it.dir || /[\\/]$/.test(raw);
      if (!isDir) { try { isDir = fs.statSync(p).isDirectory(); } catch (_) { isDir = false; } }
      if (isDir) for (const s of it.srcs || []) { const n = path.basename(expandVars(s).replace(/[\\/]+$/, '')); if (n && !/[$`*?[{]/.test(n)) forms.push(path.join(p, n)); }
      if (!path.isAbsolute(e) && (st.hooksHot || (st.homeHot && namedProtected(e, true)) || (st.unknownDir && namedProtected(e)))) unsure.push(raw);
    }
    // `echo x >> $D/.zshrc`. Hunt 47: `cp .zshrc "$D"` (a source with a protected name copied to a folder only
    // known at run time) no longer asks: it is almost always a backup, and the phone cannot answer the dialog.
    if (unreadable && namedProtected(expandVars(raw))) unsure.push(raw);
  };
  const doCd = (words, i, lead, replace) => {
    if (CD_BACK_CMDS.has(lead)) { for (const h of st.history) st.dirs.add(h); return; }
    const ops = words.slice(i + 1).filter((x) => !/^-[LPe@]+$/.test(x) && x !== '--' && !/^-(path|literalpath)$/i.test(x));
    const t = ops[0];
    if (t === '-' || /^[+-]\d+$/.test(t || '')) { for (const h of st.history) st.dirs.add(h); return; } // an earlier folder
    const next = new Set();
    let absolute = true;
    for (const d of st.dirs) {
      const e = t === undefined ? os.homedir() : expand(t, d);
      if (e === null || /^~/.test(e)) {
        st.unknownDir = true;
        if (CD_HOOKS_HOT.test(t)) st.hooksHot = true; // `cd $(git rev-parse --git-dir)/hooks`
        else if (CD_HOME_HOT.test(t)) st.homeHot = true; // `cd $HOME/$P`, `cd ~$U`
        return; // the old folders stay in view
      }
      if (!path.isAbsolute(e)) absolute = false;
      const p = path.resolve(d, e);
      st.history.add(p);
      next.add(p);
      if (!replace || !okDir(p)) next.add(d); // the cd may fail (or not reach this shell): the old folder stays
      if (next.size > MAX_CD_DIRS) break;
    }
    // Hunt 48: each cd that may fail keeps the old folders too, so a chain of cds doubled the set (16 cds took 9 s
    // and froze the main process). Past the cap the folder is simply unknown: later writes to protected names ask.
    if (next.size > MAX_CD_DIRS) { st.dirs = new Set([...next].slice(0, MAX_CD_DIRS)); st.unknownDir = true; return; }
    st.dirs = next;
    // a cd to a fixed, existing folder in this shell: the earlier unknown folder no longer matters
    if (replace && absolute && st.dirs.size === 1) { st.unknownDir = false; st.homeHot = false; st.hooksHot = false; }
  };
  const walk = (command, depth) => {
    const meta = [];
    const segs = splitCommand(command, meta);
    let sub = 0; // subshell depth
    segs.forEach((seg0, si) => {
      const m = meta[si] || { before: '', after: '', open: 0, close: 0, sub: true };
      sub += m.open;
      const cond = /^\s*(if|elif|while|until|!)\s/.test(seg0);
      const seg = String(seg0).replace(/^(?:[({!]\s*|(?:if|then|do|else|elif|while|until)\s+)+/, '').replace(/[)}]\s*$/, '');
      const words = shellTokenize(seg).words.map((w) => w.text);
      let i = 0;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
      const lead = words[i] ? words[i].toLowerCase() : '';
      // `F=x` alone, or after export/local/declare, sets F for the rest of the command (`F=x cmd` does not)
      const declares = /^(export|local|declare|typeset|readonly)$/.test(lead);
      if (i >= words.length || declares) {
        for (const w of (declares ? words.slice(i + 1) : words.slice(0, i))) {
          const mm = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(w);
          if (!mm) continue;
          const v = expand(mm[2], null);
          st.vars.set(mm[1], v === null ? null : v);
        }
      }
      if (CD_CMDS.has(lead) || CD_BACK_CMDS.has(lead)) {
        const seq = (o) => o === '' || o === ';' || o === '\n' || o === '&&';
        const paren = /^\s*\(/.test(seg0); // `(cd /tmp)` whole: a subshell
        const replace = !m.sub && sub === 0 && !paren && !cond && seq(m.before) && seq(m.after);
        doCd(words, i, lead, replace);
        if (st.dirs.size > MAX_CD_DIRS) st.unknownDir = true;
      }
      // `sh -c 'cd ~ && echo a >> .zshrc'`: the script runs in a child shell that starts in the current folder
      // with the current variables; what it changes stays in the child.
      const script = depth < 6 ? nestedShellScript(words) : null;
      if (script != null) {
        for (const r of writeRedirects(shellTokenize(seg).redirs)) addTarget({ t: r.target });
        const saved = { dirs: new Set(st.dirs), history: new Set(st.history), unknownDir: st.unknownDir, homeHot: st.homeHot, hooksHot: st.hooksHot, vars: new Map(st.vars) };
        walk(script, depth + 1);
        Object.assign(st, saved);
      } else {
        for (const it of segWriteTargets(seg0)) addTarget(it);
      }
      sub = Math.max(0, sub - m.close);
    });
  };
  walk(cmd, 0);
  const out = [];
  const seen = new Set();
  for (const f of forms) {
    if (seen.has(f)) continue;
    seen.add(f);
    let v = '';
    try { v = sb.configWriteVerdict(f); } catch (_) { v = ''; }
    // Akron's own safety files ('deny' for the file tools, whose executor refuses them) have no executor check
    // on the shell path, so they ask here too.
    if (v && v.kind === 'ask') out.push({ abs: f, reason: v.reason, shell: true });
    else if (v && v.nameless) out.push({ abs: f, reason: `the command writes ${f}, a path that does not say which file it is, so it needs your approval`, shell: true });
    else if (v && v.kind === 'deny' && !v.unsure) out.push({ abs: f, reason: `the command writes ${path.basename(f)}, one of Akron's own safety settings, so it needs your approval`, shell: true });
  }
  for (const raw of unsure) {
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push({ abs: raw, reason: `the command writes ${path.basename(raw) || raw}, a name used for shell start-up code or tool config, in a folder or under a name only known when it runs, so it needs your approval`, shell: true });
  }
  return out;
}
function protectedConfigTargets(toolName, args, cwd) {
  if (CONFIG_SHELL_TOOLS.has(String(toolName || ''))) {
    let sb0;
    try { sb0 = require('./sandbox'); } catch (_) { return []; }
    if (typeof sb0.configWriteVerdict !== 'function') return [];
    try { return protectedShellTargets(String(toolName), args, cwd, sb0); } catch (_) { return []; }
  }
  if (!CONFIG_WRITE_TOOLS.has(String(toolName || ''))) return [];
  const a = args || {};
  let sb;
  try { sb = require('./sandbox'); } catch (_) { return []; }
  if (typeof sb.configWriteVerdict !== 'function') return [];
  let base = cwd || process.cwd();
  try {
    const { expandPath } = require('./paths');
    if (a.cwd) base = path.resolve(expandPath(String(cwd || process.cwd())), expandPath(String(a.cwd)));
    else base = path.resolve(expandPath(String(base)));
  } catch (_) {}
  const raw = [];
  if (toolName === 'ApplyPatch') {
    for (const t of patchTargets(a, cwd) || []) raw.push(t.abs);
  } else {
    for (const k of WRITE_PATH_KEYS) if (a[k] != null && a[k] !== '') raw.push(String(a[k]));
  }
  const out = [];
  const seen = new Set();
  const forms = [];
  for (const r of raw) {
    // Both the literal name (tools.js keeps an existing `$x`/`~x` file as written) and the expanded one.
    forms.push(path.resolve(base, r));
    try { forms.push(path.resolve(base, require('./paths').expandPath(r))); } catch (_) {}
  }
  for (const abs of forms) {
    if (seen.has(abs)) continue;
    seen.add(abs);
    let v = '';
    try { v = sb.configWriteVerdict(abs); } catch (_) { v = ''; }
    if (v && v.kind === 'ask') out.push({ abs, reason: v.reason });
  }
  return out;
}

// Never throws: an analyzer crash used to fall through to the mode (auto allows). Now a command that cannot be
// analysed is denied when a Bash deny rule exists and asks otherwise; huge or deeply nested ones ask.
function decide(perms, toolName, args, opts = {}) {
  const prevPlatform = CUR_PLATFORM; const prevDisk = DISK;
  CUR_PLATFORM = (opts && opts.platform) || process.platform; DISK = new Map();
  try {
    if (toolName === 'Bash') {
      const cmd = primaryArg('Bash', args || {});
      if (cmd.length > MAX_ANALYSED_COMMAND) return { decision: 'ask', reason: 'command is too long to check against the permission rules', rule: 'analyzer-limit' };
      if (nestDepth(cmd) > MAX_NEST_DEPTH) return { decision: 'ask', reason: 'command is nested too deeply to check against the permission rules', rule: 'analyzer-limit' };
    }
    const v = toolName === 'ApplyPatch' ? decideApplyPatch(perms, args, opts)
      : isShellAlias(toolName, args) ? decideShellAlias(perms, toolName, args, opts)
        : TOOL_ALIASES[toolName] ? bothVerdicts(decideInner(perms, toolName, args, opts), decideInner(perms, TOOL_ALIASES[toolName], args, opts))
          : decideInner(perms, toolName, args, opts);
    // Re-hunt 41: a shell call that asks to leave an enabled sandbox (dangerouslyDisableSandbox, honoured only
    // with sandbox.allowUnsandboxedCommands) always asks the user, whatever the mode or allow rules say.
    // Hunt 42 fix: every shell-running tool (Bash, PowerShell, Monitor), not Bash alone.
    if ((toolName === 'Bash' || isShellAlias(toolName, args)) && v.decision !== 'deny' && args && args.dangerouslyDisableSandbox === true) {
      let wants = false;
      try { wants = require('./sandbox').wantsUnsandboxed(args); } catch (_) { wants = false; }
      if (wants) return { decision: 'ask', reason: 'the command asks to run outside the sandbox', rule: 'unsandboxed-command' };
    }
    // Hunt 44: a file write to config that runs later (shell start-up files, ~/.claude or ~/.autobot skills,
    // commands, agents, hooks, plugins, a repo's .git/hooks or .git/config) always asks, whatever the mode, an
    // allow rule, a conversation grant or Auto-Review say. The rule 'protected-config' makes every approver
    // (main.js, bridge-approval.js) prompt; perm-gate then asks in a native box and grants that one write.
    if (v.decision !== 'deny') {
      const pc = protectedConfigTargets(toolName, args, opts && opts.cwd);
      if (pc.length) return { decision: 'ask', reason: pc[0].reason, rule: 'protected-config', protectedConfig: pc };
    }
    return v;
  } catch (_) {
    const hasDeny = asArray((perms || {}).deny).some((r) => { const t = parseRule(r).tool; return t === toolName || t === '*'; });
    return hasDeny
      ? { decision: 'deny', reason: 'the command could not be analysed and a deny rule exists', rule: 'analyzer-error' }
      : { decision: 'ask', reason: 'the command could not be analysed', rule: 'analyzer-error' };
  } finally {
    CUR_PLATFORM = prevPlatform; DISK = prevDisk;
  }
}

const VERDICT_RANK = { deny: 3, ask: 2, allow: 1 };
function strictest(list) {
  return list.reduce((a, b) => ((VERDICT_RANK[b.decision] || 2) > (VERDICT_RANK[a.decision] || 2) ? b : a));
}
// Re-hunt 41: PowerShell / Monitor = the tool's own rules AND the Bash rules for its command. A deny or a rule
// "ask" from either wins; a rule "allow" from either covers it; otherwise the stricter mode fallback.
function decideShellAlias(perms, toolName, args, opts) {
  const own = decideInner(perms, toolName, args, opts);
  const cmd = primaryArg(toolName, args || {});
  let bash;
  if (cmd.length > MAX_ANALYSED_COMMAND || nestDepth(cmd) > MAX_NEST_DEPTH) bash = { decision: 'ask', reason: 'command is too long or nested too deeply to check against the permission rules', rule: 'analyzer-limit' };
  else bash = decideInner(perms, 'Bash', { command: cmd }, opts);
  return bothVerdicts(own, bash);
}
function bothVerdicts(own, other) {
  const both = [own, other];
  const deny = both.find((v) => v.decision === 'deny');
  if (deny) return deny;
  const ask = both.find((v) => v.decision === 'ask' && v.rule);
  if (ask) return ask;
  const allow = both.find((v) => v.decision === 'allow' && v.rule);
  if (allow) return allow;
  return strictest(both);
}
// Re-hunt 41: ApplyPatch = one Edit/Write per file it touches. Any deny or rule "ask" on a file wins; a rule
// "allow" needs the ApplyPatch rule itself or an Edit/Write allow for EVERY file; otherwise the mode fallback.
function decideApplyPatch(perms, args, opts) {
  const own = decideInner(perms, 'ApplyPatch', args, opts);
  if (own.decision === 'deny') return own;
  const d = denyMatch(perms, 'ApplyPatch', args, opts);
  if (d) return d;
  const targets = patchTargets(args, opts && opts.cwd);
  if (!targets || !targets.length) return own;
  const per = targets.map((t) => {
    const e = decideInner(perms, 'Edit', { file_path: t.abs }, opts);
    const w = decideInner(perms, 'Write', { file_path: t.abs }, opts);
    let readAsk = null;
    if (t.read) {
      for (const rule of asArray((perms || {}).ask)) {
        if (ruleMatches(rule, 'Read', { file_path: t.abs }, opts && opts.cwd, { any: true })) { readAsk = { decision: 'ask', reason: `Rule ${rule} requires confirmation`, rule }; break; }
      }
    }
    return { t, e, w, readAsk };
  });
  for (const x of per) {
    for (const v of [x.e, x.w]) if (v.decision === 'deny') return { ...v, reason: `${v.reason} (ApplyPatch ${x.t.kind} of ${x.t.path})` };
  }
  if (own.decision === 'ask' && own.rule) return own;
  for (const x of per) {
    for (const v of [x.e, x.w, x.readAsk]) if (v && v.decision === 'ask' && v.rule) return { ...v, reason: `${v.reason} (ApplyPatch ${x.t.kind} of ${x.t.path})` };
  }
  if (own.decision === 'allow' && own.rule) return own;
  const covered = per.map((x) => [x.e, x.w].find((v) => v.decision === 'allow' && v.rule));
  if (covered.every(Boolean)) return { decision: 'allow', reason: `Allowed by rule ${covered[0].rule} for every file in the patch`, rule: covered[0].rule };
  return own;
}

function decideInner(perms, toolName, args, { cwd = null, mode = 'auto', userPrompt = '', planFile = 'PLAN.md' } = {}) {
  const P = perms || { allow: [], deny: [], ask: [] };
  const allow = asArray(P.allow);
  // 1. deny wins outright (any segment of a compound Bash command).
  const d = denyMatch(P, toolName, args, { cwd });
  if (d) return d;
  // 1a. Plan mode is read-only: a tool that changes something is denied here, before any allow rule or
  // custom rule could let it through (the run loop blocks it too; this is the second line). The one
  // writable file is the plan itself, which falls through to the mode (main.js lets it pass).
  const m0 = String(mode || 'auto');
  if ((m0 === 'plan' || m0 === 'planMode') && !planModeAllows(toolName, args, planFile, cwd)) {
    return { decision: 'deny', reason: 'plan mode is read-only until the plan is approved', rule: null, planMode: true };
  }
  // Bash: what the shell would really do (redirect targets, a command word only known at run time).
  const bashInfo = toolName === 'Bash' ? analyzeCommand(primaryArg('Bash', args || {})) : null;
  const redirWrites = bashInfo ? writeRedirects(bashInfo.redirs) : [];
  const dynAsk = Boolean(bashInfo && bashInfo.dyn && hasBashRestrictions(P));
  // 1b. OpenAI Dots-style 4-tier custom rules (`handoff`, `ask`, `explicit`, `auto`).
  const customRules = Array.isArray(P.customRules) ? P.customRules : (Array.isArray(P.raw && P.raw.customRules) ? P.raw.customRules : []);
  const liveCustom = customRules.filter((cr) => cr && cr.enabled !== false && cr.pattern);
  // Hunt 53: precedence is deny > ask > allow (line 19), yet an `auto` custom rule answered before the ask list was
  // read: `ask: [Bash(git push:*)]` plus a custom `Bash(git *)` auto rule let `git push origin main` through without
  // asking. An allowing custom rule (auto, explicit) now yields to any matching ask rule, to a matching ask/hand-off
  // custom rule, and to an ask rule aimed at a shell redirect target.
  let askBlocks = null;
  const askBlocksAllow = () => {
    if (askBlocks !== null) return askBlocks;
    askBlocks = asArray(P.ask).some((rule) => ruleMatches(rule, toolName, args, cwd, { any: true }))
      || liveCustom.some((cr) => { const m = String(cr.mode || 'ask'); return (m === 'ask' || m === 'handoff') && ruleMatches(cr.pattern, toolName, args, cwd, { any: true }); })
      || Boolean(bashInfo && redirectFileRule(P.ask, bashInfo.redirs, cwd));
    return askBlocks;
  };
  for (const cr of liveCustom) {
    const cm = String(cr.mode || 'ask');
    // Allowing modes need EVERY part of a compound command to match: `git status && rm -rf ~` was
    // auto-allowed by a `Bash(git status:*)` rule (hunt, 12 Dec 2026). Asking/hand-off modes match any part.
    if (!ruleMatches(cr.pattern, toolName, args, cwd, { any: !(cm === 'auto' || cm === 'explicit'), allow: cm === 'auto' || cm === 'explicit' })) continue;
    if ((cm === 'auto' || cm === 'explicit') && (redirWrites.length || dynAsk)) continue; // never auto-allow past a redirect or a run-time command name
    if ((cm === 'auto' || cm === 'explicit') && askBlocksAllow()) continue; // an ask rule wins over a broader allowing custom rule
    const label = cr.label || cr.pattern;
    if (cm === 'handoff') {
      return { decision: 'deny', handoff: true, reason: `Hand off to user required by rule "${label}"`, rule: cr.pattern, customMode: cm };
    }
    if (cm === 'ask') {
      return { decision: 'ask', reason: `Rule "${label}" asks before taking action`, rule: cr.pattern, customMode: cm };
    }
    if (cm === 'explicit') {
      const promptLower = String(userPrompt || '').toLowerCase();
      const kws = Array.isArray(cr.keywords) && cr.keywords.length ? cr.keywords : [String(toolName || '').toLowerCase()];
      const explicitOk = promptLower && kws.some((k) => k && promptLower.includes(String(k).toLowerCase()));
      if (explicitOk) return { decision: 'allow', reason: `Explicitly requested by user (${label})`, rule: cr.pattern, customMode: cm };
      return { decision: 'ask', reason: `Rule "${label}" requires explicit request from you`, rule: cr.pattern, customMode: cm };
    }
    if (cm === 'auto') {
      return { decision: 'allow', reason: `Auto-allowed by custom rule "${label}"`, rule: cr.pattern, customMode: cm };
    }
  }
  // 2. ask (any segment).
  for (const rule of asArray(P.ask)) {
    if (ruleMatches(rule, toolName, args, cwd, { any: true })) return { decision: 'ask', reason: `Rule ${rule} requires confirmation`, rule };
  }
  if (bashInfo) {
    const fileAsk = redirectFileRule(P.ask, bashInfo.redirs, cwd);
    if (fileAsk) return { decision: 'ask', reason: `Rule ${fileAsk} requires confirmation (shell redirect)`, rule: fileAsk };
    // 2b. The command word is built at run time ($var, $(...), `...`, glob, odd quoting, eval/source of a
    // non-literal) so no deny/ask rule can be matched against it: ask, never a silent allow.
    if (dynAsk) return { decision: 'ask', reason: 'command name is only known at run time and a deny/ask rule exists for Bash', rule: 'dynamic-command' };
    // The same for a redirect target built at run time while a Write/Edit deny/ask rule exists.
    if (redirWrites.length && hasFileWriteRestrictions(P) && unresolvedRedirect(bashInfo.redirs, cwd)) return { decision: 'ask', reason: 'a redirect target is only known at run time and a deny/ask rule exists for file writes', rule: 'dynamic-redirect' };
    // an allow rule never covers such a command: it asks even where the rule would otherwise have allowed it
    if (bashInfo.dyn && bashAllowRule(allow, args, { ignoreRedirects: true, ignoreDyn: true })) return { decision: 'ask', reason: 'command name is only known at run time (or has unbalanced quotes); an allow rule cannot cover it', rule: 'dynamic-command' };
  }
  // 3. allow — only an explicit rule; for Bash every segment must be covered.
  if (toolName === 'Bash') {
    const r = bashAllowRule(allow, args);
    if (r) return { decision: 'allow', reason: `Allowed by rule ${r}`, rule: r };
    // An allow rule that covers the command except for its redirect(s): in default/manual mode this falls to
    // the mode (ask). In auto mode the target is treated as a file write: inside the project (or temp) it
    // proceeds, anywhere else (or a target built at run time) it asks.
    if (redirWrites.length && String(mode || 'auto') === 'auto' && bashAllowRule(allow, args, { ignoreRedirects: true })) {
      const roots = [cwd, os.tmpdir()].filter(Boolean).map((r0) => realpathDeep(path.resolve(r0)));
      const home = realpathDeep(os.homedir());
      const outside = redirWrites.some((rd) => {
        if (rd.dyn) return true;
        const abs = realpathDeep(redirectPath(rd.target, cwd));
        // [\\/]: on Windows `abs` has backslashes, so a home dotfile (`> ~\.profile` with the project at home) passed.
        return !roots.some((r0) => abs === r0 || abs.startsWith(r0 + path.sep)) || /(^|[\\/])\.[^\\/]+$/.test(abs) && (abs.startsWith(home) || abs.startsWith(os.homedir()));
      });
      if (outside) return { decision: 'ask', reason: 'an allowed command redirects output to a file outside the project', rule: 'redirect' };
    }
  } else {
    for (const rule of allow) {
      if (ruleMatches(rule, toolName, args, cwd, { allow: true })) return { decision: 'allow', reason: `Allowed by rule ${rule}`, rule };
    }
  }
  // 4. fall back to the session permission mode.
  const m = String(mode || 'auto');
  if (m === 'bypass' || m === 'bypassPermissions') return { decision: 'allow', reason: 'bypass mode', rule: null };
  if (m === 'auto') return { decision: 'allow', reason: 'auto mode', rule: null };
  if (m === 'acceptEdits') {
    // acceptEdits auto-approves file edits only — Bash and other mutating
    // tools still need a prompt.
    if (EDIT_TOOLS.has(toolName) || isReadOnlyCall(toolName, args)) return { decision: 'allow', reason: 'acceptEdits mode', rule: null };
    return { decision: 'ask', reason: 'acceptEdits mode only auto-approves file edits', rule: null };
  }
  if (m === 'plan' || m === 'planMode') {
    // Only read-only tools and the plan file get here (step 1a denied the rest). A rule-less allow:
    // main.js still applies its own plan check, so a read of a key store keeps asking/blocking.
    return { decision: 'allow', reason: 'plan mode (read-only)', rule: null };
  }
  // manual / default
  return { decision: 'ask', reason: 'manual approval', rule: null };
}

const DANGEROUS_BASH_VERBS = new Set([
  'rm', 'rmdir', 'del', 'erase', 'sudo', 'su', 'doas', 'dd', 'mkfs', 'fdisk', 'parted',
  'diskutil', 'shutdown', 'reboot', 'halt', 'poweroff', 'kill', 'pkill', 'killall',
  'chmod', 'chown', 'chgrp', 'mv', 'curl', 'wget', 'nc', 'netcat', 'ncat',
  'eval', 'exec', 'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'powershell', 'pwsh', 'cmd',
  'format', 'reg', 'sc', 'schtasks', 'crontab', 'launchctl', 'systemctl',
  // Hunt 43: interpreters and command runners. `Bash(node:*)`, `Bash(find:*)` or `Bash(xargs:*)` saved as "always
  // allow" would run ANY code (`node -e`, `find -exec`, `sed -i`/`e`, `xargs rm`, `env rm`), so no prefix-wide
  // rule is ever suggested or saved for them; each call keeps asking.
  'node', 'nodejs', 'python', 'python2', 'python3', 'pypy', 'pypy3', 'ruby', 'irb', 'perl', 'php', 'deno', 'bun',
  'bunx', 'npx', 'pnpx', 'ts-node', 'tsx', 'lua', 'luajit', 'tclsh', 'wish', 'rscript', 'julia', 'java', 'jshell',
  'groovy', 'scala', 'kotlin', 'swift', 'osascript', 'expect', 'tcsh', 'ash', 'busybox',
  'xargs', 'find', 'sed', 'gsed', 'awk', 'gawk', 'nawk', 'mawk', 'env', 'nohup', 'nice', 'ionice', 'timeout',
  'time', 'watch', 'command', 'builtin', 'source', '.', 'parallel', 'script', 'at', 'batch', 'open', 'start',
  'ssh', 'scp', 'rsync', 'tar', 'zip', 'tee', 'cp', 'ln', 'install', 'truncate',
  'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'certutil', 'bitsadmin', 'msiexec',
]);

const SUBCOMMAND_CLI_TOOLS = new Set([
  'git', 'npm', 'npx', 'yarn', 'pnpm', 'bun', 'cargo', 'pip', 'pip3', 'uv',
  'docker', 'podman', 'kubectl', 'helm', 'gh', 'brew', 'apt', 'apt-get', 'go',
]);

function defaultUserSettingsPath() {
  const dir = cc.AUTOBOT_DIR || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
  return path.join(dir, 'settings.json');
}

function tokenizeSimpleCmd(seg) {
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(seg || '')))) {
    out.push(m[1] ?? m[2] ?? m[3]);
    if (out.length >= 6) break;
  }
  return out;
}

// Compute a safe, scoped allow rule string for `Yes, and always allow` / `Yes, and always allow in this conversation`.
// Returns null when the call should NOT be auto-wildcarded (compound chains, redirections, subshells, dangerous verbs, external/sensitive paths).
function suggestSafeAllowRule(toolName, args, cwd = null) {
  const name = String(toolName || '').trim();
  if (!name) return null;
  const a = args || {};

  if (name === 'Bash') {
    const raw = String(primaryArg('Bash', a) || '').trim();
    if (!raw) return null;
    if (/[\r\n`]|\$\(|>>?|<</.test(raw)) return null;
    const segs = splitCommand(raw);
    if (segs.length !== 1) return null;
    const tokens = tokenizeSimpleCmd(segs[0]);
    if (!tokens.length) return null;

    // Skip leading plain ENV=val assignments when checking executable
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
    if (idx > 0 || idx >= tokens.length) return null;

    const firstToken = tokens[idx];
    const baseVerb = path.basename(firstToken).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
    if (!baseVerb || /[()[\]{}*?$\\/]/.test(firstToken) || DANGEROUS_BASH_VERBS.has(baseVerb)) {
      return null;
    }

    if (SUBCOMMAND_CLI_TOOLS.has(baseVerb) && tokens[idx + 1] && /^[A-Za-z][A-Za-z0-9_-]{0,30}$/.test(tokens[idx + 1])) {
      return `Bash(${firstToken} ${tokens[idx + 1]}:*)`;
    }
    // Hunt 43: a sub-command tool called with an option first (`git -c core.pager=sh …`, `npm --prefix x exec`) would
    // get the tool-wide `Bash(git:*)`, which covers every sub-command and option: no suggestion then.
    if (SUBCOMMAND_CLI_TOOLS.has(baseVerb)) return null;
    return `Bash(${firstToken}:*)`;
  }

  if (name.startsWith('mcp__')) {
    return name;
  }

  // Hunt 44: a URL is not a file path. It went through the path branch below, which resolved it against the
  // folder (`WebFetch(https:/example.com/a)`, one slash lost) and the saved rule never matched its own call, so
  // "always allow" for WebFetch did nothing. It is now Claude Code's per-site form, `WebFetch(domain:host)`.
  if (name === 'WebFetch') {
    const host = webFetchHost(primaryArg(name, a));
    return host ? `WebFetch(domain:${host})` : null;
  }

  if (EDIT_TOOLS.has(name) || READ_ONLY_TOOLS.has(name)) {
    const rawPath = String(primaryArg(name, a) || '').trim();
    if (!rawPath) return name;
    if (/[*?\r\n()]/.test(rawPath)) return null;
    const norm = rawPath.replace(/\\/g, '/');
    const base = path.posix.basename(norm).toLowerCase();
    if (base === '.env' || base.startsWith('.env.') || norm.includes('/.git/') || norm.endsWith('/.git')) {
      return null;
    }
    if (cwd) {
      try {
        const absCwd = path.resolve(cwd);
        const absTarget = path.resolve(absCwd, rawPath);
        const rel = path.relative(absCwd, absTarget).replace(/\\/g, '/');
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
        return `${name}(${rel})`;
      } catch (_) {
        return null;
      }
    }
    if (!path.isAbsolute(rawPath) && !norm.startsWith('..')) {
      return `${name}(${norm.replace(/^\.\//, '')})`;
    }
    return null;
  }

  return null;
}

function readJsonSettings(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

// Hunt 53 (data loss): readJsonSettings answers {} for a settings.json that does not parse (a stray comma), and the
// rule writers wrote that {} back, so one saved rule wiped the hooks, MCP servers and every other rule in the file.
// A writer now refuses while the file is unreadable, and keeps a `.corrupt-<time>` copy of it (plugins.js does the
// same for plugins.json). Returns null when the file is fine, else the error result to hand back.
function settingsWriteBlocked(filePath) {
  let raw;
  try {
    if (!fs.existsSync(filePath)) return null;
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) { return { ok: false, error: `settings.json could not be read: ${String((e && e.message) || e)}`, settingsPath: filePath }; }
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('the top level is not an object');
    return null;
  } catch (e) {
    let copy = null;
    try { copy = `${filePath}.corrupt-${Date.now()}`; fs.copyFileSync(filePath, copy); } catch (_) { copy = null; }
    return {
      ok: false,
      corrupt: true,
      error: `settings.json is not valid JSON: ${String((e && e.message) || e)}. Nothing was written${copy ? `; a copy was kept as ${path.basename(copy)}` : ''}. Fix the file, then retry.`,
      settingsPath: filePath,
      backup: copy,
    };
  }
}

function writeJsonSettings(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

const tildePath = (f) => { const h = require('os').homedir(); return h && String(f).startsWith(h + path.sep) ? `~${String(f).slice(h.length)}` : String(f); };

function savePermissionRule({ rule, list = 'allow', settingsPath = null } = {}) {
  const clean = String(rule || '').trim();
  const targetList = (list === 'deny' || list === 'ask') ? list : 'allow';
  if (!clean) return { ok: false, error: 'empty rule' };
  const filePath = settingsPath || defaultUserSettingsPath();
  const blocked = settingsWriteBlocked(filePath);
  if (blocked) return blocked;
  const data = readJsonSettings(filePath);
  const perms = (data.permissions && typeof data.permissions === 'object') ? { ...data.permissions } : {};
  const arr = asArray(perms[targetList]);
  if (!arr.includes(clean)) arr.push(clean);
  perms[targetList] = arr;
  data.permissions = perms;
  writeJsonSettings(filePath, data);
  return { ok: true, rule: clean, list: targetList, settingsPath: filePath, rules: arr };
}

/** SwoopDive was called Deepdive before 1.8.62: a rule that names it by the old name goes on counting, under the new one. */
const renamedRule = (r) => (typeof r === 'string' ? r.replace(/^(\s*mcp__computer__)deepdive/, '$1swoopdive') : r);

/** The settings files (`sources` of loadPermissions) whose `list` holds this rule, besides `except`. */
function filesWithRule(rule, list, sources, except = '') {
  return [...new Set(asArray(sources))].filter((f) => f && f !== except && asArray(((readJsonSettings(f).permissions || {})[list])).map(renamedRule).includes(renamedRule(rule)));
}

function removePermissionRule({ rule, list = 'allow', settingsPath = null, cwd = null } = {}) {
  const clean = String(rule || '').trim();
  const targetList = (list === 'deny' || list === 'ask') ? list : 'allow';
  if (!clean) return { ok: false, error: 'empty rule' };
  const filePath = settingsPath || defaultUserSettingsPath();
  const blocked = settingsWriteBlocked(filePath);
  if (blocked) return blocked;
  const data = readJsonSettings(filePath);
  const perms = (data.permissions && typeof data.permissions === 'object') ? { ...data.permissions } : {};
  const prev = asArray(perms[targetList]);
  const next = prev.filter((r) => renamedRule(r) !== renamedRule(clean));
  if (next.length === prev.length) {
    // The page lists the rules of every settings file; this one is in another (the project's, or Claude Code's). It
    // used to answer "ok" and the rule stayed in the list without a word.
    let from = [];
    try { from = filesWithRule(clean, targetList, loadPermissions(cwd || undefined).sources, filePath); } catch (_) {}
    if (from.length) return { ok: false, removed: false, rule: clean, list: targetList, files: from, error: `This rule comes from ${from.map(tildePath).join(' and ')}. Remove it there: Akron Code changes only its own settings file.` };
    return { ok: true, removed: false, rule: clean, list: targetList, settingsPath: filePath, rules: prev };
  }
  perms[targetList] = next;
  data.permissions = perms;
  writeJsonSettings(filePath, data);
  return { ok: true, removed: true, rule: clean, list: targetList, settingsPath: filePath, rules: next };
}

const CUSTOM_MODES = [
  { id: 'auto', label: 'Take action without asking' },
  { id: 'explicit', label: 'Take action when you say so' },
  { id: 'ask', label: 'Ask before taking action' },
  { id: 'handoff', label: 'Hand off to you' },
];

const SAFE_STARTER_PACK = [
  { id: 'starter-external-post', label: 'External messages & webhook POSTs', pattern: 'POST', mode: 'ask', keywords: ['post', 'webhook', 'send message', 'notify'] },
  { id: 'starter-git-push', label: 'Git push & PR merges', pattern: 'Bash(git push:*)', mode: 'ask', keywords: ['git push', 'push to github'] },
  { id: 'starter-deploy', label: 'Production deploys & package publish', pattern: 'Bash(npm publish:*)', mode: 'ask', keywords: ['npm publish', 'deploy'] },
  { id: 'starter-destructive-rm', label: 'Destructive deletes & hard resets', pattern: 'Bash(rm -rf:*)', mode: 'ask', keywords: ['rm -rf', 'delete folder'] },
  { id: 'starter-billing-handoff', label: 'Purchases, billing & account mutations', pattern: 'mcp__billing__*', mode: 'handoff', keywords: [] },
];

function isSafeAllowRule(ruleStr) {
  const s = String(ruleStr || '').trim();
  if (!s) return false;
  if (s === '*' || s === 'Bash(*)' || s === 'Bash(*:*)') return false;
  if (/&&|\|\||;|\r|\n|`|\$\(/.test(s)) return false;
  const parsed = parseRule(s);
  if (parsed.tool === 'Bash' || parsed.tool === 'PowerShell' || parsed.tool === 'Monitor') {
    // Hunt 43: a bare `Bash` (every command), a glob or an option as the command word, or an env assignment is
    // as wide as `Bash(*)`. The command word is judged by its base name, so `/usr/bin/python3:*` is refused too.
    if (!parsed.specifier) return false;
    const first = parsed.specifier.trim().split(/\s+/)[0].replace(/:.*$/, '');
    if (!first || /[*?[\]{}$=]/.test(first) || first.startsWith('-')) return false;
    const base = path.basename(first.replace(/\\/g, '/')).replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase();
    if (DANGEROUS_BASH_VERBS.has(first.toLowerCase()) || DANGEROUS_BASH_VERBS.has(base)) return false;
  }
  return true;
}

function loadCustomRules(settingsPath = null) {
  const filePath = settingsPath || defaultUserSettingsPath();
  const data = readJsonSettings(filePath);
  const perms = (data.permissions && typeof data.permissions === 'object') ? data.permissions : {};
  return Array.isArray(perms.customRules) ? perms.customRules : [];
}

function saveCustomRule({ id = null, label = '', pattern, mode = 'ask', keywords = [], settingsPath = null } = {}) {
  const cleanPat = String(pattern || '').trim();
  if (!cleanPat) return { ok: false, error: 'Rule pattern is required.' };
  const validModes = new Set(CUSTOM_MODES.map((m) => m.id));
  const cleanMode = validModes.has(mode) ? mode : 'ask';
  const filePath = settingsPath || defaultUserSettingsPath();
  const blocked = settingsWriteBlocked(filePath);
  if (blocked) return blocked;
  const data = readJsonSettings(filePath);
  const perms = (data.permissions && typeof data.permissions === 'object') ? { ...data.permissions } : {};
  const list = Array.isArray(perms.customRules) ? perms.customRules.slice() : [];
  const rid = id || ('cr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
  const entry = {
    id: rid,
    label: String(label || cleanPat).trim(),
    pattern: cleanPat,
    mode: cleanMode,
    keywords: Array.isArray(keywords) ? keywords : String(keywords || '').split(',').map((s) => s.trim()).filter(Boolean),
    enabled: true,
    updatedAt: Date.now(),
  };
  const idx = list.findIndex((r) => r.id === rid || renamedRule(r.pattern) === renamedRule(cleanPat));
  if (idx >= 0) list[idx] = { ...list[idx], ...entry, id: list[idx].id };
  else list.push(entry);
  perms.customRules = list;
  data.permissions = perms;
  writeJsonSettings(filePath, data);
  return { ok: true, rule: entry, customRules: list };
}

function deleteCustomRule({ id, pattern = null, settingsPath = null } = {}) {
  const filePath = settingsPath || defaultUserSettingsPath();
  const blocked = settingsWriteBlocked(filePath);
  if (blocked) return blocked;
  const data = readJsonSettings(filePath);
  const perms = (data.permissions && typeof data.permissions === 'object') ? { ...data.permissions } : {};
  const list = Array.isArray(perms.customRules) ? perms.customRules : [];
  const next = list.filter((r) => r.id !== id && (!pattern || renamedRule(r.pattern) !== renamedRule(pattern)));
  perms.customRules = next;
  data.permissions = perms;
  writeJsonSettings(filePath, data);
  return { ok: true, customRules: next };
}

function installSafeStarterPack({ settingsPath = null } = {}) {
  const filePath = settingsPath || defaultUserSettingsPath();
  const blocked = settingsWriteBlocked(filePath);
  if (blocked) return blocked;
  let customRules = loadCustomRules(filePath);
  for (const r of SAFE_STARTER_PACK) {
    const res = saveCustomRule({ ...r, settingsPath: filePath });
    if (res.ok) customRules = res.customRules;
  }
  return { ok: true, installed: SAFE_STARTER_PACK.length, customRules };
}

module.exports = { isReadOnlyCall,
  MODES,
  CUSTOM_MODES,
  SAFE_STARTER_PACK,
  PRIMARY_ARG,
  DANGEROUS_BASH_VERBS,
  loadPermissions,
  loadCustomRules,
  saveCustomRule,
  renamedRule,
  deleteCustomRule,
  installSafeStarterPack,
  isSafeAllowRule,
  decide,
  planModeAllows,
  isPlanSafeBrowserCall,
  isReadOnlyMcpTool,
  denyMatch,
  patchTargets,
  splitCommand,
  shellCommandOf,
  analyzeCommand,
  matchBashSegment,
  matchBashAny,
  ruleMatches,
  ruleCoversCall,
  protectedConfigTargets,
  shellWriteTargets,
  parseRule,
  matchBash,
  matchGlob,
  primaryArg,
  suggestSafeAllowRule,
  savePermissionRule,
  removePermissionRule,
  settingsWriteBlocked,
  defaultUserSettingsPath,
};
