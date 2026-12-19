'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const v2 = require('../electron/browser-bot-v2');

function mkStore() {
  const mem = new Map();
  const store = { set: (k, v) => mem.set(k, v), get: (k) => mem.get(k) || null };
  v2.setVaultCredential({ origin: 'https://portal.example.org', username: 'alice', password: 'pw-SECRET-1', store });
  return store;
}

test('origin decision: real tab URL only, http(s), exact scheme+host+port', () => {
  assert.equal(v2.decideVaultOrigin({ tabUrl: 'https://portal.example.org/x?y' }).origin, 'https://portal.example.org');
  for (const bad of ['', undefined, 'about:blank', 'file:///etc/hosts', 'javascript:1', 'chrome://x', 'not a url']) {
    const r = v2.decideVaultOrigin({ tabUrl: bad });
    assert.equal(r.ok, false); assert.equal(r.blocked, true);
  }
  // expectedOrigin is only an extra constraint
  assert.equal(v2.decideVaultOrigin({ tabUrl: 'https://a.test/', expectedOrigin: 'https://a.test' }).ok, true);
  assert.equal(v2.decideVaultOrigin({ tabUrl: 'https://a.test/', expectedOrigin: 'https://b.test' }).ok, false);
  assert.equal(v2.decideVaultOrigin({ tabUrl: 'https://a.test:8443/', expectedOrigin: 'https://a.test' }).ok, false);
  assert.equal(v2.decideVaultOrigin({ tabUrl: 'http://a.test/', expectedOrigin: 'https://a.test' }).ok, false);
});

test('vaultAutofill ignores a caller pageUrl and refuses without a real tab URL', async () => {
  const store = mkStore();
  let called = false;
  const r = await v2.vaultAutofill({ pageUrl: 'https://portal.example.org/', expectedOrigin: 'https://portal.example.org', store, injectFn: async () => { called = true; return { applied: [] }; } });
  assert.equal(r.ok, false); assert.equal(called, false);
  const r2 = await v2.vaultAutofill({ tabUrl: 'https://portal.example.org.evil.test/', store, injectFn: async () => { called = true; return { applied: [] }; } });
  assert.equal(r2.ok, false); assert.equal(called, false); // no entry for the real origin
});

test('extension path: body pageUrl is ignored, a mismatching real tab URL refuses', async () => {
  const store = mkStore();
  const calls = [];
  const mk = (href) => async (tool, args) => {
    calls.push(args.code);
    if (args.code === 'location.href') return { result: href };
    return { result: JSON.stringify({ ok: true, applied: ['username', 'password'] }) };
  };
  // evil tab; caller claims the good page URL (ignored) and the good expected origin
  let r = await v2.vaultAutofillViaTool({ callTool: mk('https://evil.example.net/phish'), expectedOrigin: 'https://portal.example.org', store, pageUrl: 'https://portal.example.org/' });
  assert.equal(r.ok, false); assert.equal(r.blocked, true);
  assert.equal(calls.length, 1, 'no fill script ran');
  // good tab
  calls.length = 0;
  r = await v2.vaultAutofillViaTool({ callTool: mk('https://portal.example.org/login'), store });
  assert.equal(r.ok, true);
  assert.deepEqual(r.filledFields, ['username', 'password']);
  assert.equal(calls.length, 2, 'one URL read and ONE fill script');
  assert.ok(calls[1].includes('location.origin !== EXPECTED'));
  assert.ok(!JSON.stringify(r).includes('pw-SECRET-1'));
  // caller expectation that differs from the real tab
  r = await v2.vaultAutofillViaTool({ callTool: mk('https://portal.example.org/'), expectedOrigin: 'https://other.test', store });
  assert.equal(r.blocked, true);
  // tab URL unreadable / non-http
  r = await v2.vaultAutofillViaTool({ callTool: async () => ({ result: 'chrome://settings' }), store });
  assert.equal(r.ok, false);
  r = await v2.vaultAutofillViaTool({ callTool: async () => { throw new Error('no ext'); }, store });
  assert.equal(r.ok, false);
});

test('in-app path: origin from getURL(), empty URL refuses', async () => {
  const store = mkStore();
  let ran = 0;
  const executeJS = async () => { ran++; return { ok: true, result: JSON.stringify({ ok: true, applied: ['password'] }) }; };
  assert.equal((await v2.vaultAutofillInApp({ getURL: () => '', executeJS, store })).ok, false);
  assert.equal((await v2.vaultAutofillInApp({ getURL: () => 'https://x.test/', executeJS, expectedOrigin: 'https://portal.example.org', store })).ok, false);
  assert.equal(ran, 0);
  const ok = await v2.vaultAutofillInApp({ getURL: () => 'https://portal.example.org/', executeJS, store });
  assert.equal(ok.ok, true); assert.equal(ran, 1);
});

