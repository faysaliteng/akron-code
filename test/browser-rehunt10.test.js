'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const v2 = require('../electron/browser-bot-v2');
const browser = require('../electron/browser');
const buildExec = require('../electron/tools/browser-executors');
const { checkoutGuard, extBrowserPreflight, vaultScriptGuard, askApproval, PAY_APPROVE, RUN_APPROVE } = buildExec;
const tools = require('../electron/tools');
const ROOT = path.join(__dirname, '..');

// Test values built at run time.
const PW = 'Pw' + Math.random().toString(36).slice(2, 10) + '!x';
const ORIGIN = 'https://shop.' + 'example' + '.test';
const ex = buildExec({ truncate: (x) => x });

const yes = (id, label) => async () => `Q: ${label}\n\n{"answers":{"${id}":"${label}"}}`;
const no = (id) => async () => `Q: no\n\n{"answers":{"${id}":"No"}}`;
const PAY_YES = yes('pay', PAY_APPROVE);
const RUN_YES = yes('script', RUN_APPROVE);
const counter = (fn) => { const f = async (q) => { f.n++; f.last = q; return fn(q); }; f.n = 0; return f; };

function page(over = {}) {
  return { url: ORIGIN + '/checkout', title: 'Checkout', text: 'Card number', hasCardField: true, found: true, labels: [], inCardForm: false, submitLike: false, tag: 'BUTTON', ...over };
}
function withStubbedBrowser(stub, fn) {
  const saved = {};
  for (const k of Object.keys(stub)) { saved[k] = browser[k]; browser[k] = stub[k]; }
  return Promise.resolve(fn()).finally(() => { for (const k of Object.keys(saved)) browser[k] = saved[k]; });
}

