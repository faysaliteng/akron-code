'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Faults fixed in 1.8.65 in the chat part of App.jsx and its hooks. The hooks run here with a small stand-in
// for React (no DOM library in this project); what only App.jsx can show is checked in its source.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const app = read('src/App.jsx');
const { miniReact, loadWith } = require('./helpers/fix65-mini-react');

const box = (value = '') => {
  const el = { value, events: 0, dispatchEvent(e) { assert.equal(e.type, 'input'); assert.equal(e.bubbles, true); el.events += 1; } };
  return el;
};

test('chat 2: text typed in one chat stays in that chat', () => {
  const react = miniReact();
  const { useComposerDrafts } = loadWith(react, 'src/hooks/useComposerDrafts.js');
  const h = react.renderHook(useComposerDrafts, { activeId: 'a', workbenchMode: 'agent' });
  const el = box();
  h.result.agentInputRef.current = el; // React sets the ref when the box is drawn
  el.value = 'secret for chat A';
  h.rerender({ activeId: 'b', workbenchMode: 'agent' });
  assert.equal(el.value, '', 'chat B starts empty, so Enter there cannot send the text of chat A');
  assert.equal(el.events, 1, 'the composer hears about the change');
  el.value = 'for B';
  h.rerender({ activeId: 'a', workbenchMode: 'agent' });
  assert.equal(el.value, 'secret for chat A');
  el.value = ''; // sent
  h.rerender({ activeId: 'b', workbenchMode: 'agent' });
  assert.equal(el.value, 'for B');
  h.rerender({ activeId: 'a', workbenchMode: 'agent' });
  assert.equal(el.value, '', 'a sent text does not come back');
  h.rerender({ activeId: null, workbenchMode: 'agent' });
  el.value = 'new chat text';
  h.rerender({ activeId: 'b', workbenchMode: 'agent' });
  h.rerender({ activeId: null, workbenchMode: 'agent' });
  assert.equal(el.value, 'new chat text', 'the new chat has a draft of its own');
});

test('a message that the terminal gives back goes to its own chat, also when another one is open by now', () => {
  const react = miniReact();
  const { useComposerDrafts } = loadWith(react, 'src/hooks/useComposerDrafts.js');
  const h = react.renderHook(useComposerDrafts, { activeId: 'a', workbenchMode: 'agent' });
  const typedIn = (v = '') => Object.assign(box(v), { focused: 0, focus() { this.focused += 1; }, select() {} });
  const el = typedIn(); h.result.agentInputRef.current = el;
  h.rerender({ activeId: 'b', workbenchMode: 'agent' }); // the click on B closes A's terminal; its message comes back after that
  h.result.giveBackText('a', 'task for A');
  assert.deepEqual([el.value, el.focused], ['', 0], "nothing of it stands in B's box, where Return would send it to B's agent");
  el.value = 'for B';
  h.rerender({ activeId: 'a', workbenchMode: 'agent' });
  assert.equal(el.value, 'task for A');
  h.rerender({ activeId: 'b', workbenchMode: 'agent' }); assert.equal(el.value, 'for B');
  // The same chat is still open: into its box, and in front of what was written there since.
  h.result.giveBackText('b', 'task for B'); assert.equal(el.value, 'task for B\n\nfor B');
  h.result.giveBackText('b', 'task for B\n\nfor B'); assert.equal(el.value, 'task for B\n\nfor B', 'not twice');
  // The box comes back later than the message (the terminal stood in its place), and a new chat has a place of its own.
  h.result.agentInputRef.current = null; h.rerender({ activeId: null, workbenchMode: 'agent' }); h.result.giveBackText('', 'task for a new chat');
  const again = typedIn(); h.result.agentInputRef.current = again; assert.equal(again.value, 'task for a new chat');
});

