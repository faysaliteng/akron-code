'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const v2 = require('../electron/browser-bot-v2');
const ex = require('../electron/tools/browser-executors');

const A = 'https://a.example.test';
const B = 'https://b.example.test';
const PW_A = 'pw-A-Secret-111';
const PW_B = 'pw-B-Secret-222';

test.beforeEach(() => v2.forgetVaultFilled());

test('1: two origins keep their own values; scrub covers the union; script gate is per origin', () => {
  v2.rememberVaultFilled('app', A, PW_A);
  v2.rememberVaultFilled('app', B, PW_B);
  const out = String(v2.scrubVaultValues(`a=${PW_A} b=${PW_B}`, { key: 'app' }));
  assert.ok(!out.includes(PW_A) && !out.includes(PW_B), out);
  assert.equal(v2.vaultBucketLive('app', A), true);
  assert.equal(v2.vaultBucketLive('app', B), true);
  assert.equal(v2.vaultBucketLive('app', 'https://c.example.test'), false);
  // A's password to B's site is a leak, to A's own site it is not
  assert.equal(v2.urlLeaksVault(B + '/?q=' + encodeURIComponent(PW_A)), true);
  assert.equal(v2.urlLeaksVault(A + '/?q=' + encodeURIComponent(PW_A)), false);
});

test('2: entry lives while a tab is on its origin, goes when the last tab leaves; 24 h safety TTL, refreshed on use', () => {
  v2.rememberVaultFilled('app', A, PW_A);
  v2.rememberVaultFilled('app', B, PW_B);
  const realNow = Date.now;
  try {
    let t = realNow();
    Date.now = () => t;
    // way past the old 2 h TTL, tab on A still open: still protected
    t += 5 * 3600 * 1000;
    v2.noteVaultOpenTabs('app', [A + '/account']);
    assert.equal(v2.vaultBucketLive('app', A), true);
    assert.ok(!String(v2.scrubVaultValues(PW_A, { key: 'app' })).includes(PW_A));
    // B's tab closed: B is gone, A stays
    assert.equal(v2.vaultBucketLive('app', B), false);
    assert.equal(String(v2.scrubVaultValues(PW_B, { key: 'app' })), PW_B);
    // A navigated away
    v2.noteVaultOpenTabs('app', [B + '/home']);
    assert.equal(v2.vaultBucketLive('app', A), false);
    // unknown tab list: only the 24 h TTL applies, and use refreshes it
    v2.rememberVaultFilled('app', A, PW_A);
    v2.noteVaultOpenTabs('app', null);
    t += 20 * 3600 * 1000;
    assert.equal(v2.vaultBucketLive('app', A), true); // refreshes
    t += 20 * 3600 * 1000;
    assert.equal(v2.vaultBucketLive('app', A), true);
    t += 25 * 3600 * 1000;
    assert.equal(v2.vaultBucketLive('app', A), false);
  } finally { Date.now = realNow; }
});

test('2: executors refresh open tabs after a result (tab closed -> origin dropped)', () => {
  v2.rememberVaultFilled('app', A, PW_A);
  const realNow = Date.now;
  try {
    const t = realNow() + 10000;
    Date.now = () => t;
    ex.refreshAppOpenTabs(v2, { listTabs: () => ({ ok: true, tabs: [{ url: A + '/x' }] }) });
    assert.equal(v2.vaultBucketLive('app', A), true);
    ex.refreshAppOpenTabs(v2, { listTabs: () => ({ ok: true, tabs: [{ url: 'https://news.example.test/' }] }) });
    assert.equal(v2.vaultBucketLive('app', A), false);
  } finally { Date.now = realNow; }
});

// ---- fill script against a tiny fake DOM ----
function run(items, els) {
  const code = v2.buildVaultFillScript(A, items);
  const proto = { _v: '' };
  Object.defineProperty(proto, 'value', { set(v) { this._v = v; }, get() { return this._v; }, configurable: true });
  class Ev { constructor(t) { this.type = t; } }
  const win = { Event: Ev, HTMLInputElement: function () {} };
  win.HTMLInputElement.prototype = proto;
  win.top = win; win.self = win;
  const dom = {};
  for (const [sel, o] of Object.entries(els)) {
    dom[sel] = Object.assign(Object.create(proto), { tagName: 'INPUT', type: 'text', disabled: false, readOnly: false, maxLength: -1, focus() {}, dispatchEvent() {}, setAttribute() {}, getAttribute(k) { return (o.a && o.a[k]) || null; } }, o);
  }
  const ctx = { window: win, location: { origin: A }, document: { querySelector: (s) => dom[s] || null, querySelectorAll: (s) => (dom[s] ? [].concat(dom[s]) : []) }, Event: Ev, HTMLInputElement: win.HTMLInputElement, Object, JSON, String, Array, RegExp };
  return { out: JSON.parse(vm.runInNewContext(code, ctx)), dom };
}

