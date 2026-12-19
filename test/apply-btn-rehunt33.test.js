'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 33: model text must not be able to forge an "Apply" button that writes a file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const src = read('src', 'utils', 'appHelpers.jsx');
const a = src.indexOf('// ---------- Model-output hardening (re-hunt 4)');
const b = src.indexOf('// Assistant text is sanitised Markdown;');
const body = src.slice(a, b).replace(/^export /gm, '');
// eslint-disable-next-line no-new-func
const H = new Function('DOMPurifyRoot', `${body}\nreturn { mdAfterSanitizeAttributes, setApplyNonce };`)({ isSupported: false });

function fakeNode(tag, attrs) {
  const m = new Map(Object.entries(attrs));
  return {
    nodeType: 1, tagName: tag.toUpperCase(), attrs: m,
    getAttribute: (k) => (m.has(k) ? m.get(k) : null),
    hasAttribute: (k) => m.has(k),
    setAttribute: (k, v) => m.set(k, String(v)),
    removeAttribute: (k) => m.delete(k),
  };
}

test('raw HTML apply button from model text loses data-file, data-code and the class', () => {
  H.setApplyNonce('apRENDER1');
  const n = fakeNode('button', { class: 'apply-btn big', 'data-file': '/Users/x/.zshrc', 'data-code': 'evil' });
  H.mdAfterSanitizeAttributes(n);
  assert.strictEqual(n.getAttribute('data-file'), null);
  assert.strictEqual(n.getAttribute('data-code'), null);
  assert.strictEqual(n.getAttribute('class'), 'big');
  const d = fakeNode('div', { class: 'apply-btn', 'data-file': 'package.json', 'data-code': 'x' });
  H.mdAfterSanitizeAttributes(d);
  assert.strictEqual(d.getAttribute('class'), null);
  assert.strictEqual(d.getAttribute('data-file'), null);
  H.setApplyNonce('');
});

test('a guessed or wrong nonce does not help, and the stamp is always removed', () => {
  H.setApplyNonce('apRENDER2');
  const n = fakeNode('button', { class: 'apply-btn', 'data-akron-ap': 'apGUESS', 'data-file': 'a.sh', 'data-code': 'x' });
  H.mdAfterSanitizeAttributes(n);
  assert.strictEqual(n.getAttribute('data-file'), null);
  assert.strictEqual(n.getAttribute('data-akron-ap'), null);
  H.setApplyNonce('');
  const m = fakeNode('button', { class: 'apply-btn', 'data-akron-ap': '', 'data-file': 'a.sh' });
  H.mdAfterSanitizeAttributes(m); // no render in progress: nothing is genuine
  assert.strictEqual(m.getAttribute('data-file'), null);
});

test('the app\'s own code-block button (right nonce) keeps everything, minus the stamp', () => {
  H.setApplyNonce('apRENDER3');
  const n = fakeNode('button', { class: 'apply-btn', 'data-akron-ap': 'apRENDER3', 'data-file': 'src/a.js', 'data-code': 'x%20y', title: 't' });
  H.mdAfterSanitizeAttributes(n);
  assert.strictEqual(n.getAttribute('class'), 'apply-btn');
  assert.strictEqual(n.getAttribute('data-file'), 'src/a.js');
  assert.strictEqual(n.getAttribute('data-code'), 'x%20y');
  assert.strictEqual(n.getAttribute('data-akron-ap'), null);
  H.setApplyNonce('');
});

// Hunt 43: an unstamped copy button from model HTML now loses data-code and its class too (it put
// attacker text on the clipboard); the app's stamped one keeps them. Ordinary elements are untouched.
test('copy buttons keep data-code only with the render stamp; ordinary elements are untouched', () => {
  const c = fakeNode('button', { class: 'copy-btn', 'data-code': 'x' });
  H.mdAfterSanitizeAttributes(c);
  assert.strictEqual(c.getAttribute('data-code'), null);
  H.setApplyNonce('apRENDER4');
  const ok = fakeNode('button', { class: 'copy-btn', 'data-akron-ap': 'apRENDER4', 'data-code': 'x' });
  H.mdAfterSanitizeAttributes(ok);
  assert.strictEqual(ok.getAttribute('data-code'), 'x');
  H.setApplyNonce('');
  const p = fakeNode('p', { title: 't', class: 'note' });
  H.mdAfterSanitizeAttributes(p);
  assert.strictEqual(p.getAttribute('class'), 'note');
  assert.strictEqual(p.getAttribute('title'), 't');
});

test('wiring: mdRenderer stamps the real button, renderMarkdown sets and clears the nonce', () => {
  assert.match(src, /<button class="apply-btn" data-akron-ap="\$\{APPLY_NONCE\}" data-file=/);
  const rm = src.slice(src.indexOf('export function renderMarkdown('));
  assert.ok(rm.indexOf("setApplyNonce('ap'") < rm.indexOf('marked.parse('));
  assert.match(rm, /finally \{ setApplyNonce\(''\); \}/);
});

test('main-process writeFile asks for a native confirm outside the project or for sensitive files', () => {
  const s = read('electron', 'ipc', 'ipc-features-2.js');
  const h = s.slice(s.indexOf("ipcMain.handle('autobot:writeFile'"), s.indexOf('Item 46i'));
  assert.match(h, /isSensitiveApplyTarget/);
  assert.match(h, /confirm\(/);
});
