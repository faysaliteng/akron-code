// Live Preview resize math (round 21, group r3, finding 15). The pane sits at the inline end of the
// editor area: the right edge in a left-to-right UI, the left edge in Arabic (dir="rtl"). Its width is
// the distance from that edge to the pointer, as a percentage of the area, kept between 20 and 80.

/** `rect` is the editor area's bounding box, `clientX` the pointer, `rtl` the area's direction. */
export function previewDragPct(rect, clientX, rtl) {
  const width = Number(rect && rect.width) || 0;
  if (width <= 0) return 50;
  const span = rtl ? Number(clientX) - Number(rect.left) : Number(rect.right) - Number(clientX);
  const pct = (span / width) * 100;
  return Math.max(20, Math.min(80, Math.round(Number.isFinite(pct) ? pct : 50)));
}
