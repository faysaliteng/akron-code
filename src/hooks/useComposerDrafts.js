import { useLayoutEffect, useRef, useState } from 'react';
import { putInBox } from '../utils/putInBox.js';

// The text typed in the message box belongs to the chat it was typed in, as its attachments do
// (utils/imageAttach.js, same key: the chat's id, 'draft' for a new chat). All chats share one
// uncontrolled textarea per view, so text typed for chat A stood in chat B's box after a click on B,
// and Enter sent it there. The Agent view and the IDE have a box each; both show the chat's one draft.

/** The drafts of all chats and which box holds which chat's text. `show(el, key)` puts the text of the chat
    shown before away and fills `el` (the box on screen, null when there is none) with the text of chat `key`. */
export function createComposerDrafts() {
  const texts = new Map(); // chat key -> text not sent yet
  let held = null; // { el, key, gone }: the box on screen and the chat whose text it holds
  return {
    show(el, key) {
      if (held && el && held.el === el && held.key === key) return;
      // Read from the box itself: it is right after a send (emptied without an input event), a picked
      // command or a mention too, and a box that was just taken off the page still has its text.
      if (held && !held.gone) { const v = String(held.el.value || ''); if (v) texts.set(held.key, v); else texts.delete(held.key); }
      held = el ? { el, key, gone: false } : null;
      const text = texts.get(key) || '';
      if (!el || String(el.value || '') === text) return;
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true })); // the composer's own state and height follow
    },
    /** A deleted chat's text goes with it, also when its box is still on screen. */
    drop(key) { texts.delete(key); if (held && held.key === key) held.gone = true; },
    /** A text that comes back unsent (the terminal was closed before its agent took it): to its own chat, also when another one is
        on screen by now, and in front of what was written there since. */
    give(key, text) {
      const on = held && held.key === key && !held.gone; const was = on ? String(held.el.value || '') : (texts.get(key) || ''); if (was.trim() === text.trim()) return;
      const all = was.trim() ? `${text}\n\n${was}` : text; if (on) putInBox(held.el, all); else texts.set(key, all);
    },
    text(key) { return held && held.key === key && !held.gone ? String(held.el.value || '') : (texts.get(key) || ''); },
  };
}

/** The refs for the two message boxes; React sets them when a box appears or goes (another page, the terminal, the IDE's dock). */
export function useComposerDrafts({ activeId, workbenchMode }) {
  const key = activeId || 'draft';
  const now = useRef(null);
  now.current = { key, view: workbenchMode === 'ide' ? 'ide' : 'agent' };
  const [d] = useState(() => {
    const drafts = createComposerDrafts();
    const boxes = { agent: null, ide: null };
    const sync = () => drafts.show(boxes[now.current.view], now.current.key);
    const box = (view) => ({ get current() { return boxes[view]; }, set current(el) { boxes[view] = el; sync(); } });
    return { sync, agentInputRef: box('agent'), ideInputRef: box('ide'), clearDraftText: drafts.drop, giveBackText: (chat, text) => drafts.give(chat || 'draft', text) };
  });
  useLayoutEffect(() => { d.sync(); }, [d, key, workbenchMode]); // before the paint: the other chat's text is never seen
  return d;
}
