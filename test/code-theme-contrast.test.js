'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand-test fault F17 (4 Dec): in the light app theme a code block without a language showed
// highlight.js's github-dark base colour (#c9d1d9) on the light block (#e8e8ed), so the git
// commands Rhea gave could hardly be read. Every code colour must now be readable on the block
// it is drawn on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const CSS = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'code-themes.css'), 'utf8');
const BASE = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app-1-base.css'), 'utf8');

function lum(hex) {
  const h = hex.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function vars(selectorStart) {
  const i = CSS.indexOf(selectorStart);
  assert.ok(i >= 0, `missing ${selectorStart}`);
  const body = CSS.slice(CSS.indexOf('{', i) + 1, CSS.indexOf('}', i));
  const out = {};
  for (const m of body.matchAll(/--hl-([a-z]+):\s*(#[0-9a-f]{6})/gi)) out[m[1]] = m[2];
  return out;
}
function blockBg(theme) {
  const sel = theme === 'light' ? '[data-theme="light"] {' : ':root {';
  const i = BASE.indexOf(sel);
  const m = BASE.slice(i).match(/--bg-300:\s*(#[0-9a-f]{6})/i);
  return m[1];
}

test('plain code text follows the code theme, not the github-dark base colour', () => {
  assert.match(CSS, /\.hljs\s*\{\s*color:\s*var\(--hl-text\)/);
  for (const t of ['akron"]', 'github-dark"]', 'one-dark"]', '[data-code-theme="light"]']) {
    const sel = t.startsWith('[') ? t : `[data-code-theme="${t}`;
    assert.ok(vars(sel).text, `${sel} defines --hl-text`);
  }
});

test('the Akron code colours read on the light app theme (4.5:1 for text, 3:1 for comments)', () => {
  const bg = blockBg('light');
  const v = vars('[data-theme="light"][data-code-theme="akron"]');
  for (const [k, c] of Object.entries(v)) {
    const need = k === 'comment' ? 3 : 4.5;
    assert.ok(contrast(c, bg) >= need, `--hl-${k} ${c} on ${bg}: ${contrast(c, bg).toFixed(2)}`);
  }
});

test('the Akron code colours read on the dark app theme', () => {
  const bg = blockBg('dark');
  const v = vars(':root, [data-code-theme="akron"]');
  for (const [k, c] of Object.entries(v)) {
    const need = k === 'comment' ? 3 : 4.5;
    assert.ok(contrast(c, bg) >= need, `--hl-${k} ${c} on ${bg}: ${contrast(c, bg).toFixed(2)}`);
  }
});

test('a dark code theme on the light app keeps its dark ground, and the other way round', () => {
  assert.match(CSS, /\[data-theme="light"\]\[data-code-theme="github-dark"\] pre:has\(> code\.hljs\) \{ background: #0d1117 !important; \}/);
  assert.match(CSS, /\[data-theme="light"\]\[data-code-theme="one-dark"\] pre:has\(> code\.hljs\) \{ background: #282c34 !important; \}/);
  assert.match(CSS, /\[data-theme="dark"\]\[data-code-theme="light"\] pre:has\(> code\.hljs\) \{ background: #f6f8fa !important; \}/);
  for (const [sel, bg] of [['[data-code-theme="github-dark"]', '#0d1117'], ['[data-code-theme="one-dark"]', '#282c34'], ['[data-code-theme="light"]', '#f6f8fa']]) {
    const v = vars(sel);
    assert.ok(contrast(v.text, bg) >= 4.5, `${sel} text on ${bg}`);
  }
});
