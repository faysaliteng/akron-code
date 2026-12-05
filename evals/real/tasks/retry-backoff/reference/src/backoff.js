'use strict';

// Exponential backoff: how long to wait before retry number `attempt`
// (the first retry is attempt 1 and waits baseMs), capped at maxMs.
function delayFor(attempt, { baseMs = 100, factor = 2, maxMs = 5000 } = {}) {
  return Math.min(maxMs, baseMs * factor ** (attempt - 1));
}

module.exports = { delayFor };
