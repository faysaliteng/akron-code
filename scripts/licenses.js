#!/usr/bin/env node
'use strict';
// The licence texts and notices of everything in a package, in one folder beside the app: <Resources>/licenses.
// scripts/tauri/prep.js calls write() in every release build. The same input gives the same bytes. Nothing is fetched, but
// for crates whose source cargo has not unpacked yet (`cargo fetch --locked`). What has no licence stops the build.
//   rust.txt              every crate of both Cargo.lock files, for all systems
//   javascript.txt        the npm packages of the back end, those Vite compiled into the window, the editor's extensions
//   language-servers.txt  the same for vendor/lsp-servers
//   python-packages.txt   and for the packages of the app's own Python
//   the other pages       licenses/pages/*.txt: "@@ name" puts in licenses/texts/name.txt ("@@ file:x" a file of this
//                         project, "@@ folder:x" all files of a folder, "|| words" when it is not there), and {{what version}} names the version the page was written for. With another version in
//                         the package the script stops: then somebody has to read whether the page is still true.
//   apache-2.0.txt ...    long licences once (licenses/full); the pages point at them
// Try it: node scripts/licenses.js --to <new folder> [--platform linux]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OWN = path.join(ROOT, 'licenses');
const stop = (text) => { throw Object.assign(new Error(text), { said: true }); };
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // by the characters, not by the language of the computer

/** A text file with plain line ends; old licence files are not always UTF-8. */
function read(file) {
  const b = fs.readFileSync(file); let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (_) { t = b.toString('latin1'); }
  return t.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}
const own = (kind) => Object.fromEntries(fs.readdirSync(path.join(OWN, kind)).filter((f) => f.endsWith('.txt')).sort().map((f) => [f.slice(0, -4), read(path.join(OWN, kind, f))]));
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const folders = (dir) => { try { return fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort(order); } catch (_) { return []; } };

// ---- which files of a package are licence texts ----

const NAMED = /^(?:.*[-_. ])?(?:licen[sc]es?|copying|notices?|copyright|unlicense|ofl|(?:3rd|third)[-_]?party[-_]?\w*)(?:[-_. ].*)?$/i;
const CODE = /\.(?:[cm]?[jt]sx?|css|map|json|rs|pyc?|c|h|cc|go|png|svg|html|toml|ya?ml|spdx)$/i;

/** The licence files in a folder and below it: [{ file, text }]. Packages inside it are entries of their own. */
function textsIn(dir, take = (rel, name) => NAMED.test(name) && !CODE.test(name)) {
  const out = [];
  (function walk(rel) {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => order(a.name, b.name))) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(at); } else if (!e.name.startsWith('.') && take(at, e.name)) {
        const text = read(path.join(dir, at)).trim();
        if (text && !/^[\w .()+-]{1,60}$/.test(text)) out.push({ file: at, text }); // "MIT OR Apache-2.0" alone is a name, no text
      }
    }
  })('');
  return out;
}

