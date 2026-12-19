'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Math in answers renders like Antigravity and Claude (owner's screenshots,
// 2 Dec 2026): inline and block LaTeX through KaTeX; code and prices untouched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');

test('inline and block math render; code blocks, inline code and dollar prices do not', async () => {
  const { protectMath, restoreMath } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'mathRender.js')).href);
  const { marked } = await import(pathToFileURL(path.join(ROOT, 'node_modules', 'marked', 'lib', 'marked.esm.js')).href);
  const md = 'Sum $f_{S_1}(\\tfrac12)$ is **bold**. Price: $2 a month or $22 once.\n\n$$\\sum_{n\\ge1} a_n z^n$$\n\nCode `$x$` and\n```\nconst a = "$y$";\n```\nAlso \\(3n+1\\) and $3n-1$.';
  const m = protectMath(md);
  const html = restoreMath(marked.parse(m.text), m.slots);
  assert.equal((html.match(/class="katex"/g) || []).length, 4);
  assert.ok(html.includes('Price: $2 a month or $22 once.'), 'prices stay text');
  assert.ok(html.includes('<code>$x$</code>'), 'inline code untouched');
  assert.ok(html.includes('const a = &quot;$y$&quot;;'), 'fenced code untouched');
  assert.ok(html.includes('<div class="math-block"><span class="katex-display">'), 'display math in its own block');
  assert.ok(!/AKMATHSLOT/.test(html));
  assert.equal(protectMath('costs $5, total $10.').slots.length, 0);
  assert.equal(protectMath('None of these squares to $2$, so').slots.length, 1, 'a number between tight dollars is maths');
  assert.equal(protectMath('Then $2 a month or $22 once.').slots.length, 0, 'prices stay text');
});

test('the chat renderer uses it, with KaTeX styles loaded, and agents are asked for well-organised answers', () => {
  const helpers = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(helpers, /const math = protectMath\(/);
  assert.match(helpers, /restoreMathSafe\(DOMPurify\.sanitize\(html, MD_PURIFY_CONFIG\), math\.slots, nonce\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'main.jsx'), 'utf8'), /import 'katex\/dist\/katex\.min\.css';/);
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /the way a strong Claude or Gemini reply reads/);
  const swarm = fs.readFileSync(path.join(ROOT, 'electron', 'swarm.js'), 'utf8');
  assert.match(swarm, /Write the final answer the way a strong Claude or Gemini reply reads/);
});

test('the chat sanitiser keeps SVG path data (KaTeX roots) and still blocks script URLs', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  const m = /ALLOWED_URI_REGEXP: (\/.*\/i),/.exec(src);
  assert.ok(m, 'regex found');
  const re = eval(m[1]); // eslint-disable-line no-eval
  assert.equal(re.test('M95,702 c-2.7,0,-7.17,-2.7'), true, 'a path\'s d attribute survives (the square-root sign vanished)');
  assert.equal(re.test('xMinYMin slice'), true);
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'vbscript:x', 'data:text/html,x']) assert.equal(re.test(bad), false, bad);
  for (const ok of ['https://akroncode.dev', 'mailto:a@b.c', 'file:///tmp/x', 'session:abc', '#anchor', '/rel/path']) assert.equal(re.test(ok), true, ok);
});
