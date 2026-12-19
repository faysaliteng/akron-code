'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 3 Dec 00:32: the Automations card showed "answered with **HTTP 200**" with raw asterisks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('the card line is plain text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'AutomationsView.jsx'), 'utf8');
  assert.match(src, /plainSnippet\(t\.lastResult\.output, 220\)/);
  const body = src.slice(src.indexOf('export function plainSnippet'), src.indexOf('\n}\n', src.indexOf('export function plainSnippet')) + 2);
  const code = require('esbuild').transformSync(body, { loader: 'js', format: 'cjs' }).code;
  const m = { exports: {} }; new Function('module', 'exports', code)(m, m.exports);
  const { plainSnippet } = m.exports;
  assert.strictEqual(plainSnippet('https://akroncode.dev answered with **HTTP 200** (curl exit code 0).'), 'https://akroncode.dev answered with HTTP 200 (curl exit code 0).');
  assert.strictEqual(plainSnippet('# Repository scan: `/tmp/x` — see [the log](file:///a)'), 'Repository scan: /tmp/x — see the log');
  assert.strictEqual(plainSnippet('x'.repeat(300), 10), 'xxxxxxxxx…');
});
