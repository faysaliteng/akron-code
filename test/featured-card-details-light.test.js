require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The featured integration card is dark green in every theme; its plain "Details" button must keep light text
// on a dark chip there, also when the light theme's white chip applies elsewhere (hand test 5 Dec, round 235).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'media-doc-studio.css'), 'utf8');

test('the featured card keeps a dark background in Light', () => {
  assert.match(css, /\[data-theme="light"\] \.cust-hero \{[^}]*background-color: #064e3b/);
});

test('the Details button on the featured card has its own light text and translucent chip', () => {
  const rule = css.match(/\.cust-hero \.cust-hero-actions \.cust-ghost-btn:not\(\.primary\) \{([^}]*)\}/);
  assert.ok(rule, 'rule present');
  assert.match(rule[1], /color: #ecfdf5/);
  assert.match(rule[1], /background: rgba\(255, 255, 255, 0\.08\)/);
});

test('its hover outranks the carbon chip hover (specificity 0,5,0 or more)', () => {
  assert.match(css, /\.cust-hero \.cust-hero-actions \.cust-ghost-btn:not\(\.primary\):hover:not\(:disabled\) \{/);
});
