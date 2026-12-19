'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const v2 = require('../electron/browser-bot-v2');
const browser = require('../electron/browser');
const computer = require('../electron/computer');
const skills = require('../electron/browser-skills');
const buildExec = require('../electron/tools/browser-executors');
const { checkoutGuard, extBrowserPreflight, runExtBatch, desktopPaneGuard, PAY_APPROVE } = buildExec;
const tools = require('../electron/tools');
const ROOT = path.join(__dirname, '..');
const ex = buildExec({ truncate: (x) => x });

// Test values built at run time.
const ORIGIN = 'https://shop.' + 'example' + '.test';
const OTHER = 'https://other.' + 'example' + '.test';
const SECRET = 'Pw' + Math.random().toString(36).slice(2, 10) + '!x';
const EMAIL = 'buyer' + Math.random().toString(36).slice(2, 8) + '@' + 'example' + '.test';

const answer = (label) => async () => `Q\n\n{"answers":{"pay":"${label}"}}`;
const YES = answer(PAY_APPROVE);
const NO = answer('No, do not pay');
const counter = (fn) => { const f = async (q) => { f.n++; return fn(q); }; f.n = 0; return f; };
function page(over = {}) {
  return { url: ORIGIN + '/checkout', title: 'Checkout', text: 'Card number', hasCardField: true, found: true, labels: ['Place order'], inCardForm: false, submitLike: true, focusOnly: false, tag: 'BUTTON', ...over };
}
function stubBrowser(stub, fn) {
  const saved = {};
  for (const k of Object.keys(stub)) { saved[k] = browser[k]; browser[k] = stub[k]; }
  return Promise.resolve(fn()).finally(() => { for (const k of Object.keys(saved)) browser[k] = saved[k]; });
}
const reset = () => { v2.forgetVaultFilled(); buildExec.forgetPages(); };

/* ---------- 1. what counts as a payment page ---------- */
test('payment page: card fields, payment iframes and widened URL/title patterns', () => {
  assert.equal(v2.isCheckoutPage({ url: 'https://x.test/a', title: 'a', hasCardField: true }), true);
  assert.equal(v2.isCheckoutPage({ url: 'https://x.test/a', title: 'a', payFrame: true }), true);
  for (const u of ['/payment', '/pay', '/billing/update', '/subscribe', '/order/123', '/cart/confirm', '/purchase', '/place-order', '/checkout/step2']) assert.equal(v2.looksLikeCheckoutUrl('https://shop.test' + u, ''), true, u);
  assert.equal(v2.looksLikeCheckoutUrl('https://shop.test/x', 'Place order - Shop'), true);
  assert.equal(v2.looksLikeCheckoutUrl('https://news.test/article/1', 'Today'), false);
  for (const src of ['https://js.stripe.com/v3/x', 'https://x.adyen.com/', 'https://assets.braintreegateway.com/braintree', 'https://x.checkout.com/f', 'https://www.paypal.com/x', 'https://x.klarna.com/', 'https://web.squarecdn.com/square']) assert.equal(v2.isPayFrameSrc(src), true, src);
});
test('probe script: payment iframe, focus-only targets and autocomplete cc- against a fake DOM', () => {
  const mk = (tag, attrs = {}, extra = {}) => ({ tagName: tag, type: attrs.type || '', name: '', id: '', isContentEditable: false, getAttribute: (a) => attrs[a] || '', closest: function (sel) { return sel === 'form' ? null : this; }, innerText: attrs.text || '', ...extra });
  const run = (target, others = [], frames = []) => {
    const doc = {
      querySelectorAll: (sel) => (sel === 'iframe' ? frames : /input, select/.test(sel) ? others : [target]),
      title: 'T', body: { innerText: 'x' }, activeElement: target,
    };
    const code = v2.buildCheckoutProbeScript('click', '#t', 0);
    return new Function('document', 'location', `return ${code}`)(doc, { href: ORIGIN + '/cart' });
  };
  assert.equal(run(mk('INPUT', { type: 'email' })).focusOnly, true);
  assert.equal(run(mk('INPUT', { type: 'checkbox' })).focusOnly, true);
  assert.equal(run(mk('SELECT')).focusOnly, true);
  assert.equal(run(mk('TEXTAREA')).editable, true);
  assert.equal(run(mk('BUTTON', { text: 'Pay' })).focusOnly, false);
  assert.equal(run(mk('INPUT', { type: 'submit' })).focusOnly, false);
  assert.equal(run(mk('INPUT', { type: 'text', onclick: 'x()' })).focusOnly, false);
  assert.equal(run(mk('BUTTON'), [], [{ getAttribute: () => 'https://js.stripe.com/v3/', src: '' }]).payFrame, true);
  assert.equal(run(mk('BUTTON'), [], []).payFrame, false);
  assert.equal(run(mk('BUTTON'), [mk('INPUT', { type: 'text', autocomplete: 'cc-number' })]).hasCardField, true);
});

