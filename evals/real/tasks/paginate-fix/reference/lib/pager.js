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
  const count = Math.min(width, totalPages);
  if (count <= 0) return [];
  let start = current - Math.floor((width - 1) / 2);
  start = Math.max(1, Math.min(start, totalPages - count + 1));
  return Array.from({ length: count }, (_, i) => start + i);
}

module.exports = { pageWindow };
