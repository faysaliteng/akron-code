#!/usr/bin/env node
// Checks a finished design system folder. It only reads; it changes nothing and uses no network.
//   node check.mjs <folder>
// Exit code: 0 no problem, 1 problems found, 2 wrong use. A "note" is worth a look but is no failure.
// It reads the files as text. It does not see what a script builds while a page runs: open the pages as well.
import fs from 'node:fs';
import path from 'node:path';
import { loadTokens, find, resolve, parseColour, measure, shown, contrastText } from './tokens.mjs';

const root = process.argv[2] && path.resolve(process.argv[2]);
if (!root || process.argv.length > 3 || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error('Use: node check.mjs <design system folder>');
  process.exit(2);
}
const problems = []; const notes = [];
const problem = (file, text) => problems.push(`${file}: ${text}`);
const note = (file, text) => notes.push(`${file}: ${text}`);

// ---- The files ----
const files = new Set(); const folders = new Set(['']);
(function walk(rel) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) problem(at, 'is a link to another place; put a copy of the file here');
    else if (e.name === '.DS_Store' || e.name === 'Thumbs.db') note(at, 'is rubbish of the file manager; leave it out');
    else if (e.isDirectory()) {
      if (/^(node_modules|\.git)$/.test(e.name)) problem(at, 'does not belong in a design system folder');
      else { folders.add(at); walk(at); }
    } else if (e.isFile()) files.add(at);
  }
})('');
const list = [...files].sort();
const text = new Map();
for (const f of list) if (/\.(html?|css|svg|js|mjs|json|md|txt)$/i.test(f)) text.set(f, fs.readFileSync(path.join(root, f), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
const ofKind = (re) => [...text].filter(([f]) => re.test(f));

for (const f of ['README.md', 'SKILL.md', 'tokens.json', 'tokens.css', 'contrast.md', 'index.html']) {
  if (!files.has(f)) problem(f, 'is missing');
  else if (!text.get(f).trim()) problem(f, 'is empty');
}
for (const [f, t] of ofKind(/\.json$/i)) {
  if (f === 'tokens.json') continue; // loadTokens says what is wrong with it
  try { JSON.parse(t); } catch (e) { problem(f, `is not valid JSON: ${e.message}`); }
}

// ---- Tokens: the JSON itself, then tokens.css against it ----
const set = loadTokens(root);
if (files.has('tokens.json')) for (const p of set.problems) problem('tokens.json', p);
const plainCss = (t) => t.replace(/\/\*[\s\S]*?\*\//g, ' ');

/** The custom properties of a style sheet by where they stand: { light, dark, system, other }. */
function properties(css) {
  const out = { light: new Map(), dark: new Map(), system: new Map(), other: new Map() };
  const take = (body, where) => {
    for (const m of body.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:\s*((?:"[^"]*"|'[^']*'|[^;"'])*)/g)) out[where].set(m[1], m[2].trim());
  };
  const blocks = (t, media) => {
    let i = 0;
    while (i < t.length) {
      const open = t.indexOf('{', i); if (open < 0) break;
      let depth = 1; let end = open + 1;
      while (end < t.length && depth) { if (t[end] === '{') depth++; if (t[end] === '}') depth--; end++; }
      const head = t.slice(i, open).split(';').pop().trim(); const body = t.slice(open + 1, end - 1);
      const names = head.replace(/:not\([^)]*\)/g, '').split(',').map((x) => x.trim());
      if (/^@(layer|supports)\b/.test(head)) blocks(body, media);
      else if (head.startsWith('@')) blocks(body, /prefers-color-scheme\s*:\s*dark/.test(head) ? 'system' : 'other');
      else if (media) take(body, media);
      else if (names.some((x) => /\[data-theme\s*=\s*["']?dark["']?\]/.test(x))) take(body, 'dark');
      else if (names.some((x) => /^(:root|html)$/.test(x))) take(body, 'light');
      else take(body, 'other');
      i = end;
    }
  };
  blocks(plainCss(css), '');
  return out;
}

const same = (a, b) => {
  const [x, y] = [parseColour(a), parseColour(b)];
  if (x && y) return x.every((n, i) => Math.abs(n - y[i]) < 0.002);
  const tidy = (s) => s.toLowerCase().replace(/'/g, '"').replace(/\s+/g, ' ').replace(/\s*([,()/])\s*/g, '$1').replace(/(^|[^\d.])\.(\d)/g, '$10.$2').trim();
  return tidy(a) === tidy(b);
};

if (text.has('tokens.css') && set.light.size && !set.problems.length) {
  const css = properties(text.get('tokens.css'));
  const value = (maps, name, seen = []) => {
    const at = maps.find((m) => m.has(name));
    if (!at || seen.includes(name)) return null;
    return at.get(name).replace(/var\(\s*(--[\w-]+)\s*\)/g, (_, n) => value(maps, n, [...seen, name]) ?? `(${n} is missing)`);
  };
  const compare = (mode, where, maps, label) => {
    for (const t of set.light.values()) {
      if (where !== 'light' && set.dark.has(t.path) && !css[where].has(t.css)) { problem('tokens.css', `${t.css} is missing ${label}`); continue; }
      const has = value(maps, t.css);
      if (has === null) { if (where === 'light') problem('tokens.css', `${t.css} is missing`); continue; }
      const want = resolve(set, find(set, t.path, mode), mode);
      if (!same(has, want)) problem('tokens.css', `${t.css} is ${has}${label ? ` ${label}` : ''}, tokens.json says ${want}`);
    }
    for (const n of css[where].keys()) if (![...set.light.values()].some((t) => t.css === n)) problem('tokens.css', `${n} is not in tokens.json`);
  };
  compare('light', 'light', [css.light], '');
  if (set.dark.size) {
    if (!css.dark.size && !css.system.size) problem('tokens.css', 'tokens.json has a dark theme, tokens.css has none');
    if (css.dark.size) compare('dark', 'dark', [css.dark, css.light], 'in the dark theme');
    if (css.system.size) compare('dark', 'system', [css.system, css.light], 'in the dark theme by system setting');
  } else if (css.dark.size || css.system.size) problem('tokens.css', 'has a dark theme that tokens.json does not have');
}

// ---- Contrast ----
const measured = set.problems.length ? [] : measure(set);
for (const m of measured) {
  const pair = `${m.text} on ${m.on}${set.dark.size ? ` (${m.mode})` : ''}`;
  if (m.error) problem('tokens.json', `${pair}: ${m.error}`);
  else if (!m.ok) problem('tokens.json', `${pair} has a contrast of ${shown(m.ratio)}:1, needed is ${m.min}:1 (${m.use})`);
}
if (measured.length && text.has('contrast.md') && text.get('contrast.md').trim() !== contrastText(set).trim()) problem('contrast.md', 'does not hold the present measurements; run tokens.mjs again');
for (const t of set.problems.length ? [] : set.light.values()) {
  if (t.type !== 'color' || t.path.startsWith('raw.')) continue;
  if (/^color\.(text|on)(-|$)/.test(t.path) && !set.pairs.some((p) => p.text === t.path)) problem('tokens.json', `${t.path} is a text colour but stands in no contrast pair`);
  if (!/\{/.test(String(t.value))) note('tokens.json', `${t.path} holds a colour of its own; name it under raw and point to it`);
}

// ---- What the pages use ----
const isRemote = (u) => /^(?:(?:https?|wss?|ftp):|\/\/)/i.test(u.trim());
const plain = (s) => s.replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&amp;/g, '&');
const used = new Set();
const ids = new Map();
const linked = new Map();

/** A reference to a file of the folder: it must exist, spelled exactly so. */
function local(from, ref, what) {
  const bare = ref.trim().split(/[?#]/)[0];
  if (!bare) return '';
  if (/^file:/i.test(bare) || /^[a-z]:[\\/]/i.test(bare) || bare.startsWith('/')) { problem(from, `${what} "${ref}" is a path of one computer; write it relative to this file`); return ''; }
  if (bare.includes('\\')) { problem(from, `${what} "${ref}" has backslashes; write /`); return ''; }
  let name = bare; try { name = decodeURIComponent(bare); } catch { /* keep it as written */ }
  const at = path.posix.normalize(path.posix.join(path.posix.dirname(from), name)).replace(/\/$/, '');
  if (at === '..' || at.startsWith('../')) { problem(from, `${what} "${ref}" leads out of the folder`); return ''; }
  if (files.has(at)) { used.add(at); return at; }
  const near = list.find((f) => f.toLowerCase() === at.toLowerCase());
  if (folders.has(at === '.' ? '' : at)) problem(from, `${what} "${ref}" is a folder; name a file`);
  else problem(from, `${what} "${ref}" does not exist${near ? ` (there is ${near}: capitals count)` : ''}`);
  return '';
}

function reference(from, ref, what) {
  const u = plain(ref).trim();
  if (!u || /^(data|blob|about|mailto|tel|javascript):/i.test(u)) return;
  if (isRemote(u)) problem(from, `${what} loads from the internet: ${u}`);
  else local(from, u, what);
}

function scanCss(from, css) {
  const t = plainCss(css);
  for (const m of t.matchAll(/@import\s+(?!url\()["']([^"']+)["']/gi)) reference(from, m[1], '@import');
  for (const m of t.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
    const u = m[1] ?? m[2] ?? m[3];
    if (!u.startsWith('#')) reference(from, u, 'url()');
  }
  for (const m of t.matchAll(/image-set\(([^;{}]*)\)/gi)) for (const q of m[1].matchAll(/(?<!url\(\s*)["']([^"']+\.[a-z0-9]+)["']/gi)) reference(from, q[1], 'image-set()');
}

function scanScript(from, js) {
  for (const m of js.matchAll(/(?:https?|wss?):\/\/[^\s"'`)<>\\]+/gi)) if (!/^http:\/\/www\.w3\.org\//i.test(m[0])) problem(from, `a script names an address on the internet: ${m[0]}`);
  if (/\b(fetch|importScripts|import)\s*\(|\bXMLHttpRequest\b|\bEventSource\b|\bsendBeacon\b/.test(js)) problem(from, 'a script loads something at run time; browsers block that on a page opened from a folder. Write the content into the page');
}

/** The tags of an HTML or SVG file as [{ name, attrs }]; contents of style and script are scanned on the way. */
function tagsOf(from, markup) {
  const attrsOf = (s) => {
    const a = {};
    for (const m of s.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) a[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? '';
    return a;
  };
  const inTag = '((?:"[^"]*"|\'[^\']*\'|[^"\'>])*)';
  const rest = markup.replace(/<!--[\s\S]*?-->/g, ' ').replace(new RegExp(`<(script|style)\\b${inTag}>([\\s\\S]*?)</\\1\\s*>`, 'gi'), (_, name, attrs, body) => {
    if (name.toLowerCase() === 'style') scanCss(from, body.replace(/<!\[CDATA\[|\]\]>/g, ' '));
    else if (!/\btype\s*=\s*["']?application\/(ld\+)?json/i.test(attrs)) scanScript(from, body);
    return `<${name}${attrs}>`;
  });
  return [...rest.matchAll(new RegExp(`<([a-z][\\w:-]*)(?=[\\s/>])${inTag}>`, 'gi'))].map((m) => ({ name: m[1].toLowerCase(), attrs: attrsOf(m[2]) }));
}

function scanMarkup(from, markup, html) {
  const tags = tagsOf(from, markup);
  for (const m of markup.matchAll(/<\?xml-stylesheet[^>]*?href\s*=\s*["']([^"']+)["']/gi)) reference(from, m[1], '<?xml-stylesheet>');
  ids.set(from, new Set(tags.flatMap(({ attrs }) => [attrs.id, attrs.name]).filter(Boolean)));
  const goesTo = [];
  for (const { name, attrs } of tags) {
    const isLink = name === 'a' || name === 'area';
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'style') scanCss(from, plain(value));
      else if (/^on[a-z]+$/.test(key)) { scanScript(from, plain(value)); if (!html) problem(from, `has a script in ${key}; a picture needs none. Ask the maker for a clean file`); }
      else if (/^(imagesrcset|srcset)$/.test(key)) for (const part of value.split(/,\s+/)) reference(from, part.trim().split(/\s+/)[0], key);
      else if (/^(src|poster|background|manifest)$/.test(key) || (key === 'data' && name === 'object')) reference(from, value, `<${name} ${key}>`);
      else if (key === 'action' || key === 'formaction') { if (isRemote(value)) problem(from, `<${name}> sends what is typed to ${value}`); }
      else if (key === 'href' || key === 'xlink:href') {
        if (name === 'base') problem(from, '<base> changes every path of the page; leave it out');
        else if (!isLink) { if (!value.startsWith('#')) reference(from, value, `<${name} ${key}>`); }
        else if (!isRemote(value)) goesTo.push(plain(value));
      }
    }
    if (html && name === 'img' && !('alt' in attrs)) problem(from, `<img src="${attrs.src || ''}"> has no alt text (alt="" when it is decoration)`);
    if (html && name === 'use' && /^[^#]/.test(attrs.href || attrs['xlink:href'] || '')) problem(from, '<use> of another file stays empty on a page opened from a folder; use <img> or put the symbol into the page');
    if (html && name === 'script' && /^module$/i.test(attrs.type || '') && attrs.src) problem(from, 'a module script file is blocked on a page opened from a folder; use a plain script');
    if (html && name === 'meta' && /^refresh$/i.test(attrs['http-equiv'] || '') && /https?:/i.test(attrs.content || '')) problem(from, 'sends the reader to the internet by itself');
    if (!html && name === 'script') problem(from, 'has a script; a picture needs none. Ask the maker for a clean file');
  }
  for (const u of goesTo) {
    if (/^[a-z][a-z0-9+.-]+:/i.test(u) && !/^file:/i.test(u)) continue;
    const hash = decodeURIComponent((u.split('#')[1] || '').replace(/%(?![0-9a-f]{2})/gi, '%25'));
    const at = u.startsWith('#') ? from : local(from, u, 'link');
    if (at) { if (!linked.has(from)) linked.set(from, new Set()); linked.get(from).add(at); }
    if (at && hash && /\.html?$/i.test(at)) later.push(() => { if (ids.has(at) && !ids.get(at).has(hash)) problem(from, `link "${u}": ${at} has no id "${hash}"`); });
  }
  if (!html) return;
  const has = (n, test = () => true) => tags.some((t) => t.name === n && test(t.attrs));
  if (!/^\s*<!doctype html>/i.test(markup)) problem(from, 'does not begin with <!doctype html>');
  if (!has('html', (a) => a.lang)) problem(from, 'names no language (<html lang="...">)');
  if (!/<title>\s*[^\s<]/i.test(markup)) problem(from, 'has no title');
  if (!has('meta', (a) => 'charset' in a)) problem(from, 'has no <meta charset="utf-8">');
  if (!has('meta', (a) => a.name === 'viewport')) problem(from, 'has no viewport line, so it is tiny on a phone');
}

const later = [];
for (const [f, t] of ofKind(/\.html?$/i)) scanMarkup(f, t, true);
for (const [f, t] of ofKind(/\.svg$/i)) scanMarkup(f, t, false);
for (const [f, t] of ofKind(/\.css$/i)) scanCss(f, t);
for (const [f, t] of ofKind(/\.m?js$/i)) scanScript(f, t);
for (const [f, t] of ofKind(/\.md$/i)) {
  const body = t.replace(/^(```|~~~)[\s\S]*?^\1/gm, ' ').replace(/`[^`\n]*`/g, ' ');
  for (const m of body.matchAll(/(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*)?\)/g)) {
    if (isRemote(m[2])) { if (m[1]) problem(f, `shows a picture from the internet: ${m[2]}`); } else if (!/^([a-z]+:|#)/i.test(m[2])) local(f, m[2], 'link');
  }
}
for (const run of later) run();

// ---- Variables, fonts, components, leftovers ----
const styles = [...ofKind(/\.css$/i), ...ofKind(/\.(html?|svg)$/i)];
const defined = new Set(styles.flatMap(([, t]) => [...plainCss(t).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])));
const colour = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|oklch)\([^)]*\)/gi;
let focus = false; let moves = ''; let calm = false;
for (const [f, t] of styles) {
  const css = plainCss(/\.css$/i.test(f) ? t : [...t.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>|\sstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1] ?? m[2]).join('\n'));
  for (const name of new Set([...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]))) if (!defined.has(name)) problem(f, `uses ${name}, which is defined nowhere`);
  if (f === 'tokens.css' || /\.svg$/i.test(f)) continue;
  const own = new Set((css.replace(/url\([^)]*\)/gi, ' ').replace(/[^{};]*\{/g, '{').match(colour) || []).map((c) => c.toLowerCase()));
  if (own.size) note(f, `holds colours that are no tokens: ${[...own].slice(0, 5).join(', ')}${own.size > 5 ? ' ...' : ''}`);
  if (f !== 'index.html' && /var\(\s*--raw-/.test(css)) note(f, 'uses raw values directly; use the meaning-based names');
  if (/:focus-visible/.test(css)) focus = true;
  if (/\b(transition|animation)(-duration)?\s*:\s*(?!none|0s?\b)/.test(css) && !moves) moves = f;
  if (/prefers-reduced-motion/.test(css)) calm = true;
}
if (styles.length && !focus) problem('style sheets', 'no :focus-visible rule; keyboard users cannot see where they are');
if (moves && !calm) problem(moves, 'moves things, but no style sheet has a rule for prefers-reduced-motion');

const isFont = (f) => /\.(woff2?|ttf|otf|ttc)$/i.test(f);
for (const f of list.filter(isFont)) {
  const dir = path.posix.dirname(f);
  if (!list.some((g) => path.posix.dirname(g) === dir && !isFont(g) && /licen[cs]e|ofl|copying|eula/i.test(path.posix.basename(g)))) problem(f, 'has no licence text beside it');
  if (!used.has(f)) note(f, 'is used by no page or style sheet');
}
if (text.has('index.html')) {
  const shows = linked.get('index.html') || new Set();
  for (const [f] of ofKind(/^components\/.*\.html?$/i)) if (!shows.has(f)) problem('index.html', `has no link to ${f}`);
  const missing = [...set.light.values()].filter((t) => !t.path.startsWith('raw.') && !new RegExp(`${t.css}(?![\\w-])`).test(text.get('index.html'))).map((t) => t.css);
  if (missing.length) problem('index.html', `does not show ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''}`);
  for (const f of list.filter((x) => /^logos\/.*\.(svg|png|jpe?g|webp|gif)$/i.test(x))) if (!used.has(f)) note(f, 'is shown on no page');
}
if (text.has('SKILL.md')) {
  const head = (text.get('SKILL.md').match(/^---\n([\s\S]*?)\n---\n/) || [])[1];
  if (!head) problem('SKILL.md', 'has no header between two --- lines');
  else {
    const name = (head.match(/^name:\s*["']?([^"'\n]*)/m) || [])[1];
    if (!name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name.trim())) problem('SKILL.md', '"name" must be made of a-z, 0-9 and hyphens');
    if (!/^description:\s*\S.{19,}/m.test(head)) problem('SKILL.md', '"description" must say in one line when to use it');
  }
}
for (const [f, t] of text) {
  const place = t.match(/(?:(?<![\w.])\/(?:Users|home)\/|\b[A-Z]:\\+Users\\+)[^\s/\\"'`)<>]+/);
  if (place) problem(f, `names a place on somebody's computer: ${place[0]}`);
  const open = t.match(/\b(TODO|TBD|FIXME|[Ll]orem ipsum)\b/);
  if (open) problem(f, `still holds "${open[0]}"`);
}

// ---- The answer ----
const once = (a) => [...new Set(a)];
for (const p of once(problems)) console.log(`problem  ${p}`);
for (const n of once(notes)) console.log(`note     ${n}`);
const low = measured.filter((m) => !m.ok).length;
console.log(`Looked at ${list.length} files, ${set.light.size} tokens${set.dark.size ? ` (${set.dark.size} with a dark version)` : ''} and ${measured.length} contrast measurements (${measured.length - low} pass).`);
console.log(problems.length ? `Result: ${once(problems).length} problem${once(problems).length === 1 ? '' : 's'}, ${once(notes).length} note${once(notes).length === 1 ? '' : 's'}.` : `Result: no problem${notes.length ? `, ${once(notes).length} note${once(notes).length === 1 ? '' : 's'}` : ''}.`);
process.exitCode = problems.length ? 1 : 0;
