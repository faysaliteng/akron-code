'use strict';
require('./helpers/seal-home');
// The chat keeps its end when its window changes size, and leaves a reader who scrolled up alone.
const test = require('node:test'); const assert = require('node:assert'); const path = require('path'); const { pathToFileURL } = require('url'); const fs = require('fs');

function box(over = {}) {
  const on = {}; const el = { clientWidth: 440, clientHeight: 600, scrollHeight: 3000, scrollTop: 2400, addEventListener: (k, f) => { on[k] = f; }, removeEventListener: (k) => { delete on[k]; }, ...over };
  const late = []; let changed; class Observer { constructor(f) { changed = f; } observe() { changed(); } disconnect() { changed = null; } }
  return { el, on, opts: { Observer, later: (f) => { late.push(f); return late.length; }, notLater: (n) => { if (n) late[n - 1] = null; } }, size: (o) => { Object.assign(el, o); if (changed) changed(); }, settle: () => late.splice(0).forEach((f) => f && f()), watched: () => !!changed };
}
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src/utils/stayAtEnd.js')).href);

test('at the end, it stays at the end: narrow to wide, and again when the lines have settled', async () => {
  const { stayAtEnd } = await load(); const b = box(); const end = stayAtEnd(b.el, b.opts);
  b.size({ clientWidth: 700, clientHeight: 300, scrollHeight: 2600, scrollTop: 2000 }); assert.strictEqual(b.el.scrollTop, 2600, 'set to the very end; the browser cuts it to what there is');
  b.el.scrollTop = 2300; b.el.scrollHeight = 2750; b.settle(); assert.strictEqual(b.el.scrollTop, 2750); end(); assert.strictEqual(b.watched(), false); assert.deepStrictEqual(Object.keys(b.on), []);
});
test('the scroll that the browser makes while the size changes is not taken for the reader', async () => {
  const { stayAtEnd } = await load(); const b = box(); stayAtEnd(b.el, b.opts);
  Object.assign(b.el, { clientWidth: 700, clientHeight: 300, scrollHeight: 2600, scrollTop: 1900 }); b.on.scroll(); b.size({}); assert.strictEqual(b.el.scrollTop, 2600);
});
test('somebody who scrolled up is left where they are; back at the end they are followed again', async () => {
  const { stayAtEnd } = await load(); const b = box(); stayAtEnd(b.el, b.opts);
  b.el.scrollTop = 900; b.on.scroll(); b.size({ clientWidth: 700, clientHeight: 300 }); b.settle(); assert.strictEqual(b.el.scrollTop, 900);
  b.el.scrollTop = 2650; b.on.scroll(); b.size({ clientHeight: 250 }); assert.strictEqual(b.el.scrollTop, 3000);
});
test('a chat opened at one of its messages, or shown again after it was hidden, is not moved', async () => {
  const { stayAtEnd } = await load(); const b = box({ scrollTop: 500 }); stayAtEnd(b.el, b.opts); b.size({ clientHeight: 400 }); assert.strictEqual(b.el.scrollTop, 500);
  const c = box({ clientWidth: 0, clientHeight: 0, scrollHeight: 0, scrollTop: 0 }); stayAtEnd(c.el, c.opts); c.size({ clientWidth: 700, clientHeight: 300, scrollHeight: 2600, scrollTop: 40 }); assert.strictEqual(c.el.scrollTop, 40);
});
test('the chat uses it', () => { assert.match(fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/WorkspaceViews.jsx'), 'utf8'), /useEffect\(\(\) => stayAtEnd\(chatRootRef\.current\), \[\]\);/); });
