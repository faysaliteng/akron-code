/**
 * Keep an anchored popover inside the window. A popover pinned to its button's edge
 * (the model picker sits on the "Select model" chip's right edge) runs off the window
 * when the button is not near that edge, e.g. in the narrow "Using your computer"
 * window. This works out how far to slide it, and how tall it may be, so the whole
 * popover stays visible.
 *
 * @param {{left:number,right:number,top:number,bottom:number}} rect the popover's box, measured with no shift applied
 * @param {{width:number,height:number}} view the window's inner size
 * @param {number} [margin=8] gap to keep from each window edge
 * @returns {{dx:number, maxHeight:number|null}} horizontal shift in px, and a height cap when the top would be cut
 */
export function viewportFit(rect, view, margin = 8) {
  const out = { dx: 0, maxHeight: null };
  if (!rect || !view || !(view.width > 0) || !(view.height > 0)) return out;
  const width = rect.right - rect.left;
  const room = view.width - 2 * margin;
  if (width >= room) out.dx = margin - rect.left; // wider than the window: line its left edge up with the margin
  else if (rect.left < margin) out.dx = margin - rect.left;
  else if (rect.right > view.width - margin) out.dx = view.width - margin - rect.right;
  out.dx = Math.round(out.dx);
  if (rect.top < margin) out.maxHeight = Math.max(160, Math.floor(rect.bottom - margin));
  return out;
}

/**
 * Apply `viewportFit` to a mounted element now, and again whenever the window or the
 * element resizes (a layout switch changes its width). Returns a cleanup function.
 */
export function keepInViewport(el, margin = 8) {
  if (!el || typeof window === 'undefined') return () => {};
  let frame = 0;
  const fit = () => {
    frame = 0;
    el.style.translate = '';
    el.style.maxHeight = '';
    const r = el.getBoundingClientRect();
    const { dx, maxHeight } = viewportFit(r, { width: window.innerWidth, height: window.innerHeight }, margin);
    if (dx) el.style.translate = `${dx}px 0`;
    if (maxHeight != null) el.style.maxHeight = `${maxHeight}px`;
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(fit); };
  fit();
  window.addEventListener('resize', schedule);
  let ro = null;
  if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(schedule); ro.observe(el); }
  return () => {
    if (frame) cancelAnimationFrame(frame);
    window.removeEventListener('resize', schedule);
    if (ro) ro.disconnect();
    el.style.translate = '';
    el.style.maxHeight = '';
  };
}
