import { useEffect } from 'react';

// Tells the main process the renderer has subscribed to autobot:event, so a parked deep link
// is delivered now and not before the listener exists. Call once from App, after the event hooks.
export function useRendererReady() {
  useEffect(() => {
    const t = setTimeout(() => { try { window.autobot?.rendererReady?.(); } catch (_) {} }, 0);
    return () => clearTimeout(t);
  }, []);
}
