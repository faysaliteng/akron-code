require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// The model picker hangs off the model chip's right edge. In the narrow "Using your computer"
// window it ran off the left side of the window (owner's screenshot, 21 Dec). viewportFit slides
// an anchored popover back inside the window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = () => import('../src/utils/keepInViewport.js');
const box = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });

test('narrow window: a picker running off the left edge slides right', async () => {
  const { viewportFit } = await load();
  // 430 px window, chip's right edge at 360, picker 414 px wide (100vw - 16) → left at -54
  assert.deepEqual(viewportFit(box(-54, 200, 414, 500), { width: 430, height: 900 }), { dx: 62, maxHeight: null });
});

test('a picker that already fits is left alone', async () => {
  const { viewportFit } = await load();
  assert.deepEqual(viewportFit(box(600, 200, 468, 500), { width: 1400, height: 900 }), { dx: 0, maxHeight: null });
});

test('off the right edge slides left; wider than the window lines up with the left margin', async () => {
  const { viewportFit } = await load();
  assert.equal(viewportFit(box(1000, 100, 468, 400), { width: 1400, height: 900 }).dx, -76);
  assert.equal(viewportFit(box(-40, 100, 600, 400), { width: 500, height: 900 }).dx, 48);
});

test('a top cut off by a short window caps the height instead', async () => {
  const { viewportFit } = await load();
  assert.deepEqual(viewportFit(box(20, -120, 400, 680), { width: 900, height: 600 }), { dx: 0, maxHeight: 552 });
});

test('bad input changes nothing', async () => {
  const { viewportFit } = await load();
  assert.deepEqual(viewportFit(null, { width: 400, height: 400 }), { dx: 0, maxHeight: null });
  assert.deepEqual(viewportFit(box(0, 0, 10, 10), { width: 0, height: 0 }), { dx: 0, maxHeight: null });
});

test('the input bar keeps the open model picker inside the window', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/InputBarView.jsx'), 'utf8');
  assert.match(src, /import \{ keepInViewport \} from '\.\.\/\.\.\/utils\/keepInViewport\.js'/);
  assert.match(src, /return keepInViewport\(modelMenuRef\.current\);/);
});
