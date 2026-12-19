'use strict';
require('./helpers/seal-home');
// Hunt 50: renderer fixes (side chat answers across chat switches, number fields that clamp per keystroke,
// the Chrome port, stale document previews, queued-message dedupe).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const R = path.join(__dirname, '..');
const src = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');

// Loads a .jsx module's pure exports: React and the component imports are stubbed.
function loadJsx(rel) {
  const out = esbuild.transformSync(src(rel), { loader: 'jsx', format: 'cjs', target: 'node20', jsx: 'automatic' });
  const mod = { exports: {} };
  const reactStub = {
    default: { createElement: () => null },
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn, useMemo: (fn) => fn(),
  };
  const req = (id) => {
    if (id === 'react') return reactStub;
    if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'f' };
    if (id.startsWith('.')) return new Proxy({}, { get: () => () => null });
    return require(id);
  };
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  return mod.exports;
}

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, _m: m };
}

test('a slow side answer lands in its own chat, by id, and never on another chat', () => {
  const { readSideChat, withSideAnswer, saveSideAnswerTo } = loadJsx('src/components/chat/SideChatPane.jsx');
  const A = 'autobot:sidechat:a';
  const B = 'autobot:sidechat:b';
  const st = memStorage({
    [A]: JSON.stringify([{ id: 'x1', q: 'old', a: 'done' }, { id: 'x2', q: 'why?', a: '' }]),
    [B]: JSON.stringify([{ id: 'y1', q: 'b question', a: 'b answer' }]),
  });
  assert.equal(saveSideAnswerTo(st, A, 'x2', 'because'), true);
  assert.deepEqual(readSideChat(st, A).map((x) => x.a), ['done', 'because']);
  assert.deepEqual(readSideChat(st, B), [{ id: 'y1', q: 'b question', a: 'b answer' }]); // B untouched
  // A cleared meanwhile: the answer does not bring the item back
  st.setItem(A, '[]');
  assert.equal(saveSideAnswerTo(st, A, 'x2', 'late'), false);
  assert.deepEqual(readSideChat(st, A), []);
  // by id, not "the last item"
  const list = [{ id: 'p', q: '1', a: '' }, { id: 'q', q: '2', a: '' }];
  assert.deepEqual(withSideAnswer(list, 'p', 'one').map((x) => x.a), ['one', '']);
  assert.deepEqual(withSideAnswer([{ q: 'legacy', a: '' }], undefined, 'z'), [{ q: 'legacy', a: '' }]);
  assert.deepEqual(readSideChat(memStorage({ k: '{bad' }), 'k'), []);
});

