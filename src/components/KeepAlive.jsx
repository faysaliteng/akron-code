import React, { createContext, useContext, useRef } from 'react';

// True inside a workbench that is mounted but not on screen. Context reaches into the frozen
// subtree, so a component's window/document key handlers can stay quiet while it is hidden.
const WorkbenchHiddenContext = createContext(false);

// A ref whose .current says whether this component's workbench is hidden right now.
export function useWorkbenchHiddenRef() {
  const hidden = useContext(WorkbenchHiddenContext);
  const ref = useRef(hidden);
  ref.current = hidden;
  return ref;
}

// Owner, 7 Dec 2026 (Windows): "when i switch between ide/agent, the screen freezes for 1-2 sec".
// Every switch unmounted one workbench and built the other from nothing (Monaco, the file tree,
// git, the terminal, the whole chat list). Now each view stays mounted once it has been opened and
// is only shown or hidden. While hidden it keeps the element it last rendered, so React skips the
// whole subtree on every App render (streamed tokens included) until it is shown again.
export function KeepAlive({ active, name, children }) {
  const last = useRef(null);
  const seen = useRef(false);
  if (active) { last.current = children; seen.current = true; }
  if (!seen.current) return null;
  return (
    <div
      className="keep-alive"
      data-keep-alive={name}
      data-workbench-hidden={active ? undefined : 'true'}
      aria-hidden={active ? undefined : 'true'}
      inert={active ? undefined : ''}
      style={{ display: active ? 'contents' : 'none' }}
    >
      <WorkbenchHiddenContext.Provider value={!active}>{last.current}</WorkbenchHiddenContext.Provider>
    </div>
  );
}

// True when `el` sits inside a hidden workbench (its global shortcuts must stay quiet then).
export function inHiddenWorkbench(el) {
  try { return !!(el && el.closest && el.closest('[data-workbench-hidden="true"]')); } catch (_) { return false; }
}
