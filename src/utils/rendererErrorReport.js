// Window errors → opt-in crash reports (1.8.1).
//
// Unhandled errors, unhandled promise rejections and errors a React error boundary catches are sent to
// main through the one narrow preload call `window.autobot.reportRendererError`. Main
// (electron/renderer-errors.js) checks shape and size again and passes them to electron/crash-report.js,
// which sends nothing unless crash reports are on, and then only the error type and Akron's own frames.
//
// Here: the error becomes four short strings; the same error is sent once per window; at most 10 reports
// a minute and 50 a session leave the window, so an error in a render loop costs nothing.

const MAX = { name: 80, message: 2000, stack: 8000, componentStack: 4000 };
const PER_MINUTE = 10;
const PER_SESSION = 50;

const str = (v, n) => {
  try { return v == null ? '' : String(v).slice(0, n); } catch (_) { return ''; }
};

/** An error (or any thrown value) as { kind, name, message, stack, componentStack }. */
export function serializeError(err, kind = 'error', componentStack = '') {
  const isObj = err != null && typeof err === 'object';
  let name = '';
  let message = '';
  let stack = '';
  if (isObj) {
    try { name = str(err.name || (err.constructor && err.constructor.name) || '', MAX.name); } catch (_) { name = ''; }
    try { message = str(err.message, MAX.message); } catch (_) { message = ''; }
    try { stack = str(err.stack, MAX.stack); } catch (_) { stack = ''; }
  } else {
    message = str(err, MAX.message); // a thrown string: main uses it only for the benign check and a hash
  }
  if (!/^[A-Za-z_$][\w$.]{0,79}$/.test(name)) name = isObj ? 'Error' : '';
  return { kind: kind === 'rejection' || kind === 'boundary' ? kind : 'error', name, message, stack, componentStack: str(componentStack, MAX.componentStack) };
}

/** The same error in the same place: its type, message and first frame. */
function keyOf(rep) {
  const first = String(rep.stack || '').split('\n').find((l) => /^\s*at\s/.test(l)) || '';
  return `${rep.kind}|${rep.name}|${rep.message.slice(0, 200)}|${first.trim()}`;
}

/**
 * A reporter that sends through `send(report)` with the window-side limits. Returns report(err, kind,
 * componentStack) → true when it was sent.
 */
export function createReporter(send, { now = () => Date.now(), perMinute = PER_MINUTE, perSession = PER_SESSION } = {}) {
  const seen = new Set();
  let times = [];
  let total = 0;
  return function report(err, kind = 'error', componentStack = '') {
    if (typeof send !== 'function') return false;
    let rep;
    try { rep = serializeError(err, kind, componentStack); } catch (_) { return false; }
    const key = keyOf(rep);
    if (seen.has(key)) return false;
    const t = now();
    times = times.filter((x) => t - x < 60000);
    if (times.length >= perMinute || total >= perSession) return false;
    seen.add(key);
    times.push(t);
    total++;
    try { send(rep); } catch (_) { return false; }
    return true;
  };
}

let _report = null;

/** The window's reporter (null when the preload call is missing, as in a plain browser). */
export function getRendererReporter(win = typeof window !== 'undefined' ? window : null) {
  if (_report) return _report;
  const api = win && win.autobot;
  if (!api || typeof api.reportRendererError !== 'function') return null;
  _report = createReporter((rep) => api.reportRendererError(rep));
  return _report;
}

/** For an error boundary's componentDidCatch. */
export function reportBoundaryError(error, info) {
  const r = getRendererReporter();
  if (r) r(error, 'boundary', info && info.componentStack ? info.componentStack : '');
}

/**
 * window 'error' (with an Error object: script errors, not failed image or script loads) and
 * 'unhandledrejection'. Installed once per window. Returns an uninstall function.
 */
export function installRendererErrorReporting(win = typeof window !== 'undefined' ? window : null, report = getRendererReporter(win)) {
  if (!win || typeof win.addEventListener !== 'function' || typeof report !== 'function') return () => {};
  if (win.__akronErrorReporting) return () => {};
  const onError = (e) => {
    // A failed <img>/<script> load fires 'error' on the element (captured here with no .error); a
    // cross-origin script gives "Script error." with no object. Neither has anything to report.
    if (!e || !e.error) return;
    report(e.error, 'error');
  };
  const onRejection = (e) => { if (e && e.reason != null) report(e.reason, 'rejection'); }; // reject() with nothing: a cancellation
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  win.__akronErrorReporting = true;
  return () => {
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRejection);
    win.__akronErrorReporting = false;
  };
}
