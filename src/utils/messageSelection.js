// The Copy button under a message copies the words selected in that message, or else the whole message.

/** The id of the message a selection starts in, '' outside every message (the rule of updateCachedSelection in appHelpers.jsx). */
function messageOf(sel) {
  const node = sel && (sel.anchorNode || sel.focusNode);
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  const msg = el && el.closest ? el.closest('.msg[data-msg-id]') : null;
  return (msg && msg.getAttribute('data-msg-id')) || '';
}

/**
 * The text selected in message `msgId`, or ''. The buttons keep a selection alive on mousedown, so one made in
 * another message, the side pane or a file is still there on the click: it is not this message's text. The
 * cached selection stands in only when nothing is selected any more, and only for the same message.
 */
export function selectedTextIn(msgId, win = window, now = Date.now()) {
  if (!msgId) return '';
  const sel = win.getSelection ? win.getSelection() : null;
  const live = sel ? String(sel.toString() || '') : '';
  if (live.trim()) return messageOf(sel) === String(msgId) ? live : '';
  const cached = win.__akronLastSelection;
  return cached && cached.text && cached.msgId === String(msgId) && now - (cached.at || 0) < 15000 ? cached.text : '';
}
