'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 41 ("point at the page, tell the agent", as in Devin Desktop and Codex page comments): pick an
// element in Akron's browser, say what to change right there, and it goes to the chat with the
// element's page, selector, text, HTML and a cropped screenshot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');

test('the picked-element card has an instruction box that sends at once', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  assert.match(src, /className="bic-note"/);
  assert.match(src, /if \(e\.key === 'Enter' && !e\.shiftKey && !e\.nativeEvent\.isComposing\) \{ e\.preventDefault\(\); sendInspectedToAgent\(\); \}/);
  assert.match(src, /onAttachInspect\(atts, 'inspect', instruction\);/);
  for (const part of ['\\*\\*CSS Selector\\*\\*', '\\*\\*Text\\*\\*', "name: 'inspected-element.png'", 'browserCaptureElement']) assert.match(src, new RegExp(part), part);
});

test('the window sends the instruction with the element, or waits for one in the message box', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /onAttachInspect=\{\(items, kind, instruction\) => \{/);
  assert.match(app, /if \(instruction && kind === 'inspect'\) \{ send\(String\(instruction\), items, null\);/);
  assert.match(app, /setAttachments\(\(a\) => \[\.\.\.a, \.\.\.items\]\);/, 'without a note: attached, composer focused');
});

test('the address bar shrinks so Inspect stays visible in the narrow side pane', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'app-3-panels.css'), 'utf8');
  assert.match(css, /\.omnibox \{ flex: 1; min-width: 0;/);
  assert.match(css, /\.omnibox input \{ flex: 1; min-width: 0; width: 100%;/);
  assert.match(css, /\.browser-toolbar > \.icon-btn, \.browser-toolbar > \.bp-vp-wrap \{ flex: 0 0 auto; \}/);
});

test('one Escape leaves Inspect without also shrinking the maximized browser', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  assert.match(src, /if \(e\.key === 'Escape' && !e\.defaultPrevented && document\.activeElement !== omniboxRef\.current\)/);
  assert.match(src, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*if \(cropMode\)/);
});

test('the instruction box and buttons come first on the card and the box takes focus', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  const card = src.slice(src.indexOf('className="browser-inspect-card"'));
  assert.ok(card.indexOf('className="bic-note"') < card.indexOf('className="bic-body"'), 'box above the details');
  assert.ok(card.indexOf('className="bic-actions"') < card.indexOf('className="bic-body"'), 'buttons above the details');
  assert.match(card, /aria-label="What should change on this element"\s*autoFocus/);
});

test('opening a page that is already open shows that tab again instead of a duplicate', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  const fn = src.slice(src.indexOf('const openTab = useCallback('), src.indexOf("const id = 'tab' + nextTabNum.current++;"));
  assert.match(fn, /if \(url && !opts\.newTab\)/);
  assert.match(fn, /norm\(t\.url \|\| t\.launch\) === norm\(url\)/);
  assert.match(fn, /wv\.reload\(\)/);
});

test('the maximized browser is not covered by the chat toolbar', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  assert.match(src, /document\.body\.classList\.toggle\('browser-maximized', Boolean\(expanded\)\);/);
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'app-3-panels.css'), 'utf8');
  assert.match(css, /body\.browser-maximized \.conv-toolbar \{ visibility: hidden; \}/);
});

test('Copy Selector and Copy HTML say "Copied" on the button', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  assert.match(src, /\{copiedWhat === 'selector' \? 'Copied' : 'Copy Selector'\}/);
  assert.match(src, /\{copiedWhat === 'html' \? 'Copied' : 'Copy HTML'\}/);
});