/* ---------- 1. extension route ---------- */
// bridge stub: execute_javascript answers the probe (or fails), list_tabs gives url/title.
function bridge({ probe, tab } = {}) {
  const calls = [];
  const callTool = async (tool, args) => {
    calls.push(tool);
    if (tool === 'list_tabs') return { text: '', tabs: tab ? [{ id: 7, active: true, url: tab.url, title: tab.title }] : [] };
    if (tool === 'execute_javascript') { if (probe instanceof Error) throw probe; return probe === undefined ? null : probe; }
    return { ok: true };
  };
  return { callTool, calls };
}
test('ext: pay click / Enter / newline typing / submit script on a checkout page ask, and decline blocks', async () => {
  v2.forgetVaultFilled();
  const cases = [
    ['click', { selector: '#go' }, page({ labels: ['Place order'] })],
    ['press_key', { key: 'Enter' }, page({ tag: 'INPUT', inCardForm: true })],
    ['type', { selector: '#c', text: '4242\n' }, page({ tag: 'INPUT' })],
    ['type', { ref: 'e5', text: 'x', submit: true }, page({ found: false })],
    ['execute_javascript', { code: 'document.forms[0].submit()' }, page()],
    ['computer', { action: 'key', text: 'Enter' }, page({ tag: 'INPUT', inCardForm: true })],
    ['click', { ref: 'e12' }, page({ found: false })], // a ref is unknown to the page: on a checkout it asks
  ];
  for (const [action, args, probe] of cases) {
    const ask = counter(no('pay'));
    const b = bridge({ probe });
    const r = await extBrowserPreflight(action, args, undefined, { askUser: ask }, { callTool: b.callTool });
    assert.match(String(r), /BLOCKED/, action);
    assert.equal(ask.n, 1, action);
    const ok = await extBrowserPreflight(action, args, undefined, { askUser: PAY_YES }, { callTool: b.callTool });
    assert.equal(ok, null, action + ' approved');
  }
});
test('ext: ordinary actions on a checkout page and pay actions elsewhere never ask', async () => {
  const ask = counter(no('pay'));
  const co = bridge({ probe: page({ labels: ['Email'], tag: 'INPUT', focusOnly: true }) }); // re-hunt 11: only focusing a field is free on a payment page
  assert.equal(await extBrowserPreflight('click', { selector: '#n' }, undefined, { askUser: ask }, { callTool: co.callTool }), null);
  assert.equal(await extBrowserPreflight('press_key', { key: 'Tab' }, undefined, { askUser: ask }, { callTool: co.callTool }), null);
  assert.equal(await extBrowserPreflight('type', { selector: '#n', text: 'plain' }, undefined, { askUser: ask }, { callTool: co.callTool }), null);
  assert.equal(await extBrowserPreflight('execute_javascript', { code: 'document.title' }, undefined, { askUser: ask }, { callTool: co.callTool }), null);
  const news = bridge({ probe: page({ url: 'https://news.example.test/a', title: 'News', text: 'x', hasCardField: false, labels: ['Pay'] }) });
  assert.equal(await extBrowserPreflight('click', { selector: '#n' }, undefined, { askUser: ask }, { callTool: news.callTool }), null);
  assert.equal(ask.n, 0);
});
test('ext: probe unavailable (throws, null, or error) falls back to the tab URL/title and asks on a checkout-looking page', async () => {
  v2.forgetVaultFilled();
  for (const probe of [new Error('bridge down'), null, { error: 'boom' }]) {
    const ask = counter(no('pay'));
    const b = bridge({ probe, tab: { url: ORIGIN + '/checkout/pay', title: 'Pay' } });
    const r = await extBrowserPreflight('click', { selector: '#go' }, undefined, { askUser: ask }, { callTool: b.callTool });
    assert.match(String(r), /BLOCKED/);
    assert.equal(ask.n, 1);
    assert.ok(b.calls.includes('list_tabs'));
  }
  const ask = counter(no('pay'));
  const calm = bridge({ probe: null, tab: { url: 'https://news.example.test/', title: 'News' } });
  assert.equal(await extBrowserPreflight('click', { selector: '#go' }, undefined, { askUser: ask }, { callTool: calm.callTool }), null);
  assert.equal(ask.n, 0);
});
test('ext: browser_batch checks every step; navigation with a vault value is refused', async () => {
  v2.forgetVaultFilled();
  const b = bridge({ probe: page({ labels: ['Pay now'] }) });
  const r = await extBrowserPreflight('browser_batch', { actions: [{ name: 'type', args: { selector: '#a', text: 'x' } }, { name: 'click', args: { selector: '#go' } }] }, undefined, { askUser: no('pay') }, { callTool: b.callTool });
  assert.match(String(r), /BLOCKED/);
  v2.rememberVaultFilled('ext', ORIGIN, PW);
  for (const act of ['navigate', 'open_tab']) {
    for (const url of ['https://evil.example.test/?p=' + PW, 'https://evil.example.test/?p=' + encodeURIComponent(PW), 'https://evil.example.test/' + Buffer.from(PW).toString('base64')]) {
      assert.match(String(await extBrowserPreflight(act, { url }, undefined, {}, { callTool: b.callTool })), /vault filled/, act);
    }
    assert.equal(await extBrowserPreflight(act, { url: 'https://docs.example.test/a' }, undefined, {}, { callTool: b.callTool }), null);
  }
  v2.forgetVaultFilled();
});
test('ext: while a vault bucket is live every script asks "Yes, run it"; only that answer runs it', async () => {
  v2.forgetVaultFilled();
  const b = bridge({ probe: page() });
  const free = counter(RUN_YES);
  assert.equal(await extBrowserPreflight('execute_javascript', { code: '1+1' }, undefined, { askUser: free }, { callTool: b.callTool }), null);
  assert.equal(free.n, 0); // no vault value yet, so no prompt
  v2.rememberVaultFilled('ext', ORIGIN, PW);
  const ask = counter(RUN_YES);
  assert.equal(await extBrowserPreflight('execute_javascript', { code: 'document.title' }, undefined, { askUser: ask }, { callTool: b.callTool }), null);
  assert.equal(ask.n, 1);
  assert.match(JSON.stringify(ask.last), /document\.title/); // the user sees what runs
  assert.match(String(await extBrowserPreflight('execute_javascript', { code: 'x' }, undefined, { askUser: no('script') }, { callTool: b.callTool })), /BLOCKED/);
  assert.match(String(await extBrowserPreflight('javascript_tool', { code: 'x' }, undefined, {}, { callTool: b.callTool })), /BLOCKED/); // no askUser = declined
  assert.match(String(await extBrowserPreflight('execute_javascript', { code: 'x' }, undefined, { askUser: async () => 'sure, ' + RUN_APPROVE }, { callTool: b.callTool })), /BLOCKED/); // free text is not yes
  v2.forgetVaultFilled();
});
test('ext: tools.js wires the preflight, scrubs every action result and error, and has an ext timeout', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tools.js'), 'utf8');
  assert.match(src, /extBrowserPreflight\(action, mergedArgs, tabId/);
  assert.match(src, /action !== 'screenshot'/);
  assert.match(src, /emsg = require\('\.\/browser-bot-v2'\)\.scrubVaultValues\(emsg/);
  assert.ok(tools.toolTimeoutMs('ext_browser') >= 5 * 60 * 1000);
});

/* ---------- 2. in-app guard fails closed ---------- */
test('in-app: probe error / null / timeout falls back to the pane URL and title', async () => {
  const stubs = [async () => { throw new Error('x'); }, async () => ({ ok: true, result: null }), async () => ({ ok: false, error: 'page did not respond' }), async () => ({ ok: true, result: { error: 'script failed' } })];
  for (const executeJS of stubs) {
    const ask = counter(no('pay'));
    const deps = { executeJS, getURL: () => ORIGIN + '/checkout', getTitle: () => 'Your order' };
    for (const [kind, args] of [['click', { selector: '#go' }], ['press', { key: 'Enter' }], ['js', { code: 'f.submit()' }], ['type', { selector: '#c', text: 'a\nb' }], ['select', { selector: '#s', value: '1' }]]) {
      assert.match(String(await checkoutGuard(kind, args, { askUser: ask }, deps)), /BLOCKED/, kind);
    }
    assert.equal(ask.n, 5);
    const calm = counter(no('pay'));
    assert.equal(await checkoutGuard('click', { selector: '#go' }, { askUser: calm }, { ...deps, getURL: () => 'https://news.example.test/', getTitle: () => 'News' }), null);
    assert.equal(calm.n, 0);
  }
});
test('in-app: newline typing, Space on a pay button, select with a pay label, ref selectors', async () => {
  const run = (p, kind, args, answer = no('pay')) => { const ask = counter(answer); return checkoutGuard(kind, args, { askUser: ask }, { executeJS: async () => ({ ok: true, result: p }) }).then((r) => ({ r, ask })); };
  let o = await run(page({ tag: 'INPUT' }), 'type', { selector: '#c', text: '4242\r' });
  assert.match(String(o.r), /BLOCKED/);
  o = await run(page({ tag: 'INPUT' }), 'type', { selector: '#c', text: '4242' });
  assert.equal(o.r, null); assert.equal(o.ask.n, 0);
  o = await run(page({ tag: 'TEXTAREA', editable: true }), 'type', { selector: '#note', text: 'a\nb' });
  assert.equal(o.r, null);
  o = await run(page({ tag: 'BUTTON', labels: ['Place order'] }), 'press', { key: ' ' });
  assert.match(String(o.r), /BLOCKED/);
  o = await run(page({ tag: 'BUTTON', labels: ['Place order'] }), 'press', { key: 'Space' }, PAY_YES);
  assert.equal(o.r, null);
  o = await run(page({ tag: 'INPUT', inCardForm: true, focusOnly: true }), 'press', { key: ' ' });
  assert.equal(o.r, null); // a space inside a field is text
  o = await run(page({ tag: 'SELECT', labels: ['Pay by card | Pay by invoice'] }), 'select', { selector: '#m', value: 'x' });
  assert.match(String(o.r), /BLOCKED/);
  o = await run(page({ tag: 'SELECT', labels: ['Country | France | Poland'] }), 'select', { selector: '#c', value: 'x' });
  assert.match(String(o.r), /BLOCKED/); // re-hunt 11: a drop-down change can submit, so it asks on a payment page whatever its label
  // @e12 style refs resolve to the real selector before the probe
  let seen = '';
  await checkoutGuard('click', { selector: '@e12' }, {}, { executeJS: async (code) => { seen = code; return { ok: true, result: page({ labels: ['Continue'] }) }; } });
  assert.match(seen, /data-akron-ref/);
});
test('submit-like script detection covers the new forms', () => {
  for (const code of ['f.submit', 'f.requestSubmit()', 'location = "x"', 'location.href = "x"', 'window.location.href= u', 'b.dispatchEvent(new MouseEvent("click"))', 'fetch(form.action, {method:"POST"})', 'btn.click', "b['click']()"]) assert.ok(v2.isSubmitJs(code), code);
  for (const code of ['document.title', 'location.href', 'x == location.href', '1+1']) assert.ok(!v2.isSubmitJs(code), code);
});
test('executors wire type/select through the guard', async () => {
  let typed = 0;
  await withStubbedBrowser({
    executeJS: async () => ({ ok: true, result: page({ tag: 'INPUT' }) }),
    type: async () => { typed++; return { ok: true, found: true, tag: 'INPUT' }; },
  }, async () => {
    assert.match(String(await ex.browser_type({ selector: '#c', text: 'a\n' }, { askUser: no('pay') })), /BLOCKED/);
    assert.equal(typed, 0);
    assert.match(String(await ex.browser_type({ selector: '#c', text: 'a\n' }, { askUser: PAY_YES })), /Typed/);
    assert.equal(typed, 1);
  });
});

/* ---------- 3. exfiltration ---------- */
test('browser_js error text is scrubbed (executor and browser.js source)', async () => {
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('app', ORIGIN, PW);
  await withStubbedBrowser({ getURL: () => ORIGIN + '/x', executeJS: async () => ({ ok: false, error: 'Error: ' + PW }) }, async () => {
    const out = await ex.browser_js({ code: 'throw new Error(x)' }, { askUser: RUN_YES });
    assert.ok(!out.includes(PW) && out.includes(v2.vaultHiddenText()));
  });
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'browser.js'), 'utf8'), /scrubVaultValues\(String\(msg == null/);
  v2.forgetVaultFilled();
});
test('in-app navigation: a URL carrying a vault value is refused (open, navigate, new tab, loadURL)', async () => {
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('app', ORIGIN, PW);
  const bad = 'https://evil.example.test/?q=' + encodeURIComponent(PW);
  assert.match(String((await browser.loadURL(bad)).error), /vault filled/);
  assert.match(String(await ex.browser_open({ url: bad })), /vault filled/);
  assert.match(String(await ex.browser_navigate({ url: bad })), /vault filled/);
  assert.match(String(await ex.browser_tabs({ action: 'new', url: bad })), /vault filled/);
  assert.equal(v2.urlLeaksVault('https://docs.example.test/'), false);
  v2.forgetVaultFilled();
  assert.equal(v2.urlLeaksVault(bad), false);
});
test('in-app: while a vault bucket is live browser_js asks first; no bucket, no prompt', async () => {
  v2.forgetVaultFilled();
  let ran = 0;
  await withStubbedBrowser({ getURL: () => ORIGIN + '/p', executeJS: async () => { ran++; return { ok: true, result: 'fine' }; } }, async () => {
    const free = counter(no('script'));
    assert.match(String(await ex.browser_js({ code: '1' }, { askUser: free })), /fine/);
    assert.equal(free.n, 0);
    v2.rememberVaultFilled('app', ORIGIN, PW);
    const ask = counter(RUN_YES);
    assert.match(String(await ex.browser_js({ code: '2' }, { askUser: ask })), /fine/);
    assert.equal(ask.n, 1);
    const before = ran;
    assert.match(String(await ex.browser_js({ code: '3' }, { askUser: no('script') })), /BLOCKED/);
    assert.match(String(await ex.browser_js({ code: '3' }, {})), /BLOCKED/);
    assert.equal(ran, before);
    // another origin: the bucket is not live there
    assert.equal(await vaultScriptGuard('x', { askUser: no('script') }, { getURL: () => 'https://other.example.test/' }), null);
  });
  v2.forgetVaultFilled();
});

