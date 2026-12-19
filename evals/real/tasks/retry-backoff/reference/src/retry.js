'use strict';
const { delayFor } = require('./backoff');

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Call fn(attempt) until it succeeds. `retries` is the number of extra
// attempts after the first one. Options: retries, baseMs, factor, maxMs,
// sleep (for tests), shouldRetry(err) -> boolean.
async function retry(fn, opts = {}) {
  const { retries = 3, sleep = defaultSleep, shouldRetry = () => true } = opts;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt > retries || !shouldRetry(err)) throw err;
      await sleep(delayFor(attempt, opts));
    }
  }
}

module.exports = { retry };
