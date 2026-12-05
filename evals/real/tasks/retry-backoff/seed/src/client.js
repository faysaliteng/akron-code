'use strict';
const { retry } = require('./retry');

class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
  }
}

// transport(url) resolves to { status, body } with a JSON body.
// Server errors (5xx), 429 and network failures are retried; other 4xx are not.
function getJson(transport, url, opts = {}) {
  return retry(async () => {
    const res = await transport(url);
    if (res.status >= 400) throw new HttpError(res.status, url);
    return JSON.parse(res.body);
  }, {
    ...opts,
    shouldRetry: (err) => !(err instanceof HttpError) || err.status >= 500 || err.status === 429,
  });
}

module.exports = { getJson, HttpError };
