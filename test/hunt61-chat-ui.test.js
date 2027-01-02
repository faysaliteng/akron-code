'use strict';
require('./helpers/seal-home');
// Hunt 61, the chat side of the window: slash commands, the approval and question cards, sub-agent rows,
// recovered and stopped replies, attachments, search, Run log rewind, the chat list's "All", the limit bar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const bundles = new Map();
function load(rel, react = null) {
  if (!bundles.has(rel)) {
    bundles.set(rel, esbuild.buildSync({
      entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'automatic',
      external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.js': 'jsx', '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent',
    }).outputFiles[0].text);
  }
  const mod = { exports: {} };
  const req = (id) => {
    if (react && id === 'react') return react;
    if (react && id === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' };
    return require(id);
  };
  new Function('module', 'exports', 'require', bundles.get(rel))(mod, mod.exports, req);
  return mod.exports;
}

// One file on its own: imports named in `real` are loaded, every other local import is an empty stand-in.
function loadAlone(rel, react, real) {
  const code = esbuild.transformSync(read(rel), { loader: 'jsx', format: 'cjs', target: 'node20', jsx: 'automatic' }).code;
  const mod = { exports: {} };
  const el = (type, props) => ({ type, props });
  const req = (id) => {
    if (id === 'react') return react;
    if (id === 'react/jsx-runtime') return { jsx: el, jsxs: el, Fragment: 'fragment' };
    const key = Object.keys(real).find((k) => id.endsWith(k));
    if (key) return typeof real[key] === 'string' ? load(real[key]) : new Proxy(real[key], { get: (o, k) => o[k] || (() => null) });
    return id.startsWith('.') ? new Proxy({}, { get: () => () => null }) : require(id);
  };
  new Function('require', 'module', 'exports', code)(req, mod, mod.exports);
  return mod.exports;
}
const VIEWS = 'src/components/chat/WorkspaceViews.jsx';
const VIEW_REAL = { 'rewindResult.js': 'src/utils/rewindResult.js', 'r0-hunt59.js': 'src/utils/r0-hunt59.js', 'i18n-dom.js': 'src/i18n-dom.js', 'appHelpers.jsx': { searchConversations: () => [] } };

// A very small React: state, refs, memos and effects of ONE component, drawn again after each state change.
function miniReact() {
  let slots = []; let at = 0; let dirty = false; let pending = [];
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));
  const slot = (make) => { if (at >= slots.length) slots.push(make()); return slots[at++]; };
  const useMemo = (fn, deps) => { const s = slot(() => ({})); if (changed(s.deps, deps)) { s.v = fn(); s.deps = deps; } return s.v; };
  const react = {
    useState: (init) => {
      const s = slot(() => ({ v: typeof init === 'function' ? init() : init }));
      if (!s.set) s.set = (v) => { const n = typeof v === 'function' ? v(s.v) : v; if (!Object.is(n, s.v)) { s.v = n; dirty = true; } };
      return [s.v, s.set];
    },
    useRef: (v) => slot(() => ({ current: v })),
    useMemo, useCallback: (fn, deps) => useMemo(() => fn, deps),
    useEffect: (fn, deps) => { const s = slot(() => ({})); if (changed(s.deps, deps)) { s.deps = deps; pending.push([s, fn]); } },
    createContext: (v) => ({ v }), useContext: (c) => c.v, memo: (c) => c, forwardRef: (c) => c, lazy: () => () => null,
    Component: class {}, createElement: (type, props) => ({ type, props }),
  };
  react.useLayoutEffect = react.useEffect; react.default = react;
  react.mount = (Comp, props, onDraw = () => {}) => {
    const ui = { props, tree: null };
    ui.draw = () => {
      do {
        dirty = false; at = 0; ui.tree = Comp(ui.props); onDraw(ui.tree);
        const run = pending; pending = [];
        for (const [s, fn] of run) { if (s.off) s.off(); s.off = fn() || null; }
      } while (dirty);
      return ui.tree;
    };
    ui.all = (test_, node = ui.tree, out = []) => {
      if (Array.isArray(node)) { for (const n of node) ui.all(test_, n || null, out); return out; }
      if (!node || typeof node !== 'object' || !node.props) return out;
      if (test_(node)) out.push(node);
      return ui.all(test_, node.props.children || null, out);
    };
    ui.draw();
    return ui;
  };
  return react;
}
const textOf = (n) => (Array.isArray(n) ? n.map(textOf).join('') : n == null || typeof n === 'boolean' ? '' : typeof n === 'object' ? textOf(n.props && n.props.children) : String(n));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function withGlobals(vals, fn) {
  const old = {};
  for (const k of Object.keys(vals)) { old[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: vals[k], configurable: true, writable: true }); }
  const back = () => { for (const k of Object.keys(vals)) { if (old[k]) Object.defineProperty(globalThis, k, old[k]); else delete globalThis[k]; } };
  return Promise.resolve().then(fn).finally(back);
}

