'use strict';
require('./helpers/seal-home');
// Re-hunt 36: a sub-agent worktree whose "has work?" git check failed was deleted with its branch; the chat HTML
// export let a quote in an attachment name break out of the <img> attribute and run script.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

test('a failed worktree check keeps the worktree (both checks in agent-loop-parts)', () => {
  const src = fs.readFileSync(path.join(root, 'electron', 'agent-loop-parts.js'), 'utf8');
  const blocks = src.split('let dirtyOrCommitted = false;').slice(1);
  assert.equal(blocks.length, 2);
  for (const b of blocks) assert.match(b.slice(0, 900), /catch \(_\) \{ dirtyOrCommitted = true; \}/);
});

test('escapeHtml escapes quotes and the HTML export carries a CSP', async () => {
  const esbuild = require('esbuild');
  const src = fs.readFileSync(path.join(root, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  const fn = src.slice(src.indexOf('export function escapeHtml'), src.indexOf('}', src.indexOf('export function escapeHtml')) + 1);
  const { code } = esbuild.transformSync(fn.replace('export ', '') + '\nmodule.exports = escapeHtml;', { loader: 'js', format: 'cjs' });
  const m = { exports: {} }; new Function('module', code)(m);
  const escapeHtml = m.exports;
  const out = escapeHtml('x" onerror="alert(1)\' <b>&');
  assert.ok(!/["'<>]/.test(out), out);
  assert.match(src, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">/);
});
