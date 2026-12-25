import { useSyncExternalStore } from 'react';
import { windowShape } from '../utils/narrowWindow.js';

function follow(changed) {
  window.addEventListener('resize', changed);
  const seen = typeof MutationObserver === 'undefined' ? null : new MutationObserver(changed);
  if (seen) seen.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => { window.removeEventListener('resize', changed); if (seen) seen.disconnect(); };
}

/** How much room this window has (utils/narrowWindow.js); a component is drawn again only when the answer changes. */
export function useWindowShape() {
  const shape = useSyncExternalStore(follow, windowShape, () => 'wide');
  return { compact: shape === 'compact', narrow: shape === 'compact' || shape === 'narrow', ideNarrow: shape !== 'wide' };
}