// ---------------------------------------------------------------- slash commands

async function slash(raw, api, ctx = {}) {
  const { runSlashCommandImpl } = load('src/hooks/slashCommands.jsx');
  const out = { notes: [], notices: [], sent: [], convs: ctx.convs || [], active: ctx.activeId };
  await withGlobals({ window: { autobot: api } }, () => runSlashCommandImpl(raw, {}, {
    activeProvider: { model: 'm', baseURL: 'http://localhost:1' }, messages: [], convs: out.convs, cwd: '/w/app', activeCwd: '/w/app', activeId: 'c1',
    appendAssistant: (s) => out.notes.push(s), setNotice: (s) => out.notices.push(s), send: (s) => out.sent.push(s),
    setConvs: (fn) => { out.convs = fn(out.convs); }, setActiveId: (id) => { out.active = id; }, ...ctx,
  }));
  return out;
}

test('/doctor names the credentials line when they are there', async () => {
  const api = { getVersion: async () => ({ app: '9.9' }), gitInfo: async () => null, getSkills: async () => [], getHooks: async () => null, doctorRun: async () => null };
  const { notes } = await slash('/doctor', api);
  assert.match(notes[0], /✅ Credentials/);
  assert.doesNotMatch(notes[0], /^✅$/m, 'no bare tick');
});

test('/release-notes prints the version, not [object Object]', async () => {
  const { notes } = await slash('/release-notes', { getVersion: async () => ({ app: '9.9', platform: 'x' }) });
  assert.match(notes[0], /v9\.9/);
  assert.doesNotMatch(notes[0], /object Object/);
});

test('/init never replaces a CLAUDE.md that is already in the folder', async () => {
  const writes = [];
  const api = (files) => ({ getProjectMemory: async () => ({ files, text: '' }), writeFile: async (p) => { writes.push(p); return { ok: true, path: '/w/app/CLAUDE.md' }; } });
  const kept = await slash('/init', api([{ file: '/w/app/CLAUDE.md', scope: 'project' }]));
  assert.equal(writes.length, 0);
  assert.match(kept.notes[0], /already exists/);
  // One in a parent folder is not this project's: the template is written.
  const made = await slash('/init', api([{ file: '/w/CLAUDE.md', scope: 'project' }]));
  assert.equal(writes.length, 1);
  assert.match(made.notes[0], /Created/);
  const win = await slash('/init', api([{ file: 'C:\\w\\app\\CLAUDE.md' }]), { cwd: 'C:\\w\\app' });
  assert.equal(writes.length, 1, 'Windows paths compare too');
  assert.match(win.notes[0], /already exists/);
});

test('a command argument keeps its lines and indentation; a title stays one line', async () => {
  const got = [];
  const api = { resolveCommand: async (name, args) => { got.push([name, args]); return { prompt: 'P' }; } };
  await slash('/fixit this:\n  if x:\n    y()', api);
  assert.deepEqual(got, [['fixit', 'this:\n  if x:\n    y()']]);
  const r = await slash('/rename  Two\n words', {}, { convs: [{ id: 'c1', title: 'a' }] });
  assert.equal(r.convs[0].title, 'Two words');
});