test('3: totp target must look like a one-time-code field', () => {
  const item = [{ field: 'totp', selector: '#t', value: '123456' }];
  let r = run(item, { '#t': { type: 'text', a: { name: 'search' }, maxLength: 6 } });
  assert.deepEqual(r.out.applied, []); assert.deepEqual(r.out.refused, ['totp']); assert.equal(r.dom['#t'].value, '');
  r = run(item, { '#t': { a: { name: 'otp' }, maxLength: 100 } }); // right name, long free text
  assert.deepEqual(r.out.refused, ['totp']);
  r = run(item, { '#t': { a: { autocomplete: 'one-time-code' } } });
  assert.deepEqual(r.out.applied, ['totp']);
  r = run(item, { '#t': { a: { name: 'mfa_code' }, maxLength: 6 } });
  assert.deepEqual(r.out.applied, ['totp']);
  r = run(item, { '#t': { a: { 'aria-label': 'Verification code' }, a2: 1 } });
  assert.deepEqual(r.out.refused, ['totp'], 'no maxlength / numeric hint');
  r = run(item, { '#t': { a: { name: 'promo_otp_code' }, maxLength: 6 } });
  assert.deepEqual(r.out.refused, ['totp'], 'promo excluded');
});

test('3: username target must look like an email/username/login field', () => {
  const item = [{ field: 'username', selector: '#u', value: 'alice@example.test' }];
  let r = run(item, { '#u': { a: { name: 'q' } } });
  assert.deepEqual(r.out.refused, ['username']); assert.equal(r.dom['#u'].value, '');
  r = run(item, { '#u': { type: 'email' } });
  assert.deepEqual(r.out.applied, ['username']);
  r = run(item, { '#u': { a: { autocomplete: 'username' } } });
  assert.deepEqual(r.out.applied, ['username']);
  r = run(item, { '#u': { a: { id: 'login-name' } } });
  assert.deepEqual(r.out.applied, ['username']);
});

test('3: vaultAutofill reports a refused selector as an error and does not remember an unfilled value', async () => {
  const mem = new Map();
  const store = { set: (k, v) => mem.set(k, v), get: (k) => mem.get(k) || null };
  v2.setVaultCredential({ origin: A, username: 'alice@example.test', password: PW_A, store });
  const res = await v2.vaultAutofill({
    tabUrl: A + '/login', store, selectors: { username: '#search' }, registryKey: 'app',
    injectFn: async () => ({ applied: ['password'], refused: ['username'] }),
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.refused, ['username']);
  assert.match(res.error, /Refused/);
  assert.deepEqual(res.filledFields, ['password']);
  assert.ok(!JSON.stringify(res).includes(PW_A));
  assert.equal(v2.vaultBucketLive('app', A), true);
});

test('4: default totp selector no longer matches generic code fields', () => {
  let seen = null;
  const mem = new Map([[`vault:${A}:totp`, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ']]);
  const store = { get: (k) => mem.get(k) || null, set() {} };
  return v2.vaultAutofill({ tabUrl: A + '/', store, injectFn: async (as) => { seen = as; return { applied: [] }; } }).then(() => {
    const sel = seen.find((x) => x.field === 'totp').selector;
    assert.ok(!/input\[name\*="code" i\]/.test(sel), sel);
    assert.ok(/one-time-code/.test(sel) && /otp/.test(sel));
    for (const bad of ['promo', 'zip', 'postal']) assert.ok(!sel.includes(bad));
  });
});

test('5: normalizeOrigin needs a parseable http(s) origin; bare host gets https', () => {
  assert.equal(v2.normalizeOrigin('example.com'), 'https://example.com');
  assert.equal(v2.normalizeOrigin('Example.com:8443/path?x'), 'https://example.com:8443');
  assert.equal(v2.normalizeOrigin('http://a.test/x'), 'http://a.test');
  for (const bad of ['', 'javascript:1', 'ftp://a.test', 'file:///x', 'not a url', 'a', 'https://u:p@a.test', null, undefined]) assert.equal(v2.normalizeOrigin(bad), '', String(bad));
  const store = { set() {}, get() { return null; } };
  assert.equal(v2.setVaultCredential({ origin: 'example.com', password: 'x', store }).origin, 'https://example.com');
  assert.throws(() => v2.setVaultCredential({ origin: 'ftp://a.test', password: 'x', store }), /origin/);
  assert.throws(() => v2.setVaultCredential({ origin: 'nonsense', password: 'x', store }), /origin/);
});

test('6: deleteVaultCredential removes every vault:<origin>:* key and nothing of other origins', () => {
  const mem = new Map();
  const store = {
    set: (k, v) => mem.set(k, v), get: (k) => mem.get(k) || null,
    del: (k) => mem.delete(k), list: () => [...mem.keys()].map((name) => ({ name })),
  };
  v2.setVaultCredential({ origin: 'a.example.test', username: 'u@example.test', password: PW_A, totpSecret: 'ABC', store });
  v2.setVaultCredential({ origin: 'https://a.example.test:8443', password: 'other', store });
  mem.set('vault:https://a.example.test:card', 'extra');
  mem.set('unrelated', 'keep');
  v2.rememberVaultFilled('app', A, PW_A);
  const r = v2.deleteVaultCredential('https://a.example.test/login', { store });
  assert.equal(r.ok, true);
  assert.deepEqual([...mem.keys()].sort(), ['unrelated', 'vault:https://a.example.test:8443:password']);
  assert.equal(v2.vaultBucketLive('app', A), false);
  assert.equal(v2.deleteVaultCredential('nonsense', { store }).ok, false);
});
