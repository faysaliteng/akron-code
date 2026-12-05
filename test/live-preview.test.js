'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Live Preview pure helpers: selector generation over a fake DOM, URL
// allowlisting, dev-server detection from terminal output and package.json,
// React fiber reading and prompt formatting. No network, no Electron.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
let H;
test.before(async () => {
  H = await import('../src/ide/preview/previewHelpers.js');
});

// ---- fake DOM ------------------------------------------------------------
class El {
  constructor(tag, { id = '', cls = '', attrs = {} } = {}, children = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.className = cls;
    this.attrs = Object.assign({}, attrs);
    if (id) this.attrs.id = id;
    if (cls) this.attrs.class = cls;
    this.parentElement = null;
    this.children = [];
    children.forEach((c) => this.append(c));
  }
  append(c) { c.parentElement = this; this.children.push(c); return c; }
  appendChild(c) { return this.append(c); }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
}
const h = (tag, props, ...kids) => new El(tag, props || {}, kids.flat());

function all(root) {
  const out = [];
  const walk = (n) => { out.push(n); n.children.forEach(walk); };
  walk(root);
  return out;
}

// Minimal matcher for the selector subset buildUniqueSelector emits:
// segments joined by " > ", each [tag][#id][.cls…][[attr="v"]][:nth-of-type(n)].
function unescapeCss(s) {
  return s.replace(/\\3(\d) /g, '$1').replace(/\\(.)/g, '$1');
}
function parseSegment(seg) {
  const out = { tag: '', id: '', classes: [], attrs: [], nth: 0 };
  let rest = seg;
  const nth = /:nth-of-type\((\d+)\)$/.exec(rest);
  if (nth) { out.nth = Number(nth[1]); rest = rest.slice(0, nth.index); }
  const attrRe = /\[([a-z-]+)="((?:[^"\\]|\\.)*)"\]/g;
  let am;
  while ((am = attrRe.exec(rest))) out.attrs.push([am[1], am[2].replace(/\\(.)/g, '$1')]);
  rest = rest.replace(attrRe, '');
  const tm = /^[a-z][a-z0-9-]*/.exec(rest);
  if (tm) { out.tag = tm[0]; rest = rest.slice(tm[0].length); }
  const tokens = rest.match(/[#.](?:\\3\d |\\.|[^#.\\])+/g) || [];
  for (const t of tokens) {
    if (t[0] === '#') out.id = unescapeCss(t.slice(1));
    else out.classes.push(unescapeCss(t.slice(1)));
  }
  return out;
}
function matchSeg(n, s) {
  if (s.tag && n.tagName.toLowerCase() !== s.tag) return false;
  if (s.id && n.id !== s.id) return false;
  const cls = String(n.className || '').split(/\s+/).filter(Boolean);
  if (!s.classes.every((c) => cls.includes(c))) return false;
  if (!s.attrs.every(([k, v]) => n.getAttribute(k) === v)) return false;
  if (s.nth) {
    if (!n.parentElement) return false;
    const same = n.parentElement.children.filter((k) => k.tagName === n.tagName);
    if (same.indexOf(n) + 1 !== s.nth) return false;
  }
  return true;
}
function querySelectorAll(root, selector) {
  const segs = selector.split(' > ').map(parseSegment);
  return all(root).filter((n) => {
    let cur = n;
    for (let i = segs.length - 1; i >= 0; i--) {
      if (!cur || !matchSeg(cur, segs[i])) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function sampleDom() {
  const btnA = h('button', { cls: 'btn primary' });
  const btnB = h('button', { cls: 'btn' });
  const item2 = h('li', { cls: 'item Card_root__a1b2c' }, h('span', { cls: 'label' }));
  const doc = h('html', {},
    h('body', {},
      h('header', { id: 'top' }, h('nav', {}, h('a', { attrs: { href: '/' } }), h('a', { attrs: { href: '/about' } }))),
      h('main', {},
        h('section', { cls: 'hero' }, h('h1', {}), btnA, btnB),
        h('ul', { id: ':r1:' }, h('li', { cls: 'item' }), item2, h('li', { cls: 'item' })),
        h('form', {}, h('input', { attrs: { name: 'email' } }), h('input', { attrs: { name: 'email' } }), h('input', { attrs: { 'data-testid': 'search-box' } })),
        h('div', { id: 'app-1234567' }, h('p', { cls: 'md:flex w-1/2 note' })),
      )));
  return { doc, btnA, btnB, item2 };
}

// ---- selector generation -------------------------------------------------
test('buildUniqueSelector: stable id wins', () => {
  const { doc } = sampleDom();
  const header = all(doc).find((n) => n.id === 'top');
  assert.strictEqual(H.buildUniqueSelector(header), '#top');
});

test('buildUniqueSelector: anchors at a unique ancestor id and adds nth-of-type', () => {
  const { doc } = sampleDom();
  const about = all(doc).find((n) => n.getAttribute('href') === '/about');
  const sel = H.buildUniqueSelector(about);
  assert.strictEqual(sel, '#top > nav > a:nth-of-type(2)');
  assert.deepStrictEqual(querySelectorAll(doc, sel), [about]);
});

test('buildUniqueSelector: data-testid preferred; duplicate name falls back to a path', () => {
  const { doc } = sampleDom();
  const inputs = all(doc).filter((n) => n.tagName === 'INPUT');
  assert.strictEqual(H.buildUniqueSelector(inputs[2]), '[data-testid="search-box"]');
  const s1 = H.buildUniqueSelector(inputs[1]);
  assert.ok(!s1.includes('[name='), 'non-unique name must not be used: ' + s1);
  assert.deepStrictEqual(querySelectorAll(doc, s1), [inputs[1]]);
});

test('buildUniqueSelector: skips React useId, numeric ids, CSS-module hashes and Tailwind variants', () => {
  const { doc, item2 } = sampleDom();
  const sel = H.buildUniqueSelector(item2);
  assert.ok(!sel.includes(':r1:') && !sel.includes('\\:r1'), sel);
  assert.ok(!sel.includes('Card_root'), sel);
  assert.ok(sel.includes('li.item:nth-of-type(2)'), sel);
  assert.deepStrictEqual(querySelectorAll(doc, sel), [item2]);

  const p = all(doc).find((n) => n.tagName === 'P');
  const ps = H.buildUniqueSelector(p);
  assert.ok(!ps.includes('app-1234567'), ps);
  assert.ok(ps.endsWith('p.note'), ps);
  assert.deepStrictEqual(querySelectorAll(doc, ps), [p]);
});

test('buildUniqueSelector: every element in the fake DOM gets a selector matching only itself', () => {
  const { doc } = sampleDom();
  for (const n of all(doc)) {
    const sel = H.buildUniqueSelector(n);
    assert.ok(sel, 'empty selector for ' + n.tagName);
    assert.deepStrictEqual(querySelectorAll(doc, sel), [n], `${sel} must match only its element`);
  }
});

test('buildUniqueSelector: isUnique callback shortens the path', () => {
  const { doc, btnA } = sampleDom();
  const isUnique = (s) => querySelectorAll(doc, s).length === 1;
  const short = H.buildUniqueSelector(btnA, { isUnique });
  assert.strictEqual(short, 'button.btn.primary:nth-of-type(1)');
  assert.deepStrictEqual(querySelectorAll(doc, short), [btnA]);
  assert.strictEqual(H.buildUniqueSelector(null), '');
  assert.strictEqual(H.buildUniqueSelector({ nodeType: 3 }), '');
});

test('buildUniqueSelector: escapes ids that start with a digit or carry punctuation', () => {
  const el = h('div', { id: '9lives' });
  h('body', {}, el);
  assert.strictEqual(H.buildUniqueSelector(el), '#\\39 lives');
  const el2 = h('div', { id: 'a.b' });
  h('body', {}, el2);
  assert.strictEqual(H.buildUniqueSelector(el2), '#a\\.b');
});

// ---- React fiber ---------------------------------------------------------
test('readReactInfo: component name, _debugSource and owners (React 18)', () => {
  function TodoItem() {}
  function TodoList() {}
  const App = { displayName: 'App' };
  const appFiber = { type: App, return: null };
  const listFiber = { type: TodoList, return: appFiber, _debugOwner: appFiber };
  const itemFiber = { type: TodoItem, return: listFiber, _debugOwner: listFiber, memoizedProps: { todo: 1, onToggle: 2, children: 3 }, _debugSource: { fileName: '/src/TodoList.jsx', lineNumber: 12, columnNumber: 9 } };
  const hostFiber = { type: 'button', return: itemFiber, _debugOwner: itemFiber, _debugSource: { fileName: 'http://localhost:5173/src/TodoItem.jsx?t=1', lineNumber: 7, columnNumber: 5 } };
  const el = { nodeType: 1, tagName: 'BUTTON', ['__reactFiber$abc123']: hostFiber };
  const info = H.readReactInfo(el);
  assert.strictEqual(info.component, 'TodoItem');
  assert.strictEqual(info.source.lineNumber, 7);
  assert.strictEqual(info.componentSource.fileName, '/src/TodoList.jsx');
  assert.deepStrictEqual(info.owners, ['TodoItem', 'TodoList', 'App']);
  assert.deepStrictEqual(info.propNames, ['todo', 'onToggle']);
  assert.strictEqual(H.prettySourcePath(info.source.fileName), '/src/TodoItem.jsx');
});

test('readReactInfo: forwardRef/memo names and React 19 _debugStack; null for plain DOM', () => {
  function Inner() {}
  const memoType = { $$typeof: Symbol.for('react.memo'), type: { render: Inner } };
  const comp = { type: memoType, return: null };
  const stack = [
    'Error: react-stack-top-frame',
    '    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)',
    '    at Inner (http://localhost:5173/src/Inner.tsx?t=2:14:7)',
  ].join('\n');
  const host = { type: 'div', return: comp, _debugStack: { stack } };
  const info = H.readReactInfo({ ['__reactFiber$x']: host });
  assert.strictEqual(info.component, 'Inner');
  assert.deepStrictEqual(info.source, { fileName: 'http://localhost:5173/src/Inner.tsx?t=2', lineNumber: 14, columnNumber: 7 });
  assert.strictEqual(H.readReactInfo({ nodeType: 1 }), null);
  assert.strictEqual(H.readReactInfo(null), null);
});

// ---- URL allowlisting ----------------------------------------------------
test('classifyPreviewUrl: localhost, loopback, LAN allowed; others warn; bad schemes refused', () => {
  const c = H.classifyPreviewUrl;
  assert.deepStrictEqual([c('localhost:5173').url, c('localhost:5173').kind], ['http://localhost:5173/', 'loopback']);
  assert.strictEqual(c(':3000').url, 'http://localhost:3000/');
  assert.strictEqual(c('5173').url, 'http://localhost:5173/');
  assert.strictEqual(c('http://0.0.0.0:8000/x').url, 'http://localhost:8000/x');
  assert.strictEqual(c('http://127.0.0.1:4321').kind, 'loopback');
  assert.strictEqual(c('http://[::1]:3000').kind, 'loopback');
  assert.strictEqual(c('http://app.localhost:3000').kind, 'loopback');
  for (const lan of ['http://192.168.1.20:5173', 'http://10.0.0.5', 'http://172.20.1.1:8080', 'http://devbox:3000', 'http://my-mac.local:5173', 'http://100.101.1.2:3000']) {
    const r = c(lan);
    assert.ok(r.ok && r.allowed && r.kind === 'lan', lan + ' → ' + JSON.stringify(r));
  }
  const remote = c('https://example.com');
  assert.ok(remote.ok && !remote.allowed && remote.kind === 'remote' && /not a local/.test(remote.warning));
  assert.strictEqual(c('http://172.32.0.1').kind, 'remote');
  assert.strictEqual(c('http://8.8.8.8').kind, 'remote');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'ftp://x.com', '', 'http://user:pw@localhost:3000']) {
    assert.strictEqual(c(bad).ok, false, bad);
  }
});

// ---- dev server detection -----------------------------------------------
test('detectDevUrlFromOutput: Vite banner with ANSI colours prefers Local', () => {
  const out = '\u001b[32m  VITE v5.4.0\u001b[39m  ready in \u001b[1m312\u001b[22m ms\r\n\r\n  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\r\n  \u001b[32m➜\u001b[39m  \u001b[1mNetwork\u001b[22m: http://192.168.1.4:5173/\r\n';
  assert.deepStrictEqual(H.detectDevUrlFromOutput(out), { url: 'http://localhost:5173/', port: 5173, host: 'localhost' });
});

test('detectDevUrlFromOutput: Next, Django, Python, Express-style and debugger noise', () => {
  const d = H.detectDevUrlFromOutput;
  assert.strictEqual(d('  ▲ Next.js 14.2.3\n  - Local:        http://localhost:3000\n  - Environments: .env').url, 'http://localhost:3000/');
  assert.strictEqual(d('Starting development server at http://127.0.0.1:8000/\nQuit the server with CONTROL-C.').url, 'http://127.0.0.1:8000/');
  assert.strictEqual(d('Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...').url, 'http://localhost:8000/');
  assert.strictEqual(d('Server listening on port 4000').url, 'http://localhost:4000/');
  assert.strictEqual(d('Debugger listening on ws://127.0.0.1:9229/abc'), null);
  assert.strictEqual(d('compiled successfully in 200ms'), null);
  assert.strictEqual(d('old: http://localhost:3000\nrestarted\nLocal: http://localhost:3001/').port, 3001);
});

test('detectDevServerFromPackageJson: framework defaults, explicit ports and hosts', () => {
  const d = H.detectDevServerFromPackageJson;
  assert.strictEqual(d({ scripts: { dev: 'vite' } }).url, 'http://localhost:5173/');
  assert.strictEqual(d({ scripts: { dev: 'vite --host 127.0.0.1' } }).url, 'http://127.0.0.1:5173/');
  assert.strictEqual(d({ scripts: { dev: 'next dev -p 3001' } }).url, 'http://localhost:3001/');
  assert.strictEqual(d({ scripts: { start: 'react-scripts start' } }).port, 3000);
  assert.strictEqual(d({ scripts: { dev: 'astro dev --port=4400' } }).port, 4400);
  assert.strictEqual(d({ scripts: { start: 'ng serve' } }).framework, 'Angular');
  assert.strictEqual(d({ scripts: { dev: 'PORT=8081 node server.js' } }).port, 8081);
  assert.strictEqual(d(JSON.stringify({ scripts: { dev: 'node server.js' }, devDependencies: { vite: '^5' } })).port, 5173);
  const unknown = d({ scripts: { dev: 'node server.js' } });
  assert.strictEqual(unknown.url, null);
  assert.strictEqual(unknown.script, 'dev');
  assert.strictEqual(d({ scripts: { test: 'jest' } }), null);
  assert.strictEqual(d('not json'), null);
  // This repo's own dev script
  const own = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(d(own).url, 'http://127.0.0.1:5173/');
});

// ---- problems + formatting ----------------------------------------------
test('console levels, problem folding and the problems prompt', () => {
  assert.strictEqual(H.normalizeConsoleLevel(3), 'error');
  assert.strictEqual(H.normalizeConsoleLevel(2), 'warning');
  assert.strictEqual(H.normalizeConsoleLevel('warning'), 'warning');
  assert.strictEqual(H.normalizeConsoleLevel('error'), 'error');
  assert.strictEqual(H.normalizeConsoleLevel(1), 'info');
  let list = [];
  const e = { kind: 'console', level: 'error', message: 'Uncaught TypeError: x is undefined', source: 'http://localhost:5173/src/App.jsx', line: 10 };
  list = H.addPreviewProblem(list, e);
  list = H.addPreviewProblem(list, { kind: 'network', level: 'error', method: 'GET', status: 404, url: 'http://localhost:5173/api/todos' });
  list = H.addPreviewProblem(list, e);
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[1].count, 2);
  for (let i = 0; i < 10; i++) list = H.addPreviewProblem(list, { kind: 'console', level: 'warning', message: 'w' + i }, 5);
  assert.strictEqual(list.length, 5);
  const prompt = H.formatProblemsForAgent([e, { kind: 'network', level: 'error', method: 'POST', status: 500, url: '/api', count: 3 }], { url: 'http://localhost:5173/' });
  assert.match(prompt, /<live_preview_problems url="http:\/\/localhost:5173\/" count="2">/);
  assert.match(prompt, /\[console error\] Uncaught TypeError: x is undefined \(\/src\/App\.jsx:10\)/);
  assert.match(prompt, /\[network error\] POST 500 \/api \(x3\)/);
});

test('formatElementForAgent: structured block with selector, React source and capped HTML', () => {
  const info = {
    url: 'http://localhost:5173/', title: 'Todos', selector: 'main > button.primary', tag: 'button', id: '', classes: ['btn', 'primary'],
    attributes: { type: 'submit' }, rect: { x: 10, y: 20, width: 120, height: 32 }, viewport: { width: 375, height: 800, dpr: 2 },
    styles: { display: 'flex', color: 'rgb(0, 0, 0)' }, text: 'Add',
    outerHTML: '<button>' + 'x'.repeat(5000) + '</button>', outerHTMLTruncated: true, outerHTMLLength: 5017,
    react: { component: 'AddButton', source: { fileName: 'http://localhost:5173/src/AddButton.jsx', lineNumber: 4, columnNumber: 3 }, componentSource: null, owners: ['Form', 'App'] },
  };
  const out = H.formatElementForAgent(info, 'Make this button bigger');
  assert.ok(out.startsWith('Make this button bigger\n\n<live_preview_element>'));
  assert.match(out, /selector: main > button\.primary/);
  assert.match(out, /element: <button class="btn primary">/);
  assert.match(out, /react_component: <AddButton> \(\/src\/AddButton\.jsx:4:3\)/);
  assert.match(out, /owners: Form < App/);
  assert.match(out, /viewport 375x800 @2x/);
  assert.match(out, /first 4096 of 5017 chars/);
  const html = /```html\n([\s\S]*?)\n```/.exec(out)[1];
  assert.ok(html.length <= H.OUTER_HTML_MAX + 40, 'html capped');
  assert.ok(out.trim().endsWith('</live_preview_element>'));
  assert.match(H.formatElementForAgent(info), /^Here is an element I picked/);
});

test('picker script is valid JS, embeds the helpers and reports with the pick prefix', () => {
  const src = H.buildPickerScript();
  assert.doesNotThrow(() => new vm.Script(src));
  assert.doesNotThrow(() => new vm.Script(H.PICKER_CLEANUP_SCRIPT));
  assert.doesNotThrow(() => new vm.Script(H.NET_FALLBACK_SCRIPT));
  assert.ok(src.includes(H.PICK_PREFIX));
  assert.ok(src.includes('function buildUniqueSelector') && src.includes('function readReactInfo'));
  // The embedded selector builder works standalone (no closure over the module).
  const fn = vm.runInNewContext('(' + H.buildUniqueSelector.toString() + ')');
  const { doc, btnB } = sampleDom();
  const sel = fn(btnB);
  assert.deepStrictEqual(querySelectorAll(doc, sel), [btnB]);
});

// Run the injected picker end-to-end against a fake page: hover, click, read
// the console.debug payload. Uses the MINIFIED helpers, as the app build does.
async function loadMinifiedHelpers() {
  const os = require('node:os');
  const esbuild = require('esbuild');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'preview', 'previewHelpers.js'), 'utf8');
  const out = esbuild.transformSync(src, { loader: 'js', format: 'esm', minify: true, target: 'es2020' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-lp-'));
  const file = path.join(dir, 'helpers.min.mjs');
  fs.writeFileSync(file, out.code);
  return import(require('node:url').pathToFileURL(file).href);
}

function runPickerInFakePage(script, doc, target) {
  const listeners = {};
  const logs = [];
  const mk = (tag) => {
    const n = new El(tag);
    n.style = {};
    n.textContent = '';
    n.remove = () => { if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((k) => k !== n); n.parentElement = null; };
    n.contains = (x) => { for (let c = x; c; c = c.parentElement) if (c === n) return true; return false; };
    return n;
  };
  all(doc).forEach((n) => { n.getBoundingClientRect = () => ({ left: 5, top: 40, right: 125, bottom: 72, width: 120, height: 32 }); n.outerHTML = '<' + n.tagName.toLowerCase() + '>x</' + n.tagName.toLowerCase() + '>'; n.innerText = 'Buy'; });
  const document = {
    documentElement: doc,
    body: doc.children[0],
    title: 'Shop',
    createElement: mk,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
    elementFromPoint: () => target,
    querySelectorAll: (sel) => querySelectorAll(doc, sel),
    getElementById: () => null,
  };
  const window = {
    innerWidth: 375, innerHeight: 800, devicePixelRatio: 2, scrollX: 0, scrollY: 0,
    getComputedStyle: () => ({ getPropertyValue: (k) => ({ display: 'flex', color: 'rgb(1, 2, 3)', opacity: '1' })[k] || '' }),
  };
  const ctx = { window, document, location: { href: 'http://localhost:5173/shop' }, console: { debug: (m) => logs.push(m) } };
  ctx.window.document = document;
  vm.runInNewContext(script, ctx);
  const ev = { clientX: 10, clientY: 50, target, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
  (listeners.mousemove || []).forEach((f) => f(ev));
  (listeners.click || []).forEach((f) => f(ev));
  return { logs, listeners, window };
}

test('injected picker (minified build) captures selector, styles, React info and cleans up', async () => {
  const M = await loadMinifiedHelpers();
  const { doc, btnA } = sampleDom();
  function BuyButton() {}
  btnA['__reactFiber$q1'] = { type: 'button', return: { type: BuyButton, return: null }, _debugSource: { fileName: '/src/Buy.jsx', lineNumber: 3 } };
  const { logs, listeners, window } = runPickerInFakePage(M.buildPickerScript(), doc, btnA);
  assert.strictEqual(logs.length, 1, 'one pick reported');
  assert.ok(logs[0].startsWith(M.PICK_PREFIX));
  const data = JSON.parse(logs[0].slice(M.PICK_PREFIX.length));
  assert.strictEqual(data.type, 'pick');
  assert.deepStrictEqual(querySelectorAll(doc, data.selector), [btnA]);
  assert.strictEqual(data.tag, 'button');
  assert.deepStrictEqual(data.classes, ['btn', 'primary']);
  assert.deepStrictEqual(data.rect, { x: 5, y: 40, width: 120, height: 32 });
  assert.strictEqual(data.viewport.dpr, 2);
  assert.deepStrictEqual(data.styles, { display: 'flex', color: 'rgb(1, 2, 3)' });
  assert.strictEqual(data.react.component, 'BuyButton');
  assert.strictEqual(data.react.source.fileName, '/src/Buy.jsx');
  assert.strictEqual(data.url, 'http://localhost:5173/shop');
  assert.ok(Object.values(listeners).every((l) => l.length === 0), 'listeners removed after the pick');
  assert.strictEqual(window.__AKRON_LP_PICKER_CLEANUP__, undefined);
  assert.ok(!doc.children.some((c) => c.id === '__akron_lp_root__'), 'overlay removed');
});

// ---- wiring (static) -------------------------------------------------------
test('wiring: IPC, preload, hardened webview and IDE entry point', () => {
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ide', 'ipc.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const pane = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'preview', 'LivePreviewPane.jsx'), 'utf8');
  const wb = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8');
  assert.match(ipc, /ide:livePreviewNetWatch/);
  assert.match(preload, /ideLivePreviewNetWatch/);
  assert.match(preload, /onIdeLivePreviewNet/);
  assert.match(pane, /partition=\{PREVIEW_PARTITION\}/);
  assert.match(pane, /contextIsolation=yes/);
  assert.match(pane, /nodeIntegration=no/);
  assert.ok(!/allowpopups/.test(pane), 'preview webview must not allow popups');
  assert.match(wb, /<LivePreviewPane/);
  const net = require(path.join(ROOT, 'electron', 'ide', 'preview-net.js'));
  assert.strictEqual(typeof net.watch, 'function');
  assert.strictEqual(typeof net.unwatchAll, 'function');
  assert.deepStrictEqual(net.classifyNetworkEvent('Network.loadingFailed', { errorText: 'net::ERR_ABORTED', canceled: true }, {}), null);
  assert.strictEqual(net.classifyNetworkEvent('Network.responseReceived', { type: 'Fetch', response: { status: 404, statusText: 'Not Found', url: 'http://l/x' } }, { method: 'GET' }).status, 404);
  assert.strictEqual(net.classifyNetworkEvent('Network.responseReceived', { response: { status: 200 } }, {}), null);
  for (const ok of ['http://localhost:5173/', 'http://127.0.0.1:3000', 'http://192.168.0.9', 'http://[::1]:80', 'http://devbox:3000', 'http://a.local']) assert.ok(net.isLocalOrLanUrl(ok), ok);
  for (const no of ['https://example.com', 'http://8.8.8.8', '', 'not a url', 'http://172.32.1.1']) assert.ok(!net.isLocalOrLanUrl(no), no);
});