test('/mcp:<server>:<prompt> sends the names with their capitals', async () => {
  const got = [];
  const r = await slash('/mcp:GitHub:reviewPR 12', { expandMcpPrompt: async (p) => { got.push(p); return { ok: true, prompt: 'go' }; } });
  assert.equal(got[0].serverId, 'GitHub');
  assert.equal(got[0].name, 'reviewPR');
  assert.equal(got[0].argText, '12');
  assert.deepEqual(r.sent, ['go']);
});

test('/fork and /resume add no message to the chat being left; a fork is not pinned', async () => {
  const convs = [{ id: 'c1', title: 'One', pinned: true, messages: [{ id: 'm', role: 'user', content: 'x' }] }, { id: 'c2', title: 'Two', messages: [] }];
  const cloned = [];
  const f = await slash('/fork', {}, { convs, cloneSessionConfig: (from, to) => cloned.push([from, to]) });
  assert.deepEqual(cloned, [['c1', f.convs[0].id]], 'the fork keeps the model and folder');
  assert.deepEqual(f.notes, []);
  assert.match(f.notices[0], /Forked into One \(fork\)/);
  assert.equal(f.convs[0].pinned, false);
  assert.equal(f.active, f.convs[0].id);
  const r = await slash('/resume two', {}, { convs });
  assert.deepEqual(r.notes, []);
  assert.match(r.notices[0], /Resumed Two/);
  assert.equal(r.active, 'c2');
});

// ---------------------------------------------------------------- approval and question cards

// Mounts a dock with a window whose capture keydown listeners can be called.
async function withDock(rel, props, fn) {
  const react = miniReact();
  const listeners = new Set();
  const dockEl = { isConnected: true, getClientRects: () => [{}], contains: (x) => Boolean(x && x.inDock) };
  const body = {};
  const doc = { body, documentElement: {}, activeElement: body, querySelectorAll: () => [], querySelector: () => null };
  const win = { addEventListener: (t, l) => { if (t === 'keydown') listeners.add(l); }, removeEventListener: (t, l) => listeners.delete(l) };
  const realNow = Date.now;
  const Comp = load(rel, react).default; // before the stand-in window exists: the libraries see plain Node
  await withGlobals({ window: win, document: doc }, () => {
    try {
      const ui = react.mount(Comp, props, (tree) => { if (tree && tree.props.ref) tree.props.ref.current = dockEl; });
      Date.now = () => realNow() + 5000; // the card has been on screen long enough
      ui.focus = (node) => {
        const cls = String(node.props.className || '').split(/\s+/);
        doc.activeElement = { inDock: true, tagName: 'BUTTON', classList: { contains: (c) => cls.includes(c) }, blur: () => { doc.activeElement = body; } };
        if (node.props.onFocus) node.props.onFocus({});
        ui.draw();
      };
      // Enter as the browser does it: the window listeners first, then the focused button's own click.
      ui.enter = (node) => {
        let stopped = false;
        const e = { key: 'Enter', preventDefault: () => { stopped = true; }, stopPropagation: () => {}, stopImmediatePropagation: () => {} };
        for (const l of [...listeners]) l(e);
        if (!stopped && node) node.props.onClick({ detail: 0, currentTarget: doc.activeElement, stopPropagation() {} });
        ui.draw();
      };
      ui.click = (node) => { ui.focus(node); node.props.onClick({ detail: 1, currentTarget: doc.activeElement, stopPropagation() {} }); ui.draw(); };
      return fn(ui, doc);
    } finally { Date.now = realNow; }
  });
}
const button = (ui, re) => ui.all((n) => n.type === 'button' && re.test(textOf(n)))[0];

test('permission card: Enter on an option reached with Tab picks that option', async () => {
  for (const [re, scope] of [[/allow this time/, 'once'], [/in this conversation/, 'conversation'], [/Yes, and always allow(?! in)/, 'always']]) {
    const got = [];
    await withDock('src/components/PermissionDock.jsx', { queue: [{ id: 'p', tool: 'Bash', args: { command: 'ls' } }], onRespond: (id, a) => got.push(a) }, (ui) => {
      const b = button(ui, re);
      ui.focus(b); ui.enter(b);
    });
    assert.equal(got.length, 1);
    assert.equal(got[0].scope, scope);
  }
});

