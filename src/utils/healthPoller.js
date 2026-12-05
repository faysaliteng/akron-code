// Mission Control's health check, polled at a fixed pace with at most one call in flight.
//
// 3 Dec 2026, 20:17 and again at 20:45: the board's refresh set the clock, the clock rebuilt the board, the
// board made a new refresh, and the effect that depended on refresh ran it again, without end. Every
// pass sent 60 chats' recent messages over IPC, so swap grew by about 30 GB a minute (to 89 GB) and
// the Mac froze. The old board had the same loop through App's `onHealthSnapshot`, a new function on
// every render. The poller is created once; what it reads and reports go through getters.

export function createHealthPoller({ fetchHealth, getSummary, onResult, intervalMs = 10000, timers = globalThis } = {}) {
  let timer = null;
  let inflight = false;
  let stopped = true;
  let calls = 0;
  const tick = async () => {
    if (stopped || inflight || typeof fetchHealth !== 'function') return false;
    inflight = true;
    calls += 1;
    try {
      const res = await fetchHealth(typeof getSummary === 'function' ? getSummary() : []);
      if (!stopped && res && typeof res === 'object' && typeof onResult === 'function') onResult(res);
    } catch (_) {
      // A failed check waits for the next interval.
    } finally {
      inflight = false;
    }
    return true;
  };
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      tick();
      timer = timers.setInterval(tick, Math.max(1000, Number(intervalMs) || 10000));
    },
    stop() {
      stopped = true;
      if (timer) timers.clearInterval(timer);
      timer = null;
    },
    tick,
    get calls() { return calls; },
    get running() { return !stopped; },
  };
}
