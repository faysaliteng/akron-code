'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 5, render surfaces: math after sanitising, markdown artifact class, SVG/mermaid CSP.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const src = read('src', 'utils', 'appHelpers.jsx');
const a = src.indexOf('// ---------- Model-output hardening (re-hunt 4)');
const b = src.indexOf('// Assistant text is sanitised Markdown;');
const body = src.slice(a, b).replace(/^export /gm, '');
const names = ['MD_PURIFY_CONFIG', 'mdUponSanitizeAttribute', 'newMathNonce', 'neutralizeMathTokens', 'nonceMathTokens', 'restoreMathSafe', 'stripRemoteSvg', 'svgArtifactDoc', 'ARTIFACT_IMG_CSP'];
// eslint-disable-next-line no-new-func
const H = new Function('DOMPurifyRoot', `${body}\nreturn { ${names.join(', ')} };`)({ isSupported: false });

test('style is never kept by the hook, even inside a model-written .katex', () => {
  assert.deepStrictEqual(H.MD_PURIFY_CONFIG.FORBID_ATTR, ['style']);
  const node = { closest: (s) => (s === '.katex' ? {} : null) };
  const d = { attrName: 'style', attrValue: 'position:fixed;width:100vw', keepAttr: true };
  H.mdUponSanitizeAttribute(node, d);
  assert.strictEqual(d.keepAttr, false);
  assert.ok(!/closest\('\.katex'\)/.test(src.slice(a, b)), 'no .katex exception left');
});

test('math placeholders: real ones are restored after sanitising, forged ones are not', () => {
  const nonce = H.newMathNonce();
  assert.ok(nonce.length >= 8);
  const slots = ['<span class="katex" style="height:1em">FRAC</span>'];
  const forged = 'AKMATHSLOT0X and AKMATH' + 'zzz' + 'S0X';
  const text = H.nonceMathTokens(H.neutralizeMathTokens(forged) + ' real AKMATHSLOT0X', nonce);
  // the neutralised forgery is broken, only the genuine token (made after neutralising) was nonced
  assert.ok(!/AKMATHSLOT0X/.test(H.neutralizeMathTokens(forged)));
  const html = `<p>${text}</p>`;
  const out = H.restoreMathSafe(html, slots, nonce);
  assert.strictEqual((out.match(/FRAC/g) || []).length, 1);
  // a forged token with a guessed nonce does nothing
  const f = H.restoreMathSafe('<p>AKMATHguessS0X</p>', slots, nonce);
  assert.ok(!f.includes('FRAC'));
  // block math becomes a block; a token inside an attribute is never replaced
  assert.ok(H.restoreMathSafe(`<p>AKMATH${nonce}S0X</p>`, slots, nonce).startsWith('<div class="math-block">'));
  const attr = H.restoreMathSafe(`<a href="x" title="AKMATH${nonce}S0X">t</a>`, slots, nonce);
  assert.ok(!attr.includes('FRAC'));
});

test('renderMarkdown sanitises first and restores math after; artifact md carries .md', () => {
  assert.match(src, /restoreMathSafe\(DOMPurify\.sanitize\(html, MD_PURIFY_CONFIG\), math\.slots, nonce\)/);
  assert.ok(!/restoreMath\(html, math\.slots\)/.test(src));
  const ws = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(ws, /className="artifact-md md"/);
});

test('SVG and mermaid artifacts: CSP meta in head before content, remote hrefs and url() stripped', () => {
  const doc = H.svgArtifactDoc('<svg><image href="https://evil/?d=S"/><use xlink:href="//evil/x#a"/><use href="#ok"/><rect fill="url(https://evil/p)"/><rect fill="url(#g)"/><feImage href=\'http://e/\'/></svg>');
  assert.ok(doc.includes(`<meta http-equiv="Content-Security-Policy" content="${H.ARTIFACT_IMG_CSP}">`));
  assert.ok(doc.indexOf('Content-Security-Policy') < doc.indexOf('<body'));
  assert.ok(H.ARTIFACT_IMG_CSP.startsWith("default-src 'none'; img-src data: blob:"));
  assert.ok(!/evil|http:\/\/e\//.test(doc.replace(/^[\s\S]*<body[^>]*>/, '')));
  assert.ok(doc.includes('href="#ok"') && doc.includes('url(#g)'));
  const ws = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.ok(!/artifact-mermaid" dangerouslySetInnerHTML/.test(ws), 'mermaid no longer renders into the app DOM');
  assert.strictEqual((ws.match(/svgArtifactDoc\(/g) || []).length, 2, 'svg + mermaid');
  assert.match(ws, /renderMarkdown, svgArtifactDoc,/);
});
