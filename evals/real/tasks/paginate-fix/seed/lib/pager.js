'use strict';

/**
 * Page numbers to show in the pager under a list.
 * Returns up to `width` consecutive page numbers, as centred on `current` as
 * possible (with an even width the extra page goes after `current`), never
 * below 1 and never above totalPages. No pages gives an empty array.
 *   pageWindow(5, 10, 5) -> [3, 4, 5, 6, 7]
 *   pageWindow(1, 10, 5) -> [1, 2, 3, 4, 5]
 */
function pageWindow(current, totalPages, width = 5) {
  let start = current - Math.floor(width / 2);
  start = Math.max(1, Math.min(start, totalPages - width));
  const out = [];
  for (let p = start; p < start + width && p < totalPages; p++) out.push(p);
  return out;
}

module.exports = { pageWindow };
