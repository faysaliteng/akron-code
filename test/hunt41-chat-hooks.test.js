'use strict';
require('./helpers/seal-home');
// Hunt 41 chat-hook fixes: stale subscription callbacks, finished-run card removal, empty thinking text,
// cross-window revision order, and the stale copy-selection cache.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
function load(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const out = esbuild.buildSync({
    stdin: { contents: src, resolveDir: path.dirname(path.join(ROOT, rel)), loader: rel.endsWith('x') ? 'jsx' : 'js' },
    bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external',
    loader: { '.jsx': 'jsx', '.js': 'js' },
  }).outputFiles[0].text;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', out)(m, m.exports, require);
  return m.exports;
}

const ES = load('src/hooks/useAutobotEventStream.js');
const CW = load('src/hooks/useCrossWindowConvSync.js');
const esSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useAutobotEventStream.js'), 'utf8');
const ahSrc = fs.readFileSync(path.join(ROOT, 'src/utils/appHelpers.jsx'), 'utf8');

test('bug 3: a finished run keeps other chats\' and unowned cards', () => {
  const q = [
    { id: 'a', runId: 'rA', convId: 'A' },
    { id: 'b', runId: 'rB', convId: 'B' },
    { id: 'c', runId: null, convId: 'A' },
    { id: 'd', runId: null, convId: 'B' },
    { id: 'e', runId: null, convId: null },
  ];
  assert.deepStrictEqual(ES.dropRunItems(q, { runId: 'rB' }, 'B').map((x) => x.id), ['a', 'c', 'e']);
  // the event has no runId: only the same chat's cards go
  assert.deepStrictEqual(ES.dropRunItems(q, {}, 'B').map((x) => x.id), ['a', 'c', 'e']);
  // nothing known about the chat: nothing is dropped
  assert.strictEqual(ES.dropRunItems(q, {}, null).length, 5);
});

test('bug 5: a thinking event without text adds nothing', () => {
  assert.strictEqual(ES.thinkingText({ type: 'thinking' }), '');
  assert.strictEqual(ES.thinkingText({ text: 'hm' }), 'hm');
  assert.ok(!/last\.text \+ evt\.text/.test(esSrc));
});

test('bug 1: the one-time subscription calls the latest callbacks through a ref', () => {
  assert.ok(/const \{ commitSessionLive, selectConv, newChat, openPreview, setCwd \} = cbRef\.current;/.test(esSrc));
  assert.ok(/cbRef\.current = \{ commitSessionLive, selectConv, newChat, openPreview, setCwd \}/.test(esSrc));
});

test('bug 4: the copy edited later wins over a longer older one; ties fall back to length', () => {
  const m = (n) => Array.from({ length: n }, (_, i) => ({ id: 'm' + i, content: 'x' }));
  const rewound = { id: 'c', messages: m(2), _rev: 200 };
  const longer = { id: 'c', messages: m(4), _rev: 100 };
  assert.strictEqual(CW.newer(rewound, longer), true);
  assert.strictEqual(CW.newer(longer, rewound), false);
  const merged = CW.mergeConvLists([longer], [rewound], {}, new Set());
  assert.strictEqual(merged[0].messages.length, 2);
  // local rewind is not undone by the remote's older longer copy
  assert.strictEqual(CW.mergeConvLists([rewound], [longer], {}, new Set()), null);
  // no revisions: the longer list still wins
  assert.strictEqual(CW.newer({ messages: m(4) }, { messages: m(2) }), true);
  assert.strictEqual(CW.newer({ messages: m(4), _rev: 5 }, { messages: m(2) }), true);
  assert.strictEqual(CW.newer({ messages: m(2), _rev: 7 }, { messages: m(4), _rev: 7 }), false);
});

test('bug 2: the selection cache is cleared on an empty selectionchange and ignored in editable fields', () => {
  const dom = { sel: '', ae: null, listeners: {} };
  const win = { getSelection: () => ({ toString: () => dom.sel }), addEventListener() {}, __akronLastSelection: null };
  const doc = { get activeElement() { return dom.ae; }, addEventListener(t, f) { dom.listeners[t] = f; } };
  const prevW = global.window; const prevD = global.document;
  global.window = win; global.document = doc;
  try {
    const AH = load('src/utils/appHelpers.jsx');
    win.__akronLastSelection = { text: 'old', msgId: '', at: Date.now() };
    dom.ae = { tagName: 'TEXTAREA', value: '', selectionStart: 0, selectionEnd: 0 };
    assert.strictEqual(AH.getActiveSelectedText(), '', 'composer with nothing selected');
    dom.ae = { tagName: 'BODY' };
    assert.strictEqual(AH.getActiveSelectedText(), 'old', 'cache still bridges a button click');
    dom.sel = '';
    dom.listeners.selectionchange();
    assert.strictEqual(AH.getActiveSelectedText(), '', 'cleared after the selection was cleared');
  } finally { global.window = prevW; global.document = prevD; }
  assert.ok(/selectionchange', \(\) => \{ updateCachedSelection\(\); clearCachedSelectionIfEmpty/.test(ahSrc));
});