/* ---------- 2. fail-closed gate on a payment page ---------- */
test('payment page: every click, Enter/Space, select and script asks; field focus, plain typing and read-only scripts do not', async () => {
  reset();
  const guard = (kind, args, p, ans = NO) => { const ask = counter(ans); return checkoutGuard(kind, args, { askUser: ask }, { executeJS: async () => ({ ok: true, result: p }) }).then((r) => ({ r, ask })); };
  // asks
  for (const [kind, args, p] of [
    ['click', { selector: '#next' }, page({ labels: ['Continue'] })],
    ['click', { selector: '#x' }, page({ labels: ['Edit cart'], submitLike: false })],
    ['press', { key: 'Enter' }, page({ tag: 'INPUT', focusOnly: true })],
    ['press', { key: 'Control+Enter' }, page({ tag: 'INPUT', focusOnly: true })],
    ['press', { key: ' ' }, page({ tag: 'BUTTON' })],
    ['select', { selector: '#s', value: '1' }, page({ tag: 'SELECT', labels: ['Country'] })],
    ['js', { code: 'document.querySelector("#pay").onclick()' }, page()],
    ['js', { code: '$("#pay").trigger("click")' }, page()],
    ['js', { code: 'location.assign("/thanks")' }, page()],
    ['js', { code: 'window.open("/x")' }, page()],
    ['type', { selector: '#c', text: '4242\n' }, page({ tag: 'INPUT' })],
  ]) {
    const o = await guard(kind, args, p);
    assert.match(String(o.r), /BLOCKED/, kind + ' ' + JSON.stringify(args));
    assert.equal(o.ask.n, 1);
  }
  // free
  for (const [kind, args, p] of [
    ['click', { selector: '#email' }, page({ tag: 'INPUT', focusOnly: true, labels: ['Email'], submitLike: false })],
    ['press', { key: 'Space' }, page({ tag: 'INPUT', focusOnly: true })],
    ['press', { key: 'Tab' }, page({ tag: 'BUTTON' })],
    ['type', { selector: '#c', text: '4242' }, page({ tag: 'INPUT' })],
    ['js', { code: 'document.title' }, page()],
    ['js', { code: 'Array.from(document.querySelectorAll("input")).map(i => i.name).join(",")' }, page()],
  ]) {
    const o = await guard(kind, args, p);
    assert.equal(o.r, null, kind + ' ' + JSON.stringify(args));
    assert.equal(o.ask.n, 0);
  }
  // approved: runs
  assert.equal((await guard('click', { selector: '#go' }, page(), YES)).r, null);
});
test('focusing a field by @ref does not ask; clicking a button by @ref does (in-app)', async () => {
  reset();
  let seen = '';
  const run = (p) => { const ask = counter(NO); return checkoutGuard('click', { selector: '@e5' }, { askUser: ask }, { executeJS: async (code) => { seen = code; return { ok: true, result: p }; } }).then((r) => ({ r, ask })); };
  let o = await run(page({ tag: 'INPUT', focusOnly: true, labels: ['Email'] }));
  assert.match(seen, /data-akron-ref/);
  assert.equal(o.r, null); assert.equal(o.ask.n, 0);
  o = await run(page({ tag: 'BUTTON' }));
  assert.match(String(o.r), /BLOCKED/); assert.equal(o.ask.n, 1);
});
test('probe fails: URL/title or the last payment page seen decides; a normal page is not blocked', async () => {
  reset();
  const fail = (url, title) => { const ask = counter(NO); return checkoutGuard('click', { selector: '#x' }, { askUser: ask }, { executeJS: async () => { throw new Error('page gone'); }, getURL: () => url, getTitle: () => title }).then((r) => ({ r, ask })); };
  let o = await fail(ORIGIN + '/billing', 'x');
  assert.match(String(o.r), /BLOCKED/);
  o = await fail(ORIGIN + '/news', 'Blog');
  assert.equal(o.r, null); assert.equal(o.ask.n, 0);
  // a probe that worked on a card-field page with a plain URL, then fails on the same URL: still asks
  const plainUrl = ORIGIN + '/app';
  await checkoutGuard('click', { selector: '#x' }, { askUser: counter(NO) }, { executeJS: async () => ({ ok: true, result: page({ url: plainUrl, title: 'App', labels: ['Go'] }) }) });
  o = await fail(plainUrl, 'App');
  assert.match(String(o.r), /BLOCKED/);
  o = await fail(ORIGIN + '/other', 'Other');
  assert.equal(o.r, null);
});

