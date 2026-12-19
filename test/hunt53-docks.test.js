'use strict';
require('./helpers/seal-home');
// Hunt 53, docks and hooks: one key gate for the permission and question docks (overlays, chords,
// held keys, IME, arm time, one dock per key), Esc keeps a typed draft, re-attached runs keep the
// reply so far, the microphone stops when the audio graph fails, the attachment clipboard is capped
// and verified, and a provider reusing tool-call ids gets a new card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const R = path.join(__dirname, '..');
const src = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');

// Loads a module's pure exports: React and the component imports are stubbed.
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

function memStorage(init = {}, { failSet = false } = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (failSet) throw new Error('QuotaExceededError'); m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _m: m,
  };
}

// A tiny document: elements with isConnected, contains, closest and getClientRects.
function el(opts = {}) {
  const e = { isConnected: true, children: [], parent: null, ...opts };
  e.getClientRects = () => (e.hidden ? [] : [{}]);
  e.contains = (x) => { for (let n = x; n; n = n.parent) if (n === e) return true; return false; };
  e.closest = (sel) => { for (let n = e; n; n = n.parent) if (n.cls === sel.slice(1)) return n; return null; };
  return e;
}
function doc({ active = null, overlays = [] } = {}) {
  const body = el({ cls: 'body' });
  return { body, documentElement: el(), activeElement: active || body, querySelectorAll: () => overlays, querySelector: (sel) => (sel === '.perm-dock' ? overlays.find((o) => o.cls === 'perm-dock') || null : overlays[0] || null) };
}
const key = (k, extra = {}) => ({ key: k, ...extra });

// ---- items 1-3: the key gate ------------------------------------------------------------------

test('item 1: keys reach the dock only with no overlay, a visible dock and focus on body/dock/chat', () => {
  const { keysShouldReachDock } = loadJsx('src/components/PermissionDock.jsx');
  const dock = el({ cls: 'perm-dock' });
  const now = 10000;
  const ok = (e, d, extra = {}) => keysShouldReachDock(e, { dockEl: dock, doc: d, now, ...extra });
  assert.equal(ok(key('Enter'), doc()), true, 'body focus, no overlay');
  // Settings (.modal-overlay / role=dialog aria-modal) open: nothing is answered, Esc goes to Settings.
  assert.equal(ok(key('Enter'), doc({ overlays: [el({ cls: 'modal-overlay' })] })), false);
  assert.equal(ok(key('Escape'), doc({ overlays: [el({ cls: 'settings-modal' })] })), false);
  assert.equal(ok(key('3'), doc({ overlays: [el({ cls: 'modal-overlay' })] })), false, '3 would save an always-allow rule');
  // A hidden (display:none) overlay left in the DOM does not block.
  assert.equal(ok(key('Enter'), doc({ overlays: [el({ cls: 'modal-overlay', hidden: true })] })), true);
  // Dock not drawn / not mounted.
  assert.equal(keysShouldReachDock(key('Enter'), { dockEl: null, doc: doc(), now }), false);
  assert.equal(keysShouldReachDock(key('Enter'), { dockEl: el({ hidden: true }), doc: doc(), now }), false);
  assert.equal(keysShouldReachDock(key('Enter'), { dockEl: el({ isConnected: false }), doc: doc(), now }), false);
  // Focus inside the dock or the chat is fine; focus on a button elsewhere (sidebar) is not.
  const inDock = el({ parent: dock });
  assert.equal(ok(key('1'), doc({ active: inDock })), true);
  const chat = el({ cls: 'chat' });
  assert.equal(ok(key('1'), doc({ active: el({ parent: chat }) })), true);
  assert.equal(ok(key('1'), doc({ active: el({ cls: 'sidebar-btn' }) })), false);
});

test('item 2: chords, held keys and a card younger than 300 ms do not answer', () => {
  const { keysShouldReachDock, DOCK_ARM_MS } = loadJsx('src/components/PermissionDock.jsx');
  const dock = el({ cls: 'perm-dock' });
  const d = doc();
  const ok = (e, extra = {}) => keysShouldReachDock(e, { dockEl: dock, doc: d, now: 10000, ...extra });
  assert.equal(DOCK_ARM_MS, 300);
  assert.equal(ok(key('1', { metaKey: true })), false, 'Cmd+1 is not "1"');
  assert.equal(ok(key('2', { ctrlKey: true })), false);
  assert.equal(ok(key('3', { altKey: true })), false);
  assert.equal(ok(key('Enter', { shiftKey: true })), true, 'Shift is not a chord here');
  assert.equal(ok(key('Enter', { repeat: true })), false, 'a held Enter does not answer the next card');
  assert.equal(ok(key('Enter'), { shownAt: 10000 - 100 }), false, 'card shown 100 ms ago');
  assert.equal(ok(key('Enter'), { shownAt: 10000 - 300 }), true, 'card shown 300 ms ago');
  // The plan card's own chord passes when asked for.
  assert.equal(ok(key('Enter', { metaKey: true }), { allowModifiers: true }), true);
});

