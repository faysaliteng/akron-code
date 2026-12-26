'use strict';
/**
 * The Grep tool's own search, for a computer that has neither ripgrep nor grep (a Windows PC as it comes).
 *
 * It gives ripgrep's output for the options the tool uses, in the form the tool asks of ripgrep (`--null`: a NUL after
 * every path), so the tool reads both the same way. Like ripgrep it leaves out hidden files, what .gitignore, .ignore and
 * .rgignore name, linked folders and binary files; a glob that names a file brings it back. Two things differ on purpose:
 * node_modules is left out unless the path or the glob names it, and a line's CR is not part of the line.
 *
 * The search runs in a worker thread: reading a large project, or a pattern that takes for ever, never holds the window,
 * and Stop or the time limit ends it at once.
 */

const MAX_FILE_BYTES = 64 * 1024 * 1024; // a larger file is not read; the result says so
const MAX_OUT_CHARS = 8 * 1024 * 1024; // as with ripgrep's output

// ripgrep's `-t` names (rg --type-list), the ones people and models ask for.
const TYPES = 'ada:*.adb,*.ads|asm:*.S,*.asm,*.s|awk:*.awk|bat:*.bat|batch:*.bat|bazel:*.BUILD,*.bazel,*.bazelrc,*.bzl,BUILD,MODULE.bazel,WORKSPACE,WORKSPACE.bazel,WORKSPACE.bzlmod|c:*.[chH],*.[chH].in,*.cats|clojure:*.clj,*.cljc,*.cljs,*.cljx|cmake:*.cmake,CMakeLists.txt|cmd:*.bat,*.cmd|coffeescript:*.coffee|config:*.cfg,*.conf,*.config,*.ini|cpp:*.[ChH],*.[ChH].in,*.[ch]pp,*.[ch]pp.in,*.[ch]xx,*.[ch]xx.in,*.cc,*.cc.in,*.hh,*.hh.in,*.inl|crystal:*.cr,*.ecr,Projectfile,shard.yml|cs:*.cs|csharp:*.cs|cshtml:*.cshtml|csproj:*.csproj|css:*.css,*.scss|csv:*.csv|d:*.d|dart:*.dart|diff:*.diff,*.patch|docker:*Dockerfile*|dockercompose:docker-compose.*.yml,docker-compose.yml|elisp:*.el|elixir:*.eex,*.ex,*.exs,*.heex,*.leex,*.livemd|elm:*.elm|erb:*.erb|erlang:*.erl,*.hrl|fish:*.fish|fortran:*.F,*.F77,*.F90,*.F95,*.f,*.f77,*.f90,*.f95,*.pfo|fsharp:*.fs,*.fsi,*.fsx|gdscript:*.gd|go:*.go|gradle:*.gradle,*.gradle.kts,gradle-wrapper.*,gradle.properties,gradlew,gradlew.bat|graphql:*.graphql,*.graphqls|groovy:*.gradle,*.groovy|h:*.h,*.hh,*.hpp|haml:*.haml|haskell:*.c2hs,*.cpphs,*.hs,*.hsc,*.lhs|hbs:*.hbs|hs:*.hs,*.lhs|html:*.ejs,*.htm,*.html|java:*.java,*.jsp,*.jspx,*.properties|jinja:*.j2,*.jinja,*.jinja2|jl:*.jl|js:*.cjs,*.js,*.jsx,*.mjs,*.vue|json:*.json,*.sarif,composer.lock|jsonl:*.jsonl|julia:*.jl|jupyter:*.ipynb,*.jpynb|kotlin:*.kt,*.kts|less:*.less|lisp:*.el,*.jl,*.lisp,*.lsp,*.sc,*.scm|lock:*.lock,package-lock.json|log:*.log|lua:*.lua|make:*.mak,*.mk,Makefile.*,[Gg][Nn][Uu]makefile,[Gg][Nn][Uu]makefile.am,[Gg][Nn][Uu]makefile.in,[Mm]akefile,[Mm]akefile.am,[Mm]akefile.in|markdown:*.markdown,*.md,*.mdown,*.mdwn,*.mdx,*.mkd,*.mkdn|matlab:*.m|md:*.markdown,*.md,*.mdown,*.mdwn,*.mdx,*.mkd,*.mkdn|ml:*.ml|msbuild:*.csproj,*.fsproj,*.proj,*.props,*.sln,*.slnf,*.targets,*.vcxproj|nim:*.nim,*.nimble,*.nimf,*.nims|nix:*.nix|objc:*.h,*.m|objcpp:*.h,*.mm|ocaml:*.ml,*.mli,*.mll,*.mly|org:*.org,*.org_archive|pascal:*.dpr,*.inc,*.lpr,*.pas,*.pp|perl:*.PL,*.perl,*.pl,*.plh,*.plx,*.pm,*.t|php:*.php,*.php3,*.php4,*.php5,*.php7,*.php8,*.pht,*.phtml|po:*.po|protobuf:*.proto|ps:*.cdxml,*.ps1,*.ps1xml,*.psd1,*.psm1|py:*.py,*.pyi|python:*.py,*.pyi|qml:*.qml|r:*.R,*.Rmd,*.Rnw,*.r,*.rmd,*.rnw|readme:*README,README*|rst:*.rst|ruby:*.gemspec,*.rake,*.rb,*.rbw,.irbrc,Gemfile,Rakefile,config.ru|rust:*.rs|sass:*.sass,*.scss|scala:*.sbt,*.scala|sh:*.bash,*.bashrc,*.csh,*.cshrc,*.env,*.ksh,*.kshrc,*.sh,*.tcsh,*.zsh,.bash_login,.bash_logout,.bash_profile,.bashrc,.cshrc,.env,.kshrc,.login,.logout,.profile,.tcshrc,.zlogin,.zlogout,.zprofile,.zshenv,.zshrc,bash_login,bash_logout,bash_profile,bashrc,profile,zlogin,zlogout,zprofile,zshenv,zshrc|solidity:*.sol|sql:*.psql,*.sql|svelte:*.svelte,*.svelte.ts|svg:*.svg|swift:*.swift|tcl:*.tcl|tex:*.bib,*.cls,*.dtx,*.ins,*.ltx,*.sty,*.tex|tf:*.terraform.lock.hcl,*.terraformrc,*.tf,*.tf.json,*.tfrc,*.tfvars,*.tfvars.json,terraform.rc|thrift:*.thrift|toml:*.toml,Cargo.lock|ts:*.cts,*.mts,*.ts,*.tsx|twig:*.twig|txt:*.txt|typescript:*.cts,*.mts,*.ts,*.tsx|vb:*.vb|verilog:*.sv,*.svh,*.v,*.vh|vhdl:*.vhd,*.vhdl|vim:*.vim,.gvimrc,.vimrc,_gvimrc,_vimrc,gvimrc,vimrc|vue:*.vue|wgsl:*.wgsl|xml:*.dtd,*.rng,*.sch,*.xhtml,*.xjb,*.xml,*.xml.dist,*.xsd,*.xsl,*.xslt|yaml:*.yaml,*.yml|zig:*.zig|zsh:*.zsh,.zlogin,.zlogout,.zprofile,.zshenv,.zshrc,zlogin,zlogout,zprofile,zshenv,zshrc';

