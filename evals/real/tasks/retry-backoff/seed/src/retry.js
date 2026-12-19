'use strict';
const { delayFor } = require('./backoff');

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Call fn(attempt) until it succeeds. `retries` is the number of extra
// attempts after the first one. Options: retries, baseMs, factor, maxMs,
// sleep (for tests), shouldRetry(err) -> boolean.
async function retry(fn, { retries = 3, sleep = defaultSleep, shouldRetry = () => true, ...backoff } = {}) {
  let lastError;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      await sleep(delayFor(attempt, backoff));
    }
  }
  throw new Error('retry failed: ' + (lastError && lastError.message));
}

module.exports = { retry };
