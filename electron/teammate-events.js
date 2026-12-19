'use strict';
// Item 66: tells the app window that a teammate's work changed (a new item, a move, a question),
// so its Home board, the sidebar row and the "Needs you" list refresh without polling.
// ipc-features-2.js binds the window broadcast once at start; until then events are dropped.

let sink = null;

function bind(fn) { sink = typeof fn === 'function' ? fn : null; }

function emit(teammateId, extra = {}) {
  if (!sink) return;
  try { sink({ type: 'teammate-changed', teammateId: String(teammateId || ''), ...extra }); } catch (_) {}
}

/** A question waits on the user: the window shows it and may notify. */
function asked(t, item) {
  if (!t || !item || !item.question) return;
  emit(t.id, { kind: 'asked', name: t.name, n: item.n, title: item.title, question: item.question.text, options: item.question.options || [] });
}

module.exports = { bind, emit, asked };
