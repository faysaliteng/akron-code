'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 15: charts and diagrams appear in the chat itself, as in the Claude app.
// ```mermaid and ```svg blocks are drawn inline (as images, so an answer cannot
// run script through them); agents are told to answer that way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'diagramBlocks.js')).href);

test('which blocks are diagrams', async () => {
  const { isDiagram } = await load();
  assert.equal(isDiagram('mermaid', 'flowchart TD\n A-->B'), true);
  assert.equal(isDiagram('svg', '<svg viewBox="0 0 10 10"></svg>'), true);
  assert.equal(isDiagram('xml', '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'), true);
  assert.equal(isDiagram('html', '<div><svg></svg></div>'), false, 'a page that contains an svg is still code');
  assert.equal(isDiagram('js', 'const svg = "<svg>"'), false);
  assert.equal(isDiagram('svg', 'not svg at all'), false);
});

test('an svg block becomes an image of exactly that svg, with the source behind a toggle', async () => {
  const { diagramBlockHtml } = await load();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="10" height="18" fill="#2d6a4f"/><text x="12" y="10">Feb 18k</text></svg>';
  const html = diagramBlockHtml('svg', svg, '&lt;svg…', '<button class="copy-btn">Copy</button>');
  const m = /src="data:image\/svg\+xml;base64,([^"]+)"/.exec(html);
  assert.ok(m);
  assert.equal(Buffer.from(m[1], 'base64').toString('utf8'), svg);
  assert.match(html, /class="codeblock md-diagram md-diagram-svg"/);
  assert.match(html, /<button class="md-diagram-toggle" type="button">Code<\/button><button class="copy-btn">Copy<\/button>/);
  assert.match(html, /<pre><code class="hljs">&lt;svg…<\/code><\/pre>/);
  assert.doesNotMatch(html, /<svg/, 'never raw svg markup in the page');
});

test('a mermaid block waits for the drawing step, which only runs on finished answers', async () => {
  const { diagramBlockHtml } = await load();
  const html = diagramBlockHtml('mermaid', 'flowchart TD\n A-->B', 'flowchart TD', '');
  assert.match(html, /md-diagram-mermaid/);
  assert.match(html, /Drawing the diagram…/);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'diagramBlocks.js'), 'utf8');
  assert.match(src, /box\.closest\('\.streaming'\)/, 'skips blocks still streaming');
  assert.match(src, /securityLevel: 'strict'/);
  assert.match(src, /htmlLabels: false/, 'labels as SVG text, complete inside an <img>');
});

test('wired into the chat renderer, the app start and the agents\' instructions', () => {
  const helpers = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(helpers, /if \(!file && isDiagram\(lang, code\)\) return diagramBlockHtml\(/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'main.jsx'), 'utf8'), /installDiagramHydrator\(\);/);
  const rule = require('../electron/inline-visuals-rule').block();
  assert.match(rule, /```mermaid block/);
  assert.match(rule, /```svg block/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'agent-loop.js'), 'utf8'), /require\('\.\/inline-visuals-rule'\)\.block\(\)/);
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /A diagram or chart on its own goes in the reply/);
});