test('chat 2: the two views share one draft, a box that goes keeps its text, a deleted chat loses it', () => {
  const react = miniReact();
  const { useComposerDrafts } = loadWith(react, 'src/hooks/useComposerDrafts.js');
  const h = react.renderHook(useComposerDrafts, { activeId: 'a', workbenchMode: 'agent' });
  const { agentInputRef, ideInputRef, clearDraftText } = h.result;
  const agent = box(); const ide = box('left over');
  agentInputRef.current = agent;
  agent.value = 'half a thought';
  h.rerender({ activeId: 'a', workbenchMode: 'ide' }); // the IDE loads later than App: no box yet
  ideInputRef.current = ide;
  assert.equal(ide.value, 'half a thought');
  ide.value = 'half a thought, more';
  h.rerender({ activeId: 'a', workbenchMode: 'agent' });
  assert.equal(agent.value, 'half a thought, more');
  assert.equal(h.result.agentInputRef, agentInputRef, 'the refs stay the same objects');
  agentInputRef.current = null; // another page is shown
  const again = box();
  agentInputRef.current = again;
  assert.equal(again.value, 'half a thought, more');
  clearDraftText('a'); // the open chat is deleted while its box is still there
  h.rerender({ activeId: 'b', workbenchMode: 'agent' });
  assert.equal(again.value, '');
  h.rerender({ activeId: 'a', workbenchMode: 'agent' });
  assert.equal(again.value, '');
  assert.match(app, /clearChatAttachments\(id\); clearDraftText\(id\);/);
});

test('chat 4: the end of a turn does not pull a reader down; a message sent here does', () => {
  assert.doesNotMatch(read('src/hooks/useSessionRuns.js'), /setScrolledAway/);
  assert.match(app, /if \(targetConvId === activeIdRef\.current\) setScrolledAway\(false\);/);
  assert.match(app, /if \(opened\) setScrolledAway\(false\);/, 'another chat opens at its end and is followed');
});

function jumpWorld() {
  const react = miniReact();
  const timers = [];
  const document = { els: [], querySelectorAll() { return document.els; } };
  const message = (id, hidden) => {
    const el = {
      dataset: { msgId: id }, getAttribute: () => id, scrolled: 0, classes: new Set(),
      closest: (sel) => (sel === '.chat' ? el.chat : hidden && /hidden/.test(sel) ? {} : null),
      scrollIntoView: () => { el.scrolled += 1; }, classList: { add: (c) => el.classes.add(c), remove: (c) => el.classes.delete(c) },
      chat: { isConnected: true, scrollHeight: 5000, scrollTop: 100, clientHeight: 800 },
    };
    return el;
  };
  const { useJumpToMessage, JUMP_WAIT_MS } = loadWith(react, 'src/hooks/useJumpToMessage.js', {
    document, setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
  });
  const calls = { pending: [], away: [] };
  const base = { setPendingScroll: (v) => calls.pending.push(v), setScrolledAway: (v) => calls.away.push(v), jumpedRef: { current: false } };
  const fire = (ms) => { for (const t of timers.filter((x) => x.ms === ms)) { timers.splice(timers.indexOf(t), 1); t.fn(); } };
  return { react, document, message, useJumpToMessage, JUMP_WAIT_MS, calls, base, fire, timers };
}

test('chat 5: a jump goes to the message on screen, not to the copy in the hidden view', () => {
  const w = jumpWorld();
  const hidden = w.message('m1', true); const shown = w.message('m1', false);
  w.document.els = [hidden, shown];
  w.react.renderHook(w.useJumpToMessage, { ...w.base, pendingScroll: 'm1', activeId: 'a', messages: [] });
  assert.equal(hidden.scrolled, 0);
  assert.equal(shown.scrolled, 1);
  assert.ok(shown.classes.has('msg-flash'));
  assert.deepEqual(w.calls.pending, [null]);
  assert.equal(w.base.jumpedRef.current, true, 'the follow effect leaves the chat at that message');
  assert.deepEqual(w.calls.away, [true]);
  w.fire(1600);
  assert.ok(!shown.classes.has('msg-flash'));
  assert.deepEqual(w.calls.away, [true, true], 'far from the end: still away');
  assert.match(app, /if \(jumpedRef\.current\) \{ jumpedRef\.current = false; convSwitchRef\.current\.at = 0; return undefined; \}/);
});