/* ---------- 3. batch and replay check each step when it runs ---------- */
test('ext browser_batch: a step that reaches checkout makes the NEXT Pay click ask (checked at that moment)', async () => {
  reset();
  let onCheckout = false;
  const calls = [];
  const callTool = async (tool, args) => {
    calls.push(tool);
    if (tool === 'execute_javascript') return onCheckout ? page() : page({ url: 'https://news.example.test/a', title: 'News', hasCardField: false, text: 'x', labels: ['Place order'] });
    if (tool === 'navigate') { onCheckout = true; return { ok: true }; }
    if (tool === 'list_tabs') return { tabs: [] };
    return { ok: true, tool };
  };
  const steps = [{ name: 'click', args: { selector: '#add' } }, { name: 'navigate', args: { url: ORIGIN + '/checkout' } }, { name: 'click', args: { selector: '#pay' } }];
  const ask = counter(NO);
  const r = await runExtBatch({ actions: steps }, undefined, { askUser: ask }, { callTool });
  assert.equal(ask.n, 1);
  assert.match(String(r.blocked), /Step 3/);
  assert.equal(r.results.length, 2); // add + navigate ran, the Pay click did not
  assert.equal(calls.filter((c) => c === 'click').length, 1);
  // approved: all three run
  onCheckout = false;
  const ok = await runExtBatch({ actions: steps }, undefined, { askUser: YES }, { callTool });
  assert.equal(ok.blocked, undefined);
  assert.equal(ok.results.length, 3);
  // the tools.js route uses the step-by-step runner
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'tools.js'), 'utf8'), /runExtBatch\(mergedArgs/);
});
test('in-app replay: each step is checked against the page at that moment', async () => {
  reset();
  let onCheckout = false;
  let clicked = 0;
  const savedLoad = skills.loadSkill;
  skills.loadSkill = () => ({ name: 'x', startUrl: '', steps: [{ action: 'navigate', url: ORIGIN + '/checkout' }, { action: 'click', selector: '#pay' }] });
  try {
    await stubBrowser({
      loadURL: async (u) => { onCheckout = true; return { ok: true, url: u }; },
      executeJS: async () => ({ ok: true, result: onCheckout ? page() : page({ url: 'https://news.example.test/', hasCardField: false, title: 'N', text: 'x' }) }),
      click: async () => { clicked++; return { ok: true, found: true }; },
      getURL: () => ORIGIN + '/checkout', getTitle: () => 'Checkout',
    }, async () => {
      const ask = counter(NO);
      const out = JSON.parse(await ex.browser_replay_skill({ name: 'x' }, { askUser: ask }));
      assert.equal(ask.n, 1);
      assert.equal(clicked, 0);
      assert.equal(out.ok, false);
      assert.equal(out.failedAtStep, 1);
    });
  } finally { skills.loadSkill = savedLoad; }
});

