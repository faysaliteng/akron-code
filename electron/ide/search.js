'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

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

function searchWithRipgrep(rgBin, opts) {
  const { cwd, query, isRegex, caseSensitive, includeGlob, excludeGlob, maxResults = 500 } = opts;
  return new Promise((resolve, reject) => {
    const args = ['--json', '--line-number', '--column', '--no-heading', '--max-count', '50', '--max-filesize', '1M'];
    if (!caseSensitive) args.push('-i');
    if (!isRegex) args.push('-F');
    if (opts.wholeWord) args.push('-w');
    if (includeGlob) args.push('--glob', String(includeGlob));
    if (excludeGlob) args.push('--glob', '!' + String(excludeGlob).replace(/^!/, ''));
    args.push('--glob', '!.git', '--glob', '!node_modules', '--glob', '!dist', '--glob', '!release');
    args.push('--', String(query), '.');

    const child = spawn(rgBin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const matches = [];
    let truncated = false;
    let buf = '';
    let errText = '';

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch (_) { continue; }
        if (obj.type === 'match' && obj.data) {
          const d = obj.data;
          const rel = String((d.path && d.path.text) || '').replace(/^\.[\\/]/, '').replace(/\\/g, '/');
          const ln = Number(d.line_number) || 1;
          const sub = Array.isArray(d.submatches) && d.submatches[0];
          const col = sub ? (Number(sub.start) || 0) + 1 : 1;
          const text = String((d.lines && d.lines.text) || '').replace(/\r?\n$/, '').slice(0, 300);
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
    child.stderr.on('data', (d) => { errText += d.toString('utf8'); });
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
      if (d.isDirectory()) { walk(full); continue; }
      if (!d.isFile()) continue;
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (incRe && !incRe.test(rel) && !incRe.test(d.name)) continue;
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

async function searchWorkspace(opts = {}) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  const query = String(opts.query || '');
  if (!query) return { ok: true, engine: 'none', matches: [], truncated: false };
  if (!fs.existsSync(cwd)) return { ok: false, error: 'Workspace not found', matches: [] };
  const rg = opts.forceJs ? null : resolveRipgrep();
  if (rg) {
    try {
      return await searchWithRipgrep(rg, { ...opts, cwd, query });
    } catch (_) {
      // Fall through cleanly to JS matcher
    }
  }
  return searchWithJs({ ...opts, cwd, query });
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

  let targetFiles = Array.isArray(opts.files) && opts.files.length ? opts.files.map((f) => path.resolve(cwd, f)) : null;
  if (!targetFiles) {
    const res = await searchWorkspace({ ...opts, cwd, maxResults: 2000 });
    if (!res.ok) return { ok: false, error: res.error, filesChanged: 0, replacements: 0 };
    targetFiles = [...new Set(res.matches.map((m) => m.file))];
  }

  let filesChanged = 0;
  let replacements = 0;
  for (const fp of targetFiles) {
    try {
      if (!fs.existsSync(fp)) continue;
      const orig = fs.readFileSync(fp, 'utf8');
      let fileCount = 0;
      re.lastIndex = 0;
      // A function replacer: in literal mode the replacement text goes in
      // verbatim ("$1" stays "$1"); in regex mode $n / $& / $<name> expand.
      const next = orig.replace(re, (...args) => {
        fileCount++;
        return opts.isRegex ? expandReplacement(replacement, args) : replacement;
      });
      if (fileCount > 0 && next !== orig) {
        fs.writeFileSync(fp, next, 'utf8');
        filesChanged++;
        replacements += fileCount;
      }
    } catch (_) {}
  }
  return { ok: true, filesChanged, replacements };
}

module.exports = { resolveRipgrep, searchWorkspace, replaceInWorkspace, buildRegex };
