'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 3 Dec 00:50: the website must follow every change to the app. scripts/site/sync-site.mjs rebuilds
// the generated pages and the ?v= stamps; this test fails when a page still points at an old copy of the
// site's CSS or JS (the 00:55 run found theme.js stale on 20 pages), and checks the demonstrations.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUB = path.join(__dirname, '..', 'website', 'public');
const hash = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex').slice(0, 10);
function pages(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name === 'showcase') out.push(...pages(p)); }
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

test('every page points at the current version of the site\'s CSS and JS', () => {
  const stale = [];
  for (const f of pages(PUB)) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\/assets\/([\w.-]+\.(?:css|js))\?v=([0-9a-f]+)/g)) {
      const file = path.join(PUB, 'assets', m[1]);
      if (fs.existsSync(file) && hash(file) !== m[2]) stale.push(`${path.relative(PUB, f)}: ${m[1]} ${m[2]} (now ${hash(file)})`);
    }
  }
  assert.deepStrictEqual(stale, [], 'run: node scripts/site/sync-site.mjs --stamps-only');
});

test('every site video, poster and picture carries its current stamp, so a re-recorded clip is never served stale', () => {
  // Item 92, 5 Dec: the re-recorded clips were on the server, but Cloudflare kept the old copies.
  const unstamped = [];
  for (const f of pages(PUB)) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\/assets\/((?:video|img)\/[\w.-]+\.(?:mp4|webm|gif|jpe?g|png|webp|svg))(\?v=([0-9a-f]+))?(?=["'\s,)])/g)) {
      const file = path.join(PUB, 'assets', m[1]);
      if (fs.existsSync(file) && m[3] !== hash(file)) unstamped.push(`${path.relative(PUB, f)}: ${m[1]} ${m[3] || '(none)'} (now ${hash(file)})`);
    }
  }
  assert.deepStrictEqual(unstamped, [], 'run: node scripts/site/sync-site.mjs --stamps-only');
});

test('the homepage demonstrations: five tabs, real media that exist, script loaded', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const sec = html.slice(html.indexOf('id="demos"'), html.indexOf('id="tour"'));
  assert.strictEqual((sec.match(/class="demo-tab"/g) || []).length, 5);
  for (const m of sec.matchAll(/(?:src|poster)="(\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(PUB, m[1].split('?')[0])), m[1]);
  assert.match(html, /<script src="\/assets\/demos\.js\?v=[0-9a-f]+" defer><\/script>/);
  assert.ok(sec.includes('15 min 3 s') && sec.includes('8 min 22 s') && sec.includes('105 of 105'), 'the measured numbers from the showcase');
  const js = fs.readFileSync(path.join(PUB, 'assets', 'demos.js'), 'utf8');
  assert.match(js, /prefers-reduced-motion: reduce/, 'no autoplay with Reduce motion');
  assert.match(js, /visible = r\.top < \(window\.innerHeight \|\| 0\) && r\.bottom > 0;/, 'a tab switch re-measures');
});

test('the one-step sync exists and covers changelog, guide, cost report, phone app and stamps', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'site', 'sync-site.mjs'), 'utf8');
  for (const s of ['build-changelog.mjs', 'build-guide.mjs', 'build-cost-report.mjs', 'version-remote.mjs', 'export function restamp']) assert.ok(src.includes(s), s);
});