/* ---------- 4. vault values never come back from any in-app tool ---------- */
test('vault email and password are scrubbed from click, hover, read, snapshot, select results', async () => {
  reset();
  v2.rememberVaultFilled('app', ORIGIN, EMAIL);
  v2.rememberVaultFilled('app', ORIGIN, SECRET);
  await stubBrowser({
    getURL: () => ORIGIN + '/login', getTitle: () => 'Login',
    click: async () => ({ ok: true, found: true, tag: 'INPUT', text: EMAIL }),
    hover: async () => ({ ok: true, found: true, tag: 'INPUT', text: EMAIL }),
    select: async () => ({ ok: true, found: true, matched: true, value: SECRET }),
    read: async () => ({ ok: true, url: ORIGIN + '/login', title: 'Hi ' + EMAIL, text: 'Signed in as ' + EMAIL, hints: {} }),
    snapshotAx: async () => ({ ok: true, snapshotText: `[@e1] textbox "email" value="${EMAIL}"`, url: ORIGIN + '/login', gate: {} }),
    listTabs: () => ({ tabs: [{ id: 1, title: EMAIL, url: ORIGIN + '/?e=' + encodeURIComponent(EMAIL) }], activeId: 1 }),
    executeJS: async () => ({ ok: true, result: page({ url: 'https://news.example.test/', hasCardField: false, title: 'N', text: 'x' }) }),
  }, async () => {
    const outs = [
      await ex.browser_click({ selector: '#e' }, {}),
      await ex.browser_hover({ selector: '#e' }),
      await ex.browser_select({ selector: '#s', value: 'x' }, {}),
      await ex.browser_read(),
      await ex.browser_snapshot({}),
      await ex.browser_tabs({ action: 'list' }),
    ];
    for (const o of outs) {
      assert.ok(!String(o).includes(EMAIL), String(o));
      assert.ok(!String(o).includes(SECRET), String(o));
    }
    assert.match(String(outs[0]), /vault value hidden/);
  });
  reset();
});

/* ---------- 5. URL leak rule ---------- */
test('urlLeaksVault: only a long value going to ANOTHER origin blocks; short names and own-site URLs never do', () => {
  reset();
  v2.rememberVaultFilled('app', ORIGIN, 'Ann'); // a short first name
  v2.rememberVaultFilled('app', ORIGIN, 'abc12'); // 5 chars: still short
  assert.equal(v2.urlLeaksVault(OTHER + '/?q=Ann'), false);
  assert.equal(v2.urlLeaksVault('https://en.wikipedia.org/wiki/Ann_abc12'), false);
  v2.rememberVaultFilled('app', ORIGIN, SECRET);
  assert.equal(v2.urlLeaksVault(OTHER + '/?q=' + encodeURIComponent(SECRET)), true);
  assert.equal(v2.urlLeaksVault(ORIGIN + '/account?x=' + encodeURIComponent(SECRET)), false); // same origin as the fill
  assert.equal(v2.urlLeaksVault(OTHER + '/docs'), false);
  assert.equal(v2.urlLeaksVault('not a url ' + SECRET), true); // cannot prove the origin: fail closed
  reset();
  assert.equal(v2.urlLeaksVault(OTHER + '/?q=' + SECRET), false);
});

