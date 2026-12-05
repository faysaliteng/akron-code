import { useEffect, useRef } from 'react';

// Each conversation keeps its own side panel — which tab is showing (Environment,
// Review, Browser, Files…) and which tabs are open — like each session in Claude's
// app. A new conversation starts with the default (Environment), not the website
// another conversation had open (owner, 2 Dec 2026).

const KEY = 'autobot:paneByConv';
const MAX_CONVS = 200;

function readAll() {
  try { const j = JSON.parse(localStorage.getItem(KEY) || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (_) { return {}; }
}

export function defaultPane() {
  let closed = false;
  try { closed = localStorage.getItem('autobot:envPaneClosed') === '1'; } catch (_) {}
  const wide = typeof window !== 'undefined' && window.innerWidth >= 1200;
  return { type: !closed && wide ? 'env' : null, tabs: ['env', 'review'] };
}

/** Pure: the pane to show for a conversation, from what was saved for it. */
export function paneFor(saved, fallback) {
  if (!saved || !Array.isArray(saved.tabs) || !saved.tabs.length) return fallback;
  const tabs = saved.tabs.filter((t) => typeof t === 'string').slice(0, 12);
  const type = saved.type === null || tabs.includes(saved.type) ? saved.type : fallback.type;
  return { type, tabs: tabs.length ? tabs : fallback.tabs };
}

/**
 * Pure: the pane after the active conversation changes. A new chat is a draft (no id) until its
 * first message gives it one; that draft's panel is the new chat's own, so it is kept (hand test of
 * item 46c, 5 Dec: Specs opened on a new chat, Implement sent the first message, and the Specs tab
 * was gone because the new id had nothing saved and the panel went back to the default).
 */
export function paneOnSwitch(prevId, saved, current, fallback) {
  const fromDraft = (prevId === null || prevId === undefined || prevId === '') && !saved;
  if (fromDraft && current && Array.isArray(current.tabs) && current.tabs.length) return { pane: { type: current.type === undefined ? null : current.type, tabs: current.tabs }, keep: true };
  return { pane: paneFor(saved, fallback), keep: false };
}

export function usePerConvPane(activeId, sessionPane, setSessionPane, openPaneTabs, setOpenPaneTabs) {
  const store = useRef(null);
  if (store.current === null) store.current = readAll();
  const prevId = useRef(Symbol('mount')); // so the active conversation's panel is restored at start too
  const skipSave = useRef(false);

  // Switching conversation: show that conversation's own panel.
  useEffect(() => {
    if (prevId.current === activeId) return;
    const before = prevId.current;
    prevId.current = activeId;
    const { pane: next, keep } = paneOnSwitch(before, activeId ? store.current[activeId] : null, { type: sessionPane.type, tabs: openPaneTabs }, defaultPane());
    if (keep) return; // the draft's panel becomes the new chat's; the save effect below stores it under the new id
    skipSave.current = true;
    setOpenPaneTabs(next.tabs);
    setSessionPane((p) => ({ ...p, type: next.type }));
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Remember this conversation's panel as it changes.
  useEffect(() => {
    if (skipSave.current) { skipSave.current = false; return; }
    if (!activeId) return;
    store.current[activeId] = { type: sessionPane.type || null, tabs: openPaneTabs, at: Date.now() };
    const ids = Object.keys(store.current);
    if (ids.length > MAX_CONVS) {
      ids.sort((a, b) => (store.current[a].at || 0) - (store.current[b].at || 0)).slice(0, ids.length - MAX_CONVS).forEach((id) => { delete store.current[id]; });
    }
    try { localStorage.setItem(KEY, JSON.stringify(store.current)); } catch (_) {}
  }, [activeId, sessionPane.type, openPaneTabs]);
}
