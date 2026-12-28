'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'release', 'build', '__pycache__', '.venv']);

function resolveRipgrep() {
  try {
    const { rgPath } = require('@vscode/ripgrep');
    if (rgPath) {
      const unpacked = rgPath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
      if (fs.existsSync(unpacked)) return unpacked;
      if (fs.existsSync(rgPath)) return rgPath;
    }
  } catch (_) {}
  const candidates = process.platform === 'win32'
    ? ['rg.exe']
    : ['/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg'];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return null;
}

// `g` for replace-all, `m` so ^ and $ anchor at every line (as in the search
// results and in ripgrep), `i` unless case-sensitive. Whole-word wraps the
// pattern in \b...\b (rg's -w equivalent).
function buildRegex(query, { isRegex, caseSensitive, wholeWord } = {}) {
  const flags = caseSensitive ? 'gm' : 'gim';
  let src = isRegex ? String(query) : String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) src = `\\b(?:${src})\\b`;
  return new RegExp(src, flags);
}

// Expand $$, $&, $1..$99 and $<name> in a regex-mode replacement.
function expandReplacement(replacement, args) {
  const last = args[args.length - 1];
  const groups = last && typeof last === 'object' ? last : null;
  const numGroups = args.length - (groups ? 3 : 2) - 1;
  return replacement.replace(/\$\$|\$&|\$<([^>]+)>|\$(\d{1,2})/g, (tok, name, g) => {
    if (tok === '$$') return '$';
    if (tok === '$&') return args[0];
    if (name != null) return groups && groups[name] != null ? groups[name] : '';
    let idx = Number(g);
    if (idx > numGroups && g.length === 2) {
      // "$10" with only one group means "$1" followed by "0"
      const one = Number(g[0]);
      return (one >= 1 && one <= numGroups && args[one] != null ? args[one] : '') + g[1];
    }
    if (idx < 1 || idx > numGroups) return tok;
    return args[idx] != null ? args[idx] : '';
  });
}

// search.exclude (Settings, VS Code import): glob → RegExp over the "/"-separated relative path.
function globToRegExp(glob) {
  let g = String(glob || '').trim().replace(/\\/g, '/').replace(/^!/, '');
  if (!g) return null;
  if (!g.includes('/')) g = '**/' + g;
  g = g.replace(/^\.\//, '').replace(/^\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end < 0) return null;
      re += '(?:' + g.slice(i + 1, end).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')';
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  try { return new RegExp('^' + re + '(?:/.*)?$'); } catch (_) { return null; }
}
function excludeList(opts) {
  const list = [].concat(opts.excludeGlob ? [opts.excludeGlob] : [], Array.isArray(opts.excludeGlobs) ? opts.excludeGlobs : []);
  return list.map((g) => String(g || '').trim()).filter((g) => g && g.length <= 200 && !/[\r\n]/.test(g)).slice(0, 100);
}
function excludedBy(globs) {
  const res = globs.map(globToRegExp).filter(Boolean);
  return (rel) => res.some((r) => r.test(String(rel || '').replace(/\\/g, '/')));
}

// opts.allowFile is applied while matches are collected, before maxResults counts them: blocked files never fill the cap.
function fileAllowed(opts, file) {
  if (typeof opts.allowFile !== 'function') return true;
  try { return opts.allowFile(file) === true; } catch (_) { return false; }
}

/** Character index of UTF-8 byte offset `byteOffset` in `text` (clamped to the text). */
function byteOffsetToCharIndex(text, byteOffset) {
  const s = String(text || '');
  const off = Math.max(0, Number(byteOffset) || 0);
  if (off === 0) return 0;
  if (Buffer.byteLength(s, 'utf8') <= off) return s.length;
  // Walk code points until their byte length reaches the offset (a lone surrogate counts as 3 bytes, like Buffer).
  let bytes = 0;
  let i = 0;
  while (i < s.length && bytes < off) {
    const cp = s.codePointAt(i);
    const len = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + len > off) break;
    bytes += len;
    i += cp >= 0x10000 ? 2 : 1;
  }
  return i;
}

/** The same search with ripgrep's parts in this process (electron/native/files.js). null: not there. opts.onMatches(list)
 *  gets the matches as they come, opts.signal ends the search at once (what was found so far is the answer). */
async function searchWithRust(opts) {
  const { cwd, query, maxResults = 500 } = opts;
  const matches = [];
  let truncated = false;
  const r = await require('../native/files').search({
    mode: 'hits', cwd, target: cwd, pattern: String(query), fixed: !opts.isRegex, ignoreCase: !opts.caseSensitive, word: !!opts.wholeWord,
    globs: rgGlobs(opts), maxCount: 50, maxFilesize: 1024 * 1024, maxHits: maxResults, maxText: 300,
  }, {
    signal: opts.signal,
    onHits(list) {
      let not = 0;
      const from = matches.length;
      for (const [relPath, line, column, text] of list) {
        const file = path.resolve(cwd, relPath);
        if (truncated || !fileAllowed(opts, file)) { not++; continue; }
        matches.push({ file, relPath, line, column, text: text.slice(0, 300) });
        truncated = matches.length >= maxResults;
      }
      if (typeof opts.onMatches === 'function' && matches.length > from) opts.onMatches(matches.slice(from));
      return truncated ? false : not;
    },
  });
  if (!r || r.big) return null;
  const errors = r.error ? [r.error] : r.errors || [];
  if (errors.length && !matches.length) throw new Error(errors.join('\n')); // as ripgrep: an error counts only when nothing was found
  matches.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0)); // ripgrep's order changes from run to run
  return { ok: true, engine: 'rg', matches, truncated };
}

