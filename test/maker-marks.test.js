'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 24 Dec 2026: the makers' logos that need written permission are out (Anthropic, OpenAI, Google, GitHub Copilot,
// Moonshot AI; xAI and Cursor treated the same way). Their rows show an icon we drew ourselves,
// close to the maker's sign but not the same, and the plain name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const OURS = ['antigravity', 'claude', 'codex', 'copilot', 'cursor', 'gemini', 'grok', 'kimi', 'openai'];
const DIRS = [['src', 'assets', 'brands'], ['mobile', 'web', 'brands']];
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('those makers get an icon of our own drawing: small, self-contained, the same file in the app and on the phone', () => {
  for (const b of OURS) {
    const svg = read('src', 'assets', 'brands', `${b}.svg`);
    assert.equal(read('mobile', 'web', 'brands', `${b}.svg`), svg, `${b}: one drawing everywhere`);
    assert.match(svg, /^<svg viewBox="0 0 24 24" xmlns="[^"]+"><title>[^<]+<\/title>/, b);
    assert.doesNotMatch(svg, /<image|<script|\son\w+=|href=/i, `${b}: nothing from outside`);
    assert.ok(svg.length < 2000, `${b}: a short drawing`);
    // Drawn inline many times on one page: every id is ours and used by this icon only.
    for (const [, id] of svg.matchAll(/\sid="([^"]+)"/g)) assert.ok(id.startsWith(`akr-${b}`), `${b}: ${id}`);
    for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(svg.includes(` id="${id}"`), `${b}: ${id} exists`);
  }
});

test('they are not the makers\' files: no outline of the ones shown until 1.8.64', () => {
  // The first path of each file as it was shipped before (from @lobehub/icons), shortened to its start.
  const BEFORE = {
    antigravity: 'M21.751 22.607c1.34 1.005 3.',
    claude: 'M4.709 15.955l4.72-2.647.08-',
    codex: 'M9.064 3.344a4.578 4.578 0 0',
    copilot: 'M19.245 5.364c1.322 1.36 1.8',
    cursor: 'M22.106 5.68L12.5.135a.998.9',
    gemini: 'M20.616 10.835a14.147 14.147',
    grok: 'M9.27 15.29l7.978-5.897c.391',
    kimi: 'M11.065 11.199l7.257-7.2c.13',
    openai: 'M9.205 8.658v-2.26c0-.19.072',
  };
  for (const [b, start] of Object.entries(BEFORE)) assert.ok(!read('src', 'assets', 'brands', `${b}.svg`).includes(start), b);
});

test('without the file the app shows a plain letter, never a second likeness', () => {
  const src = read('src', 'components', 'ModelLogo.jsx');
  for (const b of OURS) {
    assert.ok(new RegExp(`INITIAL = \\{[^}]*\\b${b}: '[A-Z]'`).test(src), `${b} has a letter`);
    assert.ok(!src.includes(`case '${b}'`), `${b} is not drawn by hand`);
  }
});

test('the licence note says who drew them, that no maker approved them, and never calls them official', () => {
  for (const dir of DIRS) {
    const md = read(...dir, 'LICENSE.md');
    assert.match(md, /Drawn by us, not the makers' logos: antigravity, claude, codex, copilot, cursor, gemini, grok,\s+kimi, openai\./);
    assert.match(md, /No\s+maker has approved them/);
    assert.match(md, /not affiliated with or endorsed by them/);
  }
  assert.doesNotMatch(read('README.md'), /official (?:provider|model|provider and model) logos|real provider logos/i);
});

test('the connector list never fetches an icon from those makers; it has a simple one of its own where there is a natural one', async () => {
  const { domainFor, logoSources, serviceGlyph } = await import(pathToFileURL(path.join(ROOT, 'src', 'logos.js')).href);
  const glyphs = read('src', 'ConnectorLogo.jsx');
  for (const [id, glyph] of [['gmail', 'mail'], ['gdrive', 'folder'], ['gcal', 'calendar'], ['gsheets', 'grid'], ['google-analytics', 'chart'], ['bigquery', 'database'], ['gcloud', 'cloud']]) {
    assert.deepEqual(logoSources(domainFor(id, '', '')), [], id);
    assert.equal(serviceGlyph(id), glyph, id);
    assert.ok(glyphs.includes(`\n  ${glyph}: '`), `${glyph} is drawn`);
  }
  for (const id of ['github', 'notion', '', undefined]) assert.equal(serviceGlyph(id), '', String(id));
  for (const d of ['openai.com', 'claude.ai', 'docs.anthropic.com', 'x.ai', 'cursor.com', 'kimi.com']) assert.deepEqual(logoSources(d), [], d);
  for (const d of ['github.com', 'notion.so', 'dropbox.com', 'relax.ai', 'mygoogle.com']) assert.ok(logoSources(d).length > 0, d);
});
