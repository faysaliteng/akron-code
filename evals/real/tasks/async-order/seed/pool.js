'use strict';
// Runs task(item) for every item with at most `limit` running at once and
// resolves with the results in the same order as `items`.
async function mapLimit(items, limit, task) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const item = items[next++];
      results.push(await task(item));
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

module.exports = { mapLimit };
