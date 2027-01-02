#!/usr/bin/env node
// Writes tokens.css and contrast.md of a design system folder from its tokens.json.
//   node tokens.mjs <folder>
// Plain Node 18 or newer, no packages, no network. check.mjs uses the functions below as well.
import fs from 'node:fs';
import path from 'node:path';

export const TYPES = ['color', 'dimension', 'fontFamily', 'fontWeight', 'number', 'duration', 'cubicBezier', 'shadow', 'string'];
const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'math', 'emoji', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', '-apple-system', 'blinkmacsystemfont']);
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ALIAS = /\{([^{}]+)\}/g;
const isGroup = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** tokens.json as { light, dark, pairs, problems }; light and dark are Maps of path -> token. */
export function loadTokens(folder) {
  const out = { light: new Map(), dark: new Map(), pairs: [], problems: [] };
  const say = (m) => out.problems.push(m);
  let json;
  try { json = JSON.parse(fs.readFileSync(path.join(folder, 'tokens.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) {
    say(e.code === 'ENOENT' ? 'tokens.json is missing' : `tokens.json cannot be read: ${e.message}`);
    return out;
  }
  if (!isGroup(json)) { say('tokens.json must hold one object'); return out; }

  const walk = (node, trail, type, into) => {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('$') || (into === out.light && !trail.length && key === 'dark')) continue;
      const here = [...trail, key].join('.');
      if (!NAME.test(key)) { say(`${here}: names are made of a-z, 0-9 and single hyphens`); continue; }
      if (!isGroup(value)) { say(`${here}: a token is an object with "$value"`); continue; }
      const own = value.$type || type;
      if (!('$value' in value)) { walk(value, [...trail, key], own, into); continue; }
      if (Object.keys(value).some((k) => !k.startsWith('$'))) say(`${here}: a token cannot hold further tokens`);
      into.set(here, { path: here, css: `--${here.replace(/\./g, '-')}`, type: own, value: value.$value });
    }
  };
  walk(json, [], json.$type, out.light);
  if (!out.light.size) say('tokens.json holds no token');
  if (isGroup(json.dark)) walk(json.dark, [], json.dark.$type, out.dark);

  const names = new Map();
  for (const t of out.light.values()) {
    if (names.has(t.css)) say(`${t.path} and ${names.get(t.css)} give the same CSS name ${t.css}`);
    names.set(t.css, t.path);
  }
  for (const t of out.dark.values()) {
    const base = out.light.get(t.path);
    if (!base) { say(`dark.${t.path}: there is no light token of this name`); continue; }
    if (t.path.startsWith('raw.')) say(`dark.${t.path}: raw values have no dark version; change the meaning-based token`);
    if (!t.type) t.type = base.type;
  }
  for (const [mode, map] of [['light', out.light], ['dark', out.dark]]) {
    for (const t of map.values()) {
      const label = mode === 'dark' ? `dark.${t.path}` : t.path;
      if (!t.type) { say(`${label}: no "$type", here or on a group above it`); continue; }
      if (!TYPES.includes(t.type)) { say(`${label}: type "${t.type}" is not one of ${TYPES.join(', ')}`); continue; }
      try { fits(t, resolve(out, t, mode)); aliasType(out, t, mode); } catch (e) { say(`${label}: ${e.message}`); }
    }
  }

  const list = json.$extensions && json.$extensions.contrast;
  if (!Array.isArray(list) || !list.length) say('tokens.json names no contrast pairs ("$extensions": { "contrast": [ ... ] })');
  else list.forEach((p, i) => {
    const label = `contrast pair ${i + 1}`;
    if (!isGroup(p) || !p.text || !p.on) { say(`${label}: needs "text" and "on"`); return; }
    for (const k of ['text', 'on', 'over']) {
      if (p[k] === undefined) continue;
      const t = out.light.get(p[k]);
      if (!t) { say(`${label}: there is no token ${p[k]}`); return; }
      if (t.type !== 'color') { say(`${label}: ${p[k]} is not a colour`); return; }
    }
    const min = p.min === undefined ? 4.5 : p.min;
    if (typeof min !== 'number' || min < 3) { say(`${label}: "min" is a number of 3 or more`); return; }
    if (!p.use || typeof p.use !== 'string') { say(`${label}: say in "use" what the pair is for`); return; }
    out.pairs.push({ text: p.text, on: p.on, over: p.over, min, use: p.use });
  });
  return out;
}

/** The token a path means: in the dark theme its dark version when there is one. */
export const find = (set, p, mode) => (mode === 'dark' && set.dark.get(p)) || set.light.get(p);

/** The value as CSS text with every {alias} replaced by what it finally stands for. */
export function resolve(set, token, mode, seen = []) {
  if (seen.includes(token.path)) throw new Error(`goes round in a circle: ${[...seen, token.path].join(' -> ')}`);
  return asText(token).replace(ALIAS, (_, p) => {
    const t = find(set, p.trim(), mode);
    if (!t) throw new Error(`points to ${p.trim()}, which does not exist`);
    return resolve(set, t, mode, [...seen, token.path]);
  });
}

/** The value as it is written into tokens.css: an {alias} becomes var(--name). */
const asCss = (token) => asText(token).replace(ALIAS, (_, p) => `var(--${p.trim().replace(/\./g, '-')})`);

function asText({ type, value }) {
  if (Array.isArray(value)) {
    if (type === 'fontFamily') return value.map((f) => family(f)).join(', ');
    if (type === 'cubicBezier') return `cubic-bezier(${value.join(', ')})`;
    throw new Error(`a ${type} is not written as a list`);
  }
  if (type === 'fontFamily' && typeof value === 'string' && !/^\{[^{}]+\}$/.test(value)) return family(value);
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('"$value" must be text, a number or a list');
  return String(value).trim();
}

function family(name) {
  if (typeof name !== 'string' || !name.trim() || /["\\,;{}]/.test(name)) throw new Error('write font families as a list of plain names: ["Name", "Arial", "sans-serif"]');
  return GENERIC.has(name.trim().toLowerCase()) ? name.trim() : `"${name.trim()}"`;
}

function aliasType(set, token, mode) {
  const m = typeof token.value === 'string' && token.value.trim().match(/^\{([^{}]+)\}$/);
  const t = m && find(set, m[1].trim(), mode);
  if (t && t.type !== token.type) throw new Error(`is a ${token.type} but points to ${t.path}, a ${t.type}`);
}

function fits({ type, value }, text) {
  const bad = (what) => { throw new Error(`"${text}" is not ${what}`); };
  if (!text || /[;{}\n\r]|url\(|\/\*/i.test(text)) bad('a plain value');
  const fn = /^(calc|clamp|min|max)\(.+\)$/i;
  if (type === 'color' && !parseColour(text)) bad('a colour this script can measure (use #rrggbb, rgb(), hsl() or oklch())');
  if (type === 'dimension' && text !== '0' && !fn.test(text) && !/^-?(\d+\.?\d*|\.\d+)(px|rem|em|%|ch|ex|lh|vw|vh|vmin|vmax|svh|dvh|cqi|pt|mm|cm|in)$/i.test(text)) bad('a length with a unit');
  if (type === 'fontWeight' && !/^(normal|bold)$/.test(text) && !(Number(text) >= 1 && Number(text) <= 1000)) bad('a weight from 1 to 1000');
  if (type === 'number' && !Number.isFinite(Number(text))) bad('a number');
  if (type === 'duration' && !/^(\d+\.?\d*|\.\d+)(ms|s)$/i.test(text)) bad('a time in ms or s');
  if (type === 'cubicBezier') {
    const n = (text.match(/^cubic-bezier\((.*)\)$/) || [, ''])[1].split(',').map(Number);
    if (n.length !== 4 || n.some((x) => !Number.isFinite(x)) || n[0] < 0 || n[0] > 1 || n[2] < 0 || n[2] > 1) bad('a curve: four numbers, the first and third from 0 to 1');
  }
  if (type === 'fontFamily' && Array.isArray(value) && !GENERIC.has(String(value[value.length - 1]).toLowerCase())) bad('a font list that ends with a generic family such as sans-serif');
}

// ---- Colour and contrast ----

/** [r, g, b, alpha], each from 0 to 1 in sRGB, or null. Colours outside sRGB are clipped. */
export function parseColour(text) {
  const s = String(text).trim().toLowerCase();
  if (s === 'transparent') return [0, 0, 0, 0];
  if (s === 'white') return [1, 1, 1, 1];
  if (s === 'black') return [0, 0, 0, 1];
  const hex = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const h = hex[1].length < 6 ? hex[1].replace(/./g, '$&$&') : hex[1];
    const n = [0, 2, 4, 6].map((i) => (h.length > i ? parseInt(h.slice(i, i + 2), 16) / 255 : 1));
    return n;
  }
  const m = s.match(/^(rgba?|hsla?|oklch)\(([^()]*)\)$/);
  if (!m) return null;
  const p = m[2].trim().split(/\s*[,/]\s*|\s+/);
  if (p.length < 3 || p.length > 4) return null;
  const num = (x, full) => (/^-?[\d.]+%$/.test(x) ? (parseFloat(x) / 100) * full : /^-?[\d.]+$/.test(x) ? parseFloat(x) : NaN);
  const clip = (x) => Math.min(1, Math.max(0, x));
  const a = p.length === 4 ? clip(num(p[3], 1)) : 1;
  let rgb;
  if (m[1].startsWith('rgb')) rgb = p.slice(0, 3).map((x) => num(x, 255) / 255);
  else {
    const hue = ((num(p[m[1] === 'oklch' ? 2 : 0].replace(/deg$/, ''), 360) % 360) + 360) % 360;
    if (m[1] === 'oklch') rgb = fromOklch(num(p[0], 1), num(p[1], 0.4), hue);
    else {
      if (!/%$/.test(p[1]) || !/%$/.test(p[2])) return null;
      const sat = clip(num(p[1], 1)); const l = clip(num(p[2], 1));
      const f = (n) => { const k = (n + hue / 30) % 12; return l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
      rgb = [f(0), f(8), f(4)];
    }
  }
  const all = [...rgb.map(clip), a];
  return all.some((x) => Number.isNaN(x)) ? null : all;
}

function fromOklch(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180); const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
}

const overlay = (top, below) => [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3])).concat(1);
const light = (c) => c.slice(0, 3).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);