function rgGlobs(opts) {
  const exclude = excludeList(opts).map((g) => '!' + g.replace(/^!/, ''));
  return [...(opts.includeGlob ? [String(opts.includeGlob)] : []), ...exclude, '!.git', '!node_modules', '!dist', '!release'];
}

function searchWithRipgrep(rgBin, opts) {
  const { cwd, query, isRegex, caseSensitive, maxResults = 500 } = opts;
  return new Promise((resolve, reject) => {
    const args = ['--json', '--line-number', '--column', '--no-heading', '--max-count', '50', '--max-filesize', '1M'];
    if (!caseSensitive) args.push('-i');
    if (!isRegex) args.push('-F');
    if (opts.wholeWord) args.push('-w');
    for (const g of rgGlobs(opts)) args.push('--glob', g);
    args.push('--', String(query), '.');

    const child = spawn(rgBin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const matches = [];
    let truncated = false;
    let buf = '';
    let errText = '';
    // Streaming decoders: ripgrep's chunks split multibyte characters (in paths and lines) at any byte.
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');

    child.stdout.on('data', (chunk) => {
      if (truncated) return; // killed already: later chunks must not push past maxResults
      buf += Buffer.isBuffer(chunk) ? outDecoder.write(chunk) : String(chunk);
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch (_) { continue; }
        if (obj.type === 'match' && obj.data) {
          const d = obj.data;
          let rel = String((d.path && d.path.text) || '').replace(/^\.[\\/]/, '');
          if (process.platform === 'win32') rel = rel.replace(/\\/g, '/'); // elsewhere a backslash is part of the name
          if (!fileAllowed(opts, path.resolve(cwd, rel))) continue;
          const ln = Number(d.line_number) || 1;
          const sub = Array.isArray(d.submatches) && d.submatches[0];
          const fullText = String((d.lines && d.lines.text) || '');
          // submatches[].start is a UTF-8 byte offset into the line; the editor wants a character column.
          const col = sub ? byteOffsetToCharIndex(fullText, Number(sub.start) || 0) + 1 : 1;
          const text = fullText.replace(/\r?\n$/, '').slice(0, 300);
          matches.push({
            file: path.resolve(cwd, rel),
            relPath: rel,
            line: ln,
            column: col,
            text,
          });
          if (matches.length >= maxResults) {
            truncated = true;
            try { child.kill(); } catch (_) {}
            break;
          }
        }
      }
    });
    child.stderr.on('data', (d) => { errText += Buffer.isBuffer(d) ? errDecoder.write(d) : String(d); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code > 1 && !matches.length && errText) {
        return reject(new Error(errText.trim()));
      }
      resolve({ ok: true, engine: 'rg', matches, truncated });
    });
  });
}

function searchWithJs(opts) {
  const { cwd, query, isRegex, caseSensitive, wholeWord, includeGlob, maxResults = 500 } = opts;
  const root = path.resolve(cwd);
  let re;
  try {
    re = buildRegex(query, { isRegex, caseSensitive, wholeWord });
  } catch (e) {
    return { ok: false, error: `Invalid search pattern: ${e.message}`, matches: [] };
  }
  const incRe = includeGlob
    ? new RegExp('^' + String(includeGlob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i')
    : null;
  const isExcluded = excludedBy(excludeList(opts));
  const matches = [];
  let truncated = false;

  const walk = (dir) => {
    if (truncated) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const d of list) {
      if (truncated) return;
      if (IGNORE_DIRS.has(d.name)) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) { if (!isExcluded(path.relative(root, full).replace(/\\/g, '/'))) walk(full); continue; }
      if (!d.isFile()) continue;
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (incRe && !incRe.test(rel) && !incRe.test(d.name)) continue;
      if (isExcluded(rel)) continue;
      if (!fileAllowed(opts, full)) continue;
      try {
        const st = fs.statSync(full);
        if (st.size > 1024 * 1024) continue;
        const buf = fs.readFileSync(full);
        if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) continue;
        const lines = buf.toString('utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          re.lastIndex = 0;
          const m = re.exec(lines[i]);
          if (m) {
            matches.push({
              file: full,
              relPath: rel,
              line: i + 1,
              column: (m.index || 0) + 1,
              text: lines[i].replace(/\r$/, '').slice(0, 300),
            });
            if (matches.length >= maxResults) { truncated = true; return; }
          }
        }
      } catch (_) {}
    }
  };
  walk(root);
  return { ok: true, engine: 'js', matches, truncated };
}