/** The licence chapter of a README: some packages have their text only there. '' when it just names the licence. */
function fromReadme(dir) {
  const name = folders(dir).find((f) => /^readme(\.|$)/i.test(f)); if (!name) return '';
  const lines = read(path.join(dir, name)).split('\n');
  const at = lines.findIndex((l) => /^#+\s*licen[sc]e\b/i.test(l) || /^licen[sc]e$/i.test(l.trim())); if (at < 0) return '';
  const end = lines.findIndex((l, i) => i > at + 1 && /^#+\s/.test(l));
  const text = lines.slice(at + 1, end < 0 ? undefined : end).filter((l, i) => i || !/^[-=]+$/.test(l)).join('\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  return /permission|redistribution/i.test(text) ? text : '';
}

// ---- licence names (SPDX) ----

const SAME = { GPLv3: 'GPL-3.0', GPLv2: 'GPL-2.0', 'Apache-2': 'Apache-2.0', Apache2: 'Apache-2.0', 'Unicode-DFS-2016': 'Unicode-3.0' };
const plain = (id) => { const n = id.replace(/(?:-only|-or-later|\+)$/, ''); return SAME[n] || n; };

/** "MIT OR (Apache-2.0 AND Zlib)" -> the names of one way through it: of "or" the first whose text is here. Pure. */
function wanted(expression, known) {
  const tokens = String(expression).replace(/\//g, ' OR ').match(/\(|\)|[^\s()]+/g) || []; let i = 0;
  const good = (list) => list.every(known);
  const any = () => { const ways = [all()]; while (/^or$/i.test(tokens[i] || '')) { i++; ways.push(all()); } return ways.find(good) || ways[0]; };
  const all = () => { const list = one(); while (/^and$/i.test(tokens[i] || '')) { i++; list.push(...one()); } return list; };
  const one = () => {
    if (tokens[i] === '(') { i++; const list = any(); i++; return [...list]; }
    const list = [plain(tokens[i++] || '')];
    if (/^with$/i.test(tokens[i] || '')) { list.push(tokens[i + 1]); i += 2; }
    return list;
  };
  const way = any();
  return i >= tokens.length ? [...new Set(way)] : [String(expression)]; // not an expression: one name that nobody knows
}

// ---- long licences once ----

/** Letters and digits only, in small letters, with the place of each in the text. "https" counts as "http". */
function strip(text) {
  let s = ''; const at = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i].toLowerCase(); if (!/[a-z0-9]/.test(c)) continue;
    if (c === 's' && text[i + 1] === ':' && s.endsWith('http')) continue;
    s += c; at.push(i);
  }
  return { s, at };
}

/** What is recognised of each long licence: its body, and the lines around it that say nothing more. */
function longOnes(full) {
  // From the first words of the body to its last ones; the lines around it, longest first.
  const PARTS = {
    'apache-2.0': ['TERMS AND CONDITIONS FOR USE', 'any such warranty or additional liability.', ['Copyright [yyyy] [name of copyright owner]', 'Copyright {yyyy} {name of copyright owner}', 'END OF TERMS AND CONDITIONS', 'Apache License Version 2.0, January 2004 http://www.apache.org/licenses/LICENSE-2.0', 'Apache License Version 2.0, January 2004 http://www.apache.org/licenses/', 'Apache License Version 2.0']],
    'gpl-2.0': ['Preamble', 'END OF TERMS AND CONDITIONS', []], 'gpl-3.0': ['Preamble', 'END OF TERMS AND CONDITIONS', []], 'lgpl-2.1': ['Preamble', 'END OF TERMS AND CONDITIONS', []],
    'mpl-2.0': ['1. Definitions', 'against a Contributor.', ['Mozilla Public License Version 2.0']],
    'ofl-1.1': ['PREAMBLE', 'OTHER DEALINGS IN THE FONT SOFTWARE.', ['This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is copied below, and is also available with a FAQ at: https://openfontlicense.org', 'This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is copied below, and is also available with a FAQ at: https://scripts.sil.org/OFL', 'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007']],
  };
  return Object.entries(full).map(([name, text]) => {
    const [from, to, lines] = PARTS[name] || [text, '', []];
    const i = text.indexOf(from); const j = text.indexOf(to, i) + to.length; const end = to ? j : text.length;
    if (i < 0 || (to && j < to.length)) stop(`licenses/full/${name}.txt does not read as scripts/licenses.js expects`);
    const around = name === 'apache-2.0' ? [/Licensed under the Apache License[^]*limitations under the License\./, /APPENDIX: How to apply[^]*third-party archives\./, /APPENDIX: How to apply.*/].map((re) => re.exec(text)[0]) : [text.slice(0, i), text.slice(end)];
    return { name, body: strip(text.slice(i, end)).s, around: [...around, ...lines].map((t) => strip(t).s).filter(Boolean) };
  });
}

/** Takes the long licences out of a text: { pages: ['apache-2.0.txt'], rest: what it says beside them }. */
function shorten(text, long) {
  const pages = []; let rest = text;
  const cut = (body, put) => {
    const { s, at } = strip(rest); const i = s.indexOf(body); if (i < 0) return false;
    rest = `${rest.slice(0, at[i])}${put}${rest.slice(at[i + body.length - 1] + 1).replace(/^[/.)"*\]}]+/, '')}`; return true;
  };
  for (const { name, body, around } of long) {
    if (!cut(body, `\n[Here stands the text of ${name}.txt.]\n`)) continue;
    pages.push(`${name}.txt`);
    while (cut(body, `\n[Here stands the text of ${name}.txt.]\n`)) { /* a list of notices can hold it many times */ }
    if (strip(rest).s.length < 4000) for (const a of around) cut(a, ''); // in a list of notices these lines belong to single parts of it
  }
  if (!pages.length) return { pages, rest: text };
  const left = rest.replace(/\[Here stands the text of [^\]]*\]/g, ''); // a short rest, mostly the line with the copyright, stands alone
  return { pages, rest: /[a-z0-9]{3}/i.test(left) ? (strip(left).s.length < 600 ? left : rest).replace(/\n[\s=*#-]*\n/g, '\n\n').trim() : '' };
}

// ---- a page with many packages ----

const LINE = '='.repeat(100);
const wrap = (words, width = 116, indent = '  ') => { const out = ['']; for (const w of words) { const l = out[out.length - 1]; if (l && l.length + w.length + 2 > width) out.push(w); else out[out.length - 1] = l ? `${l}, ${w}` : w; } return out.join(`,\n${indent}`); };

/**
 * An entry for each package and below them the texts, an equal one only once.
 * entries: [{ name, version, licence, source, lines: [], texts: [] }]
 */
function book(intro, entries, long) {
  const all = new Map(); // squeezed text -> { text, of: [] }
  const sorted = [...entries].sort((a, b) => order(a.name.toLowerCase(), b.name.toLowerCase()) || order(a.name, b.name) || order(a.version, b.version));
  for (const e of sorted) {
    e.pages = []; e.found = [];
    for (const t of e.texts) {
      const { pages, rest } = shorten(t, long); e.pages.push(...pages); if (!rest) continue;
      const key = rest.replace(/\s+/g, ' ').trim();
      if (!all.has(key)) all.set(key, { n: all.size + 1, text: rest.replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, ''), of: [] });
      const it = all.get(key); if (!e.found.includes(it)) { e.found.push(it); it.of.push(`${e.name} ${e.version}`); }
    }
  }
  const head = sorted.map((e) => {
    const texts = [...new Set(e.pages), ...e.found.map((x) => `text ${x.n}`)];
    if (!texts.length) stop(`${e.name} ${e.version} has no licence text`);
    return [`${e.name} ${e.version}`, `  Licence: ${e.licence || 'see its text'}`, `  From:    ${e.source}`, ...(e.lines || []).map((l) => `  ${l}`), `  Text:    ${wrap(texts, 104, '           ')}`, ''].join('\n');
  });
  const foot = [...all.values()].map((x) => `${LINE}\nText ${x.n}, of\n  ${wrap(x.of)}\n${LINE}\n\n${x.text}\n`);
  return `${intro.trim()}\n\n${head.join('\n')}\n${foot.join('\n')}`;
}

// ---- what we know about single packages ----

// Crates and npm packages that name a licence and bring no text: the text from their own repository (licenses/ORIGINS.txt).
const TEXT_OF = [[/^(?:objc2|block2|dispatch2)(?:-|$)/, 'crate-objc2'], [/^dlopen2(?:_|$)/, 'crate-dlopen2'], [/^webview2-com(?:-|$)/, 'crate-webview2'], [/^napi(?:-|$)/, 'crate-napi'], [/^rsqlite-vfs$/, 'crate-rsqlite-vfs'], [/^alloc-stdlib$/, 'crate-alloc-stdlib'], [/^bash-language-server$/, 'bash-language-server'], [/^@vscode\/l10n$/, 'vscode-l10n'], [/^boolbase$/, 'boolbase']];
// What lies inside a package and does not stand in its licence file: a line for the person, and the texts of it.
const INSIDE = [
  [/^@vscode\/ripgrep-/, 'Holds:   ripgrep by Andrew Gallant (https://github.com/BurntSushi/ripgrep, MIT or Unlicense) with PCRE2 and the crates in its Cargo.lock', ['ripgrep-mit', 'ripgrep-unlicense', 'pcre2']],
  [/^@esbuild\//, 'Holds:   the program esbuild by Evan Wallace, written in Go', ['go'], 'esbuild'],
  [/^node-pty$/, "Holds:   winpty by Ryan Prichard, and conpty.dll and OpenConsole.exe of Microsoft's Windows Terminal (only Windows, windows.txt)", []],
  [/^pdf-parse$/, 'Holds:   pdf.js, Copyright 2017 Mozilla Foundation (https://github.com/mozilla/pdf.js), Apache-2.0', [], '', 'Apache-2.0'],
  [/^sql\.js$/, 'Holds:   SQLite (https://www.sqlite.org), which is in the public domain; made with Emscripten', ['python-sqlite', 'emscripten']],
  [/^bash-language-server$/, 'Holds:   tree-sitter-bash (https://github.com/tree-sitter/tree-sitter-bash)', ['tree-sitter-bash']],
  [/^elkjs$/, 'Source:  https://github.com/kieler/elkjs, and of the Eclipse Layout Kernel in it https://github.com/eclipse-elk/elk', []],
  [/^webview2-com-sys$/, "Holds:   Microsoft's WebView2 Loader (only Windows, windows.txt)", []],
];

const GIVES = /permission is hereby|redistribution and use|permission to use|provided '?as-is|unencumbered|public domain|creative commons|terms and conditions|general public license|this agreement|blue oak model/i;
const person = (a) => String((a && a.name) || a || '').replace(/<[^>]*>|\([^)]*\)|\S+@\S+/g, '').replace(/\s+/g, ' ').trim();

// What a text of each licence says, to see whether a package with "MIT AND Zlib" brings both.
const SAYS = { MIT: /permission is hereby granted, free of charge/i, Zlib: /provided '?as-is'?/i, 'BSD-2-Clause': /redistribution and use in source and binary/i, 'BSD-3-Clause': /redistribution and use in source and binary/i, ISC: /permission to use, copy, modify/i, '0BSD': /permission to use, copy, modify/i, 'Unicode-3.0': /unicode/i, 'Apache-2.0': /apache license/i, 'CC0-1.0': /cc0|creative commons/i, 'BSL-1.0': /boost software license/i, Unlicense: /unencumbered/i, 'LLVM-exception': /llvm exceptions/i, 'MPL-2.0': /mozilla public license/i, 'OFL-1.1': /open font license/i };

/** One entry. Its texts: the files it brings, else its README, else the text from its repository, else the standard text. */
function entryOf({ name, version, licence, source, dir, authors = [], lines = [], texts }, lib) {
  const has = (id) => Boolean(lib.full[id.toLowerCase()] || lib.short[id]);
  const standard = (id) => {
    if (lib.full[id.toLowerCase()]) return lib.full[id.toLowerCase()];
    if (!lib.short[id]) stop(`${name} ${version} brings no licence text, and "${licence || ''}" is no licence this script knows. Read what its maker allows; then put the text into licenses/texts and a line into TEXT_OF (scripts/licenses.js).`);
    const who = authors.map(person).filter(Boolean).join(', ');
    return lib.short[id].replace(/^Copyright.*(?:<(?:year|owner|copyright holders?)>|YEAR by).*$/im, `Copyright (c) ${who || `the authors of ${name}`}`);
  };
  if (/^(?:UNLICENSED|SEE LICEN[SC]E)/i.test(licence || '')) stop(`${name} ${version} says "${licence}": nobody may pass it on before a person has read that.`);
  const out = { name, version, licence, source, lines: [...lines], texts: texts || textsIn(dir).map((x) => x.text) };
  const named = TEXT_OF.find(([re]) => re.test(name));
  if (!out.texts.length) out.texts = [fromReadme(dir)].filter(Boolean);
  if (!out.texts.length && named) out.texts = [lib.texts[named[1]]];
  const way = wanted(licence || '', has);
  if (!out.texts.some((t) => GIVES.test(t))) out.texts.push(...way.map(standard)); // none, or only a page that names the licence
  else if (way.length > 1) out.texts.push(...way.filter((id) => SAYS[id] && has(id) && !out.texts.some((t) => SAYS[id].test(t))).map(standard)); // "MIT AND Zlib" with the text of one
  for (const [re, line, more, like, id] of INSIDE) {
    if (!re.test(name)) continue;
    out.lines.push(line);
    if (like) out.texts.push(...textsIn(path.join(lib.root, 'node_modules', like)).map((x) => x.text));
    out.texts.push(...more.map((t) => lib.texts[t]), ...(id ? [standard(id)] : []));
  }
  return out;
}

// ---- crates ----

/** The crates of a Cargo.lock that come from crates.io; our own have no source. */
function crates(lock) {
  return read(lock).split('[[package]]').slice(1).map((b) => Object.fromEntries([...b.matchAll(/^(name|version|source) = "(.*)"$/gm)].map((m) => [m[1], m[2]]))).filter((c) => c.source);
}

function crateFolders(home) {
  const src = path.join(home, 'registry', 'src');
  const at = new Map(); for (const index of folders(src)) for (const d of folders(path.join(src, index))) if (!at.has(d)) at.set(d, path.join(src, index, d));
  return at;
}

/** Every crate of both lock files, with its folder. cargo unpacks what is missing; a crate that stays away stops the build. */
function allCrates(root, home, { run = execFileSync, log = console.log } = {}) {
  const locks = ['src-tauri', 'src-tauri/native'].map((d) => path.join(root, d, 'Cargo.lock'));
  const list = new Map();
  for (const lock of locks) for (const c of crates(lock)) {
    if (!/^registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index$/.test(c.source)) stop(`the crate ${c.name} ${c.version} comes from ${c.source}: scripts/licenses.js knows crates.io only`);
    list.set(`${c.name}-${c.version}`, { ...c, lock });
  }
  let at = crateFolders(home);
  const away = [...list].filter(([id]) => !at.has(id));
  if (away.length) {
    log(`[licenses] ${away.length} crates have no source here yet: cargo fetch --locked`);
    for (const lock of new Set(away.map(([, c]) => c.lock))) run(process.env.CARGO || 'cargo', ['fetch', '--locked', '--manifest-path', path.join(path.dirname(lock), 'Cargo.toml')], { stdio: 'inherit' });
    at = crateFolders(home);
    const still = [...list.keys()].filter((id) => !at.has(id));
    if (still.length) stop(`no source, so no licence text, of these crates: ${still.join(', ')}`);
  }
  return [...list].map(([id, c]) => ({ name: c.name, version: c.version, dir: at.get(id) }));
}

function crateEntry({ name, version, dir }, lib) {
  const toml = read(path.join(dir, 'Cargo.toml')); const part = toml.slice(toml.search(/^\[package\]/m)).split(/\n\[(?!package\])/)[0];
  const field = (k) => (new RegExp(`^${k} = "(.*)"$`, 'm').exec(part) || [])[1] || '';
  const authors = [...((/^authors = \[([^\]]*)\]/m.exec(part) || [])[1] || '').matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const home = field('repository') || field('homepage');
  const licence = field('license');
  // The MPL wants to be told where the source of exactly this version is; all of these are packed unchanged.
  const lines = /MPL-2\.0/.test(licence) && !/ OR |\//.test(licence) ? [`Source:  https://static.crates.io/crates/${name}/${name}-${version}.crate (this version, unchanged)`] : [];
  return entryOf({ name, version, licence, authors, dir, lines, source: `https://crates.io/crates/${name}/${version}${home ? ` (${home})` : ''}` }, lib);
}

// ---- npm packages ----

/** Every package in a node_modules folder and below it: [{ name, version, dir }]. */
function modules(dir) {
  const out = [];
  for (const n of folders(dir)) for (const name of n.startsWith('@') ? folders(path.join(dir, n)).map((s) => `${n}/${s}`) : [n]) {
    const at = path.join(dir, ...name.split('/')); let p = null;
    try { p = json(path.join(at, 'package.json')); } catch (_) { /* a folder without a package: what is below it counts */ }
    if (p && p.version) out.push({ name: p.name || name, version: p.version, dir: at });
    out.push(...modules(path.join(at, 'node_modules')));
  }
  return out;
}

function webOf(p) {
  const r = p.repository; const url = String((r && r.url) || (typeof r === 'string' ? r : '') || '');
  if (/^[\w.-]+\/[\w.-]+$/.test(url) || /^github:/.test(url)) return `https://github.com/${url.replace(/^github:/, '')}`;
  const web = url.replace(/^git\+/, '').replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/, 'https://$1/').replace(/^(?:git|ssh|http):\/\/(?:git@)?/, 'https://').replace(/\.git(?=$|#)/, '');
  return /^https:\/\//.test(web) ? web : `https://www.npmjs.com/package/${p.name}`;
}

/**
 * ffmpeg.txt speaks of our own builds (scripts/ffmpeg), so nothing else may go out: not in the package (also not inside an
 * npm package), and not as the part that the app fetches later. What a build may not hold is --enable-nonfree: nobody may pass that on.
 */
function onlyOurFfmpeg(root, stage) {
  const { version } = json(path.join(root, 'scripts', 'ffmpeg', 'builds.json'));
  const fetched = (json(path.join(root, 'electron', 'parts.json')).parts || {}).ffmpeg || {};
  for (const [key, p] of Object.entries(fetched)) if (!String(p.version).startsWith(`${version}-`)) stop(`electron/parts.json has FFmpeg ${p.version} for ${key}, and licenses/pages/ffmpeg.txt speaks of our own build ${version}`);
  const names = ['ffmpeg', 'ffprobe', 'ffmpeg.exe', 'ffprobe.exe'];
  const dirs = [path.join(root, 'vendor', 'runtimes', 'ffmpeg')];
  if (stage) dirs.push(path.join(stage, 'res', 'runtimes', 'ffmpeg'), ...modules(path.join(stage, 'app', 'node_modules')).map((m) => m.dir));
  for (const f of dirs.flatMap((d) => names.map((n) => path.join(d, n))).filter((n) => fs.existsSync(n) && fs.statSync(n).isFile())) {
    const program = fs.readFileSync(f);
    if (program.includes('--enable-nonfree')) stop(`${path.relative(root, f)} was built with --enable-nonfree: nobody may pass it on`);
    if (!program.includes(`${version}`)) stop(`${path.relative(root, f)} is not our FFmpeg ${version}: node scripts/vendor-ffmpeg.js`);
  }
}

function npmEntry({ name, version, dir, where }, lib) {
  const p = json(path.join(dir, 'package.json')); const l = p.license || p.licenses;
  const licence = [].concat(l || []).map((x) => (typeof x === 'string' ? x : x.type || '')).filter(Boolean).join(' OR ');
  return entryOf({ name, version, dir, licence, authors: [].concat(p.author || p.contributors || []), lines: where ? [`In:      ${where}`] : [], source: `${webOf(p)}` }, lib);
}

/** What src/ imports, with all that these packages need: the window cannot hold more than that. */
function imported(root) {
  const names = new Set();
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name); if (e.isDirectory()) { walk(at); continue; }
      if (!/\.(?:jsx?|mjs|css)$/.test(e.name)) continue;
      for (const m of fs.readFileSync(at, 'utf8').matchAll(/(?:\bfrom|\bimport|\bimport\(|@import|\bURL\()\s*(?:url\()?["']((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/[^"']*)?["']/g)) names.add(m[1]);
    }
  })(path.join(root, 'src'));
  const base = path.join(root, 'node_modules'); const out = new Map();
  const find = (from, name) => { for (let d = from; ; d = path.dirname(d)) { const at = path.join(d, 'node_modules', ...name.split('/')); if (fs.existsSync(path.join(at, 'package.json'))) return at; if (d === root || d === path.dirname(d)) return ''; } };
  const add = (name, from) => {
    const at = find(from, name); if (!at || out.has(at)) return;
    const p = json(path.join(at, 'package.json')); out.set(at, { name, version: p.version, dir: at });
    for (const n of Object.keys({ ...p.dependencies, ...p.peerDependencies })) if (!/^@types\//.test(n)) add(n, at);
  };
  for (const n of names) if (fs.existsSync(path.join(base, ...n.split('/'), 'package.json'))) add(n, root);
  return [...out.values()];
}

/** The packages in dist/: the build writes them down (vite.config.mjs). Without that list, what src/ can reach. */
function inWindow(root, list = path.join(root, 'build', 'bundled-packages.json')) {
  if (!fs.existsSync(list)) return { how: 'what src/ imports and all it needs', packages: imported(root) };
  const at = new Map(modules(path.join(root, 'node_modules')).map((m) => [`${m.name}@${m.version}`, m]));
  const packages = json(list).map(({ name, version }) => at.get(`${name}@${version}`) || stop(`${name} ${version} is in dist/ and not in node_modules: run "npm run build" again`));
  return { how: 'the list of the build', packages };
}

// ---- Python packages ----

function pythonPackages(python) {
  const lib = [path.join(python, 'Lib'), ...folders(path.join(python, 'lib')).filter((n) => /^python3/.test(n)).map((n) => path.join(python, 'lib', n))].find((d) => fs.existsSync(path.join(d, 'site-packages')));
  if (!lib) return [];
  const site = path.join(lib, 'site-packages');
  return folders(site).filter((d) => d.endsWith('.dist-info')).map((d) => {
    const meta = read(path.join(site, d, 'METADATA')).split('\n\n')[0]; const field = (k) => (new RegExp(`^${k}: (.*)$`, 'mi').exec(meta) || [])[1] || '';
    const url = [...meta.matchAll(/^Project-URL: [^,]*, *(\S+)$/gm)].map((m) => m[1]);
    const texts = textsIn(path.join(site, d), (rel, name) => !/^AUTHORS/i.test(name) && (/(?:^|\/)licenses\//i.test(rel) || (NAMED.test(name) && !CODE.test(name)))).map((x) => x.text);
    return { name: field('Name'), version: field('Version'), licence: (field('License-Expression') || field('License')).split(/[,(]/)[0].trim(), source: (url.find((u) => /github\.com|gitlab|sourceforge/.test(u)) || '').replace(/^(https?:\/\/(?:www\.)?git(?:hub|lab)\.com\/[^/]+\/[^/#?]+).*$/, '$1') || field('Home-page') || url[0] || `https://pypi.org/project/${field('Name')}/`, texts, dir: path.join(site, d) };
  });
}

// ---- the other pages ----

/** Which version of a thing goes into the package. */
function versionOf(what, root) {
  const sentence = (file, re) => (re.exec(read(path.join(root, file))) || [])[1];
  const npm = /^npm (\S+)$/.exec(what);
  if (npm) return (json(path.join(root, 'package-lock.json')).packages[`node_modules/${npm[1]}`] || {}).version;
  return {
    node: () => require('./vendor-node').VERSION, git: () => require('./vendor-git').TAG, 'git-build': () => require('./vendor-git').BUILD,
    python: () => require('./vendor-python').PY, 'python-build': () => require('./vendor-python').RELEASE, speech: () => require('./speech-engine').VERSION,
    transformers: () => sentence('public/whisper/transformers.min.js', /"(2\.\d+\.\d+)"/), ortweb: () => sentence('public/whisper/transformers.min.js', /ONNX Runtime Web v(\d+\.\d+\.\d+)/),
    'lobe @lobehub/icons-static-svg': () => sentence('src/assets/brands/LICENSE.md', /@lobehub\/icons-static-svg ([\d.]+\d)/),
  }[what]();
}

/** Node's licence: beside the Node in vendor/, else beside the one that runs (the one prep.js then takes). */
function nodeText(root) {
  const near = path.dirname(process.execPath);
  const file = [path.join(root, 'vendor', 'runtimes', 'node', 'LICENSE'), path.join(near, 'LICENSE'), path.join(near, '..', 'LICENSE')].find((f) => fs.existsSync(f));
  return file ? read(file) : stop("Node's licence is missing: run `node scripts/vendor-node.js`");
}

/** What our own FFmpeg is made of, from the recipe: name | version | file | address | SHA-256 | licence. '' without one. */
function ffmpegSources(root) {
  const file = path.join(root, 'scripts', 'ffmpeg', 'sources.txt'); if (!fs.existsSync(file)) return '';
  return read(file).split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('|').map((x) => x.trim())).map(([n, v, , at, , l]) => `  ${n.padEnd(18)}${v.padEnd(11)}${l.padEnd(20)}${at}`).join('\n');
}

function page(name, { root, texts, long }) {
  const short = (t) => { const { pages, rest } = shorten(t, long); return pages.length ? [rest, `Text: ${pages.join(', ')}`].filter(Boolean).join('\n') : t.trim(); };
  const text = read(path.join(OWN, 'pages', `${name}.txt`)).replace(/\{\{(.+?) ([^ }]+)\}\}/g, (_, what, was) => {
    const is = versionOf(what, root);
    if (is !== was) stop(`licenses/pages/${name}.txt was written for ${what} ${was}, and ${is || 'none'} goes into the package. Read whether its licence, its parts and the addresses of its source are still right; then put ${is} there.`);
    return what.startsWith('npm ') || what.startsWith('lobe ') ? `${what.split(' ')[1]} ${was}` : was;
  });
  return text.replace(/^@@ (.+)$/gm, (_, what) => {
    const [from, or] = what.split(' || '); const [, kind, at] = /^(file|folder):(.+)$/.exec(from) || [];
    const gone = () => or || stop(`licenses/pages/${name}.txt asks for ${at || from}, and it is not there`);
    if (from === 'ffmpeg-sources') return ffmpegSources(root) || gone();
    if (from === 'node') return short(nodeText(root));
    if (kind && !fs.existsSync(path.join(root, at))) return gone();
    if (kind === 'folder') return folders(path.join(root, at)).map((f) => short(read(path.join(root, at, f)))).join(`\n\n${'-'.repeat(40)}\n`);
    return short(kind ? read(path.join(root, at)) : texts[from] || gone());
  });
}

// What each file is about, in the order of README.txt. `on`: the systems that have it.
const PAGES = [
  ['rust.txt', 'the Rust libraries in the program'],
  ['javascript.txt', 'the JavaScript packages in the back end and in the window, and the extensions of the code editor'],
  ['node.txt', 'Node.js, which runs the back end'],
  ['git.txt', 'Git, Git LFS and Git Credential Manager'],
  ['python.txt', 'Python and the libraries in it'],
  ['python-packages.txt', 'the Python packages beside it'],
  ['language-servers.txt', 'the language servers of the code editor'],
  ['ffmpeg.txt', 'FFmpeg: what is in it, and where its source is'],
  ['speech.txt', 'the speech engine and the speech recognition'],
  ['design.txt', 'icons, fonts and colours'],
  ['prompts.txt', 'texts for the AI that others wrote, and the list of free models'],
  ['linux.txt', 'what only the packages for Linux have: the helper of SwoopDive, WebKitGTK and GTK', 'linux'],
  ['windows.txt', 'what only the packages for Windows have: WebView2 Loader, parts of Windows Terminal, and NSIS', 'win32'],
];
const LONG = { 'apache-2.0': 'Apache License 2.0', 'cc-by-4.0': 'Creative Commons Attribution 4.0', 'epl-2.0': 'Eclipse Public License 2.0', 'gpl-2.0': 'GNU General Public License 2', 'gpl-3.0': 'GNU General Public License 3', 'lgpl-2.1': 'GNU Lesser General Public License 2.1', 'lgpl-3.0': 'GNU Lesser General Public License 3', 'mpl-2.0': 'Mozilla Public License 2.0', 'ofl-1.1': 'SIL Open Font License 1.1' };
const on = (platform) => PAGES.filter(([, , p]) => !p || p === platform);

function index(platform, there, full) {
  const row = ([f, what]) => `  ${f.padEnd(22)}${what}`;
  return `Licences of the open-source software in Akron Code

Akron Code is made by Akron Logic. Its own licence is in Settings, About. Akron Code contains software by others, and each part
of it has its own licence. This folder holds these licences and notices. They are for those parts only.
Some parts (on a Mac with Apple chip: Node for your projects, Git, Python, FFmpeg, the language servers) are not in the
package. The app fetches them when it needs them. Their licences are here, too.

${on(platform).filter(([f]) => there.includes(f)).map(row).join('\n')}

Long licences, which the files above point at:

${Object.keys(full).map((n) => row([`${n}.txt`, LONG[n]])).join('\n')}

Where the source of the GPL, LGPL, MPL and EPL parts is: each of the files above says it for its parts. Akron Logic keeps the source
of Git and FFmpeg at https://github.com/faysaliteng/akron-code/releases/tag/sources-1
`;
}

const WHAT = (words) => `${words}

Each entry names the licence and where the package comes from. "Text" says where the licence text stands: in a file of this
folder, or further down in this file under its number. An equal text stands here only once.`;

/** Writes the folder `to`. `stage`: the stage of prep.js; without one, what would go into a package of this computer. */
function write({ root = ROOT, to, stage = '', platform = process.platform, cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), list, run, log = console.log } = {}) {
  const lib = { root, full: own('full'), short: own('short'), texts: own('texts') }; lib.long = longOnes(lib.full);
  const files = {};
  onlyOurFfmpeg(root, stage);

  const rust = allCrates(root, cargoHome, { run, log }).map((c) => crateEntry(c, lib));
  rust.push({ name: "Rust's standard library", version: 'of the compiler that built the app', licence: 'MIT OR Apache-2.0', source: 'https://github.com/rust-lang/rust/tree/main/library', lines: ['Holds:   addr2line, adler2, cfg-if, compiler_builtins (with parts of LLVM), gimli, hashbrown, libc, memchr, miniz_oxide, object and rustc-demangle, all under', '         Apache-2.0 or MIT, compiler_builtins also under Apache-2.0 WITH LLVM-exception'], texts: [lib.texts['rust-std'], lib.full['apache-2.0'], lib.short['LLVM-exception']] });
  files['rust.txt'] = book(WHAT('Rust libraries in Akron Code. The list holds those of all systems: some are in the package of one system only.'), rust, lib.long);

  // npm packages: what lies in the stage, read from node_modules (the stage has no READMEs); what is in the window; the editor's extensions.
  const js = new Map(); const add = (m, where) => { const id = `${m.name}@${m.version}`; const had = js.get(id); if (had) { if (!had.where.includes(where)) had.where.push(where); } else js.set(id, { ...m, where: [where] }); };
  const packed = stage ? modules(path.join(stage, 'app', 'node_modules')).map((m) => ({ ...m, dir: [path.join(root, path.relative(path.join(stage, 'app'), m.dir)), m.dir].find((d) => fs.existsSync(path.join(d, 'package.json'))) })) : production(root);
  for (const m of packed) add(m, 'the back end');
  const window = inWindow(root, list);
  for (const m of window.packages) add(m, 'the window');
  for (const d of folders(path.join(root, 'resources', 'ide-extensions'))) { const dir = path.join(root, 'resources', 'ide-extensions', d); if (fs.existsSync(path.join(dir, 'package.json'))) add({ ...json(path.join(dir, 'package.json')), dir }, 'the code editor, as an extension'); }
  const script = [...js.values()].map((m) => npmEntry({ ...m, where: m.where.join(', ') }, lib));
  script.push({ name: 'vite', version: json(path.join(root, 'node_modules', 'vite', 'package.json')).version, licence: 'MIT', source: 'https://github.com/vitejs/vite', lines: ['In:      the window (small helpers that the build puts in; with those of @rollup/plugin-commonjs)'], texts: [lib.texts.vite] });
  files['javascript.txt'] = book(WHAT('JavaScript packages in Akron Code.'), script, lib.long);

  const { NOT_OURS } = require('./vendor-lsp');
  const inStage = stage ? modules(path.join(stage, 'res', 'lsp-servers', 'node_modules')).filter((m) => NOT_OURS.includes(m.name)) : [];
  if (inStage.length) stop(`${inStage.map((m) => m.name).join(', ')} must not be packed: the licence forbids it. Run \`node scripts/vendor-lsp.js\`.`);
  const servers = modules(path.join(root, 'vendor', 'lsp-servers', 'node_modules')).filter((m) => !NOT_OURS.some((n) => `${m.dir}${path.sep}`.includes(`${path.sep}node_modules${path.sep}${n}${path.sep}`)));
  if (servers.length) files['language-servers.txt'] = book(WHAT("Language servers of the code editor, with all packages they need. They are programs of their own."), [...new Map(servers.map((m) => [`${m.name}@${m.version}`, m])).values()].map((m) => npmEntry(m, lib)), lib.long);
  const python = pythonPackages(path.join(root, 'vendor', 'runtimes', 'python'));
  if (python.length) files['python-packages.txt'] = book(WHAT("Packages beside the app's own Python. Skills that work with documents use them."), python.map((p) => entryOf(p, lib)), lib.long);

  for (const [f] of on(platform)) if (!files[f] && fs.existsSync(path.join(OWN, 'pages', f))) files[f] = page(f.slice(0, -4), { root, texts: lib.texts, long: lib.long });
  for (const [n, t] of Object.entries(lib.full)) files[`${n}.txt`] = t;
  const missing = on(platform).map(([f]) => f).filter((f) => !files[f]);
  if (missing.length) log(`[licenses] not in vendor/, so without a page: ${missing.join(', ')}`);
  files['README.txt'] = index(platform, Object.keys(files), lib.full);

  const strange = folders(to).filter((f) => !files[f]); if (strange.length) stop(`${to} already holds something else: ${strange.slice(0, 5).join(', ')}`);
  fs.mkdirSync(to, { recursive: true });
  for (const f of Object.keys(files).sort(order)) fs.writeFileSync(path.join(to, f), `${files[f].trimEnd()}\n`);
  const bytes = Object.values(files).reduce((n, t) => n + Buffer.byteLength(t), 0);
  log(`licences: ${rust.length} crates, ${script.length} JavaScript packages (window: ${window.how}), ${servers.length} of the language servers, ${python.length} of Python; ${Object.keys(files).length} files, ${(bytes / 1e6).toFixed(1)} MB`);
  return { files: Object.keys(files).sort(order), missing, bytes, rust, script };
}

/** The npm packages a package of this computer gets, when there is no stage. */
function production(root) {
  return require('./tauri/stage').prodModules(root).filter((d) => fs.existsSync(path.join(d, 'package.json'))).map((dir) => { const p = json(path.join(dir, 'package.json')); return { name: p.name, version: p.version, dir }; }).filter((m) => m.version && !/^(?:nan|undici)$/.test(m.name));
}

/** What is not in a folder that write() made; a published package has all of it. */
function faults(dir, platform = process.platform) {
  const want = ['README.txt', ...on(platform).map(([f]) => f), ...Object.keys(own('full')).map((n) => `${n}.txt`)];
  return want.filter((f) => { try { return fs.statSync(path.join(dir, f)).size < 100; } catch (_) { return true; } });
}

module.exports = { write, faults, wanted, shorten, longOnes, textsIn, fromReadme, entryOf, book, crates, modules, imported, inWindow, production, page, onlyOurFfmpeg, own, PAGES, NAMED };
if (require.main === module) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  try {
    if (!arg('--to')) stop('usage: node scripts/licenses.js --to <new folder> [--platform <darwin|linux|win32>] [--stage <a stage of prep.js>]');
    write({ to: path.resolve(arg('--to')), stage: arg('--stage') && path.resolve(arg('--stage')), platform: arg('--platform') });
  } catch (e) { console.error(e.said ? `[licenses] ${e.message}` : e.stack); process.exit(1); }
}
