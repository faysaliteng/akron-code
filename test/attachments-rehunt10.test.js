require('./helpers/seal-home');
'use strict';
// Attachments: pictures are downscaled and only the newest picture message is re-sent, documents go to
// main as raw bytes, and composer attachments are kept per chat.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const load = () => import('../src/utils/imageAttach.js');
const img = (name) => ({ name, isImage: true, dataUrl: 'data:image/png;base64,AAAA' });
const userMsg = (text, atts) => ({ role: 'user', content: text, attachments: atts });

test('only the newest user message with pictures carries image parts; older ones become a text placeholder', async () => {
  const { buildPayloadMessages } = await load();
  const out = buildPayloadMessages([
    userMsg('one', [img('a.png')]), { role: 'assistant', content: 'ok' },
    userMsg('two', [img('b.png')]), { role: 'assistant', content: 'ok' },
    userMsg('three', [img('c.png')]),
  ]);
  assert.equal(typeof out[0].content, 'string');
  assert.match(out[0].content, /\[image: a\.png — sent earlier\]/);
  assert.match(out[2].content, /\[image: b\.png — sent earlier\]/);
  assert.ok(Array.isArray(out[4].content));
  assert.equal(out[4].content.filter((p) => p.type === 'image_url').length, 1);
  assert.equal(out.filter((m) => Array.isArray(m.content)).length, 1);
});

test('a later text-only turn keeps the last picture message as the one that carries images', async () => {
  const { buildPayloadMessages } = await load();
  const out = buildPayloadMessages([userMsg('look', [img('a.png')]), { role: 'assistant', content: 'ok' }, userMsg('and?')]);
  assert.ok(Array.isArray(out[0].content));
  assert.equal(out[2].content, 'and?');
});

test('non-image files still inline as before', async () => {
  const { buildPayloadMessages } = await load();
  const out = buildPayloadMessages([userMsg('x', [{ name: 'n.txt', isText: true, content: 'hello', size: 5 }])]);
  assert.match(out[0].content, /--- FILE: n\.txt ---\nhello/);
});

test('target dimensions: long side capped at 1568, never enlarged', async () => {
  const { targetDimensions } = await load();
  assert.deepEqual(targetDimensions(3136, 1568), { width: 1568, height: 784, scaled: true });
  assert.deepEqual(targetDimensions(1000, 4000), { width: 392, height: 1568, scaled: true });
  assert.deepEqual(targetDimensions(800, 600), { width: 800, height: 600, scaled: false });
  assert.equal(targetDimensions(10000, 1).height, 1);
});

test('type decisions: photos to JPEG 0.85, small PNG and transparency stay PNG, big GIF/SVG rejected', async () => {
  const { imageDecision } = await load();
  assert.deepEqual(imageDecision({ type: 'image/jpeg', size: 5e6 }), { action: 'reencode', type: 'image/jpeg', quality: 0.85 });
  assert.equal(imageDecision({ type: 'image/png', size: 5e5 }).type, 'image/png');
  assert.equal(imageDecision({ type: 'image/png', size: 5e6 }).type, 'image/jpeg');
  assert.equal(imageDecision({ type: 'image/webp', size: 5e6, hasAlpha: true }).type, 'image/png');
  assert.equal(imageDecision({ type: 'image/gif', size: 1000 }).action, 'keep');
  assert.equal(imageDecision({ type: 'image/gif', size: 5e6 }).action, 'reject');
  assert.match(imageDecision({ type: 'image/svg+xml', size: 5e6 }).reason, /SVG/);
});

test('extractAttachment accepts a Uint8Array and ArrayBuffer and still rejects over 25 MB', async () => {
  const ds = require('../electron/doc-studio');
  const seen = [];
  const orig = ds.extractAttachmentFile;
  ds.extractAttachmentFile = async (o) => { seen.push(o.buffer); return { content: 'x', format: 'f' }; };
  const handlers = {};
  try {
    require('../electron/ipc/ipc-features-2.js')({ ipcMain: { handle: (n, f) => { handlers[n] = f; }, on() {} } });
  } catch (_) { /* later registrations may need more of ctx; the handler is registered first */ }
  try {
    const h = handlers['autobot:extractAttachment'];
    assert.ok(h, 'handler registered');
    const r1 = await h({}, { name: 'a.pdf', buffer: new Uint8Array([1, 2, 3]) });
    const r2 = await h({}, { name: 'a.pdf', buffer: new Uint8Array([4, 5]).buffer });
    assert.equal(r1.content, 'x'); assert.equal(r2.content, 'x');
    assert.ok(Buffer.isBuffer(seen[0]) && seen[0].equals(Buffer.from([1, 2, 3])));
    assert.ok(Buffer.isBuffer(seen[1]) && seen[1].equals(Buffer.from([4, 5])));
    const big = await h({}, { name: 'a.pdf', buffer: new Uint8Array(25 * 1024 * 1024 + 1) });
    assert.equal(big.ok, false); assert.equal(seen.length, 2);
  } finally { ds.extractAttachmentFile = orig; }
});

test('the renderer sends the raw bytes, not a JS array', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/utils/appHelpers.jsx'), 'utf8');
  assert.doesNotMatch(src, /Array\.from\(new Uint8Array\(ab\)\)/);
  assert.match(src, /buffer: ab \? new Uint8Array\(ab\)/);
  assert.match(src, /imageToDataUrl\(f\)/);
});

test('composer attachments are kept per chat', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(app, /\[attachments, setAttachments(?:, bindChatAttachments)?(?:, clearChatAttachments)?\] = useChatAttachments\(activeId\)/);
  assert.doesNotMatch(app, /\[attachments, setAttachments\] = useState/);
  assert.ok(app.split('\n').length <= 3491, 'App.jsx line limit');
  const helper = fs.readFileSync(path.join(ROOT, 'src/utils/imageAttach.js'), 'utf8');
  assert.match(helper, /keyRef\.current/);
  assert.match(helper, /byChat\[key\]/);
});
