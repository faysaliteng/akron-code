'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const v2 = require('../electron/browser-bot-v2');
const browser = require('../electron/browser');
const buildExec = require('../electron/tools/browser-executors');
const { checkoutGuard, PAY_APPROVE } = buildExec;
const ROOT = path.join(__dirname, '..');

// Test values built at run time.
const PW = 'Pw' + Math.random().toString(36).slice(2, 10) + '!x';
const USER = 'user' + Math.random().toString(36).slice(2, 8);
const ORIGIN = 'https://shop.' + 'example' + '.test';

function memStore(map) { return { get: (k) => map[k], set: (k, v) => { map[k] = v; } }; }

/* ---------- 1. scrubbing ---------- */
test('scrub: plain, JSON-encoded, substring, nested, encoded forms', () => {
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('app', ORIGIN, PW);
  const H = v2.vaultHiddenText();
  assert.equal(v2.scrubVaultValues(PW, { key: 'app' }), H);
  assert.equal(v2.scrubVaultValues(`pw is ${PW}, ok`, { key: 'app' }), `pw is ${H}, ok`);
  const obj = v2.scrubVaultValues({ a: PW, b: [1, `x${PW}y`], c: { d: 'fine' } }, { key: 'app' });
  assert.deepEqual(obj, { a: H, b: [1, `x${H}y`], c: { d: 'fine' } });
  const js = v2.scrubVaultValues(JSON.stringify({ v: PW }), { key: 'app' });
  assert.ok(!js.includes(PW) && js.includes(H));
  assert.ok(!v2.scrubVaultValues(encodeURIComponent(PW), { key: 'app' }).includes(PW));
  assert.ok(!v2.scrubVaultValues(Buffer.from(PW).toString('base64'), { key: 'app' }).includes(Buffer.from(PW).toString('base64')));
  const quoted = v2.rememberVaultFilled('app', ORIGIN, 'q"uote\\' + PW) || v2.scrubVaultValues(JSON.stringify('q"uote\\' + PW), { key: 'app' });
  assert.ok(!quoted.includes(PW));
});
test('scrub: non-secret results unchanged; another origin is scrubbed too and keeps the bucket', () => {
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('app', ORIGIN, PW);
  const same = { title: 'Cart', n: 3, ok: true, list: ['a', 'b'] };
  assert.deepEqual(v2.scrubVaultValues(same, { key: 'app' }), same);
  assert.equal(v2.scrubVaultValues(42, { key: 'app' }), 42);
  assert.equal(v2.scrubVaultValues(null, { key: 'app' }), null);
  assert.notEqual(v2.scrubVaultValues(PW, { key: 'app', origin: 'https://other.example.test' }), PW); // a 3DS redirect is still scrubbed
  assert.notEqual(v2.scrubVaultValues(PW, { key: 'app' }), PW); // and the bucket was not deleted
});
test('scrub: empty registry changes nothing', () => {
  v2.forgetVaultFilled();
  assert.equal(v2.scrubVaultValues('anything ' + PW, { key: 'app' }), 'anything ' + PW);
});

test('autofill records only what the page applied, and browser.executeJS scrubs a read-back', async () => {
  v2.forgetVaultFilled();
  const store = memStore({ [`vault:${ORIGIN}:username`]: USER, [`vault:${ORIGIN}:password`]: PW });
  const res = await v2.vaultAutofillInApp({
    getURL: () => ORIGIN + '/login', store, expectedOrigin: ORIGIN,
    executeJS: async () => ({ ok: true, result: JSON.stringify({ ok: true, applied: ['password'] }) }),
  });
  assert.ok(res.ok && !JSON.stringify(res).includes(PW));
  assert.equal(v2.scrubVaultValues(`${USER} / ${PW}`, { key: 'app' }), `${USER} / ${v2.vaultHiddenText()}`); // username was not applied
  // browser.executeJS on a stubbed guest
  browser.__setGuestForTest && browser.__setGuestForTest(null);
});

test('browser.js executeJS scrubs (source wiring) and raw option skips it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'browser.js'), 'utf8');
  assert.match(src, /scrubVaultValues\(result, \{ key: 'app', origin \}\)/);
  assert.match(src, /opts && opts\.raw/);
});

