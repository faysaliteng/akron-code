'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('src/App.jsx');
const input = read('src/components/chat/InputBarView.jsx');
const work = read('src/components/chat/WorkspaceViews.jsx');
const body = read('src/components/settings/SettingsModalBody.jsx');
const sect = read('src/components/settings/SettingsSections.jsx');

test('App.jsx stays within its line budget', () => {
  assert.ok(app.split('\n').length <= 3491);
});

test('auto-compact marks the chat in flight before compacting and clears only on failure', () => {
  const i = app.indexOf("trigger: 'auto-80pct'");
  assert.ok(i > 0);
  const before = app.slice(i - 400, i);
  assert.match(before, /autoCompactedSessionRef\.current\.add\(guardKey\)/);
  const after = app.slice(i, i + 500);
  assert.match(after, /if \(!res\) autoCompactedSessionRef\.current\.delete\(guardKey\)/);
  assert.match(after, /\.catch\(\(err\) => \{ autoCompactedSessionRef\.current\.delete\(guardKey\)/);
  assert.doesNotMatch(after, /cancelled/);
});

test('search-jump highlight timer is not cleared by the effect cleanup', () => {
  const jump = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useJumpToMessage.js'), 'utf8'); // moved out of App.jsx (1.8.65)
  const i = jump.indexOf("el.classList.add('msg-flash')");
  assert.ok(i > 0);
  const seg = jump.slice(i, i + 400);
  assert.match(seg, /setTimeout\(\(\) => el\.classList\.remove\('msg-flash'\), 1600\)/);
  assert.doesNotMatch(seg, /clearTimeout/);
});

test('run-end work goes through the drain, not a cancelled timer', () => {
  assert.match(app, /cardDrain\.add\(\[\{ prev, next \}\]\)/);
  assert.match(app, /mateDrain\.add\(ended\)/);
  assert.doesNotMatch(app, /\}, 450\);\s*return \(\) => clearTimeout\(timer\)/);
});

test('phone new chat awaits send and reports failure', () => {
  assert.match(app, /resolve\(await newChatResult\(send\(text, \[\], null\), \(\) => activeIdRef\.current\)\)/);
});

test('IME composition does not send or pick menu items', () => {
  assert.match(input, /const onKey = \(e\) => \{\n\s*if \(e\.nativeEvent\.isComposing \|\| e\.keyCode === 229\) return;/);
  assert.match(work, /if \(e\.nativeEvent\.isComposing \|\| e\.keyCode === 229\) return; if \(e\.key === 'Enter'\) runAskHistory\(\)/);
});

test('pasting text together with an image keeps the text', () => {
  const i = input.indexOf('const onPasteFiles');
  const seg = input.slice(i, i + 900);
  assert.match(seg, /textOnClip && textOnClip\.trim\(\)\) return;/);
  assert.ok(seg.indexOf('textOnClip') < seg.indexOf('e.preventDefault()'));
});

test('artifact-change messages are accepted only from the preview iframe and use canvasKey', () => {
  assert.match(work, /ev\.source !== frame\.contentWindow/);
  assert.match(work, /const key = canvasKey;/);
  assert.doesNotMatch(work, /d\.key \|\| canvasKey/);
  assert.match(work, /<iframe ref=\{canvasFrameRef\}/);
});

test('provider API key input is masked and drops the OAuth binding', () => {
  const i = body.indexOf('<label>API Key (optional)');
  assert.ok(i > 0);
  const seg = body.slice(i, body.indexOf('</label>', i));
  assert.match(seg, /type="password"/);
  assert.match(seg, /autoComplete="off"/);
  assert.doesNotMatch(seg, /select\(\)/);
  assert.match(seg, /set\('apiKey'\)\(e\)/);
});

test('settings inputs keep a draft and commit on blur', () => {
  assert.match(sect, /export function DraftInput/);
  assert.match(sect, /<DraftInput\s+value=\{profile\.organization/);
  assert.doesNotMatch(sect, /onChange=\{\(e\) => save\(\{ organization/);
  assert.match(sect, /<DraftInput aria-label="ntfy topic URL"/);
  assert.match(sect, /<DraftInput aria-label="Webhook URL"/);
});

test('quiet-hours time inputs ignore an emptied value', () => {
  assert.match(sect, /if \(e\.target\.value\) saveQh\(\{ start: e\.target\.value \}\)/);
  assert.match(sect, /if \(e\.target\.value\) saveQh\(\{ end: e\.target\.value \}\)/);
});

test('createEndDrain keeps every run that ends before the timer fires', async () => {
  const { createEndDrain } = await import('../src/utils/endDrain.js');
  const got = [];
  const d = createEndDrain(20, (b) => got.push(b));
  d.add(['a']);
  await new Promise((r) => setTimeout(r, 10));
  d.add(['b']);
  assert.equal(d.size(), 2);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(got, [['a', 'b']]);
  assert.equal(d.size(), 0);
});

test('newChatResult waits for the chat id and reports failure otherwise', async () => {
  const { newChatResult } = await import('../src/utils/endDrain.js');
  let id = null;
  const slow = new Promise((r) => setTimeout(r, 400));
  setTimeout(() => { id = 'c1'; }, 60);
  assert.deepEqual(await newChatResult(slow, () => id), { ok: true, convId: 'c1' });
  const none = await newChatResult(Promise.resolve(), () => null);
  assert.equal(none.ok, false);
  assert.match(none.error, /no chat/);
  const thrown = await newChatResult(Promise.reject(new Error('x')), () => null);
  assert.equal(thrown.ok, false);
});
