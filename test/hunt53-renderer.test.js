'use strict';
require('./helpers/seal-home');
// Hunt 53: renderer fixes (async attachment paths bound to the chat they started in,
// the image hover preview closing when its <img> is replaced mid-stream, and the
// /model + mode window listeners subscribed once instead of on every render).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const R = path.join(__dirname, '..');
const src = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');

// Loads a .jsx module's pure exports: React and the component imports are stubbed.
function loadJsx(rel) {
  const out = esbuild.transformSync(src(rel), { loader: 'jsx', format: 'cjs', target: 'node20', jsx: 'automatic' });
  const mod = { exports: {} };
  const reactStub = {
    default: { createElement: () => null },
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn, useMemo: (fn) => fn(),
  };
  const req = (id) => {
    if (id === 'react') return reactStub;
    if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'f' };
    if (id.startsWith('.')) return new Proxy({}, { get: () => () => null });
    return require(id);
  };
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  return mod.exports;
}

const BIND = 'bindAttachments ? bindAttachments() : setAttachments';
// The text between `from` (a unique anchor) and the path's first await must bind the chat.
function bindsBeforeAwait(ib, anchor, firstAwait) {
  const start = ib.indexOf(anchor);
  assert.ok(start > 0, `anchor missing: ${anchor}`);
  const aw = ib.indexOf(firstAwait, start);
  assert.ok(aw > start, `await missing after anchor: ${firstAwait}`);
  const between = ib.slice(start, aw);
  assert.ok(between.includes(BIND), `${anchor}: chat not bound before ${firstAwait}`);
  assert.ok(!between.includes('await '), `${anchor}: an await runs before the chat is bound`);
  return aw;
}

test('item 1: the IDE file-chip drop binds the chat before ideReadFile resolves', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  const aw = bindsBeforeAwait(ib, "getData?.('text/akron-file')", 'await window.autobot.ideReadFile(');
  // ...and adds through that bound setter, not the live chat's.
  const after = ib.slice(aw, ib.indexOf('return;', aw));
  assert.ok(after.includes('addHere((a) => [...a, {'));
  assert.ok(!after.includes('setAttachments((a) =>'));
});

test('item 1: the folder-context path binds the chat before the folder picker opens', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  const aw = bindsBeforeAwait(ib, 'const attachFolderContext = useCallback(async () => {', 'await window.autobot.pickFolder()');
  const body = ib.slice(aw, ib.indexOf('}, [setAttachments, bindAttachments]);', aw));
  assert.ok(body.includes('addHere((a) => [...a, {'));
  assert.ok(!body.includes('setAttachments((a) =>'));
});

test('item 1: the browser-context path binds the chat before any bridge await', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  const start = ib.indexOf('const attachBrowserContext = useCallback(async () => {');
  bindsBeforeAwait(ib, 'const attachBrowserContext = useCallback(async () => {', 'await window.autobot.extBridgeStatus()');
  const end = ib.indexOf('}, [setAttachments, bindAttachments, toggleSessionPane]);', start);
  assert.ok(end > start, 'deps must list bindAttachments');
  const body = ib.slice(start, end);
  assert.equal((body.match(/addHere\(\(a\) => \[\.\.\.a, \{/g) || []).length, 2, 'both the external-tab and built-in browser branches use the bound setter');
  assert.ok(!body.includes('setAttachments((a) =>'));
});

test('item 1: the live setter is used only at the known synchronous sites', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  // Every other add goes through the chat bound before the first await (addHere).
  const sites = [...ib.matchAll(/setAttachments\(\(a\) => /g)].map((m) => ib.slice(m.index, m.index + 70));
  const allowed = [
    /\.\.\.att, id: uid\(\)/, // a message attachment dragged in (sync, no await)
    /name: img\.name \|\|/, // an image dragged from a message (sync)
    /\.\.\.copiedAtt, id: uid\(\)/, // a copied attachment pasted back (sync branch)
    /\.\.\.a, \.\.\.files\]/, // the attach button (sync)
    /a\.filter\(\(_, j\) => j !== i\)/, // remove chip
  ];
  for (const site of sites) assert.ok(allowed.some((re) => re.test(site)), `unexpected live setAttachments: ${site}`);
  assert.equal(sites.length, allowed.length);
});

test('item 2: previewIsStale closes on a detached or missing node only', () => {
  const { previewIsStale } = loadJsx('src/components/chat/ImageHoverPreview.jsx');
  assert.equal(previewIsStale(null), true);
  assert.equal(previewIsStale(undefined), true);
  assert.equal(previewIsStale({ isConnected: false }), true, 'an <img> replaced by a streamed chunk');
  assert.equal(previewIsStale({ isConnected: true }), false);
});

test('item 2: the hover preview also hides on a stale node and on mouseleave of the chat root', () => {
  const hp = src('src', 'components', 'chat', 'ImageHoverPreview.jsx');
  assert.ok(hp.includes("root.addEventListener('mouseleave', onLeave)"));
  assert.ok(hp.includes("root.removeEventListener('mouseleave', onLeave)"));
  // A second effect runs while the preview is shown and polls + listens for mousemove.
  const i = hp.indexOf('if (!preview) return undefined;');
  assert.ok(i > 0);
  const eff = hp.slice(i, hp.indexOf('}, [preview]);', i));
  assert.ok(eff.includes('previewIsStale(current.current)'));
  assert.ok(eff.includes('setInterval(check, STALE_CHECK_MS)'));
  assert.ok(eff.includes("document.addEventListener('mousemove', check)"));
  assert.ok(eff.includes('clearInterval(iv)'));
  assert.ok(eff.includes("document.removeEventListener('mousemove', check)"));
});

test('item 3: the /model and set-mode window listeners subscribe once and read handlers via a ref', () => {
  const ib = src('src', 'components', 'chat', 'InputBarView.jsx');
  const i = ib.indexOf("window.addEventListener('akron:set-model', onSet)");
  assert.ok(i > 0);
  const effStart = ib.lastIndexOf('useEffect(() => {', i);
  const effEnd = ib.indexOf('}, []);', i);
  assert.ok(effStart > 0 && effEnd > i, 'the effect that subscribes must have [] deps');
  const eff = ib.slice(effStart, effEnd);
  assert.ok(!eff.includes('\n  });\n'), 'no dependency-less effect around the listeners');
  assert.ok(eff.includes('modelEventsRef.current.onSet(e)'));
  assert.ok(eff.includes('modelEventsRef.current.onMode(e)'));
  assert.ok(eff.includes("window.addEventListener('akron:set-mode', onMode)"));
  // The ref is refreshed every render with the latest closures.
  assert.ok(ib.includes('modelEventsRef.current = { onSet, onMode };'));
  assert.ok(ib.includes('const modelEventsRef = useRef('));
  // The old shape (an effect with no deps array ending right after the removeEventListener) is gone.
  assert.ok(!/removeEventListener\('akron:set-mode', onMode\); \};\n  \}\);/.test(ib));
});