/* ---------- 6. late approvals, timeouts, non-interactive ---------- */
test('a "Yes" that arrives after the tool timed out never runs the action', async () => {
  reset();
  let clicked = 0;
  await stubBrowser({
    executeJS: async () => ({ ok: true, result: page() }),
    click: async () => { clicked++; return { ok: true, found: true, tag: 'BUTTON', text: 'Pay' }; },
    getURL: () => ORIGIN + '/checkout', getTitle: () => 'Checkout',
  }, async () => {
    const ac = new AbortController();
    const lateYes = () => new Promise((res) => setTimeout(() => res(`Q\n\n{"answers":{"pay":"${PAY_APPROVE}"}}`), 60));
    setTimeout(() => ac.abort(), 15); // what withTimeout's onTimeoutAbort does when the tool deadline passes
    const out = await ex.browser_click({ selector: '#pay' }, { askUser: lateYes, signal: ac.signal });
    assert.match(String(out), /BLOCKED/);
    assert.equal(clicked, 0);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(clicked, 0);
    // approval that lands but the signal fired first: guard still stops the action
    const ac2 = new AbortController();
    const out2 = await ex.browser_click({ selector: '#pay' }, { askUser: async () => { const r = `Q\n\n{"answers":{"pay":"${PAY_APPROVE}"}}`; ac2.abort(); return r; }, signal: ac2.signal });
    assert.match(String(out2), /BLOCKED/);
    assert.equal(clicked, 0);
  });
  // withTimeout aborts the tool's signal when the deadline passes
  let aborted = false;
  const sig = new AbortController();
  sig.signal.addEventListener('abort', () => { aborted = true; });
  const r = await tools.withTimeout(new Promise(() => {}), 20, 'x', sig.signal, () => sig.abort());
  assert.equal(r.timedOut, true);
  assert.equal(aborted, true);
});
test('non-interactive / scheduled / headless runs decline immediately without asking', async () => {
  reset();
  for (const flag of [{ interactive: false }, { scheduled: true }, { headless: true }, { nonInteractive: true }]) {
    const ask = counter(YES);
    const r = await checkoutGuard('click', { selector: '#pay' }, { askUser: ask, ...flag }, { executeJS: async () => ({ ok: true, result: page() }) });
    assert.match(String(r), /BLOCKED/, JSON.stringify(flag));
    assert.equal(ask.n, 0, JSON.stringify(flag));
    const e = await extBrowserPreflight('click', { selector: '#pay' }, undefined, { askUser: ask, ...flag }, { callTool: async () => page() });
    assert.match(String(e), /BLOCKED/);
    assert.equal(ask.n, 0);
  }
  // tools.js forwards the flags to executors and to the extension preflight
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tools.js'), 'utf8');
  assert.equal((src.match(/interactive: ctx\.interactive/g) || []).length >= 2, true);
  assert.equal((src.match(/headless: ctx\.headless/g) || []).length >= 2, true);
  // end to end through runTool: a non-interactive run is declined without a prompt
  await stubBrowser({ executeJS: async () => ({ ok: true, result: page() }), click: async () => { throw new Error('must not click'); }, getURL: () => ORIGIN + '/checkout', getTitle: () => 'Checkout' }, async () => {
    const ask = counter(YES);
    const out = await tools.runTool('browser_click', { selector: '#pay' }, { askUser: ask, interactive: false });
    assert.match(String(out.content), /BLOCKED/);
    assert.equal(ask.n, 0);
  });
});
test('timeouts are sized for the prompts: ext batch grows with its steps, js covers two asks, replay is capped', () => {
  const t = tools.toolTimeoutMs;
  assert.equal(t('ext_browser', { action: 'click' }), 8 * 60 * 1000);
  const batch = (n) => t('ext_browser', { action: 'browser_batch', actions: Array.from({ length: n }, () => ({ name: 'click' })) });
  assert.ok(batch(6) > batch(2) && batch(2) > t('ext_browser', { action: 'click' }));
  assert.ok(batch(50) <= 30 * 60 * 1000);
  assert.ok(t('browser_js') >= 2 * 2 * 60 * 1000 + 60 * 1000);
  assert.ok(t('browser_replay_skill', { name: 'nope' }) <= 30 * 60 * 1000);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'tools.js'), 'utf8'), /toolTimeoutMs\(name, args\), name, ctx\.signal, ctx\._toolAbort/);
});

/* ---------- 7. desktop tools aimed at the in-app pane ---------- */
test('desktop click/key/type/batch go through the checkout gate while Akron is in front and the pane holds a payment page', async () => {
  reset();
  const deps = (over = {}) => ({ hasGuest: () => true, frontBundleId: async () => 'com.akronbot.app', executeJS: async () => ({ ok: true, result: page() }), getURL: () => ORIGIN + '/checkout', getTitle: () => 'Checkout', ...over });
  let ask = counter(NO);
  assert.match(String(await desktopPaneGuard('click', { label: 'x' }, { askUser: ask }, deps())), /BLOCKED/);
  assert.equal(ask.n, 1);
  ask = counter(NO);
  assert.equal(await desktopPaneGuard('click', {}, { askUser: ask }, deps({ hasGuest: () => false })), null); // no pane
  assert.equal(await desktopPaneGuard('click', {}, { askUser: ask }, deps({ frontBundleId: async () => 'com.apple.finder' })), null); // another app
  assert.equal(await desktopPaneGuard('click', {}, { askUser: ask }, deps({ executeJS: async () => ({ ok: true, result: page({ url: 'https://news.example.test/', title: 'N', hasCardField: false, text: 'x' }) }) })), null);
  assert.match(String(await desktopPaneGuard('click', { app: 'Akron Code' }, { askUser: ask }, deps({ frontBundleId: async () => 'com.apple.finder' }))), /BLOCKED/); // names Akron
  assert.equal(ask.n, 1);
  // executors
  let clicks = 0; let keys = 0; let batches = 0;
  const saved = { click: computer.click, key: computer.key, batch: computer.batch, fb: computer.frontmostBundleId };
  computer.click = async () => { clicks++; return {}; };
  computer.key = async () => { keys++; return {}; };
  computer.batch = async (o) => { batches++; return { executed: ['1:' + (o.actions[0] && o.actions[0].action)], screenshot: null }; };
  computer.frontmostBundleId = async () => 'com.akronbot.app';
  try {
    await stubBrowser({ hasGuest: () => true, executeJS: async () => ({ ok: true, result: page() }), getURL: () => ORIGIN + '/checkout', getTitle: () => 'Checkout' }, async () => {
      const no = counter(NO);
      assert.match(String(await ex.computer_click({ x: 5, y: 5 }, { askUser: no })), /BLOCKED/);
      assert.match(String(await ex.computer_key({ keys: 'Return' }, { askUser: no })), /BLOCKED/);
      assert.equal(clicks + keys, 0);
      const bt = await ex.computer_batch({ actions: [{ action: 'wait', ms: 1 }, { action: 'click', x: 1, y: 2 }] }, { askUser: no });
      assert.match(String(bt), /step 2 stopped/);
      assert.equal(batches, 1); // the harmless first step ran, the click did not
      assert.equal(no.n, 3);
    });
  } finally { computer.click = saved.click; computer.key = saved.key; computer.batch = saved.batch; computer.frontmostBundleId = saved.fb; }
});

