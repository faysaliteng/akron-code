'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 86 F9 (hand test 4 Dec, 14:56): akroncode.dev/readme showed "Release v1.7.13" while 1.7.45 was live.
// website/tools/gen-docs.mjs had made it once; nothing made it again. Its section links went nowhere (no
// heading ids), "Build from source" pointed at a section the page replaces, and two links led to files that
// are only in the private repository. scripts/site/build-readme.mjs now builds it in every site sync.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'website', 'public');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'site', 'build-readme.mjs')).href);

test('the page carries the live release, working section links and no links into the private repository', async () => {
  const { readmeArticle } = await load();
  const md = [
    '<p align="center">',
    '  <a href="https://github.com/faysaliteng/akron-code-source/actions/workflows/build-desktop.yml">',
    '    <img src="https://github.com/faysaliteng/akron-code-source/actions/workflows/build-desktop.yml/badge.svg" alt="Build Desktop CI" />',
    '  </a>',
    '  <a href="https://github.com/faysaliteng/akron-code-source/releases/latest">',
    '    <img src="https://img.shields.io/badge/Release-latest-10b981?style=for-the-badge" alt="Latest release" />',
    '  </a>',
    '  <a href="./VERIFICATION.md">',
    '    <img src="https://img.shields.io/badge/Verified-x-059669" alt="Verified" />',
    '  </a>',
    '</p>',
    '',
    '<p align="center"><a href="#quickstart">Quickstart</a> · <a href="#build-from-source">Build from source</a></p>',
    '',
    "## What's new in 1.7.0",
    '',
    'See the [changelog](./CHANGELOG.md) and the [FreeLLMAPI guide](./docs/FREELLMAPI-GUIDE.md).',
    '',
    '## Quickstart',
    '',
    '| OS | File |',
    '|---|---|',
    '| macOS | `AkronCode-<version>-arm64.dmg` |',
    '',
    '## Build from source',
    '',
    'git clone …',
    '',
    '## Security &amp; privacy',
    '',
    '### Notes',
    '',
    '### Notes',
    '',
  ].join('\n');
  const html = readmeArticle(md, '1.7.45');
  assert.match(html, /src="https:\/\/img\.shields\.io\/badge\/Release-v1\.7\.45-10b981\?style=for-the-badge" alt="Release v1\.7\.45"/);
  assert.match(html, /<a href="\/download">\s*<img src="https:\/\/img\.shields\.io\/badge\/Release/, 'the release badge leads to the download page');
  assert.doesNotMatch(html, /actions\/workflows/, 'no CI badge from the private repository');
  assert.doesNotMatch(html, /VERIFICATION|FREELLMAPI-GUIDE/, 'no link to a file only the private repository has');
  assert.match(html, /<img src="https:\/\/img\.shields\.io\/badge\/Verified-x-059669" alt="Verified" \/>/, 'that badge stays, without its link');
  assert.match(html, /the FreeLLMAPI guide\./, 'that link\'s words stay');
  assert.match(html, /<a href="\/changelog">changelog<\/a>/);
  assert.match(html, /<code>AkronCode-1\.7\.45-arm64\.dmg<\/code>/, 'the file names are the live release\'s');
  for (const id of ['whats-new-in-170', 'quickstart', 'getting-akron-code', 'security--privacy', 'notes', 'notes-1']) assert.match(html, new RegExp(`<h[23] id="${id}">`), id);
  assert.match(html, /<a href="#getting-akron-code">Getting Akron Code<\/a>/);
  assert.doesNotMatch(html, /git clone|build-from-source/);
});

test('readme.html is README.md as built for its release: every section link, image and badge resolves', async () => {
  const { readmeArticle, localBadges } = await load();
  const page = fs.readFileSync(path.join(PUB, 'readme.html'), 'utf8');
  const live = (/alt="Release v(\d+\.\d+\.\d+)"/.exec(page) || [])[1];
  assert.ok(live, 'the page names its release');
  const open = '<article class="docs-body">';
  const article = page.slice(page.indexOf(open) + open.length, page.indexOf('</article>')).trim();
  const want = localBadges(readmeArticle(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), live));
  assert.equal(article, want, 'README.md changed: run node scripts/site/sync-site.mjs (or scripts/site/build-readme.mjs)');
  const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const m of article.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(m[1]), `#${m[1]} goes nowhere`);
  for (const m of article.matchAll(/(?:src|href)="\/readme-assets\/([^"]+)"/g)) assert.ok(fs.existsSync(path.join(PUB, 'readme-assets', m[1])), m[1]);
  assert.doesNotMatch(article, /href="(?!https?:|\/|#|mailto:)[^"]*\.md/, 'no link to a repository file');
});

test('README.md names no version in its badge or file names, so it cannot fall behind; the site sync builds the page', () => {
  const md = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.doesNotMatch(md, /badge\/Release-v\d/);
  assert.doesNotMatch(md, /AkronCode-\d+\.\d+\.\d+-/);
  const sync = fs.readFileSync(path.join(ROOT, 'scripts', 'site', 'sync-site.mjs'), 'utf8');
  assert.match(sync, /run\('build-changelog\.mjs'\);\n {4}run\('build-readme\.mjs'\);/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'website', 'tools', 'gen-docs.mjs'), 'utf8'), /file: 'readme\.html'/, 'the old tool no longer writes it');
});