/* ---------- 4. approval timeout, non-interactive ---------- */
test('approval: no answer in time declines; non-interactive runs and abort decline without asking', async () => {
  const slow = counter(() => new Promise(() => {}));
  const t0 = Date.now();
  const r = await askApproval({ id: 'pay', header: 'h', question: 'q', approve: PAY_APPROVE, decline: 'n' }, { askUser: slow, _askTimeoutMs: 60 });
  assert.equal(r.ok, false);
  assert.ok(r.timeout && Date.now() - t0 < 2000);
  for (const flag of [{ interactive: false }, { scheduled: true }, { headless: true }, { nonInteractive: true }]) {
    const ask = counter(PAY_YES);
    const d = await askApproval({ id: 'pay', header: 'h', question: 'q', approve: PAY_APPROVE, decline: 'n' }, { askUser: ask, ...flag });
    assert.equal(d.ok, false); assert.equal(ask.n, 0);
  }
  const ac = new AbortController(); ac.abort();
  assert.equal((await askApproval({ id: 'pay', header: 'h', question: 'q', approve: PAY_APPROVE, decline: 'n' }, { askUser: PAY_YES, signal: ac.signal })).ok, false);
  assert.equal((await askApproval({ id: 'pay', header: 'h', question: 'q', approve: PAY_APPROVE, decline: 'n' }, { askUser: async () => { throw new Error('x'); } })).ok, false);
  // through the guard: a card that nobody answers stays blocked
  const g = await checkoutGuard('click', { selector: '#go' }, { askUser: slow, _askTimeoutMs: 40 }, { executeJS: async () => ({ ok: true, result: page({ labels: ['Pay now'] }) }) });
  assert.match(String(g), /BLOCKED/);
  assert.equal(buildExec.ASK_TIMEOUT_MS, 120000);
});
test('tool deadlines: approval-capable browser tools get 4 min, others stay short', () => {
  const t = tools.toolTimeoutMs;
  for (const n of ['browser_click', 'browser_press', 'browser_select']) assert.equal(t(n), 4 * 60 * 1000, n);
  assert.equal(t('browser_js'), 6 * 60 * 1000); // vault-script ask + pay ask + run
  assert.ok(t('browser_replay_skill', { name: 'no-such-skill-xyz' }) >= 4 * 60 * 1000 && t('browser_replay_skill', { name: 'no-such-skill-xyz' }) <= 30 * 60 * 1000);
  assert.equal(t('browser_type', { text: 'abc' }), 30000);
  assert.equal(t('browser_type', { text: 'abc\n' }), 4 * 60 * 1000);
  assert.ok(t('browser_type') <= 60000 && t('browser_read') <= 60000);
});

