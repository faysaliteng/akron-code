import React, { Suspense, lazy, useEffect } from 'react';
import { ErrorBoundary } from '../components/common/ErrorBoundary.jsx';
import { markIdeUsed, scheduleIdlePreload } from './idlePreload.js';

// Memory (perf budgets, 11 Dec 2026): the IDE (Monaco, about 19 MB of code with its language
// workers) and the mind map (markmap + d3) used to be imported by App.jsx, so every window
// downloaded, parsed and kept them although most sessions never open either. They are now separate
// chunks, loaded the first time the IDE or a mind map is shown. KeepAlive keeps the IDE mounted
// after that, so the load happens once per window.
const IdeWorkbenchImpl = lazy(() => import('./IdeWorkbench.jsx').then((m) => ({ default: m.IdeWorkbench })));
const MindMapViewImpl = lazy(() => import('./MindMapView.jsx').then((m) => ({ default: m.MindMapView })));

/** The IDE's chunk ahead of the click: when the pointer reaches the IDE button, or at an idle moment (idlePreload.js). */
export const preloadIde = () => { import('./IdeWorkbench.jsx').catch(() => {}); };
if (typeof window !== 'undefined') scheduleIdlePreload(preloadIde);

function Loading({ compact }) {
  return <div className="lazy-view-loading" role="status" aria-live="polite" style={{ padding: compact ? 8 : 16, opacity: 0.6, fontSize: 12 }}>Loading…</div>;
}

export function IdeWorkbench(props) {
  useEffect(() => { markIdeUsed(); }, []);
  return <ErrorBoundary><Suspense fallback={<Loading />}><IdeWorkbenchImpl {...props} /></Suspense></ErrorBoundary>;
}

export function MindMapView(props) {
  return <Suspense fallback={<Loading compact={props && props.compact} />}><MindMapViewImpl {...props} /></Suspense>;
}