test('question card: Enter on Skip skips, on an option picks it, and after a mouse click still answers', async () => {
  const q = { id: 'q', questions: [{ id: 'a', question: 'One?', options: [{ label: 'A1' }, { label: 'A2' }] }, { id: 'b', question: 'Two?', options: [{ label: 'B1' }] }] };
  const run = async (fn) => { const got = []; await withDock('src/components/QuestionDock.jsx', { queue: [q], onAnswer: (id, a) => got.push(a) }, fn); return got; };
  assert.deepEqual(await run((ui) => { const b = button(ui, /^Skip/); ui.focus(b); ui.enter(b); }), [{ skipped: true }], 'it answered with the first option');
  assert.deepEqual(await run((ui) => { const b = button(ui, /A2/); ui.focus(b); ui.enter(b); ui.click(button(ui, /B1/)); }), [{ answers: { a: 'A2', b: 'B1' } }]);
  // Back with the mouse, then Enter: the highlighted option answers, Back is not pressed again.
  assert.deepEqual(await run((ui, doc) => {
    ui.click(button(ui, /A2/)); ui.click(button(ui, /^Back/)); assert.equal(doc.activeElement, doc.body);
    ui.enter(null); ui.click(button(ui, /B1/));
  }), [{ answers: { a: 'A1', b: 'B1' } }]);
});

test('question card: Back and Next on a multi-select send the typed words once, and only the latest', async () => {
  const q = { id: 'q', questions: [{ id: 'a', question: 'One?', multiSelect: true, options: [{ label: 'A1' }, { label: 'A2' }] }, { id: 'b', question: 'Two?', options: [{ label: 'B1' }] }] };
  const got = [];
  await withDock('src/components/QuestionDock.jsx', { queue: [q], onAnswer: (id, a) => got.push(a) }, (ui) => {
    const type = (v) => { ui.all((n) => n.type === 'input')[0].props.onChange({ target: { value: v } }); ui.draw(); };
    ui.click(button(ui, /A1/)); type('flax'); ui.click(button(ui, /^Next/)); ui.click(button(ui, /^Back/));
    ui.click(button(ui, /^Next/)); ui.click(button(ui, /^Back/)); type('hemp'); ui.click(button(ui, /^Next/)); ui.click(button(ui, /B1/));
  });
  assert.deepEqual(got, [{ answers: { a: ['A1', 'hemp'], b: 'B1' } }]);
});

// ---------------------------------------------------------------- runs and replies

test('a sub-agent result closes the row of its own call, not the newest one with that name', () => {
  const { closeToolRow } = load('src/hooks/useAutobotEventStream.js');
  const rows = [{ id: '1', name: 'Read' }, { id: '2', name: 'Read' }];
  const one = closeToolRow(rows, { id: '1', name: 'Read', isError: true });
  assert.deepEqual(one.map((r) => [Boolean(r.done), Boolean(r.isError)]), [[true, true], [false, false]]);
  assert.ok(closeToolRow(one, { id: '2', name: 'Read' }).every((r) => r.done));
  assert.deepEqual(closeToolRow(rows, { name: 'Read' }).map((r) => Boolean(r.done)), [true, false], 'no id: the oldest open one, as liveStatus.js does');
  assert.ok(closeToolRow(rows, { id: '9', name: 'Read' }).every((r) => !r.done), 'a call that is not listed closes no other');
  assert.equal(rows[0].done, undefined, 'the old list is not changed');
});

test('a run cancelled from elsewhere is saved as stopped; a dropped connection is not', () => {
  const src = read('src/hooks/useAutobotEventStream.js');
  const at = src.indexOf("case 'cancelled':");
  assert.match(src.slice(at, at + 700), /commitSessionLive\(targetConv, evt\.runId, '', \{ stopped: Boolean\(evt\.immediate\) \}\)/);
  assert.match(read('electron/main.js'), /type: 'cancelled', immediate: true/, 'the user\'s cancel carries the mark');
});