test('item 3: an IME Enter (isComposing / keyCode 229) never reaches a dock, and the side chat ignores it', () => {
  const { keysShouldReachDock, isImeKey } = loadJsx('src/components/PermissionDock.jsx');
  const dock = el({ cls: 'perm-dock' });
  const d = doc();
  assert.equal(keysShouldReachDock(key('Enter', { isComposing: true }), { dockEl: dock, doc: d, now: 1 }), false);
  assert.equal(keysShouldReachDock(key('Enter', { keyCode: 229 }), { dockEl: dock, doc: d, now: 1 }), false);
  assert.equal(isImeKey({ key: 'Enter', nativeEvent: { isComposing: true } }), true, 'a React event carries it on nativeEvent');
  assert.equal(isImeKey({ key: 'Enter', nativeEvent: {} }), false);
  const side = src('src', 'components', 'chat', 'SideChatPane.jsx');
  const h = side.indexOf('onKeyDown={(e) => {');
  const body = side.slice(h, side.indexOf('ask(); }', h));
  assert.ok(body.includes('e.nativeEvent.isComposing') && body.includes('e.keyCode === 229'), 'the side chat textarea has the IME guard before Enter asks');
  const qd = src('src', 'components', 'QuestionDock.jsx');
  assert.ok(qd.includes("if (isImeKey(e)) return;"), 'the custom-answer input has the IME guard');
});

test('items 1-3: both docks run the gate first and the permission dock reads isComposing nowhere else', () => {
  const pd = src('src', 'components', 'PermissionDock.jsx');
  const qd = src('src', 'components', 'QuestionDock.jsx');
  const pdHandler = pd.slice(pd.indexOf('const onKeyDown = (e) => {'), pd.indexOf("window.addEventListener('keydown', onKeyDown, true)"));
  assert.ok(pdHandler.indexOf('keysShouldReachDock(e, { dockEl, shownAt: shownAtRef.current })') < pdHandler.indexOf('isExternalEditable(active, dockEl)'), 'the gate runs before the editable check');
  assert.ok(pd.includes('shownAtRef.current = req ? Date.now() : 0;'), 'the arm timer restarts per card');
  const qdHandler = qd.slice(qd.indexOf('const onKeyDown = (e) => {'), qd.indexOf("window.addEventListener('keydown', onKeyDown, true)"));
  assert.ok(qdHandler.includes("allowModifiers: isPlan && e.key === 'Enter'"), 'only the plan card lets its Cmd/Ctrl+Enter through');
  assert.ok(qd.includes('shownAtRef.current = item ? Date.now() : 0;'));
});

// ---- item 4: one dock per key, Esc keeps the draft ---------------------------------------------

test('item 4: a key is claimed by one dock; the second dock sees it as taken', () => {
  const { claimDockKey } = loadJsx('src/components/PermissionDock.jsx');
  let stopped = 0;
  const e = { key: 'Escape', stopImmediatePropagation: () => { stopped++; } };
  assert.equal(claimDockKey(e), true, 'the permission dock (first) takes Esc');
  assert.equal(claimDockKey(e), false, 'the question dock gets nothing from the same event');
  assert.equal(stopped, 1, 'other window listeners are stopped once');
  assert.equal(claimDockKey({ key: 'Escape' }), true, 'a fresh event is free again');
  assert.equal(claimDockKey(null), false);
});