test('SideChatPane keeps the list with its key and checks the key when the answer comes', () => {
  const s = src('src', 'components', 'chat', 'SideChatPane.jsx');
  assert.match(s, /const askKey = key;/);
  assert.match(s, /if \(keyRef\.current === askKey\)/);
  assert.match(s, /saveSideAnswerTo\(ls\(\), askKey, id, answer\)/);
  assert.match(s, /localStorage\.setItem\(store\.key, /); // saved under the key the list belongs to
  assert.ok(!/i === xs\.length - 1/.test(s), 'no write to "the last item"');
});

test('number drafts: typing is not clamped per keystroke; blur clamps; port validates', () => {
  const { numberDraftCommit: c, numberDraftLive: live } = loadJsx('src/components/settings/EditorBehaviourCard.jsx');
  const font = { min: 11, max: 20 };
  assert.equal(live('1', font), null); // "1" of "16" is a draft, not 11
  assert.equal(live('16', font), 16);
  assert.equal(live('', font), null);
  assert.equal(live('25', font, true), 20); // a spinner step saves at once
  assert.equal(c('25', font), 20);
  assert.equal(c('1', font), 11);
  assert.equal(c('', font), null); // empty: put back the saved value
  assert.equal(c('abc', font), null);
  const delay = { min: 200, max: 60000, integer: true };
  assert.equal(live('5', delay), null);
  assert.equal(live('5000', delay), 5000);
  assert.equal(c('250.4', delay), 250);
  const term = { min: 8, max: 32, emptyValue: 0 };
  assert.equal(c('', term), 0); // empty terminal size is Auto
  assert.equal(live('1', term), null);
  const port = { min: 1, max: 65535, integer: true, clamp: false, live: false };
  assert.equal(c('', port), null); // was saved as 0
  assert.equal(c('0', port), null);
  assert.equal(c('70000', port), null);
  assert.equal(c('92.5', port), null);
  assert.equal(c('9333', port), 9333);
  assert.equal(live('9', port), null); // the port saves on blur / Enter only
  assert.equal(live('9333', port, true), 9333);
});

test('the font-size, auto-save pause and Chrome port fields use the draft input', () => {
  const ss = src('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.ok(!/onChange=\{\(e\) => patch\(\{ uiSize: Number\(e\.target\.value\) \}\)\}\s*aria-label="UI font size"/.test(ss));
  assert.match(ss, /<NumberDraftInput[^>]*onCommit=\{\(n\) => patch\(\{ uiSize: n \}\)\}\s*aria-label="UI font size"/);
  assert.match(ss, /<NumberDraftInput[^>]*onCommit=\{\(n\) => patch\(\{ monoSize: n \}\)\}\s*aria-label="Code font size"/);
  assert.match(ss, /onChange=\{\(e\) => patch\(\{ uiSize: Number\(e\.target\.value\) \}\)\}\s*aria-label="UI font size slider"/); // slider: immediate
  const eb = src('src', 'components', 'settings', 'EditorBehaviourCard.jsx');
  assert.match(eb, /<NumberDraftInput[^>]*onCommit=\{\(n\) => patchEd\(\{ autoSaveDelay: n \}\)\}/);
  assert.match(eb, /onBlur=\{\(e\) => \{ focused\.current = false; commitFinal\(e\.target\.value\); \}\}/);
  assert.match(eb, /if \(e\.key === 'Enter'\) commitFinal/);
  const mb = src('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(mb, /Chrome port<NumberDraftInput min=\{1\} max=\{65535\}[^>]*integer clamp=\{false\} live=\{false\}/);
  assert.ok(!/chromePort: Number\(e\.target\.value\)/.test(mb));
});

test('a stale document read never overwrites the newer one or clears its spinner', () => {
  const s = src('src', 'components', 'chat', 'DocPreviewPane.jsx');
  assert.match(s, /const seq = \+\+loadSeq\.current;/);
  assert.match(s, /await window\.autobot\.ideReadFile\(\{ path: resolvedPath \}\);\s*if \(!current\(\)\) return;/);
  assert.match(s, /finally \{\s*if \(current\(\)\) setLoading\(false\);/);
  assert.match(s, /if \(current\(\)\) setError\(/);
  assert.match(s, /setLoading\(!!\(resolvedPath && window\.autobot && window\.autobot\.ideReadFile\)\);/);
});

test('queue dedupe only collapses a copy right after the picked message', () => {
  const { pickNextRunnableQueued: pick } = loadJsx('src/components/MessageQueueTray.jsx');
  const q = (id, text, convId = 'c1', extra = {}) => ({ id, text, convId, ...extra });
  let r = pick([q('1', 'continue'), q('2', 'run tests'), q('3', 'continue')]);
  assert.equal(r.next.id, '1');
  assert.deepEqual(r.rest.map((x) => x.id), ['2', '3']); // both continues kept
  r = pick([q('1', 'continue'), q('2', 'continue'), q('3', 'continue'), q('4', 'run tests')]);
  assert.deepEqual(r.rest.map((x) => x.id), ['4']); // a run of copies collapses
  r = pick([q('1', 'continue'), q('o', 'continue', 'c2'), q('2', 'continue')]);
  assert.deepEqual(r.rest.map((x) => x.id), ['o']); // another chat's item does not break the run, and is kept
  r = pick([q('1', 'continue'), q('2', 'continue', 'c1', { atts: [{ name: 'a.png' }] })]);
  assert.deepEqual(r.rest.map((x) => x.id), ['2']); // with attachments: kept
  r = pick([q('1', 'continue'), q('2', 'continue', 'c1', { paused: true }), q('3', 'continue')]);
  assert.deepEqual(r.rest.map((x) => x.id), ['2', '3']);
});
