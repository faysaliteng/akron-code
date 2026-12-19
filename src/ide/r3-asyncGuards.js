// Small pure helpers that keep slow async answers from overwriting newer state in the IDE
// (round 21, group r3): a "latest request" gate, and the debug session's start promotion.

/**
 * A request counter. `next()` hands out a token before an await; `isLatest(token)` after the await
 * says whether a newer request (or `invalidate()`) has happened since, so a stale answer is dropped.
 */
export function createLatestGate() {
  let seq = 0;
  return {
    next() { seq += 1; return seq; },
    isLatest(token) { return token === seq; },
    invalidate() { seq += 1; },
    get current() { return seq; },
  };
}

/**
 * The debug state once ideDapStart has answered. `endedDuringStart` is true when the adapter's
 * "terminated" event came in while the start call was still running (a short script that ran to
 * the end): the session is gone, so the panel stays idle instead of showing "Running" for it.
 * Returns the next state object.
 */
export function debugStateAfterStart(prev, res, idle, endedDuringStart) {
  if (endedDuringStart) return { ...idle, pauseSeq: (prev && prev.pauseSeq) || 0, configName: (res && res.config && res.config.name) || (prev && prev.configName) || '' };
  return {
    ...prev,
    active: true,
    starting: false,
    sessionId: res.sessionId,
    adapter: res.adapter,
    adapterDetail: res.adapterDetail || '',
    legacy: !!res.legacy,
    configName: (res.config && res.config.name) || prev.configName,
  };
}

/**
 * A generated PR title and body, applied only to the fields the user has not typed into since the
 * generation started: `edited` is { title, body } booleans. Returns { title, body }.
 */
export function fillUnedited(current, edited, generated) {
  const cur = current || {};
  const ed = edited || {};
  const gen = generated || {};
  return {
    title: ed.title ? cur.title : String(gen.title || ''),
    body: ed.body ? cur.body : String(gen.body || ''),
  };
}