/* ---------- 5. card-field false positives ---------- */
function probeVerdict(inputs) {
  // Run the probe script against a tiny fake DOM and read hasCardField.
  const els = inputs.map((i) => ({ type: 'text', name: '', id: '', getAttribute: (a) => (a === 'autocomplete' ? i.autocomplete || '' : ''), ...i }));
  const doc = { querySelectorAll: () => els, title: 'T', body: { innerText: 'x' }, activeElement: null };
  const code = v2.buildCheckoutProbeScript('click', '#none', 0);
  return new Function('document', 'location', `return ${code}`)(doc, { href: ORIGIN + '/cart' }).hasCardField;
}
test('probe: card-field test is word-bounded (discard/cardinal/scorecard are not card fields)', () => {
  for (const name of ['discard', 'cardinal', 'scorecard', 'discard-changes', 'cardigan']) assert.equal(probeVerdict([{ name }]), false, name);
  for (const i of [{ name: 'cardnumber' }, { name: 'card_number' }, { id: 'card-number' }, { name: 'cvc' }, { name: 'cvv' }, { name: 'csc' }, { name: 'cc-exp' }, { name: 'cc' }, { autocomplete: 'cc-number' }, { name: 'CardNumber' }]) assert.equal(probeVerdict([i]), true, JSON.stringify(i));
});
