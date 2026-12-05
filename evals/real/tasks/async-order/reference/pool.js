'use strict';
// Runs task(item) for every item with at most `limit` running at once and
// resolves with the results in the same order as `items`.
//
// - Rejects with the first error a task throws; no new tasks start after that
//   (tasks already running are left to finish, their results are ignored).
// - Rejects with a RangeError if `limit` is not a positive integer.
async function mapLimit(items, limit, task) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, got ${String(limit)}`);
  }

  const results = new Array(items.length);
  let next = 0;
  let failed = false;

  async function worker() {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await task(items[index]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

module.exports = { mapLimit };