test('a reply recovered days later shows the time it worked, not the time since', () => {
  const { interruptedReplies } = load('src/hooks/useAppResilience.js');
  const { buildCommittedAssistantMessage } = load('src/hooks/useSessionRuns.js');
  const start = Date.now() - 3 * 86400000;
  const saved = { c1: { runId: 'r', startedAt: start, savedAt: start + 60000, live: { content: 'half', tools: [] } } };
  const [r] = interruptedReplies(saved, new Set(), [{ id: 'c1', messages: [] }], buildCommittedAssistantMessage);
  assert.equal(r.msg.durationMs, 60000);
  assert.equal(r.msg.completedAt, start + 60000);
});

test('keep awake: a chat keeps the hold while it runs off screen and lets go when its run ends', () => {
  const { awakeSteps } = load('src/hooks/useAppResilience.js');
  const wants = (id) => id === 'a';
  assert.deepEqual(awakeSteps([], ['a', 'b'], wants), [['a', true]]);
  assert.deepEqual(awakeSteps(['a', 'b'], ['a', 'b'], wants), [], 'nothing per streamed word');
  assert.deepEqual(awakeSteps(['a', 'b'], ['b'], wants), [['a', false]]);
  const src = read('src/components/chat/WorkspaceViews.jsx');
  assert.match(src, /keepAwakeFor\(convId, keepAwake && running\)[^\n]*\n\s+\}, \[convId, keepAwake, running\]\);/, 'a boolean, not the live reply object');
  assert.doesNotMatch(src, /return \(\) => \{ if \(on\) window\.autobot\.keepAwakeFor/, 'opening another chat does not let go');
});

test('no "Agent finished" card for a reply the user stopped', async () => {
  const { newCards } = await import('../src/utils/agentCards.js');
  const cards = (m) => newCards({ running: new Set(['c']) }, { running: new Set() }, [{ id: 'c', messages: [{ role: 'assistant', content: 'x', ...m }] }], 'other');
  assert.equal(cards({ stopped: true }).length, 0);
  assert.equal(cards({}).length, 1);
});

// ---------------------------------------------------------------- message text

test('describeTool, parseCodeInfo and clipTitle take what models really send', () => {
  const { describeTool, parseCodeInfo, clipTitle } = load('src/utils/appHelpers.jsx');
  assert.equal(describeTool('TodoWrite', { todos: '[{"status":"completed"}]' }).target, '');
  assert.equal(describeTool('TodoWrite', { todos: [{ status: 'completed' }, {}] }).target, ''); // no counts (owner, 25 Dec 2026)
  assert.equal(describeTool('TodoWrite', { todos: [{ status: 'completed' }, { status: 'in_progress', content: 'Run the tests' }] }).target, 'Run the tests');
  assert.deepEqual(parseCodeInfo('jsx title="src/App.jsx"'), { lang: 'jsx', file: 'src/App.jsx' });
  assert.deepEqual(parseCodeInfo("py file='my notes.py'"), { lang: 'py', file: 'my notes.py' });
  assert.deepEqual(parseCodeInfo('js title="Example one"'), { lang: 'js', file: '' });
  assert.deepEqual(parseCodeInfo('js src/a.js'), { lang: 'js', file: 'src/a.js' });
  assert.deepEqual(parseCodeInfo('js:src/a.js'), { lang: 'js', file: 'src/a.js' });
  assert.ok(clipTitle('a'.repeat(47) + '\u{1F600}'.repeat(5)).isWellFormed(), 'no half emoji');
});

// ---------------------------------------------------------------- attachments and the composer

test('a file dragged from the file tree is sent with its text', async () => {
  const src = read('src/components/chat/InputBarView.jsx');
  const at = src.indexOf("getData?.('text/akron-file')");
  assert.match(src.slice(at, at + 1600), /isText: content != null,\n\s+content,/);
  const { buildPayloadMessages } = load('src/utils/imageAttach.js');
  const att = { name: 'a.js', size: 3, content: 'x=1' };
  assert.doesNotMatch(buildPayloadMessages([{ role: 'user', content: 'q', attachments: [att] }])[0].content, /x=1/, 'why the mark matters');
  assert.match(buildPayloadMessages([{ role: 'user', content: 'q', attachments: [{ ...att, isText: true }] }])[0].content, /x=1/);
  assert.match(src, /const folderName = dir\.split\(\/\[\\\\\/\]\/\)/, 'a Windows folder shows its name, not its path');
});

