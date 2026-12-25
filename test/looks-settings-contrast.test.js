'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 65: every look keeps text readable, dark and light. Tokens are parsed from the CSS:
// src/styles/looks.css for the seven palettes, app-1-base.css + emerald-carbon.css for the
// default Akron look. Body text (--text-000/100/200) must reach 4.5:1 (WCAG AA) on the main
// surfaces (--bg-000 and --bg-100), and since 25 Dec so must the quiet text (--text-300/400: hints, dates, examples in
// empty fields), which stood at 2.6:1 to 3.8:1 in half of the looks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function lum(hex) {
  const h = hex.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** WCAG contrast ratio of two #rrggbb colours (1 to 21). */
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function tokens(body) {
  const out = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)) out[m[1]] = m[2].toLowerCase();
  return out;
}
function block(css, selector) {
  const i = css.indexOf(selector);
  assert.ok(i >= 0, `missing ${selector}`);
  return css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i));
}

/** { 'nord/dark': tokens, ... } for every look, the Akron look included. */
function allLooks() {
  const looks = {};
  const css = read('src', 'styles', 'looks.css');
  for (const m of css.matchAll(/\[data-look="([^"]+)"\](:not\(\[data-theme="light"\]\)|\[data-theme="light"\])\s*\{([^}]*)\}/g)) {
    looks[`${m[1]}/${m[2].startsWith(':not') ? 'dark' : 'light'}`] = tokens(m[3]);
  }
  // Akron: the obsidian :root tokens under the carbon weave; in light, Carbon Pearl's own tokens.
  const base = read('src', 'styles', 'app-1-base.css');
  const carbon = read('src', 'styles', 'emerald-carbon.css');
  looks['akron/dark'] = tokens(block(base, ':root {'));
  looks['akron/light'] = { ...tokens(block(base, '[data-theme="light"] {')), ...tokens(block(carbon, '.app[data-surface="emerald-carbon"][data-theme="light"] {')) };
  return looks;
}

const BODY = ['text-000', 'text-100', 'text-200'];
const QUIET = ['text-300', 'text-400'];
const SURFACES = ['bg-000', 'bg-100'];

test('the contrast helper matches WCAG', () => {
  assert.strictEqual(Math.round(contrast('#000000', '#ffffff')), 21);
  assert.strictEqual(contrast('#777777', '#777777'), 1);
  assert.ok(Math.abs(contrast('#767676', '#ffffff') - 4.54) < 0.01);
});

test('all eight looks are checked, dark and light', async () => {
  const { LOOKS } = await import(path.join(ROOT, 'src', 'components', 'firstrun', 'firstRun.js'));
  const looks = allLooks();
  for (const l of LOOKS) for (const mode of ['dark', 'light']) {
    const t = looks[`${l.id}/${mode}`];
    assert.ok(t, `${l.id}/${mode} has tokens`);
    for (const k of [...BODY, ...QUIET, ...SURFACES]) assert.match(String(t[k]), /^#[0-9a-f]{6}$/, `${l.id}/${mode} --${k}`);
  }
  assert.strictEqual(Object.keys(looks).length, LOOKS.length * 2);
});

test('every look: body text and quiet text at least 4.5:1 on the main surfaces', () => {
  const fails = [];
  for (const [name, t] of Object.entries(allLooks())) {
    for (const bg of SURFACES) {
      for (const tx of [...BODY, ...QUIET]) {
        const r = contrast(t[tx], t[bg]);
        if (r < 4.5) fails.push(`${name}: --${tx} ${t[tx]} on --${bg} ${t[bg]} is ${r.toFixed(2)}:1`);
      }
    }
  }
  assert.deepStrictEqual(fails, []);
});

test('the Akron look reads on the carbon weave and its cards too', () => {
  const t = allLooks()['akron/dark'];
  // The darkest stop of the weave and the card fill (emerald-carbon.css).
  for (const bg of ['#0b110f', '#070b0a', '#0e1512']) {
    for (const tx of [...BODY, ...QUIET]) assert.ok(contrast(t[tx], bg) >= 4.5, `--${tx} on ${bg}`);
  }
});
