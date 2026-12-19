'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 4, render surfaces: slide HTML sanitizer + CSP, remote markdown images, model CSS, notice spoofing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const c = require('../electron/artifactcanvas');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

// ---------- 1. slide sanitizer ----------
// Every "<" in the output must start a plain tag we re-wrote ourselves: lowercase-safe names, quoted values
// with no "<" or raw quote in them, and no event-handler attribute.
function assertOutputIsTame(out, label) {
  const tagRe = /<\/?[a-zA-Z][a-zA-Z0-9:_.\-]*(?:\s+[a-zA-Z_:][a-zA-Z0-9_:.\-]*(?:="[^"<]*")?)*\s*>/g;
  const rest = out.replace(tagRe, '');
  assert.ok(!rest.includes('<'), `${label}: a "<" outside a re-written tag in ${JSON.stringify(out)}`);
  for (const t of out.match(tagRe) || []) {
    assert.ok(!/\s(on[a-z]*|srcdoc|formaction)\s*(=|\s|>)/i.test(t.replace(/="[^"]*"/g, '="')), `${label}: handler kept in ${t}`);
    assert.ok(!/^<\/?(script|iframe|object|embed|base|meta|link|form|svg:script)\b/i.test(t), `${label}: dangerous tag kept ${t}`);
    assert.ok(!/=\s*"\s*(javascript|vbscript|data:text)/i.test(t.replace(/&#?\w+;/g, '')), `${label}: script URL kept in ${t}`);
  }
}

const BYPASSES = [
  '<img src=x onerror=alert(1) ">',
  "<img src=x onerror=alert(1) '>",
  '<img src=x onerror=alert(1) "x>',
  '<img src=x onerror\n=alert(1)>',
  '<img src=x onerror\t\r\n = \n alert(1)>',
  '<svg/onload=alert(1)>',
  '<svg\nonload=alert(1)>',
  '<IMG SRC=x ONERROR=alert(1)>',
  '<a href="jav&#x09;ascript:alert(1)">x</a>',
  '<a href="jav&Tab;ascript:alert(1)">x</a>',
  '<a href="&#106;avascript:alert(1)">x</a>',
  '<a href="&#x6A;avascript&colon;alert(1)">x</a>',
  '<a href=" \u0001javascript:alert(1)">x</a>',
  '<a href="JaVaScRiPt:alert(1)">x</a>',
  '<a href=javascript:alert(1)>x</a>',
  '<SCRIPT>alert(1)</SCRIPT>',
  '<script src=//evil/x.js></script>',
  '<scr<script>ipt>alert(1)</script>',
  '<scr\u0000ipt>alert(1)</scr\u0000ipt>',
  '<<script>script>alert(1)<</script>/script>',
  '<img src=x onerror=alert(1)',
  '<div title="a>b" onclick="alert(1)">x</div>',
  '<div title=\'a"b\' onclick=alert(1)>x</div>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<iframe src="javascript:alert(1)">',
  '<object data="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="></object>',
  '<embed src="javascript:alert(1)">',
  '<form action="javascript:alert(1)"><button formaction="javascript:alert(1)">x</button></form>',
  '<base href="//evil/"><meta http-equiv="refresh" content="0;url=//evil"><link rel=stylesheet href=//evil/x.css>',
  '<svg><script>alert(1)</script></svg>',
  '<svg><use href="data:image/svg+xml;base64,AAAA#x"/></svg>',
  '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
  '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
  '<details open ontoggle=alert(1)>',
  '<input autofocus onfocus=alert(1)>',
  '<a href="data:text/html,<script>alert(1)</script>">x</a>',
  '<!--><img src=x onerror=alert(1)>-->',
  '<![CDATA[<img src=x onerror=alert(1)>]]>',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<style>@import "javascript:alert(1)";</style><p style="background:url(javascript:alert(1))">x</p>',
  '<img/src=x/onerror=alert(1)>',
  '<a/href="javascript:alert(1)">x</a>',
  '</p onclick=alert(1)>',
];

test('slide sanitizer: a battery of known bypasses comes out tame', () => {
  for (const b of BYPASSES) assertOutputIsTame(c.sanitizeSlideHtml(b), b);
});

test('slide sanitizer: the reported unpaired-quote payload loses its handler', () => {
  const out = c.sanitizeSlideHtml('<img src=x onerror=alert(1) ">');
  assert.ok(!/onerror/i.test(out), out);
  assert.match(out, /^<img src="x">$/);
});

test('slide sanitizer: split-by-whitespace handlers, entities, case and NULs are gone', () => {
  assert.ok(!/onerror/i.test(c.sanitizeSlideHtml('<img src=x onerror\n=alert(1)>')));
  assert.ok(!/onload/i.test(c.sanitizeSlideHtml('<svg/onload=alert(1)>')));
  assert.ok(!/href/i.test(c.sanitizeSlideHtml('<a href="jav&#x09;ascript:alert(1)">x</a>')));
  assert.ok(!/href/i.test(c.sanitizeSlideHtml('<a href="&#106;avascript:alert(1)">x</a>')), 'numeric entity for the first letter');
  assert.ok(!/href/i.test(c.sanitizeSlideHtml('<A HREF="JAVASCRIPT:alert(1)">x</A>')));
  assert.ok(!/script/i.test(c.sanitizeSlideHtml('<scr\u0000ipt>alert(1)</scr\u0000ipt>')));
  assert.ok(!/<script/i.test(c.sanitizeSlideHtml('<scr<script>ipt>alert(1)</script>')));
});

test('slide sanitizer: the dangerous elements are removed with their content', () => {
  for (const t of ['script', 'iframe', 'object']) {
    const out = c.sanitizeSlideHtml(`<p>a</p><${t} src=x>SECRET-${t}</${t}><p>b</p>`);
    assert.ok(!out.includes('SECRET-' + t) && !new RegExp('<' + t, 'i').test(out), out);
    assert.match(out, /<p>a<\/p>.*<p>b<\/p>/);
  }
  // <embed> has no end tag: the tag goes, the rest of the slide stays.
  { const out = c.sanitizeSlideHtml('<p>a</p><embed src=x><p>b</p>'); assert.ok(!/<embed/i.test(out)); assert.match(out, /<p>a<\/p><p>b<\/p>/); }
  for (const t of ['base', 'meta', 'link', 'form']) assert.ok(!new RegExp('<' + t, 'i').test(c.sanitizeSlideHtml(`<${t} href=x>`)));
});

test('slide sanitizer: ordinary slide markup survives', () => {
  const html = '<h2 class="k" style="color:red">Title</h2><ul><li>One <b>two</b> &amp; three</li></ul><img src="https://x.example/a.png" alt="a &quot;b&quot;"><a href="https://x.example/?a=1&b=2">go</a><a href="#s2">in</a><img src="data:image/png;base64,AAAA"><p>1 &lt; 2</p>';
  const out = c.sanitizeSlideHtml(html);
  assert.match(out, /<h2 class="k" style="color:red">Title<\/h2>/);
  assert.match(out, /<li>One <b>two<\/b> &amp; three<\/li>/);
  assert.match(out, /<img src="https:\/\/x\.example\/a\.png" alt="a &quot;b&quot;">/);
  assert.match(out, /<a href="https:\/\/x\.example\/\?a=1&b=2">go<\/a>/);
  assert.match(out, /<a href="#s2">/);
  assert.match(out, /<img src="data:image\/png;base64,AAAA">/);
  assert.match(out, /<p>1 &lt; 2<\/p>/);
  assert.strictEqual(c.sanitizeSlideHtml('a < b and c <3'), 'a &lt; b and c &lt;3');
  assert.strictEqual(c.sanitizeSlideHtml(null), '');
});

test('slide sanitizer: random splices of the battery never leave a handler or script tag', () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const glue = ['"', "'", ' ', '\n', '/', '<', '>', '=', '&#x3c;', '\u0000'];
  for (let k = 0; k < 400; k++) {
    let s = '';
    for (let m = 0; m < 1 + rnd(4); m++) s += BYPASSES[rnd(BYPASSES.length)] + glue[rnd(glue.length)];
    s = s.slice(rnd(8));
    assertOutputIsTame(c.sanitizeSlideHtml(s), s);
  }
});

test('slide document: a CSP allows only the app runtime script (by hash) and nothing else', () => {
  const built = c.slidesHtml('Deck', JSON.stringify({ title: 'T', slides: [{ title: 'A', html: '<p>x</p><img src=x onerror=alert(1) ">' }] }), null, {});
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(built);
  assert.ok(m, 'slides carry a CSP meta');
  const csp = m[1];
  for (const d of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(d), d);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp) && !/unsafe-eval/.test(csp));
  const script = /<script>([\s\S]*)<\/script><\/body>/.exec(built)[1];
  const hash = crypto.createHash('sha256').update(script, 'utf8').digest('base64');
  assert.ok(csp.includes(`script-src 'sha256-${hash}'`), 'the hash is that of the inline runtime exactly');
  assert.ok(built.indexOf('Content-Security-Policy') < built.indexOf('<style>'), 'the CSP comes before any content');
  assert.strictEqual((built.match(/<script/g) || []).length, 1, 'one script in the document');
  assert.ok(!/onerror/i.test(built.replace(/[\s\S]*<section/, '').split('<script>')[0]), 'the slide body lost the handler');
});

// ---------- 2 + 3. markdown hooks (DOMPurify itself needs a DOM; the config and hooks are plain functions) ----------
function loadMdHelpers() {
  const src = read('src', 'utils', 'appHelpers.jsx');
  const a = src.indexOf('// ---------- Model-output hardening (re-hunt 4)');
  const b = src.indexOf('// Assistant text is sanitised Markdown;');
  assert.ok(a > 0 && b > a, 'hardening block present');
  const body = src.slice(a, b).replace(/^export /gm, '');
  const names = ['MD_PURIFY_CONFIG', 'isRemoteUrl', 'remoteHost', 'mdUponSanitizeAttribute', 'mdAfterSanitizeAttributes', 'katexStyle', 'loadRemoteImage'];
  // eslint-disable-next-line no-new-func
  return new Function('DOMPurifyRoot', `${body}\nreturn { ${names.join(', ')} };`)({ isSupported: false });
}
const H = loadMdHelpers();

class FakeEl {
  constructor(tag, attrs = {}, doc) {
    this.tagName = tag.toUpperCase(); this.nodeType = 1; this.attrs = { ...attrs }; this.ownerDocument = doc; this.replacedWith = null; this.text = '';
  }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  removeAttribute(n) { delete this.attrs[n]; }
  replaceWith(o) { this.replacedWith = o; }
  closest(sel) { return this.inKatex && sel === '.katex' ? this : null; }
  set textContent(v) { this.text = v; }
}
const doc = { createElement: (t) => new FakeEl(t, {}, doc) };
const el = (tag, attrs) => new FakeEl(tag, attrs, doc);

test('markdown: remote images become a click-to-load placeholder, local ones stay', () => {
  const img = el('img', { src: 'https://evil.example/c?d=SECRET', alt: 'x' });
  H.mdAfterSanitizeAttributes(img);
  assert.strictEqual(img.getAttribute('src'), null, 'the real address is removed from the image');
  const ph = img.replacedWith;
  assert.ok(ph && ph.tagName === 'BUTTON');
  assert.strictEqual(ph.getAttribute('class'), 'md-remote-img');
  assert.strictEqual(ph.getAttribute('data-akron-rimg'), 'https://evil.example/c?d=SECRET');
  assert.strictEqual(ph.text, 'Remote image: evil.example — click to load');
  for (const ok of ['data:image/png;base64,AAAA', 'blob:abc', 'file:///Users/me/a.png', 'session:abc', 'a/b.png', './c.png']) {
    const i = el('img', { src: ok }); H.mdAfterSanitizeAttributes(i);
    assert.strictEqual(i.getAttribute('src'), ok); assert.strictEqual(i.replacedWith, null, ok);
  }
  for (const bad of ['HTTP://x/a', '//x/a', ' \nhttps://x/a', 'ftp://x/a']) assert.ok(H.isRemoteUrl(bad), bad);
});

test('markdown: srcset, source, video poster, input image, background and svg image no longer auto-load', () => {
  const si = el('img', { src: 'data:image/png;base64,AA', srcset: 'https://evil.example/a.png 1x, b.png 2x' });
  H.mdAfterSanitizeAttributes(si);
  assert.strictEqual(si.getAttribute('srcset'), null);
  const only = el('img', { srcset: 'https://evil.example/a.png 1x' }); H.mdAfterSanitizeAttributes(only);
  assert.strictEqual(only.getAttribute('srcset'), null);
  assert.ok(only.replacedWith && only.replacedWith.getAttribute('data-akron-rimg') === 'https://evil.example/a.png');
  const s = el('source', { src: 'https://evil.example/v.mp4', srcset: 'https://evil.example/p.png' }); H.mdAfterSanitizeAttributes(s);
  assert.deepStrictEqual(s.attrs, {});
  const v = el('video', { poster: 'https://evil.example/p.png' }); H.mdAfterSanitizeAttributes(v);
  assert.strictEqual(v.getAttribute('poster'), null);
  const i = el('input', { type: 'image', src: 'https://evil.example/i.png' }); H.mdAfterSanitizeAttributes(i);
  assert.strictEqual(i.getAttribute('src'), null);
  const t = el('td', { background: 'https://evil.example/b.png' }); H.mdAfterSanitizeAttributes(t);
  assert.strictEqual(t.getAttribute('background'), null);
  const g = el('image', { href: 'https://evil.example/s.png' }); H.mdAfterSanitizeAttributes(g);
  assert.strictEqual(g.getAttribute('href'), null);
  const x = el('image', { 'xlink:href': 'https://evil.example/s.png' }); H.mdAfterSanitizeAttributes(x);
  assert.strictEqual(x.getAttribute('xlink:href'), null);
  const a = el('a', { href: 'https://example.com/' }); H.mdAfterSanitizeAttributes(a);
  assert.strictEqual(a.getAttribute('href'), 'https://example.com/', 'links are untouched');
});

test('markdown: a model cannot forge the placeholder, only the hook may mark one', () => {
  const forged = el('button', { class: 'md-remote-img', 'data-akron-rimg': 'https://evil.example/x' });
  const data = { attrName: 'data-akron-rimg', attrValue: 'https://evil.example/x', keepAttr: true };
  H.mdUponSanitizeAttribute(forged, data);
  assert.strictEqual(data.keepAttr, false);
  const img = el('img', { src: 'https://evil.example/y' }); H.mdAfterSanitizeAttributes(img);
  const mine = { attrName: 'data-akron-rimg', attrValue: 'https://evil.example/y', keepAttr: true };
  H.mdUponSanitizeAttribute(img.replacedWith, mine);
  assert.strictEqual(mine.keepAttr, true, 'the hook own placeholder is kept if it passes through the sanitizer again');
});

test('markdown: clicking the placeholder loads exactly that http(s) image', () => {
  const img = el('img', { src: 'https://evil.example/c' }); H.mdAfterSanitizeAttributes(img);
  const btn = img.replacedWith; btn.ownerDocument = doc;
  assert.strictEqual(H.loadRemoteImage(btn), true);
  assert.strictEqual(btn.replacedWith.getAttribute('src'), 'https://evil.example/c');
  assert.strictEqual(btn.replacedWith.getAttribute('referrerpolicy'), 'no-referrer');
  const bad = el('button', { 'data-akron-rimg': 'javascript:alert(1)' });
  assert.strictEqual(H.loadRemoteImage(bad), false);
});

test('markdown: style elements and attributes are forbidden; KaTeX keeps sizes only', () => {
  assert.deepStrictEqual(H.MD_PURIFY_CONFIG.FORBID_TAGS, ['style']);
  assert.deepStrictEqual(H.MD_PURIFY_CONFIG.FORBID_ATTR, ['style']);
  const render = (node, value) => { const d = { attrName: 'style', attrValue: value, keepAttr: true }; H.mdUponSanitizeAttribute(node, d); return d; };
  const outside = el('div'); assert.strictEqual(render(outside, 'position:fixed;inset:0').keepAttr, false);
  const k = el('span'); k.inKatex = true;
  // re-hunt 5: model-written .katex gets no styles either; real KaTeX is inserted after sanitising
  assert.strictEqual(render(k, 'height:0.69em;position:fixed').keepAttr, false);
  assert.strictEqual(render(k, 'position:fixed;inset:0').keepAttr, false, 'nothing left, no attribute');
  assert.strictEqual(H.katexStyle('width:calc(100vw)'), '');
});

test('markdown: renderMarkdown uses the hardened config; CSS contains the markdown box', () => {
  const src = read('src', 'utils', 'appHelpers.jsx');
  assert.match(src, /DOMPurify\.sanitize\(html, MD_PURIFY_CONFIG\)/);
  assert.match(src, /addHook\('uponSanitizeAttribute', mdUponSanitizeAttribute\)/);
  assert.match(src, /addHook\('afterSanitizeAttributes', mdAfterSanitizeAttributes\)/);
  const css = read('src', 'styles', 'app-1-base.css');
  assert.match(css, /\.md \{ word-break: break-word; isolation: isolate; contain: layout paint;/);
  assert.match(css, /\.md \.md-remote-img \{/);
});

// ---------- 4. notice spoofing ----------
test('App: only this window may post an akron:notice message', () => {
  const app = read('src', 'App.jsx');
  const line = app.split('\n').find((l) => l.includes("d.type === 'akron:notice'"));
  assert.ok(line && /e\.source === window/.test(line), line);
  assert.ok(app.split('\n').length <= 3491);
  // The only sender is this window's own preload (it posts to itself).
  assert.match(read('electron', 'preload.js'), /window\.postMessage\(\{ type: 'akron:notice'/);
});
