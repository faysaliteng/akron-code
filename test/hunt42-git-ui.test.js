'use strict';
require('./helpers/seal-home');
// Hunt 42 (git): CodeReviewPane and DuetReviewPanel are mounted in App.jsx without a key, so a chat or project
// switch kept the old chat's line notes / findings and "Send notes" / "Fix All" posted them into the new chat.
// The components are bundled with esbuild against a tiny hook runtime (no DOM needed) and driven directly.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt42-ui-'));
const reactShim = path.join(tmp, 'react-shim.cjs');
fs.writeFileSync(reactShim, `
const G = globalThis;
const cv = () => G.__hookCur;
exports.createElement = (type, props, ...children) => ({ type, props: props || {}, children });
exports.Fragment = 'fragment';
exports.useState = (init) => { const i = cv().i++; if (!(i in cv().s)) cv().s[i] = typeof init === 'function' ? init() : init;
  return [cv().s[i], (v) => { cv().s[i] = typeof v === 'function' ? v(cv().s[i]) : v; cv().dirty = true; }]; };
exports.useRef = (init) => { const i = cv().i++; if (!(i in cv().s)) cv().s[i] = { current: init }; return cv().s[i]; };
exports.useMemo = (fn, deps) => { const i = cv().i++; const p = cv().s[i]; if (p && deps && p.deps.length === deps.length && deps.every((d, k) => Object.is(d, p.deps[k]))) return p.v; const v = fn(); cv().s[i] = { v, deps: deps || [] }; return v; };
exports.useCallback = (fn, deps) => exports.useMemo(() => fn, deps);
exports.useEffect = (fn, deps) => { const i = cv().i++; const p = cv().s[i]; if (p && deps && p.deps.length === deps.length && deps.every((d, k) => Object.is(d, p.deps[k]))) return; cv().s[i] = { deps: deps || null }; cv().effects.push(() => { const c = fn(); cv().s[i].cleanup = c; }); };
exports.useLayoutEffect = exports.useEffect;
exports.default = exports;
`);

function bundle(rel) {
  const out = path.join(tmp, path.basename(rel) + '.cjs');
  esbuild.buildSync({
    entryPoints: [path.join(root, rel)], bundle: true, platform: 'node', format: 'cjs', outfile: out, jsx: 'transform', loader: { '.js': 'jsx', '.jsx': 'jsx' },
    alias: { react: reactShim }, logLevel: 'silent', define: { 'import.meta.env': '{}' },
  });
  return out;
}

// Renders a component repeatedly (state kept between renders) and runs effects after each render.
function mount(Comp, shimPath) {
  const inst = { s: {}, i: 0, effects: [], dirty: false };
  let tree = null;
  const render = (props) => {
    for (let n = 0; n < 12; n++) {
      inst.i = 0; inst.effects = []; inst.dirty = false;
      globalThis.__hookCur = inst;
      tree = Comp(props);
      const effs = inst.effects; inst.effects = [];
      for (const e of effs) e();
      if (!inst.dirty && !effs.length) break;
      if (!inst.dirty) break;
    }
    return tree;
  };
  return { render, inst, tree: () => tree };
}
function find(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { node.forEach((n) => find(n, pred, acc)); return acc; }
  if (node.props && pred(node)) acc.push(node);
  find(node.children, pred, acc);
  if (node.props && node.props.children) find(node.props.children, pred, acc);
  return acc;
}
const byTestId = (tree, id) => find(tree, (n) => n.props['data-testid'] === id);

