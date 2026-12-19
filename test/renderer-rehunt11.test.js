require('./helpers/seal-home');
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const load = () => import('../src/utils/imageAttach.js');

test('a bound setter writes to the chat it was made for, even after the active chat changed', async () => {
  const { makeChatSetter, applyChatAttachmentUpdate } = await load();
  let state = { a: [{ id: 1 }] };
  const setByChat = (fn) => { state = fn(state); };
  const toA = makeChatSetter(setByChat, 'a');
  const toB = makeChatSetter(setByChat, 'b');
  toB((x) => [...x, { id: 2 }]);
  toA((x) => [...x, { id: 3 }]);
  assert.deepEqual(state.a.map((x) => x.id), [1, 3]);
  assert.deepEqual(state.b.map((x) => x.id), [2]);
  toB([]);
  assert.ok(!('b' in state));
  assert.equal(applyChatAttachmentUpdate(state, 'zz', []), state);
});

test('clearing the draft bucket removes it (sent screenshot does not reappear in the next new chat)', async () => {
  const { makeChatSetter } = await load();
  let state = { draft: [{ id: 1, isImage: true }] };
  makeChatSetter((fn) => { state = fn(state); }, 'draft')([]);
  assert.deepEqual(state, {});
});

test('useChatAttachments captures the key when set is called and exposes bindChat', () => {
  const s = read('src/utils/imageAttach.js');
  assert.match(s, /const set = useCallback\(\(upd\) => \{ const k = keyRef\.current; setByChat/);
  assert.match(s, /bindChat/);
  assert.match(read('src/components/chat/InputBarView.jsx'), /bindAttachments \? bindAttachments\(\)/);
  assert.match(read('src/App.jsx'), /bindChatAttachments\(\)\(\(a\)/);
});

test('alpha anywhere in the image is found, not just the top-left corner', async () => {
  const { canvasHasAlpha } = await load();
  const w = 300; const d = new Uint8ClampedArray(w * w * 4).fill(255);
  assert.equal(canvasHasAlpha(d), false);
  d[(250 * w + 250) * 4 + 3] = 0;
  assert.equal(canvasHasAlpha(d), true);
});

test('phone send to an unknown chat returns an error instead of using the active chat', () => {
  assert.match(read('src/App.jsx'), /if \(req\.convId && !conv\) return \{ error: 'chat not found' \}/);
});

test('i18n lookup ignores inherited properties', () => {
  const s = read('src/i18n-dom.js');
  assert.match(s, /hasOwnProperty\.call\(dict, key\)/);
  assert.match(s, /typeof tr !== 'string'/);
});

test('code, terminals, diffs and paths stay LTR under dir=rtl', () => {
  const css = read('src/styles/rtl-code-ltr.css');
  for (const sel of ['pre', 'code', '.xterm', '.monaco-editor', '.tool-output', '.tool-args', '.code-diff', '.cwd']) assert.ok(css.includes(sel), sel);
  assert.match(css, /direction: ltr;\s*unicode-bidi: isolate;\s*text-align: left/);
  assert.match(read('src/main.jsx'), /rtl-code-ltr\.css/);
});

test('repo-packs re-approval fails closed when the commit cannot be read', () => {
  const s = read('electron/repo-packs.js');
  assert.ok(!/baseline === nowHash && opts\.commit && mcpRunsPluginCode/.test(s));
  assert.match(s, /approved \? approved !== \(opts\.commit \|\| ''\) : false/);
});
