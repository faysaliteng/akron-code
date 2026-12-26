import { useSyncExternalStore } from 'react';
import { paneIsTight } from '../utils/narrowWindow.js';

function follow(changed) {
  window.addEventListener('resize', changed); window.addEventListener('akron:pane-dock', changed);
  return () => { window.removeEventListener('resize', changed); window.removeEventListener('akron:pane-dock', changed); };
}

/** Is a side pane open beside the talk in a window that has no room for the wide sidebar as well? Then the sidebar is drawn folded. */
export function usePaneTight(open, listWidth) {
  const tight = useSyncExternalStore(follow, () => paneIsTight(undefined, listWidth), () => false);
  return !!open && tight;
}
