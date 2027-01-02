'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 13c (Gemini audit module 3, the rest): verify_ui runs a flow of steps before
// judging, reports failed network calls, and saves one cropped close-up on failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vu = require('../electron/verify-ui');

const shot = (size) => ({ size, width: 1280, height: 800, file: `/tmp/x/${size}.jpg`, dataUrl: 'data:image/jpeg;base64,AAAA' });
const cap = (extra = {}) => async (opts) => ({ shots: [shot('desktop'), shot('phone')], consoleErrors: [], failedRequests: [], steps: [], loadError: '', facts: { title: 'Shop', textChars: 400, elements: 60 }, dir: '/tmp/x', opts, ...extra });

test('steps are cleaned up: known actions only, at most 20, values kept', () => {
  const s = vu.normSteps([{ action: 'Type', selector: '#e', value: 'a@b.c' }, { action: 'hack', selector: 'x' }, { action: 'wait', ms: 99999 }, null, ...Array(30).fill({ action: 'click', selector: 'b' })]);
  assert.equal(s[0].action, 'type');
  assert.equal(s[0].text, 'a@b.c');
  assert.equal(s[1].action, 'wait');
  assert.equal(s[1].ms, 10000, 'waits are capped');
  assert.ok(s.length <= 20);
  assert.ok(!s.some((x) => x.action === 'hack'));
  assert.match(vu.stepScript({ action: 'type', selector: '#e"]', text: "it's \"quoted\"" }), /"#e\\"\]"/, 'selectors and text are JSON-quoted, not pasted into the script');
});