test('the prompt rewrite never replaces text typed meanwhile or another chat\'s draft', () => {
  const src = read('src/components/chat/InputBarView.jsx');
  const at = src.indexOf('const runWand = async');
  const body = src.slice(at, src.indexOf('\n  };', at));
  const guard = body.indexOf("if (String(el.value || '') !== text)");
  assert.ok(guard > body.indexOf('await window.autobot.enhancePrompt') && guard < body.indexOf('setComposerText(appText(res.text))'));
  assert.match(src, /useEffect\(\(\) => \{ setWandUndo\(null\); \}, \[convId\]\);/);
});

test('"Run on server" empties the box only when it still holds the message that was sent', async () => {
  for (const [typed, left] of [[null, ''], ['next idea', 'next idea']]) {
    const react = miniReact();
    const Comp = load('src/components/chat/RunOnServerButton.jsx', react).RunOnServerButton;
    const el = { value: 'do it', dispatchEvent: () => {} };
    const api = { cloudStatus: async () => ({ paired: true }), cloudSubmitTask: async () => { if (typed) el.value = typed; return { ok: true }; } };
    await withGlobals({ window: { autobot: api }, document: { addEventListener() {}, removeEventListener() {} } }, async () => {
      const ui = react.mount(Comp, { convId: 'c', inputRef: { current: el } });
      await tick(2); ui.draw();
      ui.all((n) => n.type === 'button')[0].props.onClick(); ui.draw();
      await ui.all((n) => n.type === 'button' && textOf(n) === 'Run on server')[0].props.onClick();
    });
    assert.equal(el.value, left);
  }
});

test('a picture the window cannot decode is an error, not an attachment every turn fails on', async () => {
  const { imageToDataUrl } = load('src/utils/imageAttach.js');
  await withGlobals({
    createImageBitmap: async () => { throw new Error('undecodable'); },
    FileReader: class { readAsDataURL(b) { this.result = 'data:' + b.type + ';base64,AA=='; setTimeout(() => this.onload(), 0); } },
  }, async () => {
    const tiff = await imageToDataUrl({ name: 'scan.tiff', type: 'image/tiff', size: 1000 });
    assert.equal(tiff.dataUrl, undefined);
    assert.match(tiff.error, /scan\.tiff/);
    assert.ok((await imageToDataUrl({ name: 'a.png', type: 'image/png', size: 1000 })).dataUrl, 'a type the models take still goes as it is');
  });
});

// ---------------------------------------------------------------- search, Run log, chat list, limit bar

test('clearing the search box while a search runs ends "searching"', async () => {
  const react = miniReact();
  const { SearchView } = loadAlone(VIEWS, react, VIEW_REAL);
  await withGlobals({ window: { autobot: { searchAll: () => new Promise(() => {}) } } }, async () => {
    const ui = react.mount(SearchView, { convs: [], cwd: '' });
    const box = () => ui.all((n) => n.type === 'input')[0];
    const before = JSON.stringify(ui.tree, (k, v) => (typeof v === 'function' ? undefined : k === 'current' ? undefined : v));
    box().props.onChange({ target: { value: 'needle' } }); ui.draw();
    const during = JSON.stringify(ui.tree, (k, v) => (typeof v === 'function' ? undefined : k === 'current' ? undefined : v));
    box().props.onChange({ target: { value: '' } }); ui.draw();
    const after = JSON.stringify(ui.tree, (k, v) => (typeof v === 'function' ? undefined : k === 'current' ? undefined : v));
    assert.notEqual(during, before);
    assert.equal(after, before, 'the view is as it was before the search');
  });
});

