'use strict';

/**
 * Split `items` into pages of `size` items. Pages are numbered from 1.
 * Returns { items, page, size, total, totalPages, hasPrev, hasNext }.
 * - totalPages counts a last, partly filled page; it is 0 for an empty list.
 * - A page past the end returns an empty items array and hasNext false.
 * - hasPrev is true from page 2 on; hasNext is true while page < totalPages.
 * - page and size must be positive integers, otherwise a RangeError.
 */
function paginate(items, page = 1, size = 10) {
  if (!Number.isInteger(page) || page < 1) throw new RangeError('page must be a positive integer');
  if (!Number.isInteger(size) || size < 1) throw new RangeError('size must be a positive integer');
  const total = items.length;
  const totalPages = Math.ceil(total / size);
  const start = (page - 1) * size;
  return {
    items: items.slice(start, start + size),
    page,
    size,
    total,
    totalPages,
    hasPrev: page > 1,
    hasNext: page < totalPages,
  };
}

module.exports = { paginate };
