'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 100 (hand test 4 Dec 23:47): a reply "- [x] Mould waxed\n- [ ] Resin mixed" showed a list dot beside each box
// on the computer. marked draws a task item as <li><input … type="checkbox"> …</li>; the chat's style now gives such
// an item no dot and puts its box where the dot was. (The phone's reader is tested in remote-markdown-table.test.js.)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { marked } = require('marked');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app-1-base.css'), 'utf8');

test('item 100: marked draws a task item with its box first, which the chat style keeps without a dot', () => {
  const html = marked.parse('- [x] Mould waxed\n- [ ] Resin mixed\n- plain', { gfm: true });
  assert.match(html, /<li><input checked="" disabled="" type="checkbox"> ?Mould waxed<\/li>/);
  assert.match(html, /<li><input disabled="" type="checkbox"> ?Resin mixed<\/li>/);
  assert.match(html, /<li>plain<\/li>/);
  // The chat, a helper's report box (".tool-result is-report md") and the artifact preview (".artifact-md").
  assert.match(css, /\.md li:has\(> input\[type="checkbox"\]:first-child\), \.artifact-md li:has\(> input\[type="checkbox"\]:first-child\),/);
  assert.match(css, /\.md li > input\[type="checkbox"\]:first-child, \.artifact-md li > input\[type="checkbox"\]:first-child,/);
});

// Hand test 5 Dec 00:02: a helper answered "- [x] Bag sealed\n- [x] Vacuum held\n- [ ] Oven ramped\n\n- Log the time".
// The blank line makes one loose list, and marked then puts each box inside the item's first paragraph, which the
// first rule missed: the report box showed a dot beside each box.
test('item 100: in a loose list the box sits in the first paragraph, and the style covers that too', () => {
  const html = marked.parse('- [x] Bag sealed\n- [x] Vacuum held\n- [ ] Oven ramped\n\n- Log the time', { gfm: true });
  assert.match(html, /<li><p><input checked="" disabled="" type="checkbox">\s*Bag sealed<\/p>/);
  assert.match(html, /<li><p><input disabled="" type="checkbox">\s*Oven ramped<\/p>/);
  assert.match(html, /<li><p>Log the time<\/p>/);
  const rules = css.split('}').map((r) => r.trim());
  const noDot = rules.find((r) => r.includes('list-style: none') && r.includes('.md li:has(> p:first-child > input[type="checkbox"]:first-child)'));
  assert.ok(noDot && noDot.includes('.artifact-md li:has(> p:first-child > input[type="checkbox"]:first-child)'), 'a loose task item has no dot');
  const box = rules.find((r) => r.includes('margin: 0 0.45em 0 -1.35em'));
  assert.ok(box && box.includes('.md li > p:first-child > input[type="checkbox"]:first-child'), 'its box takes the dot\'s place');
});
