'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 112 (owner, 5 Dec 2026: "add complete tutorial and Q&A to the website. full playbook"; and "do not
// duplicate anything"): the guide page, built from docs/KNOWLEDGE-BASE.md, is the playbook. One page, not two.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const kb = fs.readFileSync(path.join(ROOT, 'docs', 'KNOWLEDGE-BASE.md'), 'utf8');
const guide = fs.readFileSync(path.join(ROOT, 'website', 'public', 'guide.html'), 'utf8');

test('the playbook: a numbered first-hour tutorial first, a full Q&A last, Browser Bot, settings and shortcuts in between', () => {
  const h2 = kb.match(/^## \d+\. .+$/gm);
  assert.ok(h2.length >= 28);
  assert.match(h2[0], /^## 1\. Your first hour with Akron Code$/);
  assert.match(h2[h2.length - 1], /^## \d+\. Questions and answers$/);
  for (const t of ['Akron Browser Bot (your own browser)', 'Settings at a glance', 'Keyboard shortcuts and commands']) assert.ok(h2.some((h) => h.endsWith(t)), t);
  const tutorial = kb.slice(kb.indexOf('## 1. Your first hour'), kb.indexOf('## 2. '));
  assert.ok((tutorial.match(/^\d+\. /gm) || []).length >= 15, 'numbered steps');
  const qa = kb.slice(kb.indexOf('Questions and answers'));
  assert.ok((qa.match(/^\*\*[^*]+\?\*\*$/gm) || []).length >= 30, 'at least 30 questions');
  assert.doesNotMatch(kb, /@[a-z0-9-]+\.(com|dev|net|org)\b|\/Users\//i, 'no personal data');
});

test('one page: guide.html is the playbook, its old anchors still work, and no second playbook page exists', () => {
  assert.match(guide, /<title>Playbook — Akron Code<\/title>/);
  assert.match(guide, /<h1>The Akron Code playbook<\/h1>/);
  assert.ok(guide.includes('id="set-up"'), 'the old #set-up anchor (linked from other pages) still lands');
  assert.ok(!fs.existsSync(path.join(ROOT, 'website', 'public', 'playbook.html')));
  const ids = new Set([...guide.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of guide.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(m[1]), `#${m[1]} resolves`);
  // links into the guide from other pages land
  for (const f of fs.readdirSync(path.join(ROOT, 'website', 'public')).filter((x) => x.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(ROOT, 'website', 'public', f), 'utf8');
    for (const m of html.matchAll(/href="\/guide\.html#([^"]+)"/g)) assert.ok(ids.has(m[1]), `${f} → #${m[1]}`);
  }
});