test('a failed step fails the check even when the screen looks fine, and the close-up is made', async () => {
  let cropped = null;
  const steps = [{ n: 1, action: 'type', selector: '#email', ok: true, error: '' }, { n: 2, action: 'wait', selector: '.dashboard', ok: false, error: 'nothing matched ".dashboard" within 1500 ms', size: 'phone' }];
  const failedRequests = [{ size: 'desktop', method: 'POST', url: 'http://127.0.0.1:5/api/login', what: '500 (xhr)' }];
  let prompt = '';
  const out = await vu.verifyUi({ url: 'localhost:5', expect: 'the dashboard after signing in', steps: [{ action: 'type', selector: '#email', text: 'x' }] }, {
    captureFn: cap({ steps, failedRequests }),
    candidates: [{ model: 'claude-haiku-5-5' }],
    ask: async ({ facts, shots, expect }) => { prompt = vu.verdictPrompt(expect, shots, facts, true); return '{"pass": true, "summary": "Form is visible.", "issues": []}'; },
    cropFn: (c, where) => { cropped = where; return '/tmp/x/failure.jpg'; },
  });
  assert.match(prompt, /The page was used first: 1\. type #email; 2\. wait \.dashboard FAILED/);
  assert.match(prompt, /Failed network calls: POST http:\/\/127\.0\.0\.1:5\/api\/login → 500 \(xhr\)\. If the page needs one of these/);
  assert.match(out, /^UI check: FAIL — step 2 failed: nothing matched/);
  assert.match(out, /Steps: 1 type #email ok; 2 wait \.dashboard FAILED at phone/);
  assert.match(out, /Failed network calls \(1\): POST http:\/\/127\.0\.0\.1:5\/api\/login → 500 \(xhr\)/);
  assert.match(out, /Failure close-up: \/tmp\/x\/failure\.jpg/);
  assert.equal(cropped, null, 'the model gave no box, so the crop uses its default area');
});

test('the model\'s box picks the close-up area; a pass has no close-up', async () => {
  let where = null;
  const fail = await vu.verifyUi({ url: 'localhost:5' }, {
    captureFn: cap(), candidates: [{ model: 'claude-haiku-5-5' }],
    ask: async () => '{"pass": false, "summary": "Error banner covers the form.", "issues": ["phone: red banner over the email field"], "where": {"size": "phone", "x": 0.1, "y": 0.2, "w": 0.8, "h": 0.15}}',
    cropFn: (c, w) => { where = w; return '/tmp/x/failure.jpg'; },
  });
  assert.deepEqual(where, { size: 'phone', x: 0.1, y: 0.2, w: 0.8, h: 0.15 });
  assert.match(fail, /Failure close-up/);
  let calls = 0;
  const ok = await vu.verifyUi({ url: 'localhost:5' }, { captureFn: cap(), candidates: [{ model: 'claude-haiku-5-5' }], ask: async () => '{"pass": true, "summary": "All good.", "issues": []}', cropFn: () => { calls += 1; return 'x'; } });
  assert.match(ok, /^UI check: PASS/);
  assert.equal(calls, 0);
  assert.doesNotMatch(ok, /close-up/);
});

test('without a vision model, a failed call or step still fails the check', async () => {
  const out = await vu.verifyUi({ url: 'localhost:5' }, { captureFn: cap({ failedRequests: [{ method: 'GET', url: 'http://x/app.js', what: '404 (script)' }] }), candidates: [] });
  assert.match(out, /^UI check: FAIL — loaded with 400 characters/);
  assert.match(out, /404 \(script\)/);
});

test('the tool definition offers steps', () => {
  assert.ok(vu.TOOL_DEF.parameters.properties.steps);
  assert.match(vu.TOOL_DEF.description, /flow of steps/);
  assert.match(vu.TOOL_DEF.description, /failed network calls/);
});

// The real thing: a hidden Electron window signs in on a local test page.
// Electron 42+ downloads its binary on first require, so CI is checked before requiring it.
// The app is written in Rust and nobody's computer starts Electron for a test: only who asks for it by name gets it.
const electronBin = process.env.CI || process.env.AKRON_TEST_ELECTRON !== '1' ? '' : (() => { try { return require('electron'); } catch (_) { return ''; } })();
const skip = process.env.CI ? 'CI: no display for Electron' : (!electronBin || typeof electronBin !== 'string' || !fs.existsSync(electronBin) ? 'Electron binary not available' : false);

test('in a real hidden window: a sign-in flow passes, a broken API is caught, the close-up is cropped', { skip, timeout: 90000 }, () => {
  const r = spawnSync(electronBin, [path.join(__dirname, 'helpers', 'verify-ui-electron.cjs')], { encoding: 'utf8', timeout: 80000, env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' } });
  const line = String(r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `no result from Electron: ${String(r.stderr || '').slice(-800)}`);
  const out = JSON.parse(line.slice(7));
  assert.equal(out.error, undefined, out.error);
  // A working flow: type, check, select, Enter, then the dashboard appears.
  assert.deepEqual(out.good.steps.map((s) => [s.action, s.ok]), [['type', true], ['type', true], ['check', true], ['select', true], ['press', true], ['wait', true]]);
  assert.deepEqual(out.good.failedRequests.map((f) => f.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '') + ' ' + f.what), ['/missing.css 404 (stylesheet)']);
  // A broken API: the dashboard never comes, and the 500 is reported.
  const badWait = out.bad.steps.find((s) => s.action === 'wait');
  assert.equal(badWait.ok, false);
  assert.match(badWait.error, /nothing matched \.dashboard within 1500 ms/);
  assert.ok(out.bad.failedRequests.some((f) => f.method === 'POST' && /\/api\/login$/.test(f.url) && /^500/.test(f.what)), JSON.stringify(out.bad.failedRequests));
  assert.deepEqual(out.bad.shots, ['desktop', 'phone']);
  const keys = out.bad.failedRequests.map((f) => `${f.method} ${f.url} ${f.what}`);
  assert.equal(new Set(keys).size, keys.length, 'a call that fails at both sizes is listed once: ' + JSON.stringify(keys));
  assert.equal(out.bad.failedRequests.length, 2, 'the 500 sign-in call and the missing stylesheet');
  // A missing element stops the flow at that step.
  assert.deepEqual(out.missing.steps.map((s) => [s.n, s.ok]), [[1, false]]);
  assert.match(out.missing.steps[0].error, /no element matches #nope/);
  // One close-up, smaller than the full screenshot.
  assert.equal(out.crop.exists, true);
  assert.equal(out.crop.name, 'failure.jpg');
  assert.ok(out.crop.size.width < out.crop.full.width && out.crop.size.height < out.crop.full.height, JSON.stringify(out.crop));
});
