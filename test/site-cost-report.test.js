'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The cost report page (website/public/cost-report.html) is built from one data
// file by scripts/site/build-cost-report.mjs inside showcase.html's frame.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BUILDER = path.join(ROOT, 'scripts', 'site', 'build-cost-report.mjs');
const DATA = path.join(ROOT, 'evals', 'results', 'cost-report-2026-12-02.json');

test('frame keeps the site header and footer and sets the page meta', async () => {
  const { frame } = await import(BUILDER);
  const show = fs.readFileSync(path.join(ROOT, 'website', 'public', 'showcase.html'), 'utf8');
  const { head, tail } = frame(show, { title: 'What agent apps cost — Akron Code', description: 'A & B', url: 'https://akroncode.dev/cost-report.html' });
  assert.match(head, /<title>What agent apps cost — Akron Code<\/title>/);
  assert.match(head, /<link rel="canonical" href="https:\/\/akroncode\.dev\/cost-report\.html">/);
  assert.match(head, /<meta name="description" content="A &amp; B">/);
  assert.doesNotMatch(head, /aria-current="page"/, 'no nav item is marked current');
  assert.match(head, /<header class="site-header">/);
  assert.match(tail, /<footer class="site-footer">/);
});

test('data file: every number has a source, Akron is the cheapest measured tool', async () => {
  const { body, millions } = await import(BUILDER);
  const d = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  for (const r of d.bench) assert.ok(r.tool && Number(r.tokens) > 0 && r.how, JSON.stringify(r));
  for (const r of d.perCall) assert.ok(r.setup && Number.isFinite(r.prompt) && Number.isFinite(r.added), JSON.stringify(r));
  const measured = d.bench.filter((r) => /^measured/.test(r.how));
  const cheapest = measured.reduce((a, b) => (Number(b.tokens) < Number(a.tokens) ? b : a));
  assert.ok(cheapest.akron, `cheapest measured row is ${cheapest.tool}`);
  const html = body(d);
  assert.match(html, /<h1>What agent apps cost per task<\/h1>/);
  assert.strictEqual((html.match(/<tr/g) || []).length, 4 + d.bench.length + d.perCall.length + d.sideCalls.length + d.akronChanges.length);
  assert.strictEqual(millions(4830000), '4.83M');
  assert.doesNotMatch(html, /\/Users\//, 'no personal paths on the site');
});

test('the built page is current and linked', () => {
  const page = fs.readFileSync(path.join(ROOT, 'website', 'public', 'cost-report.html'), 'utf8');
  assert.match(page, /What agent apps cost per task/);
  assert.match(fs.readFileSync(path.join(ROOT, 'website', 'public', 'showcase.html'), 'utf8'), /href="\/cost-report\.html"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'website', 'public', 'sitemap.xml'), 'utf8'), /cost-report\.html/);
});