test('item 4: the question dock yields to a visible permission card, and Esc in its input only blurs', () => {
  const { permissionDockShowing } = loadJsx('src/components/PermissionDock.jsx');
  assert.equal(permissionDockShowing(doc({ overlays: [el({ cls: 'perm-dock' })] })), true);
  assert.equal(permissionDockShowing(doc({ overlays: [el({ cls: 'perm-dock', hidden: true })] })), false);
  assert.equal(permissionDockShowing(doc()), false);
  const qd = src('src', 'components', 'QuestionDock.jsx');
  const h = qd.slice(qd.indexOf('const onKeyDown = (e) => {'), qd.indexOf("window.addEventListener('keydown', onKeyDown, true)"));
  assert.ok(h.includes('if (permissionDockShowing(document)) return;'));
  const esc = h.slice(h.indexOf("if (e.key === 'Escape') {"), h.indexOf('if (isPlan) {'));
  assert.ok(esc.includes('if (!claimDockKey(e)) return;'), 'Esc is claimed');
  assert.ok(esc.indexOf('if (inCustom) { document.activeElement.blur(); return; }') < esc.indexOf("onAnswer(item.id, { skipped: true })"), 'Esc inside the input blurs before any skip/reject');
  assert.ok(h.indexOf('const inCustom =') < h.indexOf("if (e.key === 'Escape') {"), 'inCustom is known when Esc is handled');
  // Every answering key in the permission dock is claimed too.
  const pd = src('src', 'components', 'PermissionDock.jsx');
  const ph = pd.slice(pd.indexOf('const onKeyDown = (e) => {'), pd.indexOf("window.addEventListener('keydown', onKeyDown, true)"));
  assert.equal((ph.match(/if \(!claimDockKey\(e\)\) return;/g) || []).length, 8, 'Esc, feedback Enter, feedback ArrowUp, ArrowDown, ArrowUp, 1-3, 4, Enter');
});

// ---- item 5: a re-attached run keeps the reply so far ------------------------------------------

test('item 5: seedLiveFromSnapshot restores text, open and closed cards, and segments for a matching run', () => {
  const { seedLiveFromSnapshot } = loadJsx('src/hooks/useAppResilience.js');
  const snap = { runId: 'r1', live: { content: 'Hello so far', model: 'm', tools: [{ id: 'a', name: 'Read', status: 'done', result: 'x' }, { id: 'b', name: 'Bash', status: 'running', result: null }, null, { name: 'no-id' }] } };
  const live = seedLiveFromSnapshot(snap, 'r1');
  assert.equal(live.content, 'Hello so far');
  assert.equal(live.model, 'm');
  assert.deepEqual(live.tools.map((t) => t.id), ['a', 'b']);
  assert.equal(live.tools[1].status, 'running', 'the open card waits for its toolResult');
  assert.deepEqual(live.segments, [{ type: 'tools', ids: ['a', 'b'] }, { type: 'text', text: 'Hello so far' }]);
  assert.notEqual(live.tools[0], snap.live.tools[0], 'cards are copied, not shared with the snapshot');
  const empty = { content: '', tools: [], model: '', segments: [] };
  assert.deepEqual(seedLiveFromSnapshot(snap, 'other-run'), empty, 'a snapshot of an older run on this chat is not used');
  assert.deepEqual(seedLiveFromSnapshot(null, 'r1'), empty);
  assert.deepEqual(seedLiveFromSnapshot({ runId: 'r1' }, 'r1'), empty);
  assert.deepEqual(seedLiveFromSnapshot({ runId: 'r1', live: { content: '' } }, 'r1'), empty, 'no text and no cards: no segments');
});

test('item 5: useReattachRuns asks main for the snapshots and seeds each alive run from them', () => {
  const s = src('src', 'hooks', 'useAppResilience.js');
  const body = s.slice(s.indexOf('export function useReattachRuns'), s.indexOf('export function usePersistConvs'));
  assert.ok(body.includes('api.liveRunsList()'), 'the main-process snapshot store is read (no live buffer getter exists)');
  assert.ok(body.includes('Promise.all([api.activeRuns(), snapshots])'));
  assert.ok(body.includes('startSessionRun(r.convId, r.runId, seedLiveFromSnapshot(snaps[r.convId], r.runId))'));
  assert.ok(!body.includes("{ content: '', tools: [], model: '' }"), 'no run restarts empty');
});

// ---- item 6: the microphone stops when the audio graph fails ------------------------------------

