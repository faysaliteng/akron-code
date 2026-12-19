// Item 70 (owner, 2 Dec 22:45: the Windows app freezes about every minute). The window's half of
// the stall monitor (electron/stall-monitor.js is the main process's): long tasks over 200 ms and
// slow timer callbacks, each named where possible, sent to the main process, which writes them to
// the debug log (category "perf"). Started before React renders, so every timer is covered.

function site() {
  const lines = String(new Error().stack || '').split('\n').slice(2);
  for (const l of lines) {
    if (l.includes('stallMonitor')) continue;
    const m = /\(?([^()\s]+):(\d+):\d+\)?\s*$/.exec(l);
    if (m) return `${m[1].split('/').pop().split('?')[0]}:${m[2]}`;
  }
  return 'unknown';
}

export function startStallMonitor(report, { longMs = 200, slowMs = 100 } = {}) {
  const send = (r) => { try { report(r); } catch (_) {} };
  let obs = null;
  try {
    const PO = typeof window !== 'undefined' ? window.PerformanceObserver : undefined;
    if (PO) {
      obs = new PO((list) => {
        for (const e of list.getEntries()) {
          if (e.duration < longMs) continue;
          const a = e.attribution && e.attribution[0];
          send({ kind: 'longtask', ms: Math.round(e.duration), where: (a && (a.containerSrc || a.containerName || a.name)) || '' });
        }
      });
      obs.observe({ type: 'longtask', buffered: true });
    }
  } catch (_) { obs = null; }
  const orig = window.setInterval;
  window.setInterval = function setIntervalWithStallMonitor(fn, ms, ...rest) {
    if (typeof fn !== 'function') return orig.call(window, fn, ms, ...rest);
    const where = site();
    return orig.call(window, function timedInterval(...args) {
      const t0 = performance.now();
      try { return fn.apply(this, args); } finally {
        const d = performance.now() - t0;
        if (d >= slowMs) send({ kind: 'slow-timer', ms: Math.round(d), where });
      }
    }, ms, ...rest);
  };
  return () => { try { if (obs) obs.disconnect(); } catch (_) {} window.setInterval = orig; };
}