/** The WCAG 2.2 contrast ratio of two opaque colours. */
export function ratio(a, b) {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every named pair, measured in each theme: [{ ...pair, mode, ratio, ok, error }]. */
export function measure(set) {
  const out = [];
  for (const mode of set.dark.size ? ['light', 'dark'] : ['light']) {
    for (const pair of set.pairs) {
      try {
        const colour = (p) => parseColour(resolve(set, find(set, p, mode), mode));
        let back = colour(pair.on);
        if (back[3] < 1) {
          const under = pair.over && colour(pair.over);
          if (!under || under[3] < 1) throw new Error(`${pair.on} lets the ground show through; name an opaque colour below it in "over"`);
          back = overlay(back, under);
        }
        const r = ratio(overlay(colour(pair.text), back), back);
        out.push({ ...pair, mode, ratio: r, ok: r >= pair.min });
      } catch (e) { out.push({ ...pair, mode, ok: false, error: e.message }); }
    }
  }
  return out;
}

/** Two decimals, cut and not rounded: 4.499 must not read as 4.50. */
export const shown = (r) => (Math.floor(r * 100 + 1e-9) / 100).toFixed(2);

// ---- The two files ----

export function cssText(set) {
  const lines = (map) => {
    const out = []; let group = '';
    for (const t of map.values()) {
      const g = t.path.split('.')[0];
      if (g !== group) { out.push(`  /* ${g} */`); group = g; }
      out.push(`  ${t.css}: ${asCss(t)};`);
    }
    return out;
  };
  const dark = lines(set.dark);
  return [
    '/* Written by tokens.mjs from tokens.json. Change tokens.json and run the script again. */',
    ':root {', '  color-scheme: light;', ...lines(set.light), '}',
    ...(set.dark.size ? [
      '', ':root[data-theme="dark"] {', '  color-scheme: dark;', ...dark, '}',
      '', '@media (prefers-color-scheme: dark) {', '  :root:not([data-theme]) {', '    color-scheme: dark;', ...dark.map((l) => `  ${l}`), '  }', '}',
    ] : []), '',
  ].join('\n');
}

export function contrastText(set) {
  const themes = set.dark.size > 0;
  const rows = measure(set).map((m) => `| ${m.text} | ${m.on}${m.over ? ` over ${m.over}` : ''} |${themes ? ` ${m.mode} |` : ''} ${m.error ? 'not measured' : `${shown(m.ratio)}:1`} | ${m.min}:1 | ${m.ok ? 'pass' : 'FAIL'} | ${m.use.replace(/\|/g, '/')} |`);
  return [
    '# Contrast', '',
    'Measured from tokens.json with the contrast formula of WCAG 2.2 (relative luminance, sRGB).',
    'Ratios are cut after two decimals, never rounded up. Written by tokens.mjs; do not edit by hand.', '',
    `| Text or mark | On |${themes ? ' Theme |' : ''} Ratio | Needed | Result | Used for |`,
    `|---|---|${themes ? '---|' : ''}---|---|---|---|`, ...rows, '',
    'Needed: 4.5:1 for text, 3:1 for large text (24 px and up, or bold from 18.66 px) and for icons,',
    'field borders and focus rings (criteria 1.4.3 and 1.4.11).', '',
  ].join('\n');
}

function main(args) {
  const folder = args[0];
  if (!folder || args.length > 1) { console.error('Use: node tokens.mjs <design system folder>'); return 2; }
  const set = loadTokens(folder);
  if (set.problems.length) {
    for (const p of set.problems) console.error(`problem  ${p}`);
    console.error('Nothing was written.');
    return 1;
  }
  fs.writeFileSync(path.join(folder, 'tokens.css'), cssText(set));
  fs.writeFileSync(path.join(folder, 'contrast.md'), contrastText(set));
  const all = measure(set); const low = all.filter((m) => !m.ok);
  console.log(`Wrote tokens.css (${set.light.size} tokens${set.dark.size ? `, ${set.dark.size} with a dark version` : ''}) and contrast.md (${all.length} measurements).`);
  for (const m of low) console.log(`too low  ${m.text} on ${m.on} (${m.mode}): ${m.error || `${shown(m.ratio)}:1, needed ${m.min}:1`}`);
  return low.length ? 1 : 0;
}

// Started itself, and not imported by check.mjs.
if (/(^|[\\/])tokens(\.mjs)?$/.test(process.argv[1] || '')) process.exitCode = main(process.argv.slice(2));