test('item 6: closeAudioGraph stops the tracks of a half-built graph, and the stream is held before the graph', () => {
  const { closeAudioGraph } = loadJsx('src/hooks/useVoiceConversation.js');
  const stops = [];
  const stream = { getTracks: () => [{ stop: () => stops.push(1) }, { stop: () => stops.push(2) }] };
  closeAudioGraph({ stream, ctx: null, proc: null, rate: 16000 });
  assert.deepEqual(stops, [1, 2], 'tracks stop with no ctx/proc');
  stops.length = 0;
  let closed = 0; let disc = 0;
  closeAudioGraph({ stream, ctx: { close: () => { closed++; throw new Error('already closed'); } }, proc: { disconnect: () => { disc++; } }, rate: 16000 });
  assert.deepEqual([closed, disc, stops], [1, 1, [1, 2]], 'a throwing ctx.close does not stop the tracks from stopping');
  assert.doesNotThrow(() => closeAudioGraph(null));
  const s = src('src', 'hooks', 'useVoiceConversation.js');
  const start = s.indexOf('await navigator.mediaDevices.getUserMedia(');
  const graph = s.indexOf('new AC({ sampleRate: 16000 })', start);
  assert.ok(start > 0 && graph > start);
  assert.ok(s.slice(start, graph).includes('audioRef.current = { stream, ctx: null, proc: null, rate: 16000 };'), 'the stream is on the ref before AudioContext is built');
  assert.ok(s.includes('closeAudioGraph(a);'), 'closeAudio uses the shared helper');
});

// ---- item 7: the attachment clipboard --------------------------------------------------------

test('item 7: the stored copy is capped at 256 KB, a failed save drops the stale entry, and a paste must match id and name', () => {
  const C = loadJsx('src/utils/attachmentClipboard.js');
  assert.equal(C.MAX_STORED_BYTES, 256 * 1024);
  const KEY = 'autobot:attachClipboard';
  const small = C.clipboardEntry({ name: 'a.txt', size: 3, isText: true, content: 'abc', extra: 'dropped' }, 1700000000000, 0.5);
  assert.equal(small.extra, undefined, 'slimmed');
  assert.equal(small.copiedAt, 1700000000000);
  assert.ok(small.copyId.startsWith((1700000000000).toString(36) + '-'));
  const st = memStorage();
  assert.equal(C.storeClipboardEntry(st, small), 'stored');
  assert.equal(JSON.parse(st.getItem(KEY)).name, 'a.txt');
  // A multi-MB image stays in memory only, and the older small entry goes away.
  const big = C.clipboardEntry({ name: 'big.png', isImage: true, dataUrl: 'data:image/png;base64,' + 'A'.repeat(300 * 1024) }, 1700000001000, 0.5);
  assert.equal(C.storeClipboardEntry(st, big), 'memory');
  assert.equal(st.getItem(KEY), null, 'the stale a.txt entry is removed, so its marker cannot paste it any more');
  // A failed setItem (quota) removes the old entry rather than leaving it.
  const full = memStorage({ [KEY]: JSON.stringify(small) }, { failSet: true });
  assert.equal(C.storeClipboardEntry(full, C.clipboardEntry({ name: 'a.txt', content: 'new' }, 1700000002000, 0.5)), 'memory');
  assert.equal(full.getItem(KEY), null);
  // The marker carries the id; a paste matches only the same copy.
  const marker = C.markerFor(small);
  assert.equal(marker, '[Akron attachment] a.txt #' + small.copyId);
  assert.equal(C.pasteMatch(marker, small), small);
  assert.equal(C.pasteMatch(marker + '\n', small), small, 'a trailing newline from the paste is fine');
  const again = C.clipboardEntry({ name: 'a.txt', content: 'other' }, 1700000003000, 0.25);
  assert.equal(C.pasteMatch(marker, again), null, 'same name, another copy: no match');
  assert.equal(C.pasteMatch('[Akron attachment] a.txt', small), null, 'an old marker without an id does not match');
  assert.equal(C.pasteMatch(marker, { name: 'a.txt', content: 'x' }), null, 'an entry without id/time never pastes');
});

test('item 7: copyAttachment and attachmentForPaste go through the capped store and the verified match', () => {
  const s = src('src', 'utils', 'attachmentClipboard.js');
  const copy = s.slice(s.indexOf('export async function copyAttachment'), s.indexOf('export function attachmentForPaste'));
  assert.ok(copy.includes('memClip = entry;') && copy.includes('storeClipboardEntry(ls(), entry);') && copy.includes('const marker = markerFor(entry);'));
  assert.ok(!copy.includes('localStorage.setItem'), 'no direct uncapped write');
  const paste = s.slice(s.indexOf('export function attachmentForPaste'), s.indexOf('export function startAttachmentDrag'));
  assert.ok(paste.includes('pasteMatch(t, memClip) || pasteMatch(t, readStored(ls()))'));
  assert.ok(paste.includes('return hit ? slim(hit) : null;'), 'the attachment pasted carries no clipboard fields');
});

