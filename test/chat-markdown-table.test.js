'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 F26 (hand test 4 Dec, 13:59): a table in the chat squeezed its short columns and broke
// words in the middle ("Lin|es", "tip.j|s", "README|.md"): `.md` has word-break: break-word, which
// lets a table shrink a column to one letter. Cells now break only between words, and the table
// sits in a box that scrolls sideways when it is wider than the chat.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { marked } = require('marked');

const ROOT = path.join(__dirname, '..');

test('F26: the chat wraps each table in a box of its own', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  const fn = src.slice(src.indexOf('export function renderMarkdown('), src.indexOf('return DOMPurify.sanitize(html', src.indexOf('export function renderMarkdown(')));
  assert.match(fn, /html = html\.replace\(\/<table>\/g, '<div class="md-table"><table>'\)\.replace\(\/<\\\/table>\/g, '<\/table><\/div>'\);/);
  assert.ok(fn.indexOf('marked.parse(') < fn.indexOf('md-table'), 'after the markdown is turned into HTML');
  // The marked in use writes a bare <table> tag, which is what the wrap looks for.
  const html = marked.parse('| File | Lines |\n|---|---|\n| `tip.js` | 8 |\n', { gfm: true });
  assert.match(html, /<table>\s*<thead>/);
  const wrapped = html.replace(/<table>/g, '<div class="md-table"><table>').replace(/<\/table>/g, '</table></div>');
  assert.match(wrapped, /^<div class="md-table"><table>[\s\S]*<\/table><\/div>\s*$/);
  assert.doesNotMatch(marked.parse('```\n<table>\n```\n'), /<table>/, 'a table tag inside code is text, never wrapped');
});

test('F26: cells break only between words; a wide table scrolls in its box', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'app-1-base.css'), 'utf8');
  assert.match(css, /\.md \.md-table \{ max-width: 100%; overflow-x: auto; margin: 10px 0; \}/);
  assert.match(css, /\.md th, \.md td \{[^}]*word-break: normal; overflow-wrap: normal; \}/);
  assert.match(css, /\.md \{ word-break: break-word;/, 'the rest of an answer still breaks long words');
});