test('fill script text has the origin, top-frame and type checks', () => {
  const code = v2.buildVaultFillScript('https://portal.example.org', [{ field: 'password', selector: '#p', value: 'v' }]);
  assert.match(code, /location\.origin !== EXPECTED/);
  assert.match(code, /window\.top !== window\.self/);
  assert.match(code, /t !== 'password'/);
  assert.match(code, /tagName !== 'INPUT'/);
  assert.match(code, /data-akron-vault/);
  assert.doesNotThrow(() => new vm.Script(code));
});

// Run the generated script against a tiny fake DOM.
function runScript(code, { origin, top = true, els }) {
  const events = [];
  class Ev { constructor(t) { this.type = t; } }
  const proto = { _v: '' };
  Object.defineProperty(proto, 'value', { set(v) { this._v = v; }, get() { return this._v; }, configurable: true });
  const win = { Event: Ev, HTMLInputElement: function () {} };
  win.HTMLInputElement.prototype = proto;
  win.top = top ? win : {}; win.self = win;
  const mkEl = (o) => Object.assign(Object.create(proto), { tagName: 'INPUT', type: 'text', disabled: false, readOnly: false, attrs: {}, focus() {}, dispatchEvent(e) { events.push(e.type); }, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return (this.a && this.a[k]) || null; }, maxLength: -1 }, o);
  const dom = {}; for (const [sel, o] of Object.entries(els)) dom[sel] = mkEl(o);
  const ctx = { window: win, location: { origin }, document: { querySelector: (s) => dom[s] || null, querySelectorAll: (s) => (dom[s] ? [dom[s]] : []) }, Event: Ev, HTMLInputElement: win.HTMLInputElement, Object, JSON, String, Array };
  const out = JSON.parse(vm.runInNewContext(code, ctx));
  return { out, dom, events };
}

test('fill script: wrong origin or subframe fills nothing; type rules enforced; marks filled fields', () => {
  const items = [
    { field: 'username', selector: '#u', value: 'alice' },
    { field: 'password', selector: '#p', value: 'pw' },
    { field: 'totp', selector: '#t', value: '123456' },
  ];
  const code = v2.buildVaultFillScript('https://portal.example.org', items);
  const mkEls = () => ({ '#u': { type: 'email' }, '#p': { type: 'password' }, '#t': { type: 'text', maxLength: 6, a: { name: 'otp' } } });
  let r = runScript(code, { origin: 'https://evil.test', els: mkEls() });
  assert.equal(r.out.ok, false); assert.equal(r.dom['#p'].value, '');
  r = runScript(code, { origin: 'https://portal.example.org', top: false, els: mkEls() });
  assert.equal(r.out.ok, false); assert.equal(r.dom['#p'].value, '');
  r = runScript(code, { origin: 'https://portal.example.org', els: mkEls() });
  assert.deepEqual(r.out.applied, ['username', 'password', 'totp']);
  assert.equal(r.dom['#p'].value, 'pw');
  assert.ok(r.events.includes('input') && r.events.includes('change'));
  assert.equal(r.dom['#p'].attrs['data-akron-vault'], '1');
  // password into a plain text input / textarea / contenteditable is refused
  r = runScript(code, { origin: 'https://portal.example.org', els: { '#u': { type: 'email' }, '#p': { type: 'text' }, '#t': { tagName: 'DIV', a: { name: 'otp' } } } });
  assert.deepEqual(r.out.applied, ['username']);
  assert.equal(r.dom['#p'].value, '');
  r = runScript(code, { origin: 'https://portal.example.org', els: { '#u': { tagName: 'TEXTAREA' }, '#p': { type: 'password', disabled: true }, '#t': { type: 'password' } } });
  assert.deepEqual(r.out.applied, []);
});

test('snapshots redact password and vault-filled values fully, any length', () => {
  const long = 'x'.repeat(200);
  const snap = v2.buildCompactAxSnapshot([
    { role: 'textbox', tag: 'input', type: 'password', value: long, name: 'Password' },
    { role: 'textbox', tag: 'input', type: 'text', value: 'filled-by-vault', secret: true, name: 'User' },
    { role: 'textbox', tag: 'input', type: 'text', value: 'hello', name: 'Q' },
  ], { url: 'https://a.test/' });
  assert.ok(!snap.snapshotText.includes('xxxx'));
  assert.ok(!snap.snapshotText.includes('filled-by-vault'));
  assert.ok(!JSON.stringify(snap.refs).includes('xxxx'));
  assert.ok(snap.snapshotText.includes('"hello"'));
  const script = v2.buildAxCollectScript({});
  assert.match(script, /data-akron-vault/);
  assert.match(script, /type === 'password'/);
});
