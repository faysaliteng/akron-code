'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const v2 = require('../electron/browser-bot-v2');
const ROOT = path.join(__dirname, '..');

function fakeEl(tag, attrs = {}, extra = {}) {
  const a = { ...attrs };
  return Object.assign({
    nodeType: 1, tagName: tag.toUpperCase(), type: a.type || (tag === 'input' ? 'text' : ''),
    getAttribute: (n) => (n in a ? a[n] : null), hasAttribute: (n) => n in a,
  }, extra);
}

// Load electron/browser.js's `type` / `select` with the page script run against a fake DOM.
function loadFn(name, ctxFor) {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'browser.js'), 'utf8');
  const a = src.indexOf(`async function ${name}(`);
  const body = src.slice(a, src.indexOf('\nasync function', a + 10));
  const factory = new Function('ensureGuest', 'resolveRefSelector', 'jsWithTimeout', 'require', `${body}\n;return ${name};`);
  return factory(async () => ({}), (s) => s, async (g, code) => vm.runInContext(code, ctxFor.ctx), (p) => require(path.join(ROOT, 'electron', p)));
}

/* 1. card form is not a 2FA gate */
test('checkout card form with cc-csc / securityCode is not gated', () => {
  const r = v2.detectHumanGate({ url: 'https://shop.example/checkout', inputs: ['ac=cc-csc n=securityCode id=cvv', 'ac=cc-number n=cardnumber id='] });
  assert.equal(r.gated, false);
  assert.equal(r.gateType, 'checkout');
  const r2 = v2.detectHumanGate({ url: 'https://shop.example/checkout', inputs: ['ac= n=securityCode id='] });
  assert.equal(r2.gated, false);
});
test('real 2FA fields still gate', () => {
  assert.equal(v2.detectHumanGate({ url: 'https://a.example/login', inputs: ['ac=one-time-code n=otp id='] }).gateType, '2fa');
  assert.equal(v2.detectHumanGate({ url: 'https://a.example/login', inputs: ['ac= n=verification_code id='] }).gateType, '2fa');
});

/* 2. secret rule is token anchored */
test('akronIsSecret: passport/passenger/bypass/compass are not secret, password forms are', () => {
  for (const n of ['passport_number', 'passenger-name', 'bypass', 'compass', 'passenger']) {
    assert.equal(v2.akronIsSecret(fakeEl('input', { name: n })), false, n);
  }
  for (const n of ['password', 'user_password', 'newPassword', 'pass', 'user-pass', 'userPass', 'pwd', 'passwd', 'cardnumber', 'cvv', 'securityCode', 'iban']) {
    assert.equal(v2.akronIsSecret(fakeEl('input', { name: n })), true, n);
  }
  assert.equal(v2.akronIsSecret(fakeEl('input', { type: 'password' })), true);
  for (const ac of ['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp']) {
    assert.equal(v2.akronIsSecret(fakeEl('input', { autocomplete: ac })), true, ac);
  }
  assert.equal(v2.akronIsSecret(fakeEl('input', { 'aria-label': 'Password' })), true);
});
test('snapshot keeps passport value visible, password redacted', () => {
  const s = v2.buildCompactAxSnapshot([
    { tag: 'input', type: 'text', nameAttr: 'passport_number', name: 'Passport', value: 'X123' },
    { tag: 'input', type: 'text', nameAttr: 'user_password', name: 'Pw', value: 'hunter2' },
  ]);
  const txt = JSON.stringify(s);
  assert.match(txt, /X123/);
  assert.doesNotMatch(txt, /hunter2/);
});
test('three copies of the secret rule agree', () => {
  const src = fs.readFileSync(path.join(ROOT, 'resources/akron-browser-bot/content/agent-overlay.js'), 'utf8');
  const a = src.indexOf('function isSecretField(el)');
  const body = src.slice(a, src.indexOf('function markSecret', a));
  const isSecretField = new Function('secretFields', body + '; return isSecretField;')(new WeakSet());
  const names = ['passport_number', 'passenger-name', 'bypass', 'compass', 'password', 'user_password', 'newPassword', 'pwd', 'cardnumber', 'cvv', 'username'];
  for (const n of names) {
    const el = fakeEl('input', { name: n });
    assert.equal(isSecretField(el), v2.akronIsSecret(el), n);
    assert.equal(v2.akronIsSecret(el), v2.buildCompactAxSnapshot([{ tag: 'input', type: 'text', nameAttr: n, value: 'v' }]).refs[0].secret, n);
  }
});