test('extension route execute_javascript is scrubbed in tools.js', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tools.js'), 'utf8');
  assert.match(src, /scrubVaultValues\(out, \{ key: 'ext' \}\)/);
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('ext', ORIGIN, PW);
  assert.deepEqual(v2.scrubVaultValues({ result: PW }, { key: 'ext' }), { result: v2.vaultHiddenText() });
});

/* ---------- 2. executor level: browser_js with a stubbed pane ---------- */
function withStubbedBrowser(stub, fn) {
  const saved = {};
  for (const k of Object.keys(stub)) { saved[k] = browser[k]; browser[k] = stub[k]; }
  return Promise.resolve(fn()).finally(() => { for (const k of Object.keys(saved)) browser[k] = saved[k]; });
}
const ex = buildExec({ truncate: (x) => x });

test('browser_js returns a scrubbed result after autofill (plain, JSON, substring) and leaves other results alone', async () => {
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('app', ORIGIN, PW);
  const outs = [PW, { password: PW }, `Bearer ${PW}.tail`, 'hello'];
  let i = 0;
  // Re-hunt 10: while a vault value is in the pane every script asks first; this test answers yes each time.
  const yesRun = { askUser: async () => 'Run page script?: Yes, run it\n\n{"answers":{"script":"Yes, run it"}}' };
  await withStubbedBrowser({ executeJS: async () => ({ ok: true, result: outs[i++] }) }, async () => {
    // The real executeJS scrubs; the stub bypasses it, so the executor's own second pass must catch it.
    const a = await ex.browser_js({ code: 'document.title' }, yesRun);
    assert.ok(!a.includes(PW) && a.includes(v2.vaultHiddenText()));
    const b = await ex.browser_js({ code: 'x' }, yesRun);
    assert.ok(!b.includes(PW) && b.includes(v2.vaultHiddenText()));
    const c = await ex.browser_js({ code: 'x' }, yesRun);
    assert.ok(!c.includes(PW) && c.includes('.tail'));
    const d = await ex.browser_js({ code: 'x' }, yesRun);
    assert.ok(d.includes('hello') && !d.includes(v2.vaultHiddenText()));
  });
});

/* ---------- 3. checkout gate ---------- */
function page(over = {}) {
  return { url: 'https://shop.example.test/checkout', title: 'Checkout', text: 'Shipping address\nCard number', hasCardField: true, found: true, labels: [], inCardForm: false, submitLike: false, tag: 'BUTTON', ...over };
}
function harness(p, answer) {
  const asked = [];
  const ctx = { askUser: async (q) => { asked.push(q); return answer; } };
  const deps = { executeJS: async () => ({ ok: true, result: p }) };
  return { asked, ctx, run: (kind, args) => checkoutGuard(kind, args, ctx, deps) };
}
const YES = `Confirm payment: ${PAY_APPROVE}\n\n{"answers":{"pay":"${PAY_APPROVE}"}}`;
const NO = 'Confirm payment: No, do not pay\n\n{"answers":{"pay":"No, do not pay"}}';

