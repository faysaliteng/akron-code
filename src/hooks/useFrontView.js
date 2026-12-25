import { useMemo } from 'react';

// The side pane (browser, environment, review …) and the pages (Search, Files, Automations …) are drawn in the
// Agent view, which stays mounted but hidden while the IDE is in front. A click on a link, a port or a palette
// command there opened them out of sight and seemed to do nothing. These bring the Agent view to the front first.
// Only for what the user starts: a pane an agent opens must not pull the user out of the IDE.
export function useFrontView({ workbenchModeRef, setWorkbenchMode, showSessionPane, toggleSessionPane, setPanel, lastPaneRef }) {
  return useMemo(() => {
    const inIde = () => workbenchModeRef.current === 'ide';
    /** `fn`, with the Agent view brought to the front first. */
    const inFront = (fn) => (...args) => { if (inIde()) setWorkbenchMode('agent'); return fn(...args); };
    return {
      inFront,
      // From the IDE the pane is shown, never toggled: open in the hidden view already, a toggle would close it.
      togglePaneInFront: (type) => (inIde() ? inFront(showSessionPane)(type || lastPaneRef.current || 'env') : toggleSessionPane(type)),
      // 'chats' is in the IDE's dock too, so it needs no switch. An updater counts from the chat, which is what the IDE shows.
      showPage: (next) => {
        if (!inIde()) { setPanel(next); return; }
        const page = typeof next === 'function' ? next('chats') : next;
        if (page !== 'chats') setWorkbenchMode('agent');
        setPanel(page);
      },
    };
  }, [workbenchModeRef, setWorkbenchMode, showSessionPane, toggleSessionPane, setPanel, lastPaneRef]);
}