/* ---------- 8. exports ---------- */
test('tools.js exports isMutatingTool at module level with the same behaviour; v2 exports only functions', () => {
  assert.equal(typeof tools.isMutatingTool, 'function');
  assert.equal(tools.isMutatingTool('Bash'), true);
  assert.equal(tools.isMutatingTool('Read'), false);
  assert.equal(tools.isMutatingTool('computer_click'), true);
  assert.equal(tools.isMutatingTool('mcp__x__delete_thing'), true);
  for (const [k, val] of Object.entries(v2)) assert.equal(typeof val, 'function', k);
});
test('read-only script allowlist', () => {
  for (const c of ['document.title', 'location.href', 'document.querySelector("#a").textContent', 'JSON.stringify(Array.from(document.forms).map(f => f.id))']) assert.equal(v2.isReadOnlyJs(c), true, c);
  for (const c of ['f.submit()', 'a.click()', 'location.href = "/x"', 'location.assign("/x")', 'x = 1', 'fetch("/x")', 'document["forms"][0]["submit"]()', 'eval("1")', 'new Image().src="x"', 'a.onclick()', '`${x}`', 'document.title; go()', '/x/.test(y)', '']) assert.equal(v2.isReadOnlyJs(c), false, c);
});

test('read-only script allowlist: optional calls and computed members cannot smuggle a click (re-hunt 12)', () => {
  for (const c of [
    'document.querySelector("x")?.["click"]?.()', 'document.querySelector("x")?.click?.()', 'document.querySelector("x")?.["click"]()',
    'document.querySelector("x")["click"]()', 'document.body?.(1)', 'document["body"]', 'document.forms["a"]', 'window["loc" + "ation"]',
    'document.forms[document.title]', 'document.forms[a.b]', 'document.forms[f()]', 'document.forms?.[0]', 'document.forms[0]?.(1)',
  ]) assert.equal(v2.isReadOnlyJs(c), false, c);
  for (const c of ['document.forms[0].id', 'Array.from(document.forms).map((f, i) => f.id + i)', '[1, 2].map(n => n)', 'document.querySelectorAll("a")[2].textContent', 'JSON.stringify([document.title])']) assert.equal(v2.isReadOnlyJs(c), true, c);
});
test('scrubVaultValues never deletes the bucket on an origin mismatch (3DS redirect); only TTL or forget clears it', () => {
  v2.forgetVaultFilled();
  v2.rememberVaultFilled('app', ORIGIN, SECRET);
  const out1 = v2.scrubVaultValues({ t: 'x ' + SECRET }, { key: 'app', origin: OTHER });
  assert.ok(!JSON.stringify(out1).includes(SECRET), 'scrubbed on the other origin');
  const out2 = v2.scrubVaultValues({ t: 'y ' + SECRET }, { key: 'app', origin: ORIGIN });
  assert.ok(!JSON.stringify(out2).includes(SECRET), 'still scrubbed after coming back');
  assert.equal(v2.vaultBucketLive('app'), true);
  v2.forgetVaultFilled('app');
  assert.equal(JSON.stringify(v2.scrubVaultValues({ t: SECRET }, { key: 'app' })).includes(SECRET), true, 'forget clears it');
});