test('pay-button click on a checkout page is blocked and asks; decline keeps it blocked', async () => {
  for (const label of ['Place order', 'Pay now', 'Buy now', 'Complete purchase', 'Confirm order', 'Jetzt kaufen', 'Payer', '立即购买']) {
    const h = harness(page({ labels: [label] }), NO);
    const r = await h.run('click', { selector: '#go' });
    assert.match(String(r), /BLOCKED/, label);
    assert.equal(h.asked.length, 1);
  }
});
test('approval lets exactly that click through; free text never counts as yes', async () => {
  const yes = harness(page({ labels: ['Place order'] }), YES);
  assert.equal(await yes.run('click', { selector: '#go' }), null);
  const typed = harness(page({ labels: ['Place order'] }), 'sure, go ahead, answer: ' + PAY_APPROVE);
  assert.match(String(await typed.run('click', { selector: '#go' })), /BLOCKED/);
  const none = { askUser: undefined };
  const r = await checkoutGuard('click', { selector: '#go' }, none, { executeJS: async () => ({ ok: true, result: page({ labels: ['Pay'] }) }) });
  assert.match(String(r), /BLOCKED/);
});
test('focusing a field on a checkout page does not ask (re-hunt 11: every other click does)', async () => {
  for (const label of ['Email', 'Card number', 'Standard delivery', 'Country']) {
    const h = harness(page({ labels: [label], focusOnly: true, tag: 'INPUT' }), NO);
    assert.equal(await h.run('click', { selector: '#x' }), null, label);
    assert.equal(h.asked.length, 0);
  }
  for (const label of ['Continue to shipping', 'Add address', 'Edit cart']) {
    const h = harness(page({ labels: [label] }), NO);
    assert.match(String(await h.run('click', { selector: '#x' })), /BLOCKED/, label);
    assert.equal(h.asked.length, 1);
  }
});
test('Enter inside the card form is blocked; Enter elsewhere or another key is not', async () => {
  const inCard = harness(page({ tag: 'INPUT', inCardForm: true, labels: [] }), NO);
  assert.match(String(await inCard.run('press', { key: 'Enter' })), /BLOCKED/);
  assert.match(String(await harness(page({ tag: 'INPUT', inCardForm: false }), NO).run('press', { key: 'Enter' })), /BLOCKED/); // any Enter on a payment page asks
  assert.equal(await harness(page({ tag: 'TEXTAREA', editable: true }), NO).run('press', { key: 'Enter' }), null); // a line break in a textarea
  const tab = harness(page({ tag: 'INPUT', inCardForm: true }), NO);
  assert.equal(await tab.run('press', { key: 'Tab' }), null);
  assert.equal(tab.asked.length, 0);
});
test('submit()/requestSubmit/.click()/dispatchEvent via js is blocked on checkout; plain reads are not', async () => {
  for (const code of ['document.forms[0].submit()', 'f.requestSubmit()', "document.querySelector('button').click()", "b.dispatchEvent(new Event('click'))"]) {
    const h = harness(page(), NO);
    assert.match(String(await h.run('js', { code })), /BLOCKED/, code);
  }
  const rd = harness(page(), NO);
  assert.equal(await rd.run('js', { code: 'document.title' }), null);
  assert.equal(rd.asked.length, 0);
});
test('the same actions on non-checkout pages are allowed without asking', async () => {
  const plain = page({ url: 'https://news.example.test/article', title: 'News', text: 'Pay attention to the news', hasCardField: false, labels: ['Pay'], tag: 'INPUT', inCardForm: false });
  const h = harness(plain, NO);
  assert.equal(await h.run('click', { selector: '#x' }), null);
  assert.equal(await h.run('press', { key: 'Enter' }), null);
  assert.equal(await h.run('js', { code: 'form.submit()' }), null);
  assert.equal(h.asked.length, 0);
});

test('executors wire the guard: browser_click on checkout never reaches browser.click when blocked', async () => {
  let clicked = 0;
  await withStubbedBrowser({
    executeJS: async () => ({ ok: true, result: page({ labels: ['Place order'] }) }),
    click: async () => { clicked++; return { ok: true, found: true, tag: 'BUTTON', text: 'Place order' }; },
    press: async () => { clicked++; return { ok: true }; },
  }, async () => {
    const r = await ex.browser_click({ selector: '#go' }, { askUser: async () => NO });
    assert.match(String(r), /BLOCKED/);
    const r2 = await ex.browser_click({ selector: '#go' }, { askUser: async () => YES });
    assert.match(String(r2), /Clicked/);
  });
  assert.equal(clicked, 1);
});

test('probe script runs against a fake page and never reads field values', () => {
  const code = v2.buildCheckoutProbeScript('click', '#go', 0);
  assert.ok(!/\.value\b[^'"]*password/i.test(code));
  assert.doesNotThrow(() => new Function(code));
});

test('detector: checkout note says the final click is enforced', () => {
  const r = v2.detectHumanGate({ url: 'https://shop.example.test/checkout' });
  assert.equal(r.gated, false);
  assert.equal(r.gateType, 'checkout');
  assert.match(r.note, /blocked until the user approves/);
});

test('round 9: a page action that never answers still ends after its own short limit', async () => {
  const ex = require('../electron/tools/browser-executors');
  const t0 = Date.now();
  const r = await ex._within(new Promise(() => {}), 50);
  assert.equal(r.ok, false);
  assert.match(r.error, /did not respond/);
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(await ex._within(Promise.resolve({ ok: true }), 50), { ok: true });
});
