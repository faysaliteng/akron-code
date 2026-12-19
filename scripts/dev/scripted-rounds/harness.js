'use strict';
// Scripted rounds (5 Dec, 1.7.55): drives the shipped code paths without a window. The process gets a
// sealed temp home first (test/helpers/seal-home: HOME and AUTOBOT_HOME in a fresh temp folder), the
// real IPC modules register on a fake ipcMain, and the real React components are bundled with esbuild
// and rendered by a small hook runner: effects run, state updates re-render, and the components' own
// onClick / onChange / onSubmit handlers are called as a click would. No network, no model.
require('../../../test/helpers/seal-home');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..', '..', '..');
const home = String(process.env.AUTOBOT_HOME || '');
if (!home || home === path.join(require('os').userInfo().homedir, '.autobot') || !/akron-test/.test(home)) {
  throw new Error('AUTOBOT_HOME is not sealed: ' + home);
}

// ---- fake ipcMain ----------------------------------------------------------
function fakeIpc() {
  const h = {};
  return {
    handlers: h,
    handle: (name, fn) => { h[name] = fn; },
    on: () => {}, removeHandler: (n) => { delete h[n]; }, removeAllListeners: () => {},
    invoke: (name, ...args) => { if (!h[name]) throw new Error('no handler ' + name); return Promise.resolve(h[name]({ sender: { send() {} } }, ...args)); },
  };
}

// ---- hook runner -----------------------------------------------------------
let cur = null;
const depsChanged = (a, b) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));
const slot = (init) => { const i = cur.idx++; if (!(i in cur.hooks)) cur.hooks[i] = init(); return cur.hooks[i]; };
const shim = {
  ...React,
  useState(init) {
    if (!cur) return React.useState(init);
    const st = cur;
    const s = slot(() => ({ v: typeof init === 'function' ? init() : init }));
    if (!s.set) s.set = (v) => { const nv = typeof v === 'function' ? v(s.v) : v; if (!Object.is(nv, s.v)) { s.v = nv; st.dirty = true; } };
    return [s.v, s.set];
  },
  useEffect(fn, deps) {
    if (!cur) return React.useEffect(fn, deps);
    const s = slot(() => ({}));
    if (deps === undefined || depsChanged(s.deps, deps)) { s.deps = deps; cur.pending.push({ s, fn }); }
    return undefined;
  },
  useLayoutEffect(fn, deps) { return shim.useEffect(fn, deps); },
  useCallback(fn, deps) { if (!cur) return React.useCallback(fn, deps); const s = slot(() => ({})); if (depsChanged(s.deps, deps)) { s.deps = deps; s.v = fn; } return s.v; },
  useMemo(fn, deps) { if (!cur) return React.useMemo(fn, deps); const s = slot(() => ({})); if (depsChanged(s.deps, deps)) { s.deps = deps; s.v = fn(); } return s.v; },
  useRef(init) { if (!cur) return React.useRef(init); return slot(() => ({ current: init })); },
  useContext(c) { if (!cur) return React.useContext(c); return c._currentValue; },
};
shim.default = shim;

const bundles = new Map();
function load(rel) {
  if (bundles.has(rel)) return bundles.get(rel);
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node',
    jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty', '.svg': 'text', '.png': 'empty' },
    external: ['react', 'react/jsx-runtime', 'react-dom'],
  });
  const mod = { exports: {} };
  const req = (n) => (n === 'react' ? shim : require(n));
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, req);
  bundles.set(rel, mod.exports);
  return mod.exports;
}

const tick = () => new Promise((r) => setImmediate(r));

function walk(node, fn) {
  if (node == null || typeof node === 'boolean') return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, fn)); return; }
  if (typeof node !== 'object') return;
  if (node.props) { fn(node); walk(node.props.children, fn); }
}
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return node.props ? textOf(node.props.children) : '';
}

function mount(Component, props) {
  const st = { hooks: [], idx: 0, pending: [], dirty: false };
  const view = { tree: null, html: '' };
  function renderOnce() {
    for (let guard = 0; guard < 50; guard += 1) {
      st.idx = 0; st.pending = []; st.dirty = false;
      cur = st;
      try { view.tree = Component(props); } finally { cur = null; }
      for (const { s, fn } of st.pending) { if (typeof s.cleanup === 'function') s.cleanup(); const c = fn(); s.cleanup = typeof c === 'function' ? c : null; }
      if (!st.dirty) break;
    }
    view.html = renderToStaticMarkup(view.tree);
  }
  async function settle() {
    for (let i = 0; i < 30; i += 1) {
      await tick();
      if (st.dirty) renderOnce();
    }
    renderOnce();
  }
  view.settle = settle;
  view.unmount = () => { for (const s of st.hooks) if (s && typeof s.cleanup === 'function') s.cleanup(); };
  view.text = () => view.html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  view.find = (pred) => { const out = []; walk(view.tree, (el) => { if (pred(el)) out.push(el); }); return out; };
  view.buttons = (label) => {
    const re = label instanceof RegExp ? label : null;
    return view.find((el) => el.type === 'button' && (re ? re.test(textOf(el)) || re.test(String(el.props['aria-label'] || '')) : textOf(el).trim() === label || el.props['aria-label'] === label));
  };
  view.button = (label) => {
    const b = view.buttons(label);
    if (!b.length) throw new Error(`no button "${label}" in: ${view.text().slice(0, 300)}`);
    return b[0];
  };
  view.click = async (label) => {
    const b = typeof label === 'object' && !(label instanceof RegExp) ? label : view.button(label);
    if (b.props.disabled) throw new Error(`button "${textOf(b)}" is disabled`);
    await b.props.onClick({ preventDefault() {}, stopPropagation() {} });
    await settle();
  };
  view.type = async (pred, value) => {
    const el = view.find((e) => (e.type === 'textarea' || e.type === 'input') && pred(e))[0];
    if (!el) throw new Error('no such field');
    el.props.onChange({ target: { value, checked: value } });
    await settle();
  };
  view.submit = async () => { const f = view.find((e) => e.type === 'form')[0]; if (!f) throw new Error('no form'); await f.props.onSubmit({ preventDefault() {} }); await settle(); };
  renderOnce();
  return view;
}

// ---- rounds ----------------------------------------------------------------
const clock = () => execSync('date "+%H:%M:%S"', { encoding: 'utf8' }).trim();
const tmpDir = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));

async function runRounds(item, rounds, outFile) {
  const lines = [];
  let pass = 0;
  for (let i = 0; i < rounds.length; i += 1) {
    const r = rounds[i];
    const start = clock();
    let res = 'PASS'; let detail = '';
    try { detail = (await r.run()) || ''; pass += 1; } catch (e) { res = 'FAIL'; detail = String((e && e.stack) || e).split('\n').slice(0, 3).join(' | '); }
    const end = clock();
    lines.push(`| ${i + 1} | ${start}–${end} | ${r.name} | **${res}**${detail ? ` ${String(detail).replace(/\|/g, '/')}` : ''} |`);
    console.log(`${item} round ${i + 1}: ${res} ${start} ${r.name}${res === 'FAIL' ? ' :: ' + detail : ''}`);
  }
  console.log(`${item}: ${pass}/${rounds.length} PASS`);
  if (outFile) fs.writeFileSync(outFile, lines.join('\n') + '\n');
  return { pass, total: rounds.length, lines };
}

const assert = require('assert');
module.exports = { ROOT, fakeIpc, load, mount, runRounds, clock, tmpDir, assert, tick, textOf };