/* 3. select */
function selectCtx(options, el) {
  const e = Object.assign(fakeEl('select', {}, {
    options, selectedIndex: 0, value: options[0] && options[0].value, dispatchEvent() {},
  }), el);
  const ctx = vm.createContext({ document: { querySelector: () => e }, Event: class { constructor(t) { this.type = t; } }, window: {}, globalThis: {} });
  return { ctx, e };
}
const opts = (list) => list.map(([text, value]) => ({ text, value }));
test('select: no match reports options and does not move selection', async () => {
  const c = selectCtx(opts([['Jan', '01'], ['Feb', '02'], ['Mar', '03']]));
  const r = await loadFn('select', c)('#m', 'Dec');
  assert.equal(r.found, true);
  assert.equal(r.matched, false);
  assert.deepEqual(Array.from(r.options), ['Jan', 'Feb', 'Mar']);
  assert.equal(c.e.selectedIndex, 0);
});
test('select: exact, case-insensitive, unique substring, numeric index', async () => {
  const mk = () => selectCtx(opts([['January', '01'], ['February', '02'], ['March', '03'], ['May', '05']]));
  let c = mk(); let r = await loadFn('select', c)('#m', '02'); assert.equal(r.value, '02');
  c = mk(); r = await loadFn('select', c)('#m', 'march'); assert.equal(r.value, '03');
  c = mk(); r = await loadFn('select', c)('#m', 'febr'); assert.equal(r.value, '02');
  c = mk(); r = await loadFn('select', c)('#m', 'ma'); assert.equal(r.matched, false); // ambiguous
  c = mk(); r = await loadFn('select', c)('#m', '3'); assert.equal(r.value, '05'); // index 3
  c = mk(); r = await loadFn('select', c)('#m', '9'); assert.equal(r.matched, false); // out of range
});
test('select: value equal to a text beats index fallback', async () => {
  const c = selectCtx(opts([['x', 'a'], ['y', 'b'], ['1', 'z']]));
  const r = await loadFn('select', c)('#m', '1');
  assert.equal(r.value, 'z');
});
test('executor reports options on a missed select and unsupported type', async () => {
  const browser = require('../electron/browser');
  const orig = { select: browser.select, type: browser.type };
  browser.select = async () => ({ ok: true, found: true, matched: false, options: ['Jan', 'Feb'] });
  browser.type = async () => ({ ok: true, found: true, unsupported: true, tag: 'DIV' });
  try {
    const table = require('../electron/tools/browser-executors')({ truncate: (x) => x });
    const m = await table.browser_select({ selector: '#m', value: 'Dec' });
    assert.match(m, /no option matches "Dec"/);
    assert.match(m, /Jan \| Feb/);
    const t = await table.browser_type({ selector: '#d', text: 'hi' });
    assert.match(t, /not a text field/);
  } finally { Object.assign(browser, orig); }
});

/* 4. type */
function typeCtx(el, extraDoc = {}) {
  const events = [];
  el.dispatchEvent = (e) => events.push(e);
  const ctx = vm.createContext({
    document: Object.assign({ querySelector: () => el }, extraDoc),
    HTMLInputElement: class {}, HTMLTextAreaElement: class {},
    Event: class { constructor(t) { this.type = t; } },
    InputEvent: class { constructor(t, o) { this.type = t; Object.assign(this, o); } },
    window: {}, globalThis: {},
  });
  return { ctx, events };
}
test('type: contenteditable gets inserted text and an InputEvent', async () => {
  const el = fakeEl('div', {}, { isContentEditable: true, textContent: '', focus() {} });
  const c = typeCtx(el, { execCommand: (cmd, ui, t) => { el.textContent += t; return true; } });
  const r = await loadFn('type', c)('#d', 'hello');
  assert.equal(r.found, true);
  assert.equal(r.unsupported, undefined);
  assert.equal(el.textContent, 'hello');
  const ev = c.events.find((e) => e.type === 'input');
  assert.equal(ev.inputType, 'insertText');
  assert.equal(ev.data, 'hello');
});
test('type: execCommand that does nothing falls back to textContent', async () => {
  const el = fakeEl('div', {}, { isContentEditable: true, textContent: '', focus() {} });
  const c = typeCtx(el, { execCommand: () => false });
  await loadFn('type', c)('#d', 'abc');
  assert.equal(el.textContent, 'abc');
});
test('type: a non-editable element is an error, not "Typed"', async () => {
  const el = fakeEl('div', {}, { isContentEditable: false, focus() {} });
  const c = typeCtx(el);
  const r = await loadFn('type', c)('#d', 'abc');
  assert.equal(r.unsupported, true);
  assert.equal(r.tag, 'DIV');
  assert.equal(el.value, undefined);
});