// opts.allowFile(absPath) -> boolean: a caller that must not reach some files (the remote server's credential store) drops them here.
function filterAllowed(res, opts) {
  if (res && Array.isArray(res.matches) && typeof opts.allowFile === 'function') {
    res.matches = res.matches.filter((m) => { try { return opts.allowFile(m.file) === true; } catch (_) { return false; } });
  }
  return res;
}

function realOrResolved(p) {
  try { return (fs.realpathSync.native || fs.realpathSync)(p); } catch (_) { return path.resolve(p); }
}
function insideDir(dir, target) {
  const rel = path.relative(dir, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function searchWorkspace(opts = {}) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  const query = String(opts.query || '');
  if (!query) return { ok: true, engine: 'none', matches: [], truncated: false };
  if (!fs.existsSync(cwd)) return { ok: false, error: 'Workspace not found', matches: [] };
  if (!opts.forceJs) {
    try {
      const res = await searchWithRust({ ...opts, cwd, query });
      if (res) return res;
      const rg = resolveRipgrep();
      if (rg) return filterAllowed(await searchWithRipgrep(rg, { ...opts, cwd, query }), opts);
    } catch (_) {
      // Fall through cleanly to JS matcher
    }
  }
  return filterAllowed(searchWithJs({ ...opts, cwd, query }), opts);
}

async function replaceInWorkspace(opts = {}) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  const query = String(opts.query || '');
  const replacement = String(opts.replacement == null ? '' : opts.replacement);
  if (!query) return { ok: false, error: 'Query required', filesChanged: 0, replacements: 0 };

  let re;
  try {
    re = buildRegex(query, { isRegex: !!opts.isRegex, caseSensitive: !!opts.caseSensitive, wholeWord: !!opts.wholeWord });
  } catch (e) {
    return { ok: false, error: `Invalid regex: ${e.message}`, filesChanged: 0, replacements: 0 };
  }

  let targetFiles = null;
  if (Array.isArray(opts.files) && opts.files.length) {
    // Named files are relative to the workspace and stay inside it (no absolute path, no "..", no link out).
    const realCwd = realOrResolved(cwd);
    targetFiles = [];
    for (const f of opts.files) {
      if (typeof f !== 'string' || !f || f.includes('\0') || path.isAbsolute(f) || /^[A-Za-z]:/.test(f)) {
        return { ok: false, error: `Replace refused: "${String(f).slice(0, 120)}" is not a path inside the workspace`, filesChanged: 0, replacements: 0 };
      }
      const abs = path.resolve(cwd, f);
      if (!insideDir(cwd, abs) || !insideDir(realCwd, realOrResolved(abs))) {
        return { ok: false, error: `Replace refused: "${f.slice(0, 120)}" is outside the workspace`, filesChanged: 0, replacements: 0 };
      }
      targetFiles.push(abs);
    }
  }
  if (!targetFiles) {
    const res = await searchWorkspace({ ...opts, cwd, maxResults: 2000 });
    if (!res.ok) return { ok: false, error: res.error, filesChanged: 0, replacements: 0 };
    targetFiles = [...new Set(res.matches.map((m) => m.file))];
  }

  let filesChanged = 0;
  let replacements = 0;
  const skipped = [];
  for (const fp of targetFiles) {
    try {
      if (typeof opts.allowFile === 'function' && opts.allowFile(fp) !== true) continue;
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (!st.isFile()) continue;
      if (process.platform !== 'win32' && (st.mode & 0o200) === 0) { skipped.push({ file: fp, reason: 'read-only' }); continue; }
      const raw = fs.readFileSync(fp);
      const orig = raw.toString('utf8');
      // Not valid UTF-8 (would turn bytes into U+FFFD) or a BOM/UTF-16 file: leave it untouched.
      if (!Buffer.from(orig, 'utf8').equals(raw) || (raw.length > 1 && ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff)))) { skipped.push({ file: fp, reason: 'not UTF-8' }); continue; }
      let fileCount = 0;
      re.lastIndex = 0;
      // A function replacer: in literal mode the replacement text goes in
      // verbatim ("$1" stays "$1"); in regex mode $n / $& / $<name> expand.
      const next = orig.replace(re, (...args) => {
        fileCount++;
        return opts.isRegex ? expandReplacement(replacement, args) : replacement;
      });
      if (fileCount > 0 && next !== orig) {
        // Atomic temp+rename that writes through a symlink instead of replacing it.
        const w = require('./fs-watcher').writeFile(fp, next, { force: true });
        if (!w || !w.ok) { skipped.push({ file: fp, reason: (w && w.error) || 'write failed' }); continue; }
        filesChanged++;
        replacements += fileCount;
      }
    } catch (_) {}
  }
  return { ok: true, filesChanged, replacements, skipped };
}

module.exports = { resolveRipgrep, searchWorkspace, replaceInWorkspace, buildRegex, globToRegExp, excludedBy, byteOffsetToCharIndex, _internal: { searchWithRipgrep } };
