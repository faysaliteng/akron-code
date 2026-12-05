'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 86 F12 (hand test 4 Dec, 15:21, 375 px): the guide (24 listed sections), privacy and security pages
// keep "On this page" in a side column hidden at 960 px and below, and nothing took its place; on a phone
// the guide had no way to jump to a section. A jump also landed 100 px under the header: the headings'
// scroll-margin-top added to the page's scroll-padding-top.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'website', 'public');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'site', 'toc-fold.mjs')).href);
const links = (html) => [...html.matchAll(/<li><a href="(#[^"]+)">([\s\S]*?)<\/a><\/li>/g)].map((m) => m[1] + ' ' + m[2]);

test('the side list is folded above the text with the same links, once', async () => {
  const { addTocFold } = await load();
  const page = [
    '<div class="container doc-layout">',
    '  <nav class="toc-side" aria-label="On this page">',
    '    <h2>On this page</h2>',
    '    <ol>',
    '      <li><a href="#a">1. Set up</a></li>',
    '      <li><a href="#b">2. Teams (Swarm)</a></li>',
    '    </ol>',
    '  </nav>',
    '<div class="prose">',
    '<h2 id="a">1. Set up</h2>',
    '</div>',
  ].join('\n');
  const out = addTocFold(page);
  assert.match(out, /<\/nav>\n {2}<details class="toc-fold">\n {4}<summary>On this page <span class="toc-fold-n">2 sections<\/span><\/summary>\n {4}<ol>\n {6}<li><a href="#a">1\. Set up<\/a><\/li>\n {6}<li><a href="#b">2\. Teams \(Swarm\)<\/a><\/li>\n {4}<\/ol>\n {2}<\/details>\n<div class="prose">/);
  assert.equal(addTocFold(out), out, 'adding it again changes nothing');
  assert.equal(addTocFold('<main><p>no list</p></main>'), '<main><p>no list</p></main>');
  // A page whose side list changed gets its folded copy made again from it.
  const changed = out.replace('      <li><a href="#b">2. Teams (Swarm)</a></li>\n    </ol>\n  </nav>', '      <li><a href="#b">2. Teams (Swarm)</a></li>\n      <li><a href="#c">3. The IDE</a></li>\n    </ol>\n  </nav>');
  const again = addTocFold(changed);
  assert.match(again, /<details class="toc-fold">[\s\S]*3 sections[\s\S]*#c">3\. The IDE[\s\S]*<\/details>/);
  assert.equal(again.split('<details class="toc-fold">').length, 2, 'one folded list');
});

test('every page with a side list has the folded copy, with the same links', () => {
  const pages = fs.readdirSync(PUB).filter((f) => f.endsWith('.html')).filter((f) => fs.readFileSync(path.join(PUB, f), 'utf8').includes('class="toc-side"'));
  assert.ok(pages.includes('guide.html') && pages.includes('privacy.html') && pages.includes('security.html'), pages.join(', '));
  for (const f of pages) {
    const html = fs.readFileSync(path.join(PUB, f), 'utf8');
    const side = /<nav class="toc-side"[\s\S]*?<\/nav>/.exec(html)[0];
    const fold = (/<details class="toc-fold">[\s\S]*?<\/details>/.exec(html) || [''])[0];
    assert.ok(fold, `${f} has no folded list: run node scripts/site/sync-site.mjs --stamps-only`);
    assert.deepEqual(links(fold), links(side), f);
    assert.match(fold, new RegExp(`${links(side).length} sections`), f);
  }
  const sync = fs.readFileSync(path.join(ROOT, 'scripts', 'site', 'sync-site.mjs'), 'utf8');
  assert.match(sync, /const folded = foldTocs\(\);[\s\S]*const changed = restamp\(\);/, 'the sync folds before it stamps, in both modes');
});

test('the folded list shows only at 960 px and below; a jump lands just under the header', () => {
  const css = fs.readFileSync(path.join(PUB, 'assets', 'site.css'), 'utf8');
  assert.match(css, /\.doc-layout \.toc-fold \{ display: none; \}\n@media \(max-width: 960px\) \{\n {2}\.doc-layout \.toc-fold \{ display: block; grid-column: 1 \/ -1;/);
  assert.match(css, /html \{ -webkit-text-size-adjust: 100%; scroll-padding-top: 80px; \}/);
  assert.doesNotMatch(css, /scroll-margin-top/, 'one offset only: the page\'s scroll-padding-top');
});
