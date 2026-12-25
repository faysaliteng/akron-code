'use strict';
// Runs one hook of src/ without a browser: a stand-in for React with the hooks these files use, and a loader that
// bundles the file with esbuild. Layout effects run before effects, as in React.
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..', '..');

function miniReact() {
  let slots = []; let at = 0; let layout = []; let effects = []; let dirty = false;
  const slot = (init) => { if (at === slots.length) slots.push(init()); return slots[at++]; };
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
  const useMemo = (fn, deps) => { const s = slot(() => ({})); if (!('v' in s) || changed(s.deps, deps)) { s.v = fn(); s.deps = deps; } return s.v; };
  const effect = (list) => (fn, deps) => { const s = slot(() => ({})); if (changed(s.deps, deps)) { s.deps = deps; list().push([s, fn]); } };
  const react = {
    useState: (init) => {
      const s = slot(() => { const o = { v: typeof init === 'function' ? init() : init }; o.set = (n) => { const v = typeof n === 'function' ? n(o.v) : n; if (!Object.is(v, o.v)) { o.v = v; dirty = true; } }; return o; });
      return [s.v, s.set];
    },
    useRef: (v) => slot(() => ({ current: v })),
    useMemo, useCallback: (fn, deps) => useMemo(() => fn, deps),
    useLayoutEffect: effect(() => layout), useEffect: effect(() => effects),
    createContext: (v) => ({ v }), useContext: (c) => c.v, memo: (c) => c, forwardRef: (c) => c, Component: class {}, createElement: () => null,
  };
  react.default = react;
  react.renderHook = (hook, props) => {
    slots = []; const h = { result: null, renders: 0 };
    const draw = () => {
      do {
        dirty = false; at = 0; h.result = hook(h.props); h.renders += 1;
        const run = [...layout, ...effects]; layout = []; effects = [];
        for (const [s, fn] of run) { if (s.off) s.off(); s.off = fn() || null; }
      } while (dirty);
    };
    h.rerender = (next) => { if (next) h.props = next; draw(); return h.result; };
    return h.rerender(props), h;
  };
  return react;
}

/** The exports of a file of src/, with `react` as its React and `globals` as names it sees. */
function loadWith(react, rel, globals = {}) {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'browser', external: ['react'], loader: { '.js': 'jsx', '.css': 'empty' }, logLevel: 'silent' });
  const mod = { exports: {} };
  const names = Object.keys(globals);
  new Function('require', 'module', 'exports', ...names, out.outputFiles[0].text)((n) => (n === 'react' ? react : require(n)), mod, mod.exports, ...names.map((k) => globals[k]));
  return mod.exports;
}

module.exports = { miniReact, loadWith };