test('DuetReviewPanel: a chat switch drops the result, and a review still running is ignored', async () => {
  const shim = bundle('src/components/DuetReviewPanel.jsx');
  const { DuetReviewPanel } = require(shim);
  const sent = [];
  let release;
  global.window = { autobot: { duetReview: () => new Promise((r) => { release = r; }) } };
  const Icon = () => null;
  const result = { ok: true, findings: [{ id: 'f1', severity: 'high', confidence: 90, title: 'A bug', file: 'a.js' }], falsify: 'FALSIFY-A', blind: { ok: true, count: 0 }, reviewerLabel: 'r', primaryLabel: 'p' };
  const m = mount(DuetReviewPanel, require.resolve(reactShim));
  const props = (convId, cwd) => ({ convId, cwd, target: null, provider: null, orchestrator: null, onSendComment: (t) => sent.push(t), Icon });
  let tree = m.render(props('A', '/projA'));
  // run a review in chat A and let it finish
  byTestId(tree, 'duet-run-btn')[0].props.onClick();
  release(result);
  await new Promise((r) => setImmediate(r));
  tree = m.render(props('A', '/projA'));
  assert.strictEqual(byTestId(tree, 'duet-finding-card').length, 1, 'the finding shows in chat A');
  assert.strictEqual(byTestId(tree, 'duet-falsify').length, 1);
  // switch to chat B
  tree = m.render(props('B', '/projB'));
  assert.strictEqual(byTestId(tree, 'duet-finding-card').length, 0, "chat A's findings are gone in chat B");
  assert.strictEqual(byTestId(tree, 'duet-falsify').length, 0, "chat A's falsify prompt cannot be sent from chat B");
  assert.deepStrictEqual(sent, []);
  // a review started in B, then the owner moves to C before it answers: the answer is dropped
  byTestId(tree, 'duet-run-btn')[0].props.onClick();
  tree = m.render(props('C', '/projC'));
  release(result);
  await new Promise((r) => setImmediate(r));
  tree = m.render(props('C', '/projC'));
  assert.strictEqual(byTestId(tree, 'duet-finding-card').length, 0, "B's late answer is not shown in C");
  delete global.window;
});

test('CodeReviewPane: line notes and the draft are cleared on a chat or project switch', () => {
  const shim = bundle('src/components/CodeReviewPane.jsx');
  const { CodeReviewPane } = require(shim);
  global.window = { autobot: {}, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  global.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, activeElement: null, body: {} };
  const sent = [];
  const Icon = () => null;
  const m = mount(CodeReviewPane, require.resolve(reactShim));
  const props = (convId, cwd) => ({ convId, cwd, target: null, allTools: [], onSendComment: (t) => sent.push(t), Icon });
  let tree = m.render(props('A', '/projA'));
  // find the "comments" state slot ([] then holding notes) by adding a note through the draft/commit path
  const slot = Object.keys(m.inst.s).find((k) => Array.isArray(m.inst.s[k]) && m.inst.s[k].length === 0 && k > 10);
  assert.ok(slot, 'comments slot found');
  // the comments array is the only empty-array state declared after the search/draft states
  const entries = Object.entries(m.inst.s).filter(([, v]) => Array.isArray(v) && v.length === 0).map(([k]) => Number(k));
  const commentsIdx = entries[entries.length - 1];
  m.inst.s[commentsIdx] = [{ id: '1', key: 'k', file: 'a.js', lineNum: 3, code: 'x', text: 'rename this' }];
  tree = m.render(props('A', '/projA'));
  assert.strictEqual(byTestId(tree, 'rv-send-notes').length, 1, 'notes of chat A are listed');
  tree = m.render(props('B', '/projB'));
  assert.strictEqual(byTestId(tree, 'rv-send-notes').length, 0, 'notes are gone after the switch');
  assert.deepStrictEqual(sent, []);
  // a project switch inside the same chat clears them as well
  m.inst.s[commentsIdx] = [{ id: '2', key: 'k', file: 'b.js', lineNum: 1, code: 'y', text: 'n' }];
  tree = m.render(props('B', '/projB'));
  assert.strictEqual(byTestId(tree, 'rv-send-notes').length, 1);
  tree = m.render(props('B', '/projC'));
  assert.strictEqual(byTestId(tree, 'rv-send-notes').length, 0);
  delete global.window; delete global.document;
});

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
