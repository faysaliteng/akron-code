'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F21 (5 Dec 2026, round 30 on GPT-6-Luna): on DuckDuckGo the agent clicked the search box, typed the query
// and sent press_key "ENTER": the result said "Pressed ENTER." but no search ran. "ENTER" went out as an unknown key,
// and a synthetic Enter never submits a form (only a real key press does), so Codex fell back to the ?q= URL after
// five tries. It had also tried `type` with no ref, which failed although the box had focus.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'resources', 'akron-browser-bot', 'content', 'agent-overlay.js'), 'utf8');

function load(active) {
  const body = SRC.slice(SRC.indexOf('  const KEY_NAMES = {'), SRC.indexOf('  function scrollPage('));
  class KeyboardEvent { constructor(type, o) { this.type = type; Object.assign(this, o); this.defaultPrevented = false; } preventDefault() { this.defaultPrevented = true; } }
  class HTMLInputElement {
    constructor({ form = null, cancel = false } = {}) { this.form = form; this.cancel = cancel; this.events = []; }
    dispatchEvent(e) { this.events.push(`${e.type}:${e.key}:${e.keyCode}`); if (this.cancel && e.type === 'keydown') { e.preventDefault(); return false; } return true; }
    closest() { return this.form; }
  }
  class HTMLSelectElement {}
  const ctx = { KeyboardEvent, HTMLInputElement, HTMLSelectElement, document: { activeElement: null, body: { dispatchEvent() { return true; } } } };
  vm.createContext(ctx);
  vm.runInContext(`${body}\nthis.normalizeKey = normalizeKey; this.pressKey = pressKey;`, ctx);
  if (active) ctx.document.activeElement = active(ctx);
  return ctx;
}

test('F21: key names are normalised (ENTER, esc, arrow keys, single letters)', () => {
  const { normalizeKey } = load();
  assert.deepEqual({ ...normalizeKey('ENTER') }, { key: 'Enter', code: 'Enter', keyCode: 13 });
  assert.deepEqual({ ...normalizeKey('esc') }, { key: 'Escape', code: 'Escape', keyCode: 27 });
  assert.deepEqual({ ...normalizeKey('Arrow_Down') }, { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 });
  assert.deepEqual({ ...normalizeKey('a') }, { key: 'a', code: 'KeyA', keyCode: 65 });
  assert.equal(normalizeKey('F5').key, 'F5');
});

test('F21: Enter in a form field submits the form; a page that cancels the key keeps control', () => {
  let submitted = 0;
  const form = { requestSubmit() { submitted += 1; } };
  let input;
  const ctx = load((c) => { input = new c.HTMLInputElement({ form }); return input; });
  assert.equal(ctx.pressKey('ENTER'), 'Pressed Enter and submitted the form.');
  assert.equal(submitted, 1);
  assert.deepEqual(input.events, ['keydown:Enter:13', 'keypress:Enter:13', 'keyup:Enter:13']);
  const ctx2 = load((c) => new c.HTMLInputElement({ form, cancel: true }));
  assert.equal(ctx2.pressKey('Enter'), 'Pressed Enter.', 'the page handled Enter itself');
  assert.equal(submitted, 1);
  const ctx3 = load((c) => new c.HTMLInputElement({ form: null }));
  assert.equal(ctx3.pressKey('enter'), 'Pressed Enter.', 'no form, nothing to submit');
  const ctx4 = load((c) => new c.HTMLInputElement({ form }));
  assert.equal(ctx4.pressKey('Tab'), 'Pressed Tab.');
  assert.equal(submitted, 1);
});

test('F21: type with no ref or selector writes into the focused field, and says what to do when none has focus', () => {
  const fn = SRC.slice(SRC.indexOf('  function focusedEditable() {'), SRC.indexOf('    const value = String(text ?? "");'));
  assert.match(fn, /const el = ref \? resolveRef\(ref\) : focusedEditable\(\);/);
  assert.match(fn, /No field has focus\. Pass a ref from read_page \(or a selector\), or click the field first\./);
  assert.match(fn, /checkbox\|radio\|file\|image\|hidden/, 'never a button or a checkbox');
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources', 'akron-browser-bot', 'manifest.json'), 'utf8'));
  const [a, b, c] = m.version.split('.').map(Number);
  assert.ok(a > 1 || b > 6 || c >= 18, `manifest ${m.version} >= 1.6.18 so installed copies reload`);
});
