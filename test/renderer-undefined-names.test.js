'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Every name the renderer uses must be defined (2 Dec 2026). Moving the slash
// commands out of App.jsx showed four places that threw a ReferenceError when
// reached: /context read `live` (never defined), copying an attachment in a
// message called setNotice outside App, dragging an IDE file into the message
// box read `Buffer` (no Node in the renderer, and the catch hid it), and
// "+ Add Manual" memory / "+ New" notebook used window.prompt(), which Electron
// does not implement. This walks every file under src/ with Babel's scope
// analysis and fails on any free name that is not a browser global.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let parser = null;
let traverse = null;
try {
  parser = require('@babel/parser');
  traverse = require('@babel/traverse').default;
} catch (_) { /* Babel comes with @vitejs/plugin-react; skip if absent */ }

const BROWSER = new Set(('Array Boolean Date Math Object String Number JSON Promise Set Map WeakMap WeakSet Symbol RegExp Error TypeError RangeError SyntaxError ' +
  'Intl BigInt Infinity NaN undefined globalThis window document navigator localStorage sessionStorage location history console ' +
  'setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback queueMicrotask structuredClone ' +
  'fetch URL URLSearchParams Blob File FileReader FormData Headers Request Response AbortController AbortSignal ' +
  'Event CustomEvent KeyboardEvent MouseEvent DragEvent ClipboardItem HTMLElement HTMLInputElement HTMLTextAreaElement Node Element ' +
  'DOMParser XMLSerializer MutationObserver ResizeObserver IntersectionObserver performance crypto TextEncoder TextDecoder atob btoa ' +
  'encodeURIComponent decodeURIComponent encodeURI decodeURI escape unescape isNaN isFinite parseInt parseFloat alert confirm getComputedStyle matchMedia ' +
  'Image Audio AudioContext webkitAudioContext MediaRecorder SpeechSynthesisUtterance speechSynthesis Notification Worker WebSocket EventSource ' +
  'Uint8Array Uint16Array Int16Array Int8Array Uint8ClampedArray Int32Array Uint32Array Float32Array Float64Array ArrayBuffer DataView ' +
  'Proxy Reflect CSS FontFace Option Range Selection getSelection innerWidth innerHeight devicePixelRatio screen XMLHttpRequest ' +
  'OffscreenCanvas createImageBitmap ImageData Path2D HTMLCanvasElement SVGElement DocumentFragment NodeFilter caches indexedDB ' +
  'visualViewport ErrorEvent MessageChannel BroadcastChannel self AggregateError WebAssembly FinalizationRegistry WeakRef import arguments').split(/\s+/));

function srcFiles(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) out.push(...srcFiles(p));
    else if (/\.(jsx?|mjs)$/.test(f)) out.push(p);
  }
  return out;
}

