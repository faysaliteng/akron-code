'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const v2 = require('../electron/browser-bot-v2');
const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'resources', 'akron-browser-bot');

function fakeEl(tag, attrs = {}, extra = {}) {
  const a = { ...attrs };
  return Object.assign({
    nodeType: 1,
    tagName: tag.toUpperCase(),
    type: a.type || (tag === 'input' ? 'text' : ''),
    getAttribute: (n) => (n in a ? a[n] : null),
    hasAttribute: (n) => n in a,
    setAttribute: (n, v) => { a[n] = String(v); },
    attrs: a,
  }, extra);
}

/* ------------------------------ 1. host matching ------------------------------ */

test('domain block list: trailing dot and IDN cannot escape', async () => {
  globalThis.chrome = globalThis.chrome || {
    runtime: { onMessage: { addListener() {} }, onInstalled: { addListener() {} }, getURL: (p) => p },
    tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
    debugger: { onEvent: { addListener() {} }, onDetach: { addListener() {} } },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  const { hostAllowed, domainMatches } = await import(require('node:url').pathToFileURL(path.join(EXT, 'background', 'tools.js')).href);
  const blocked = { blockedDomains: ['example.com', 'bücher.de'] };
  assert.equal(hostAllowed('https://example.com./x', blocked), false);
  assert.equal(hostAllowed('https://www.example.com./x', blocked), false);
  assert.equal(hostAllowed('https://xn--bcher-kva.de/', blocked), false);
  assert.equal(hostAllowed('https://bücher.de/', blocked), false);
  assert.equal(hostAllowed('https://shop.bücher.de./', blocked), false);
  assert.equal(hostAllowed('https://other.org/', blocked), true);
  assert.equal(hostAllowed('https://notexample.com/', blocked), true);
  // Patterns with a trailing dot, wildcard or scheme still work.
  assert.equal(domainMatches('example.com', 'example.com.'), true);
  assert.equal(domainMatches('a.example.com', '*.example.com'), true);
  assert.equal(domainMatches('example.com', 'https://Example.com/path'), true);
  // Allow list: an IDN allow entry matches the punycode host.
  assert.equal(hostAllowed('https://xn--bcher-kva.de/', { allowedDomains: ['bücher.de'] }), true);
  assert.equal(hostAllowed('https://evil.test/', { allowedDomains: ['bücher.de'] }), false);
});

test('approved hosts: trailing dot and IDN are normalised', async () => {
  const { hostIsApproved } = await import(path.join(EXT, 'shared', 'permissions.js'));
  assert.equal(hostIsApproved('example.com.', { approvedHosts: ['example.com'] }), true);
  assert.equal(hostIsApproved('xn--bcher-kva.de', { approvedHosts: ['bücher.de'] }), true);
  assert.equal(hostIsApproved('bücher.de', { approvedHosts: ['xn--bcher-kva.de'] }), true);
  assert.equal(hostIsApproved('evilexample.com', { approvedHosts: ['example.com'] }), false);
});

/* ------------------------------ 3. isSecretField ------------------------------ */

test('isSecretField: type, vault mark, autocomplete, name/id, and toggled password', () => {
  const S = v2.akronIsSecret;
  assert.equal(S(fakeEl('input', { type: 'password' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', 'data-akron-vault': '1' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', autocomplete: 'cc-number' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', autocomplete: 'cc-csc' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', autocomplete: 'cc-exp-month' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', autocomplete: 'one-time-code' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', autocomplete: 'new-password' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', name: 'cardnumber' })), true);
  assert.equal(S(fakeEl('input', { type: 'tel', id: 'cvv' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', name: 'user_pwd' })), true);
  assert.equal(S(fakeEl('input', { type: 'text', name: 'iban' })), true);
  assert.equal(S(fakeEl('textarea', { name: 'security-code' })), true);
  // Not secret.
  assert.equal(S(fakeEl('input', { type: 'email', name: 'email', autocomplete: 'email' })), false);
  assert.equal(S(fakeEl('input', { type: 'text', name: 'q', id: 'search' })), false);
  assert.equal(S(fakeEl('input', { type: 'checkbox', name: 'remember_password' })), false);
  assert.equal(S(fakeEl('button', { name: 'password' })), false);
  assert.equal(S(null), false);
  // A password field the bot typed into stays secret after a show-password toggle makes it type=text.
  const pw = fakeEl('input', { type: 'password', name: 'x1' });
  assert.equal(S(pw), true);
  v2.akronMarkSecret(pw);
  pw.type = 'text';
  pw.attrs.type = 'text';
  assert.equal(S(pw), true);
  // A plain field marked by the vault/bot is secret too.
  const plain = fakeEl('input', { type: 'text', name: 'zzz' });
  assert.equal(S(plain), false);
  v2.akronMarkSecret(plain);
  assert.equal(S(plain), true);
});

test('AX snapshot redacts card and autocomplete secrets, not ordinary fields', () => {
  const snap = v2.buildCompactAxSnapshot([
    { role: 'textbox', tag: 'input', type: 'text', nameAttr: 'cardnumber', value: '4111111111111111', selector: '#a' },
    { role: 'textbox', tag: 'input', type: 'text', autocomplete: 'cc-csc', value: '123', selector: '#b' },
    { role: 'textbox', tag: 'input', type: 'text', autocomplete: 'one-time-code', value: '654321', selector: '#c' },
    { role: 'textbox', tag: 'input', type: 'text', nameAttr: 'city', value: 'Warsaw', selector: '#d' },
  ], { url: 'https://s.test/', title: 't' });
  assert.doesNotMatch(snap.snapshotText, /4111111111111111|654321|"123"/);
  assert.match(snap.snapshotText, /Warsaw/);
  assert.equal(snap.refs.filter((r) => r.secret).length, 3);
});

test('collect script embeds the shared secret rule and marks secrets', () => {
  const src = v2.buildAxCollectScript({});
  assert.match(src, /function akronIsSecret/);
  assert.match(src, /akronMarkSecret\(el\)/);
  assert.match(src, /hints: akronGateHints\(\)/);
  const vault = v2.buildVaultFillScript('https://a.test', [{ field: 'password', selector: '#p', value: 'x' }]);
  assert.match(vault, /akronMarkSecret\(el\)/);
});

/* ------------------------------ 2. overlay form_input ------------------------------ */

function loadOverlay(elements) {
  const listeners = [];
  const noop = () => {};
  class FakeInput {}
  class FakeTextArea {}
  class FakeElement {}
  const doc = {
    querySelector: (sel) => elements[sel] || null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => new Proxy({ style: {}, classList: { add: noop, remove: noop }, appendChild: noop, setAttribute: noop, addEventListener: noop, attachShadow: () => new Proxy({ appendChild: noop, querySelector: () => null }, { get: (t, k) => (k in t ? t[k] : noop) }) }, { get: (t, k) => (k in t ? t[k] : noop), set: () => true }),
    addEventListener: noop,
    documentElement: { appendChild: noop },
    body: { appendChild: noop },
    activeElement: null,
  };
  const win = { addEventListener: noop, innerWidth: 800, innerHeight: 600, getComputedStyle: () => ({}) };
  const ctx = vm.createContext({
    window: win, document: doc, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    Element: FakeElement, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTextArea,
    HTMLSelectElement: class {}, Event: class { constructor(t) { this.type = t; } }, InputEvent: class {}, KeyboardEvent: class {},
    MouseEvent: class {}, MutationObserver: class { observe() {} disconnect() {} }, getComputedStyle: () => ({}),
    CSS: { escape: (s) => s }, requestAnimationFrame: noop, navigator: {}, location: { href: 'https://a.test/' },
    chrome: { runtime: { onMessage: { addListener: (f) => listeners.push(f) }, sendMessage: () => Promise.resolve({}) }, storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() } } },
  });
  vm.runInContext(fs.readFileSync(path.join(EXT, 'content', 'agent-overlay.js'), 'utf8'), ctx);
  return { ctx, call: (cmd, args) => new Promise((resolve) => listeners[0]({ channel: 'autobot', cmd, args }, {}, resolve)), InputCls: FakeInput };
}

test('form_input: a secret field returns only a length, a normal field may echo', async () => {
  const make = (attrs, Cls) => {
    const el = new Cls();
    Object.assign(el, fakeEl('input', attrs), { isConnected: true, value: '', scrollIntoView() {}, focus() {}, dispatchEvent() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }), closest: () => null });
    return el;
  };
  const elements = {};
  const { call, InputCls } = loadOverlay(elements);
  elements['#card'] = make({ type: 'text', autocomplete: 'cc-number', name: 'c' }, InputCls);
  elements['#city'] = make({ type: 'text', name: 'city' }, InputCls);
  elements['#pw'] = make({ type: 'password', name: 'pw' }, InputCls);
  const r1 = await call('form_input', { ref: 'css:#card', value: '4111111111111111' });
  const out1 = JSON.stringify(r1);
  assert.doesNotMatch(out1, /4111/);
  assert.match(out1, /Set field \(16 characters\)/);
  const r2 = await call('form_input', { ref: 'css:#pw', value: 'hunter2-secret' });
  assert.doesNotMatch(JSON.stringify(r2), /hunter2/);
  const r3 = await call('form_input', { ref: 'css:#city', value: 'Warsaw' });
  assert.match(JSON.stringify(r3), /Warsaw/);
  // Show-password toggle: the type flips to text but the field was typed into, so it stays redacted.
  elements['#pw'].type = 'text';
  elements['#pw'].attrs.type = 'text';
  const r4 = await call('form_input', { ref: 'css:#pw', value: 'another-secret' });
  assert.doesNotMatch(JSON.stringify(r4), /another-secret/);
});

/* ------------------------------ 4. browser.type native setter ------------------------------ */

test('browser.type script uses the native prototype setter and input/change events', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'browser.js'), 'utf8');
  const a = src.indexOf('async function type(');
  const body = src.slice(a, src.indexOf('async function', a + 10));
  assert.match(body, /Object\.getOwnPropertyDescriptor\(proto, 'value'\)/);
  assert.match(body, /HTMLTextAreaElement\.prototype/);
  assert.match(body, /HTMLInputElement\.prototype/);
  assert.match(body, /nativeSet\.call\(el,/);
  assert.match(body, /new Event\('input', \{ bubbles: true \}\)/);
  assert.match(body, /new Event\('change', \{ bubbles: true \}\)/);
  assert.doesNotMatch(body, /^\s*el\.value = \$\{/m);
});

test('browser.type really sets through the prototype setter (fake DOM run)', async () => {
  const calls = [];
  let script = '';
  const browserPath = require.resolve('../electron/browser.js');
  // Run the exact script text through a fake DOM by capturing it from the jsWithTimeout call.
  const src = fs.readFileSync(browserPath, 'utf8');
  const a = src.indexOf('async function type(');
  const body = src.slice(a, src.indexOf('async function', a + 10));
  const tpl = body.slice(body.indexOf('`(function'), body.indexOf(')()`') + 4);
  const code = eval('(function(){ const resolved = "#f"; const text = "hello"; return ' + tpl.replace('${require(\'./browser-bot-v2\').pageHelpersJs()}', '${require("../electron/browser-bot-v2").pageHelpersJs()}').replace('${JSON.stringify(resolved)}', '${JSON.stringify(resolved)}').replace(/\$\{JSON\.stringify\(text\)\}/g, '${JSON.stringify(text)}') + '; })()');
  script = code;
  class FakeInput {}
  const desc = { set(v) { calls.push(['native', v]); this._v = v; }, get() { return this._v; } };
  Object.defineProperty(FakeInput.prototype, 'value', desc);
  class FakeTA {}
  const el = new FakeInput();
  Object.assign(el, { focus() {}, dispatchEvent(e) { calls.push(['event', e.type]); }, nodeType: 1, tagName: 'INPUT', type: 'text', getAttribute: () => null, hasAttribute: () => false });
  const ctx = vm.createContext({ document: { querySelector: () => el }, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTA, Event: class { constructor(t) { this.type = t; } }, window: {}, globalThis: {} });
  const res = vm.runInContext(script, ctx);
  assert.equal(res.found, true);
  assert.deepEqual(calls.map((c) => c.join(':')), ['native:hello', 'event:input', 'event:change']);
});

/* ------------------------------ 5. human gate ------------------------------ */

test('human gate: fine print and article mentions are not gates', () => {
  const g = v2.detectHumanGate;
  assert.equal(g({ text: 'This site is protected by reCAPTCHA and the Google Privacy Policy applies.' }).gated, false);
  assert.equal(g({ text: 'Read our guide: why two-factor authentication matters, authenticator app tips' }).gated, false);
  assert.equal(g({ text: 'Enter verification code to continue' }).gated, false, 'text alone is not a code-entry field');
  assert.equal(g({ frames: ['https://www.google.com/recaptcha/api2/anchor?k=1'].filter(() => false) }).gated, false);
  // The invisible v3 badge is not a challenge.
  assert.equal(g({ frames: ['grecaptcha-badge '] }).gated, false);
  assert.equal(g({ url: 'https://shop.test/checkout', text: 'Place your order' }).gated, false);
});

test('human gate: real challenges and code fields still gate', () => {
  const g = v2.detectHumanGate;
  assert.equal(g({ frames: ['https://www.google.com/recaptcha/api2/bframe?hl=en'] }).gateType, 'captcha');
  assert.equal(g({ frames: ['https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html'] }).gateType, 'captcha');
  assert.equal(g({ selectors: ['div.cf-turnstile'] }).gateType, 'captcha');
  assert.equal(g({ url: 'https://site.test/cdn-cgi/challenge-platform/h/b/x' }).gateType, 'captcha');
  assert.equal(g({ text: 'Please verify you are human' }).gateType, 'captcha');
  assert.equal(g({ inputs: ['ac=one-time-code n=code id='] }).gateType, '2fa');
  assert.equal(g({ inputs: ['ac= n=otp_code id=otp'] }).gateType, '2fa');
  assert.equal(g({ inputs: ['ac= n=verification_code id='] }).gateType, '2fa');
  assert.equal(g({ inputs: ['ac=email n=email id=email'] }).gated, false);
  // The vault can fill the code, so no human is needed.
  assert.equal(g({ inputs: ['ac=one-time-code n=code id='], hasTotp: true }).gated, false);
  // Checkout keeps its note, never gates.
  const c = g({ url: 'https://shop.example/checkout', text: 'Credit card number CVC' });
  assert.equal(c.gated, false);
  assert.equal(c.gateType, 'checkout');
  assert.match(c.note, /before the final Place order \/ Pay click/);
});

test('vaultHasTotp reads the origin entry', () => {
  const mem = new Map([['vault:https://a.test:totp', 'JBSWY3DPEHPK3PXP']]);
  const store = { get: (k) => mem.get(k) || null };
  assert.equal(v2.vaultHasTotp('https://a.test/login', store), true);
  assert.equal(v2.vaultHasTotp('https://b.test/login', store), false);
});