// ---- item 8: a provider reusing tool-call ids ------------------------------------------------

test('item 8: a `tool` event whose id already has a closed card becomes a new card keyed id#2', () => {
  const { addToolCard, closeToolCard, toolRowFor, toolCardKey } = loadJsx('src/hooks/useAutobotEventStream.js');
  let live = { content: '', tools: [], segments: [] };
  live = addToolCard(live, { id: 'call_0', name: 'Bash', args: { command: 'ls' } }, '', 1);
  assert.deepEqual(live.tools.map((t) => t.id), ['call_0']);
  // The same id again while open: the second announcement (with args) merges, as before.
  live = addToolCard(live, { id: 'call_0', name: 'Bash', args: { command: 'ls -la' } }, '', 2);
  assert.equal(live.tools.length, 1);
  assert.deepEqual(live.tools[0].args, { command: 'ls -la' });
  live = addToolCard(live, { id: 'call_0', name: 'Bash', args: {} }, '', 3);
  assert.equal(live.tools.length, 1, 'an argless re-announcement changes nothing');
  // Its result closes it.
  live = { ...live, tools: closeToolCard(live.tools, { id: 'call_0', result: 'first out' }) };
  assert.equal(live.tools[0].status, 'done');
  // The provider reuses call_0 for its next call: a new card, not an overwrite of the first.
  live = addToolCard(live, { id: 'call_0', name: 'Read', args: { file_path: '/x' } }, '', 4);
  assert.deepEqual(live.tools.map((t) => t.id), ['call_0', 'call_0#2']);
  assert.equal(live.tools[1].callId, 'call_0');
  assert.equal(live.tools[0].callId, undefined, 'the first card keeps its plain shape');
  assert.equal(live.tools[0].result, 'first out', 'the first card is untouched');
  assert.deepEqual(live.segments, [{ type: 'tools', ids: ['call_0', 'call_0#2'] }], 'the segment points at the unique key');
  // The next result with that id goes to the newest open card.
  live = { ...live, tools: closeToolCard(live.tools, { id: 'call_0', result: 'second out', isError: true }) };
  assert.equal(live.tools[0].result, 'first out');
  assert.deepEqual([live.tools[1].result, live.tools[1].status], ['second out', 'error']);
  // A third reuse: #3, and a toolStream/subagent lookup finds the newest open card first.
  live = addToolCard(live, { id: 'call_0', name: 'Bash', args: { command: 'pwd' } }, '', 5);
  assert.equal(live.tools[2].id, 'call_0#3');
  assert.equal(toolRowFor(live.tools, 'call_0'), live.tools[2], 'the open one');
  live = { ...live, tools: closeToolCard(live.tools, { id: 'call_0', result: 'third' }) };
  assert.equal(toolRowFor(live.tools, 'call_0'), live.tools[2], 'all closed: the newest');
  assert.equal(toolRowFor(live.tools, 'nope'), null);
  assert.equal(toolCardKey([], 'call_1'), 'call_1');
  // No id at all: the fallback key is used, no callId.
  const noId = addToolCard({ tools: [], segments: [] }, { name: 'X', args: {} }, 'gen1', 6);
  assert.deepEqual([noId.tools[0].id, noId.tools[0].callId], ['gen1', undefined]);
  // A result for an unknown id changes nothing.
  assert.deepEqual(closeToolCard(live.tools, { id: 'zzz', result: 'x' }), live.tools);
});

test('item 8: the hook routes tool, toolStream, toolResult and subagent_model by the provider id', () => {
  const s = src('src', 'hooks', 'useAutobotEventStream.js');
  assert.ok(s.includes("patchLive((base) => addToolCard(base, evt, fallbackId));"));
  assert.ok(s.includes("patchLive((l) => ({ ...l, tools: closeToolCard(l.tools, evt) }));"));
  assert.ok(!s.includes("(t.id === evt.id ? { ...t, result: evt.result"), 'no direct id match on toolResult remains');
  assert.equal((s.match(/toolCallId\(t\) === evt\.id && t\.status === 'running'/g) || []).length, 2, 'both toolStream branches match by provider id');
  assert.ok(s.includes("const row = l ? toolRowFor(l.tools, evt.id) : null;"), 'subagent_model finds the card by provider id');
});
