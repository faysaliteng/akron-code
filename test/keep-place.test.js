'use strict';
require('./helpers/seal-home');
// The beginning of a long chat comes in above what is being read: the line stays where it was.
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { pathToFileURL } = require('url');

async function load() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keep-place-')), 'k.mjs');
  const r = require('esbuild').transformSync(fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/KeepPlace.jsx'), 'utf8'), { loader: 'jsx', format: 'esm' });
  const near = pathToFileURL(path.join(__dirname, '..', 'src/utils/farPacks.js')).href;
  fs.writeFileSync(out, r.code.replace(/from "[^"]*farPacks\.js"/, `from ${JSON.stringify(near)}`).replace(/from "react"/, `from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)}`));
  return (await import(pathToFileURL(out).href)).KeepPlace;
}
const run = (K, el, prev, next, grow) => { const k = new K(next); k.props = next; const s = k.getSnapshotBeforeUpdate(prev); grow(); k.componentDidUpdate(prev, null, s); return s; };

test('at the end it stays at the end, and in the middle the same line stays in view', async () => {
  const K = await load();
  for (const top of [2400, 900]) {
    const el = { clientHeight: 600, scrollHeight: 3000, scrollTop: top, style: {} }; const box = { current: el };
    run(K, el, { box, chat: 'a', from: 80 }, { box, chat: 'a', from: 40 }, () => { el.scrollHeight += 7354; });
    assert.strictEqual(el.scrollTop, top + 7354); assert.strictEqual(el.style.overflowAnchor, 'none', 'the web view does not move it a second time');
  }
});
test('where the web view kept the place by itself nothing is moved', async () => {
  const K = await load(); let set = 0; const el = { clientHeight: 600, scrollHeight: 3000, style: {}, t: 900, get scrollTop() { return this.t; }, set scrollTop(v) { set++; this.t = v; } }; const box = { current: el };
  run(K, el, { box, chat: 'a', from: 80 }, { box, chat: 'a', from: 40 }, () => { el.scrollHeight += 500; el.t += 500; }); assert.strictEqual(set, 0);
});
test('another chat, a new message at the end or a view that is not shown are none of its business', async () => {
  const K = await load(); const el = { clientHeight: 600, scrollHeight: 3000, scrollTop: 100, style: {} }; const box = { current: el }; const grow = () => { el.scrollHeight += 500; };
  assert.strictEqual(run(K, el, { box, chat: 'a', from: 80 }, { box, chat: 'b', from: 40 }, grow), null); assert.strictEqual(run(K, el, { box, chat: 'a', from: 80 }, { box, chat: 'a', from: 81 }, grow), null);
  el.clientHeight = 0; assert.strictEqual(run(K, el, { box, chat: 'a', from: 80 }, { box, chat: 'a', from: 40 }, grow), null); assert.strictEqual(el.scrollTop, 100);
});