test('chat 5: a message that comes later is found; one that never comes does not hold the chat for ever', () => {
  const w = jumpWorld();
  const props = { ...w.base, pendingScroll: 'm9', activeId: 'a', messages: [] };
  const h = w.react.renderHook(w.useJumpToMessage, props);
  assert.deepEqual(w.calls.pending, []);
  const late = w.message('m9', false);
  w.document.els = [late];
  h.rerender({ ...props, messages: [{ id: 'm9' }] });
  assert.equal(late.scrolled, 1);
  assert.deepEqual(w.calls.pending, [null]);

  const w2 = jumpWorld();
  const p2 = { ...w2.base, pendingScroll: 'gone', activeId: 'a', messages: [] };
  const h2 = w2.react.renderHook(w2.useJumpToMessage, p2);
  h2.rerender({ ...p2, messages: [{ id: 'x' }] });
  assert.equal(w2.timers.length, 1, 'a streamed answer does not start the wait again');
  w2.fire(w2.JUMP_WAIT_MS);
  assert.deepEqual(w2.calls.pending, [null]);
  assert.equal(w2.base.jumpedRef.current, false);
});

test('chat 8: a message that is not from the composer does not take the files waiting there', () => {
  for (const one of [/send\(theirs\(text\), \[\]\); \/\/ \[\] here and below/, /onSendToChat=\{\(txt\) => \{ setPanel\('chats'\); send\(txt, \[\]\); \}\}/, /onSendComment=\{\(txt\) => send\(txt, \[\]\)\}/, /setTimeout\(\(\) => send\(txt, \[\]\), 30\)/]) assert.match(app, one);
  assert.doesNotMatch(app, /=> send\((?:prompt|text|txt|t)\)/, 'no such caller sends without its own list');
});

test('chat 9: Retry asks before it deletes the messages after the answer', () => {
  const at = app.indexOf('const retryMessage');
  const body = app.slice(at, app.indexOf('setConvs(', at));
  assert.ok(at > 0);
  assert.match(body, /if \(msgs\.length > idx \+ 1 && !window\.confirm\(tf\('Retry this response\?[^']+'\)\)\) return;/);
});

test('chat 11: Copy takes the words selected in that message only', async () => {
  const { selectedTextIn } = await import('../src/utils/messageSelection.js');
  const inMsg = (id) => ({ nodeType: 3, parentElement: { closest: () => (id ? { getAttribute: () => id } : null) } });
  const win = (text, id, cached) => ({ getSelection: () => ({ toString: () => text, anchorNode: text ? inMsg(id) : null }), __akronLastSelection: cached });
  assert.equal(selectedTextIn('m1', win('two words', 'm1')), 'two words');
  assert.equal(selectedTextIn('m1', win('other message', 'm2')), '', 'the whole message m1 is copied');
  assert.equal(selectedTextIn('m1', win('in the side pane', '')), '');
  const kept = { text: 'kept', msgId: 'm1', at: 1000 };
  assert.equal(selectedTextIn('m1', win('', '', kept), 2000), 'kept');
  assert.equal(selectedTextIn('m2', win('', '', kept), 2000), '');
  assert.equal(selectedTextIn('m1', win('', '', kept), 99999), '');
  assert.equal(selectedTextIn('m1', win('elsewhere', 'm2', kept), 2000), '', 'a newer selection elsewhere');
  assert.match(app, /selected = selectedTextIn\(m && m\.id\);/);
});

test('chat 1: a window that loads takes up its own runs only, not those of another window', async () => {
  const react = miniReact();
  const started = [];
  const window = { autobot: {
    activeRuns: async () => [{ runId: 'r1', convId: 'a', mine: true }, { runId: 'r2', convId: 'b', mine: false }, { runId: 'r3', convId: 'c' }],
    liveRunsList: async () => ({}),
  } };
  const { useReattachRuns } = loadWith(react, 'src/hooks/useAppResilience.js', { window });
  react.renderHook(useReattachRuns, { startSessionRun: (convId, runId) => started.push([convId, runId]), runsByConvRef: { current: {} } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started, [['a', 'r1'], ['c', 'r3']], 'a run without the flag (an older main process) is taken up as before');
});
