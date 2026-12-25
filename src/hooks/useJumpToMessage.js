import { useEffect, useRef } from 'react';
import { inHiddenWorkbench } from '../components/KeepAlive.jsx';

// Global search, a memory's source and session:// links: scroll one message into view and flash it.

/**
 * The message as drawn in the view on screen: the Agent view and the IDE's chat stay mounted with the same ids
 * (KeepAlive), and the hidden copy cannot be scrolled to. Also used by WorkspaceViews.jsx and AppModals.jsx.
 */
export function shownMessage(id, doc = document) {
  return [...doc.querySelectorAll('[data-msg-id]')].find((el) => el.getAttribute('data-msg-id') === String(id) && !inHiddenWorkbench(el)) || null;
}

export const JUMP_WAIT_MS = 2500; // a chat loads its messages from the database, its archived ones from disk

export function useJumpToMessage({ pendingScroll, setPendingScroll, activeId, messages, setScrolledAway, jumpedRef }) {
  const jump = () => {
    const el = shownMessage(pendingScroll);
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('msg-flash');
    setTimeout(() => el.classList.remove('msg-flash'), 1600); // not cleared on cleanup: setPendingScroll(null) re-runs this effect
    // The reader is at that message, not at the end, so the follow effect leaves the chat there; once the
    // scroll has settled the real position decides (a message near the end is still "at the end").
    jumpedRef.current = true;
    setScrolledAway(true);
    setTimeout(() => { const box = el.closest('.chat'); if (box && box.isConnected) setScrolledAway(box.scrollHeight - box.scrollTop - box.clientHeight > 140); }, 1600);
    setPendingScroll(null);
    return true;
  };
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  useEffect(() => { if (pendingScroll) jumpRef.current(); }, [pendingScroll, activeId, messages]);
  // Not there (deleted, compacted away, a chat shown as a terminal): one last look, then give up. A jump left
  // waiting kept every chat from following its answers. The timer is not tied to `messages`, or a streamed answer would restart it.
  useEffect(() => {
    if (!pendingScroll) return undefined;
    const t = setTimeout(() => { if (!jumpRef.current()) setPendingScroll(null); }, JUMP_WAIT_MS);
    return () => clearTimeout(t);
  }, [pendingScroll, setPendingScroll]);
}
