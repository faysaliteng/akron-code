import { useEffect, useRef, useState } from 'react';
import { useWindowShape } from './useWindowShape.js';

/**
 * What lies over the talk in a narrow window: the list of chats or a side pane, each only when it is asked for.
 * With another chat or another width both are put away again, the list with another view too (a pane that is asked for in
 * the IDE brings the Agent view along, so the view does not put it away). `marks` goes on `.app`.
 */
export function useNarrowWindow(chat, view) {
  const { narrow } = useWindowShape(); const narrowRef = useRef(narrow); narrowRef.current = narrow;
  const [listOpen, setListOpen] = useState(false);
  const [paneHere, setPaneHere] = useState(false); const paneHereRef = useRef(false); paneHereRef.current = paneHere;
  useEffect(() => { setPaneHere(false); }, [narrow, chat]);
  useEffect(() => { setListOpen(false); }, [narrow, chat, view]);
  useEffect(() => {
    if (!listOpen) return undefined;
    const esc = (e) => { if (e.key === 'Escape') setListOpen(false); };
    document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc);
  }, [listOpen]);
  return { narrow, narrowRef, listOpen, setListOpen, setPaneHere, paneHereRef, marks: { 'data-list': narrow && listOpen ? 'open' : undefined, 'data-pane': narrow && paneHere ? 'here' : undefined } };
}
