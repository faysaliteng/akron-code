// Module-level store of the latest test results per file, so gutter state survives tab switches and
// editor re-creation. Tiny pub/sub, no React.

const norm = (p) => String(p || '').replace(/\\/g, '/');

const byFile = new Map(); // file -> { tests: [], errors: [], framework, command, at }
const running = new Map(); // file -> { line|null, runId }
let lastRun = null;
const listeners = new Set();

function emit() {
  for (const fn of [...listeners]) {
    try { fn(); } catch (_) {}
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getFileState(file) {
  return byFile.get(norm(file)) || null;
}

export function getRunning(file) {
  return running.get(norm(file)) || null;
}

export function getLastRun() {
  return lastRun;
}

export function setRunning(file, info) {
  const key = norm(file);
  if (info) running.set(key, info);
  else running.delete(key);
  emit();
}

/**
 * Applies a runner result. A single-test run only replaces the tests it reported;
 * a file / workspace run replaces everything for each file it touched.
 */
export function applyRunResult(res) {
  if (!res) return;
  lastRun = res;
  const touched = new Map();
  for (const t of res.tests || []) {
    const key = norm(t.file);
    if (!touched.has(key)) touched.set(key, []);
    touched.get(key).push(t);
  }
  if (res.file && !touched.has(norm(res.file))) touched.set(norm(res.file), []);
  for (const [key, tests] of touched) {
    const prev = byFile.get(key);
    let merged = tests;
    if (!tests.length && res.error && prev) {
      merged = prev.tests; // a run that never got to the tests keeps the last known results
    } else if (res.testName && prev) {
      const ids = new Set(tests.map((t) => t.id));
      merged = [...prev.tests.filter((t) => !ids.has(t.id)), ...tests];
    }
    byFile.set(key, {
      tests: merged,
      errors: (res.errors || []).filter((e) => norm(e.file) === key),
      framework: res.framework,
      label: res.label,
      command: res.command,
      error: res.error || null,
      at: Date.now(),
    });
  }
  emit();
}

export function clearFile(file) {
  byFile.delete(norm(file));
  emit();
}
