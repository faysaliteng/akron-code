'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Owner, 2 Dec 2026: "design the Akron Code name on website and app with a
// developer type font". JetBrains Mono (OFL), "Code" in Akron green, a caret.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('app: the title bar wordmark is JetBrains Mono, bundled, with a caret that blinks while working', () => {
  assert.match(read('src', 'main.jsx'), /import '@fontsource\/jetbrains-mono\/latin-700\.css';/);
  assert.match(read('src', 'App.jsx'), /className=\{'brand brand-mono' \+ \(anyStreaming \? ' is-working' : ''\)\} aria-label="Akron Code">Akron <span className="brand-code">Code<\/span><span className="brand-caret" aria-hidden="true">_<\/span>/);
  const css = read('src', 'styles', 'app-1-base.css');
  assert.match(css, /\.brand\.brand-mono \{\n  font-family: 'JetBrains Mono', var\(--mono\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.brand\.brand-mono\.is-working \.brand-caret \{ animation: none; \} \}/);
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual((pkg.dependencies || {})['@fontsource/jetbrains-mono'] || (pkg.devDependencies || {})['@fontsource/jetbrains-mono'], '5.2.5');
});

test('website: every page uses the mono wordmark and loads JetBrains Mono 700', { skip: privatePart('website/app') }, () => {
  const dir = path.join(ROOT, 'website', 'public');
  const pages = fs.readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => path.join(dir, f)).concat(path.join(dir, 'showcase', 'source.html'));
  for (const f of pages) {
    const s = fs.readFileSync(f, 'utf8');
    if (!s.includes('class="brand"')) continue;
    assert.doesNotMatch(s, /<a class="brand"[^>]*>\s*<img[^>]*>\s*<span>Akron Code<\/span>/, `${path.basename(f)} still has the old name`);
    assert.match(s, /<span class="wm">Akron <b>Code<\/b><i aria-hidden="true">_<\/i><\/span>/, path.basename(f));
    assert.match(s, /JetBrains\+Mono:wght@400;500;700/, path.basename(f));
  }
  const css = read('website', 'public', 'assets', 'site.css');
  assert.match(css, /\.brand \.wm \{ font-family: 'JetBrains Mono'/);
  // The server's page frame is not in the public copy (scripts/release/export-public.sh).
  if (fs.existsSync(path.join(ROOT, 'website', 'app', 'views', 'layout.js'))) {
  assert.match(read('website', 'app', 'views', 'layout.js'), /class="wm">Akron <b>Code<\/b>/);
  }
});