/**
 * The search itself. Its text is handed to the worker, so it uses nothing from outside but its arguments.
 * d: { pattern, target, cwd, file (the target is one file), ignoreCase, multiline, mode, context, glob, type, types, maxFile, maxOut }
 * → { out, error, skipped } where skipped counts the files over maxFile.
 */
function searchFiles(d, fs, path) {
  // ---- patterns
  /** Rust's spelling of a few things JavaScript writes in another way. */
  function toJs(src) {
    let flags = '';
    let s = src;
    const lead = /^\(\?([imsux]+)\)/.exec(s);
    if (lead) { s = s.slice(lead[0].length); for (const f of lead[1]) if ('ims'.includes(f) && !flags.includes(f)) flags += f; }
    const posix = { alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', blank: ' \\t', punct: '!-\\/:-@\\[-`{-~', word: '\\w', xdigit: '0-9A-Fa-f' };
    s = s.replace(/\\[\s\S]|\[:(\w+):\]|\(\?P</g, (m, cls) => {
      if (m === '(?P<') return '(?<';
      if (cls) return posix[cls] || m;
      if (m === '\\A') return '(?<![\\s\\S])';
      if (m === '\\z') return '(?![\\s\\S])';
      if (m === '\\<') return '\\b(?=\\w)';
      if (m === '\\>') return '\\b(?<=\\w)';
      return m;
    });
    return { s, flags };
  }
  function regex(flags) {
    const { s, flags: own } = toJs(d.pattern);
    const f = [...new Set(flags + own + (d.ignoreCase ? 'i' : ''))].join('');
    try { return new RegExp(s, f + 'u'); } catch (_) { return new RegExp(s, f); } // `\-` and the like are errors only with u
  }

  /** `{a,b}` as separate globs, nested ones too. */
  function braces(g) {
    let depth = 0; let open = -1; let cuts = [];
    for (let i = 0; i < g.length; i++) {
      if (g[i] === '\\') { i++; continue; }
      if (g[i] === '{' && depth++ === 0) { open = i; cuts = [i]; } else if (g[i] === ',' && depth === 1) cuts.push(i);
      else if (g[i] === '}' && depth > 0 && --depth === 0) {
        cuts.push(i);
        const out = [];
        for (let k = 0; k + 1 < cuts.length; k++) out.push(...braces(g.slice(0, open) + g.slice(cuts[k] + 1, cuts[k + 1]) + g.slice(i + 1)));
        return out;
      }
    }
    return [g];
  }
  function globSource(g) {
    let re = '';
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === '*') {
        if (g[i + 1] === '*') {
          const start = i === 0 || g[i - 1] === '/';
          if (start && g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; continue; }
          if (start && i + 2 === g.length) { re += i ? '.+' : '.*'; i += 1; continue; }
          i += 1;
        }
        re += '[^/]*';
      } else if (c === '?') re += '[^/]';
      else if (c === '\\' && i + 1 < g.length) { i += 1; re += g[i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'); } else if (c === '[') {
        const close = g.indexOf(']', i + 2);
        if (close < 0) { re += '\\['; continue; }
        re += '[' + g.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\').replace(/\[/g, '\\[') + ']';
        i = close;
      } else re += c.replace(/[.+^${}()|[\]\\/]/g, '\\$&');
    }
    return re;
  }
  /** One line of an ignore file, or one -g glob: → { no: it starts with !, dirOnly, re } for a path relative to its folder. */
  function rule(line, expand) {
    let g = line;
    let no = false;
    if (g[0] === '!') { no = true; g = g.slice(1); } else if (g[0] === '\\' && (g[1] === '!' || g[1] === '#')) g = g.slice(1);
    let dirOnly = false;
    if (g.length > 1 && g.endsWith('/')) { dirOnly = true; g = g.slice(0, -1); }
    const anchored = g.includes('/');
    if (g[0] === '/') g = g.slice(1);
    if (!g) return null;
    const body = (expand ? braces(g) : [g]).map(globSource).join('|');
    try { return { no, dirOnly, re: new RegExp('^' + (anchored ? '' : '(?:.*/)?') + '(?:' + body + ')$') }; } catch (_) { return null; }
  }
  const rulesOf = (text) => String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.replace(/(^|[^\\])\s+$/, '$1')).filter((l) => l && l[0] !== '#').map((l) => rule(l, false)).filter(Boolean);
  const readRules = (file) => { try { return rulesOf(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
  /** The last rule that fits decides: 1 ignored, -1 kept, 0 nothing said. */
  function says(rules, rel, isDir) {
    for (let i = rules.length - 1; i >= 0; i--) if ((!rules[i].dirOnly || isDir) && rules[i].re.test(rel)) return rules[i].no ? -1 : 1;
    return 0;
  }

  // ---- which files
  const slash = (p) => p.split(path.sep).join('/');
  const globs = d.glob ? [rule(process.platform === 'win32' ? d.glob.replace(/\\/g, '/') : d.glob, true)].filter(Boolean) : [];
  const onlyGlobs = globs.some((g) => !g.no);
  let typeRules = null;
  if (d.type) {
    const row = d.types.split('|').find((t) => t.startsWith(d.type + ':'));
    if (!row) return { out: '', error: `unrecognized file type: ${d.type} (use "glob" instead, for example "*.${d.type}")` };
    typeRules = row.slice(d.type.length + 1).split(',').map((g) => rule(g, false));
  }
  const named = (n) => slash(d.target).split('/').includes(n) || String(d.glob || '').includes(n);
  const alwaysOut = new Set(['.git', 'node_modules'].filter((n) => !named(n)));

  const levels = []; // from the outermost folder to the one being read: { dir, gitignore, ignore, rgignore }
  const level = (dir, git) => ({ dir, git, gitignore: git ? readRules(path.join(dir, '.gitignore')) : null, ignore: readRules(path.join(dir, '.ignore')), rgignore: readRules(path.join(dir, '.rgignore')) });
  let repo = '';
  let exclude = null;
  const enterRepo = (dir) => { repo = dir; exclude = readRules(path.join(dir, '.git', 'info', 'exclude')); };
  function ignored(full, isDir) {
    for (const kind of ['rgignore', 'ignore', 'gitignore']) {
      for (let i = levels.length - 1; i >= 0; i--) {
        const rules = levels[i][kind];
        const v = rules ? says(rules, slash(path.relative(levels[i].dir, full)), isDir) : 0;
        if (v) return v;
      }
    }
    return exclude ? says(exclude, slash(path.relative(repo, full)), isDir) : 0;
  }
  function wanted(full, name, isDir) {
    if (globs.length) {
      const v = says(globs, slash(path.relative(d.cwd, full)), isDir);
      if (v) return v > 0;
      if (onlyGlobs && !isDir) return false;
    }
    let keep = 0;
    const ig = ignored(full, isDir);
    if (ig > 0) return false;
    if (ig < 0) keep = 1;
    if (typeRules && !isDir) { if (!says(typeRules, name, false)) return false; keep = 1; }
    return keep || name[0] !== '.';
  }

  // ---- the text of one file
  let out = '';
  let size = 0;
  const parts = [];
  let skipped = 0;
  let full = false;
  const put = (s) => { if (full) return; parts.push(s); size += s.length + 1; if (size >= d.maxOut) full = true; };
  let line; let whole; let many;
  try {
    if (d.multiline) many = regex('gm');
    else {
      if (/(?:^|[^\\])(?:\\\\)*\\n/.test(d.pattern) || d.pattern.includes('\n')) return { out: '', error: 'the literal "\\n" is not allowed in a regex. Set "multiline" to true to search across lines.' };
      line = regex('');
      whole = /\\[Azb<>B]/.test(d.pattern) ? null : regex('m'); // a quick look at the whole file before its lines
    }
  } catch (e) { return { out: '', error: 'regex parse error: ' + String(e.message || e).replace(/^Invalid regular expression: /, '') }; }
  let first = true; // no "--" before the first file's lines
  function textOf(buf) {
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
    if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))).swap16().toString('utf16le');
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
    return null;
  }
  function search(file, explicit) {
    let buf;
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) return;
      if (st.size > d.maxFile) { skipped += 1; return; }
      buf = fs.readFileSync(file);
    } catch (_) { return; }
    let text = textOf(buf);
    let nul = -1;
    if (text === null) {
      nul = buf.indexOf(0);
      if (nul >= 0 && !explicit) return; // binary
      text = buf.toString('utf8');
    }
    if (whole) { if (!whole.test(text)) return; } else if (many) { many.lastIndex = 0; if (!many.test(text)) return; }
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    const hit = new Map(); // line number (from 0) → true
    let count = 0;
    if (many) {
      const starts = [0];
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
      const at = (pos) => { let a = 0; let b = starts.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (starts[m] <= pos) a = m; else b = m - 1; } return a; };
      many.lastIndex = 0;
      for (let m = many.exec(text); m; m = many.exec(text)) {
        count += 1;
        const end = m[0].length ? m.index + m[0].length - 1 : m.index;
        for (let l = at(m.index); l <= at(end) && l < lines.length; l++) hit.set(l, true);
        if (!m[0].length) many.lastIndex += 1;
      }
    } else {
      for (let l = 0; l < lines.length; l++) if (line.test(lines[l].endsWith('\r') ? lines[l].slice(0, -1) : lines[l])) { hit.set(l, true); count += 1; if (d.mode === 'files_with_matches') break; }
    }
    if (!hit.size) return;
    if (d.mode === 'files_with_matches') { put(file); return; }
    const name = d.file ? '' : file + '\0';
    if (d.mode === 'count') { put(name + count); return; }
    if (nul >= 0) { put(name + `binary file matches (found "\\0" byte around offset ${nul})`); return; }
    let last = -1;
    const show = (l, mark) => { put(name + (l + 1) + mark + lines[l].replace(/\r$/, '')); last = l; };
    for (const l of hit.keys()) {
      if (full) return;
      if (l <= last) continue;
      if (d.context) {
        const from = Math.max(l - d.context, last + 1);
        if (!first && (last < 0 || from > last + 1)) put('--');
        for (let k = from; k < l; k++) show(k, hit.has(k) ? ':' : '-');
      }
      first = false;
      show(l, ':');
      if (d.context) for (let k = l + 1; k <= Math.min(l + d.context, lines.length - 1) && !hit.has(k); k++) show(k, '-');
    }
  }

  // ---- the walk
  function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    const before = { repo, exclude };
    const isRepo = entries.some((e) => e.name === '.git');
    if (isRepo) enterRepo(dir);
    levels.push(level(dir, !!repo));
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (full) break;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!alwaysOut.has(e.name) && wanted(p, e.name, true)) walk(p); } else if (e.isFile() && wanted(p, e.name, false)) search(p, false);
    }
    levels.pop();
    repo = before.repo; exclude = before.exclude;
  }
  if (d.file) search(d.target, true);
  else {
    // The folders above: a repository's rules hold in every folder below its root.
    const up = [];
    for (let p = path.dirname(d.target); ; p = path.dirname(p)) { up.unshift(p); if (path.dirname(p) === p) break; }
    if (path.dirname(d.target) !== d.target) {
      for (const p of up) { if (fs.existsSync(path.join(p, '.git'))) enterRepo(p); levels.push(level(p, !!repo)); }
    }
    walk(d.target);
  }
  out = parts.join('\n');
  return { out: out ? out + '\n' : '', error: '', skipped };
}

const WORKER = `const { workerData, parentPort } = require('worker_threads');
const searchFiles = ${searchFiles.toString()};
parentPort.postMessage(searchFiles(workerData, require('fs'), require('path')));`;

/**
 * Search without ripgrep. → { out, error, note }: out in ripgrep's --null form; error in plain words; note names what was
 * left unread, for the end of the result.
 */
function searchWithoutRipgrep(spec, { signal = null, timeoutMs = 60000 } = {}) {
  const data = {
    pattern: String(spec.pattern), target: spec.target, cwd: spec.cwd, file: !!spec.file, ignoreCase: !!spec.ignoreCase, multiline: !!spec.multiline,
    mode: spec.mode || 'content', context: Math.max(0, Number(spec.context) || 0), glob: spec.glob ? String(spec.glob) : '', type: spec.type ? String(spec.type) : '',
    types: TYPES, maxFile: spec.maxFile || MAX_FILE_BYTES, maxOut: MAX_OUT_CHARS,
  };
  return new Promise((resolve) => {
    let w = null;
    let done = false;
    const end = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      if (w) w.terminate().catch(() => {});
      const n = r.skipped || 0;
      resolve({ out: r.out || '', error: r.error || '', note: n ? `[${n} file${n === 1 ? '' : 's'} over ${Math.round(data.maxFile / (1024 * 1024))} MB ${n === 1 ? 'was' : 'were'} not searched]` : '' });
    };
    const onAbort = () => end({ error: 'Grep was cancelled.' });
    const timer = setTimeout(() => end({ error: `Grep timed out after ${Math.round(timeoutMs / 1000)} s and was stopped: narrow the path, glob or pattern.` }), timeoutMs);
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
    const failed = (e) => end({ error: 'the search could not run: ' + String((e && e.message) || e) });
    try {
      const { Worker } = require('worker_threads');
      w = new Worker(WORKER, { eval: true, workerData: data });
      w.once('message', end);
      w.once('error', failed);
      w.once('exit', (code) => failed('it ended with code ' + code));
    } catch (e) { failed(e); }
  });
}

module.exports = { searchWithoutRipgrep, searchFiles, TYPES, MAX_FILE_BYTES };