function freeNames(file) {
  const ast = parser.parse(fs.readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  const found = new Map();
  traverse(ast, {
    ReferencedIdentifier(p) {
      const n = p.node.name;
      if (p.node.type === 'JSXIdentifier') {
        if (!/^[A-Z]/.test(n) || p.parentPath.isJSXMemberExpression()) return; // <div>, <a.b>
      } else {
        if (BROWSER.has(n)) return;
        if (p.parentPath.isUnaryExpression({ operator: 'typeof' })) return; // typeof x === 'undefined' guards
      }
      if (!p.scope.hasBinding(n, true)) found.set(n, p.node.loc.start.line);
    },
  });
  return found;
}

// Exports of a local module, following `export * from` and `export {…} from`.
const exportCache = new Map();
function resolveLocal(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const c of [base, base + '.js', base + '.jsx', base + '.mjs', path.join(base, 'index.js'), path.join(base, 'index.jsx')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}
function exportsOf(file, seen = new Set()) {
  if (exportCache.has(file)) return exportCache.get(file);
  if (seen.has(file)) return new Set();
  seen.add(file);
  const names = new Set();
  const ast = parser.parse(fs.readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  for (const n of ast.program.body) {
    if (n.type === 'ExportDefaultDeclaration') names.add('default');
    else if (n.type === 'ExportAllDeclaration') {
      const t = resolveLocal(file, n.source.value);
      if (t) for (const e of exportsOf(t, seen)) if (e !== 'default') names.add(e);
    } else if (n.type === 'ExportNamedDeclaration') {
      if (n.declaration) {
        const d = n.declaration;
        if (d.id) names.add(d.id.name);
        for (const v of d.declarations || []) if (v.id && v.id.name) names.add(v.id.name);
      }
      for (const s of n.specifiers || []) names.add(s.exported.name || s.exported.value);
    }
  }
  exportCache.set(file, names);
  return names;
}

test('every name imported between renderer files is exported by that file', { skip: !parser && 'Babel is not installed' }, () => {
  const problems = [];
  for (const f of srcFiles(path.join(ROOT, 'src'))) {
    const ast = parser.parse(fs.readFileSync(f, 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
    for (const n of ast.program.body) {
      if (n.type !== 'ImportDeclaration' || !/^\./.test(n.source.value)) continue;
      const target = resolveLocal(f, n.source.value);
      if (!target) { if (!/\.(css|json|svg|png|woff2?)$/.test(n.source.value)) problems.push(`${path.relative(ROOT, f)}: cannot resolve ${n.source.value}`); continue; }
      if (!/\.(jsx?|mjs)$/.test(target)) continue;
      const ex = exportsOf(target);
      for (const s of n.specifiers) {
        const want = s.type === 'ImportDefaultSpecifier' ? 'default' : s.type === 'ImportSpecifier' ? (s.imported.name || s.imported.value) : null;
        if (want && !ex.has(want)) problems.push(`${path.relative(ROOT, f)}: ${want} is not exported by ${path.relative(ROOT, target)}`);
      }
    }
  }
  assert.deepStrictEqual(problems, [], problems.join('\n'));
});

test('no renderer file uses a name that is never defined', { skip: !parser && 'Babel is not installed' }, () => {
  const problems = [];
  for (const f of srcFiles(path.join(ROOT, 'src'))) {
    for (const [n, line] of freeNames(f)) problems.push(`${path.relative(ROOT, f)}:${line} ${n}`);
  }
  assert.deepStrictEqual(problems, [], 'undefined names (ReferenceError when reached):\n' + problems.join('\n'));
});

test('no renderer code calls window.prompt(), which Electron does not implement', () => {
  const hits = [];
  for (const f of srcFiles(path.join(ROOT, 'src'))) {
    const text = fs.readFileSync(f, 'utf8');
    text.split('\n').forEach((l, i) => { if (/(^|[^\w.$])(window\.)?prompt\(\s*['"`]/.test(l)) hits.push(`${path.relative(ROOT, f)}:${i + 1}`); });
  }
  assert.deepStrictEqual(hits, []);
});

test('memory and notebook names are asked for with the in-app dialog', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(app, /const content = await askText\('Memory note:'\)/);
  assert.match(app, /const name = String\(\(await askText\('Notebook name:'\)\) \|\| ''\)\.trim\(\);/);
  assert.match(app, /<TextPromptHost \/>/);
  const dlg = fs.readFileSync(path.join(ROOT, 'src/components/TextPromptDialog.jsx'), 'utf8');
  assert.match(dlg, /export function askText/);
  assert.match(dlg, /finish\(null\)/, 'Cancel and Escape resolve with null');
});

test('Message confirms attachment copies through the notice event App listens to', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  const msg = app.slice(app.indexOf('function Message('));
  assert.match(msg.slice(0, 2000), /const setNotice = \(text\) => window\.dispatchEvent\(new CustomEvent\('akron:notice'/);
  assert.match(app, /window\.addEventListener\('akron:notice', onNotice\)/);
});

// The back end too (26 Dec 2026): `/diff` never showed a difference, because autobot:gitRun read `winSec`, which only other
// handlers of that file had; and the AIs of the free router on this computer were never offered to the extension in the
// user's Chrome, because electron/main.js read `orchRouter`. A catch hid both. Code that runs inside a page names the page's own things.
test('every name the back end uses is defined', { skip: !parser || !traverse }, () => {
  const NODE = new Set([...Object.getOwnPropertyNames(globalThis), 'require', 'module', 'exports', '__dirname', '__filename', 'arguments', 'NaN', 'Infinity', 'undefined']);
  const PAGE = new Set('chrome name parent top frames scrollBy scrollTo scrollX scrollY innerWidth HTMLSelectElement HTMLAnchorElement HTMLImageElement HTMLVideoElement HTMLAudioElement InputEvent PointerEvent WheelEvent ClipboardEvent DataTransfer Clipboard CSSStyleSheet addEventListener'.split(' '));
  const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (/^(node_modules|cli|ide-extensions)$/.test(e.name) ? [] : files(path.join(dir, e.name))) : (/\.c?js$/.test(e.name) ? [path.join(dir, e.name)] : [])));
  const bad = [];
  for (const file of ['electron', 'swoopdive/src', 'src-tauri/sidecar'].flatMap(files)) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8'); let ast;
    try { ast = parser.parse(text, { sourceType: 'script', allowReturnOutsideFunction: true }); } catch (_) { ast = parser.parse(text, { sourceType: 'module' }); }
    traverse(ast, { Program(p) {
      for (const [name, node] of Object.entries(p.scope.globals)) if (!NODE.has(name) && !BROWSER.has(name) && !PAGE.has(name) && !new RegExp(`typeof ${name.replace('$', '\\$')}\\b`).test(text)) bad.push(`${file}:${node.loc.start.line} ${name}`);
      p.stop();
    } });
  }
  assert.deepStrictEqual(bad, []);
});
