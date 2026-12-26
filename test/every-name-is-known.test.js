'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 25 Dec 2026: App.jsx used describeTool without importing it. The build said nothing, all tests were green, and the chat went
// white the moment a turn ran. There is no linter here, so this looks at every file of the interface for a name nobody defined.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core'); // comes with @vitejs/plugin-react

const ROOT = path.join(__dirname, '..');
// What the browser itself gives and Node does not have.
const BROWSER = new Set(['window', 'document', 'self', 'KeyboardEvent', 'NodeFilter', 'XMLSerializer', 'FontFace', 'CSS', 'Notification', 'createImageBitmap', 'OffscreenCanvas', 'Worker', 'FileReader',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history',
  'Image', 'Audio', 'AudioContext', 'MediaRecorder', 'HTMLElement', 'Element', 'Node', 'DOMParser', 'DOMMatrix', 'DOMRect', 'Path2D', 'Option', 'indexedDB', 'matchMedia', 'getSelection', 'Range',
  'requestIdleCallback', 'cancelIdleCallback', 'alert', 'confirm', 'prompt', 'File', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'ClipboardItem', 'DataTransfer', 'PointerEvent', 'MouseEvent', 'InputEvent',
  'CustomEvent', 'customElements', 'ShadowRoot', 'caches', 'screen']);
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(?:jsx?|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const unknownNames = (code, filename) => {
  const ast = babel.parseSync(code, { configFile: false, babelrc: false, sourceType: 'module', parserOpts: { plugins: ['jsx'] }, filename });
  const out = [];
  babel.traverse(ast, { Program(p) {
    for (const [name, node] of Object.entries(p.scope.globals)) if (!(name in globalThis) && !BROWSER.has(name)) out.push(`${name} (${path.basename(filename)}:${node.loc.start.line})`);
    p.stop();
  } });
  return out;
};

test('a name that is used and not defined is found, in code and as a component', () => {
  assert.deepEqual(unknownNames("import { a } from './a';\nexport const B = () => <C d={a} e={f} />;", 'x.jsx'), ['C (x.jsx:2)', 'f (x.jsx:2)']);
});

test('the interface uses no name that nobody defined', () => {
  const all = files(path.join(ROOT, 'src'));
  assert.ok(all.length > 200, 'looked at ' + all.length + ' files');
  assert.deepEqual(all.flatMap((f) => unknownNames(fs.readFileSync(f, 'utf8'), f)), []);
});
