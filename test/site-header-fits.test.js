'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 (5 Dec 2026, live check of the new Browser Bot clip in a 910 px window): every site page scrolled
// sideways. With Teammates and Showcase in the bar the header needed 1229 px in its 1200 px container, so
// Download sat 28 px in the gutter even at full width and pushed the page 161 px wider at 910 px. The bar now
// fits at every width (checked on all 21 pages from 375 to 1440 px); these rules must move together.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'website', 'public');
const css = fs.readFileSync(path.join(pub, 'assets', 'site.css'), 'utf8');
const js = fs.readFileSync(path.join(pub, 'assets', 'site.js'), 'utf8');

test('the full header fits its 1200 px container: 24 px gaps and 8 px link padding', () => {
  assert.ok(css.includes('.nav { display: flex; align-items: center; gap: 24px; height: 60px; }'));
  assert.ok(css.includes('.nav-links a { display: block; color: var(--text-300); padding: 6px 8px;'));
});

test('"Start free trial" leaves the bar below 1240 px, a compact bar runs 1081-1180 px, the menu takes over at 1080 px', () => {
  assert.ok(css.includes('@media (max-width: 1239px) { .nav-cta .btn-secondary { display: none; } }'));
  assert.ok(css.includes('@media (max-width: 1180px) and (min-width: 1081px) { .nav { gap: 16px; } .nav-links a { padding: 6px 7px; } .nav-cta { gap: 4px; } }'));
  assert.ok(css.includes('@media (max-width: 1080px) {\n  .nav { gap: 0; }\n  .nav-cta { padding-left: 12px; }\n  .menu-toggle { display: inline-grid; }'));
  assert.ok(!/max-width: 880px/.test(css), 'no rule still uses the old 880 px menu width');
});

test('phones: the 420 px rule comes after the menu block (so it applies) and drops the Download icon', () => {
  const menu = css.indexOf('@media (max-width: 1080px) {');
  const phone = css.indexOf('@media (max-width: 420px) {');
  assert.ok(menu > 0 && phone > menu, 'the 420 px rule is after the 1080 px block');
  assert.ok(css.includes('.nav-cta .btn-primary .bi { display: none; } }'));
});

test('the open menu closes when the window grows past the same 1080 px', () => {
  assert.ok(js.includes('if (window.innerWidth > 1080) close();'));
  assert.ok(!js.includes('innerWidth > 880'));
});