test('Run log: "Rewind here" asks first with the number of files, and a failure reads as one', async () => {
  const react = miniReact();
  const asked = []; const rewound = []; let yes = false;
  const cps = [{ id: 'old', at: '1', files: [{ path: '/w/a' }] }, { id: 'mid', at: '2', files: [{ path: '/w/b' }] }, { id: 'new', at: '3', files: [{ path: '/w/b' }, { path: '/w/c' }] }];
  const win = {
    confirm: (t) => { asked.push(t); return yes; },
    autobot: { listCheckpoints: async () => cps, sessionLog: async () => ({ turns: [] }), rewind: async (c, id) => { rewound.push(id); return { ok: false, error: 'Checkpoint not found' }; } },
  };
  const { RunLogPanel } = loadAlone(VIEWS, react, VIEW_REAL);
  await withGlobals({ window: win }, async () => {
    const ui = react.mount(RunLogPanel, { convId: 'c' });
    await tick(5); ui.draw();
    button(ui, /^Checkpoints/).props.onClick(); await tick(5); ui.draw();
    const mid = () => ui.all((n) => n.type === 'button' && /Rewind here/.test(textOf(n)))[1];
    await mid().props.onClick(); ui.draw();
    assert.equal(rewound.length, 0, 'No: nothing is rewound');
    assert.match(asked[0], /changes to 2 file/, 'this checkpoint and the newer one: b and c');
    yes = true;
    await mid().props.onClick(); ui.draw();
    assert.deepEqual(rewound, ['mid']);
    assert.match(textOf(ui.tree), /Checkpoint not found/);
    assert.doesNotMatch(textOf(ui.tree), /Rewound: restored/);
  });
});

test('the archived messages of one chat are never shown, or restored, in the next one', async () => {
  const react = miniReact();
  const { ArchivedHistory } = load('src/components/chat/ArchivedHistory.jsx', react);
  const conv = (id) => ({ id, messages: [{ id: 'd', compactedDigest: true }] });
  const api = { archiveLoad: (id) => (id === 'a' ? Promise.resolve({ messages: [{ id: 'm1', role: 'user', content: 'from a' }] }) : new Promise(() => {})) };
  await withGlobals({ window: { autobot: api }, localStorage: { getItem: () => null, setItem() {} } }, async () => {
    const ui = react.mount(ArchivedHistory, { conv: conv('a'), MessageComponent: () => null, messageProps: {} });
    await tick(5); ui.draw();
    assert.ok(button(ui, /Restore to chat/), 'chat a shows its own');
    ui.props = { ...ui.props, conv: conv('b') }; ui.draw();
    assert.equal(button(ui, /Restore to chat/), undefined, 'chat b is still reading its archive');
  });
});

test('"All" ticks the chats the list shows, so Delete cannot take archived ones unseen', () => {
  const sb = read('src/components/sidebar/ProjectsSidebar.jsx');
  assert.match(sb, /const listedIds = \[\.\.\.new Set\(groups\.flatMap\(\(g\) => g\.convs\.map\(\(c\) => c\.id\)\)\)\];/);
  assert.match(sb, /setSelected\(new Set\(listedIds\)\)/);
  assert.match(sb, /const allSelected = selected\.size > 10 && selected\.size >= listedIds\.length;/, 'the typed number is asked for the shown list');
});

test('the limit bar counts the wait from now and names the day of a later reset', () => {
  const { LimitWaitBar } = load('src/components/chat/LimitWaitBar.jsx', miniReact());
  const until = Date.now() + 3 * 86400000;
  const entry = { untilMs: until, text: 'Every plan in this turn is at its limit until 1:00 (in 7 days).' };
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(new Date(until));
  const text = textOf(LimitWaitBar({ entry }));
  assert.doesNotMatch(text, /in 7 days/);
  assert.match(text, /in 3 days/);
  assert.match(text, new RegExp('Continue at ' + day));
  assert.match(textOf(LimitWaitBar({ entry: { ...entry, scheduled: true } })), new RegExp('this chat at ' + day));
});

test('main screen: an attachment keeps its error, only what was sent leaves the box, Windows folders count as projects (text)', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /dataUrl: a\.dataUrl, \.\.\.\(a\.error \? \{ error: a\.error \} : \{\}\)/);
  assert.match(app, /setAttachments\(\(cur\) => cur\.filter\(\(a\) => !atts\.includes\(a\)\)\)/);
  const re = new RegExp(/if \(!\/(.+?)\/\.test\(d\) \|\| isScratchPath/.exec(app)[1]);
  for (const d of ['/srv/a/x', 'C:\\work\\a', 'D:/x', '\\\\server\\share']) assert.ok(re.test(d), d);
  for (const d of ['', 'x/y', 'C:']) assert.ok(!re.test(d), d);
});
