'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F19 (5 Dec 2026, round 26 on Sonnet 5.5): the agent clicked Wikipedia's featured-article link with
// { action: "click", selector: "#mp-tfa b a[...]" }; only `ref` reached the page, so it failed with
// 'Unknown or stale ref "undefined"' and the agent needed two more calls. click, type, form_input and hover now
// carry a selector as "css:<selector>", and the page resolves it with querySelector.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const EXT = path.join(__dirname, '..', 'resources', 'akron-browser-bot');
const TOOLS = pathToFileURL(path.join(EXT, 'background', 'tools.js')).href;

test('F19: pageTarget keeps a ref, turns a selector into css:<selector>, and is used by click, type, form_input, hover', async () => {
  const had = 'chrome' in globalThis;
  if (!had) globalThis.chrome = { runtime: { lastError: null }, tabs: {}, windows: {} }; // tools.js reads chrome at load
  let pageTarget;
  try { ({ pageTarget } = await import(TOOLS)); } finally { if (!had) delete globalThis.chrome; }
  assert.equal(pageTarget({ ref: 'e12', selector: 'a' }), 'e12');
  assert.equal(pageTarget({ selector: ' #mp-tfa b a ' }), 'css:#mp-tfa b a');
  assert.equal(pageTarget({}), undefined);
  assert.equal(pageTarget({ selector: '' }), undefined);
  const src = fs.readFileSync(path.join(EXT, 'background', 'tools.js'), 'utf8');
  for (const a of ['click', 'type', 'form_input', 'hover']) {
    assert.match(src, new RegExp(`sendToTab\\(tabId, "${a}", \\{\\s*ref: pageTarget\\(args\\)`), `${a} sends pageTarget`);
  }
});

test('F19: the page resolves css: refs with querySelector and says plainly when nothing matches', () => {
  const src = fs.readFileSync(path.join(EXT, 'content', 'agent-overlay.js'), 'utf8');
  const fn = src.slice(src.indexOf('function resolveRef(ref) {'), src.indexOf('/* ------------------------------ overlay'));
  assert.match(fn, /if \(\/\^css:\/\.test\(String\(ref\)\)\) \{[\s\S]*document\.querySelector\(String\(ref\)\.slice\(4\)\)/);
  assert.match(src, /No element matches the selector \$\{String\(ref\)\.slice\(4\)\}\. Call read_page or find to get a ref\./);
  assert.equal((src.match(/throw new Error\(`Unknown or stale ref "\$\{ref\}"/g) || []).length, 0, 'every single-ref throw goes through staleRefError');
  const m = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  const [a, b, c] = m.version.split('.').map(Number);
  assert.ok(a > 1 || b > 6 || c >= 17, `manifest ${m.version} >= 1.6.17 so installed copies reload`);
});
