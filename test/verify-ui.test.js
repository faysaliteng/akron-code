'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// verify_ui (Gemini audit module 3): a UI check that returns a verdict, never
// pictures, and spends no model tokens on pages that did not load or are blank.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const vu = require('../electron/verify-ui');

const goodCapture = async () => ({
  shots: [
    { size: 'desktop', width: 1280, height: 800, file: '/tmp/x/desktop.jpg', dataUrl: 'data:image/jpeg;base64,AAAA' },
    { size: 'phone', width: 390, height: 844, file: '/tmp/x/phone.jpg', dataUrl: 'data:image/jpeg;base64,BBBB' },
  ],
  consoleErrors: ['Uncaught TypeError: x is undefined'],
  loadError: '',
  facts: { title: 'Akron Clinic', textChars: 812, elements: 140 },
  dir: '/tmp/x',
});

test('targets: http, localhost, relative and home paths', () => {
  assert.equal(vu.targetUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(vu.targetUrl('localhost:3003/login'), 'http://localhost:3003/login');
  assert.equal(vu.targetUrl('site/index.html', '/work/proj'), 'file:///work/proj/site/index.html');
  assert.equal(vu.targetUrl('~/my site/index.html'), 'file://' + path.join(os.homedir(), 'my%20site', 'index.html'));
  assert.deepEqual(vu.pickSizes(undefined), ['desktop', 'phone']);
  assert.deepEqual(vu.pickSizes(['phone', 'bogus', 'phone', 'tablet']), ['phone', 'tablet']);
});

test('a page that did not load, or is blank, fails without asking any model', async () => {
  let asked = 0;
  const ask = async () => { asked += 1; return '{"pass":true}'; };
  const cand = [{ model: 'claude-haiku-5-5', oauthProvider: 'claude' }];
  const down = await vu.verifyUi({ url: 'localhost:3999' }, { captureFn: async () => ({ shots: [], consoleErrors: [], loadError: 'ERR_CONNECTION_REFUSED (-102) at http://localhost:3999/', facts: {}, dir: '' }), ask, candidates: cand });
  assert.match(down, /^UI check: FAIL — the page did not load: ERR_CONNECTION_REFUSED/);
  const blank = await vu.verifyUi({ url: 'x.html' }, { captureFn: async () => ({ ...(await goodCapture()), facts: { title: '', textChars: 0, elements: 1 } }), ask, candidates: cand });
  assert.match(blank, /^UI check: FAIL — the page is blank/);
  assert.equal(asked, 0);
});

test('the verdict comes back as a few lines, with console errors, and no image data', async () => {
  const seen = [];
  const ask = async ({ provider, shots, expect }) => { seen.push({ model: provider.model, n: shots.length, expect }); return 'Here you go: {"pass": false, "summary": "Login form is cut off on phone.", "issues": ["phone: the Sign in button is below the fold and overlaps the footer"]}'; };
  const out = await vu.verifyUi({ url: 'localhost:3003', expect: 'login form centred' }, { captureFn: goodCapture, ask, candidates: [{ model: 'claude-haiku-5-5', oauthProvider: 'claude' }] });
  assert.deepEqual(seen, [{ model: 'claude-haiku-5-5', n: 2, expect: 'login form centred' }]);
  assert.match(out, /^UI check: FAIL — Login form is cut off on phone\.\n- phone: the Sign in button/);
  assert.match(out, /Console errors \(1\): Uncaught TypeError/);
  assert.match(out, /Checked by claude-haiku-5-5 at desktop, phone\./);
  assert.ok(!/base64|AAAA|BBBB/.test(out), 'no pictures in the result');
  assert.ok(out.length < 600);
});

test('a model that fails or answers without a verdict is skipped for the next one', async () => {
  const order = [];
  const ask = async ({ provider }) => {
    order.push(provider.model);
    if (provider.model === 'glm-4.6v-flash') throw new Error('This account is out of credit');
    if (provider.model === 'gemini-4-neon-low') return 'I cannot view images right now.';
    return '{"pass": true, "summary": "Matches: header, form and footer all visible at both sizes.", "issues": []}';
  };
  const out = await vu.verifyUi({ url: 'localhost:3003' }, { captureFn: goodCapture, ask, candidates: [{ model: 'glm-4.6v-flash' }, { model: 'gemini-4-neon-low' }, { model: 'claude-haiku-5-5' }] });
  assert.deepEqual(order, ['glm-4.6v-flash', 'gemini-4-neon-low', 'claude-haiku-5-5']);
  assert.match(out, /^UI check: PASS — Matches/);
  const none = await vu.verifyUi({ url: 'localhost:3003' }, { captureFn: goodCapture, ask: async () => { throw new Error('signed out'); }, candidates: [{ model: 'claude-haiku-5-5' }] });
  assert.match(none, /^UI check: FAIL — the vision check failed: signed out/);
});

test('vision models: the cheap same-account model when it can see, never Auto, deduplicated', () => {
  assert.equal(vu.visionProvider({ model: 'auto', routingMode: 'auto' }), null);
  const fromOpus = vu.visionProvider({ oauthProvider: 'claude', model: 'claude-opus-5-5' });
  assert.ok(fromOpus && /haiku/.test(fromOpus.model), JSON.stringify(fromOpus));
  const store = { getSettings: () => ({ provider: { model: 'auto', routingMode: 'auto' } }), getOrchestrator: () => ({ providers: [
    { oauthProvider: 'claude', model: 'claude-sonnet-5-5' },
    { oauthProvider: 'claude', model: 'claude-opus-5-5' },
    { enabled: false, oauthProvider: 'antigravity', model: 'gemini-4-carbon-high' },
  ] }) };
  const list = vu.visionCandidates(null, store);
  assert.equal(list.length, 1, 'both Claude rows map to the same cheap model: ' + JSON.stringify(list.map((x) => x.model)));
  assert.match(list[0].model, /haiku/);
});

test('registered as a tool, on the bridge for CLI agents, and named in the instructions', () => {
  const fs = require('node:fs');
  const tools = require('../electron/tools');
  const defs = tools.toolDefinitions || tools.TOOL_DEFINITIONS || [];
  assert.ok(defs.some((d) => d && d.name === 'verify_ui'), 'verify_ui in the tool definitions');
  assert.equal(require('../electron/tool-bridge').ALLOW('verify_ui'), true);
  assert.equal(require('../electron/tool-bridge').promptWantsBridge('make the landing page layout responsive'), true);
  const llmSrc = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llmSrc, /call \\`verify_ui\\` \{ url, expect \} instead of a screenshot loop/);
});
