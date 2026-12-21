'use strict';
/**
 * Deepdive's input monitor: a second, separate helper process (`akron-computer-helper --monitor`)
 * that watches the user's own keyboard and mouse through a listen-only event tap and reports every
 * event the moment it happens. The loop no longer has to poll `activity` to learn that the user
 * moved the mouse: the event arrives on its own, a `type` in flight stops between two chunks, and
 * Escape pressed twice within a second stops the run outright (as Skydive's hotkey does).
 *
 * Events the helper posts itself carry a mark on their event source and are filtered out in the
 * helper, so Deepdive's own clicks never count as a takeover. Background-mode events go straight to
 * the target process and never reach the session tap at all.
 *
 * Nothing here needs Electron: `spawnFn` and `binPath` are injectable for tests.
 */
const { spawn } = require('child_process');

function createMonitor({ binPath = null, spawnFn = spawn, now = Date.now, locate = null } = {}) {
  let child = null;
  let buf = '';
  let ready = false;
  let lastError = '';
  let lastInputAt = 0;
  let lastKind = '';
  let count = 0;
  const listeners = new Set();

  const emit = (e) => { for (const fn of listeners) { try { fn(e); } catch (_) {} } };
  function bin() {
    if (binPath) return binPath;
    try { return (locate || require('../computer-helper').locateHelper)(); } catch (_) { return null; }
  }
  function onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch (_) { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.evt === 'ready') { ready = true; emit({ type: 'ready', pid: msg.pid }); return; }
    if (msg.evt === 'error') { lastError = String(msg.error || msg.code || 'monitor error'); emit({ type: 'error', error: lastError }); return; }
    if (msg.evt === 'input') { lastInputAt = now(); lastKind = String(msg.kind || 'input'); count++; emit({ type: 'input', kind: lastKind, at: lastInputAt }); return; }
    if (msg.evt === 'stop') { lastInputAt = now(); count++; emit({ type: 'stop', why: String(msg.why || 'esc2'), at: lastInputAt }); }
  }
  function start() {
    if (child) return true;
    const b = bin();
    if (!b) { lastError = 'helper binary not found'; return false; }
    let c;
    try { c = spawnFn(b, ['--monitor'], { stdio: ['pipe', 'pipe', 'ignore'] }); } catch (e) { lastError = String(e && e.message || e); return false; }
    child = c;
    ready = false;
    buf = '';
    for (const s of [c, c.stdin, c.stdout]) { try { if (s && typeof s.unref === 'function') s.unref(); } catch (_) {} }
    if (c.stdout && c.stdout.setEncoding) c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => { if (child !== c) return; buf += String(d); let nl; while ((nl = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (l) onLine(l); } });
    if (c.stdin) c.stdin.on('error', () => {});
    c.on('error', (e) => { if (child === c) { lastError = String(e && e.message || e); child = null; ready = false; emit({ type: 'exit', error: lastError }); } });
    c.on('exit', (code) => { if (child === c) { child = null; ready = false; if (code && code !== 0) lastError = lastError || `monitor exited (${code})`; emit({ type: 'exit', code }); } });
    return true;
  }
  function stop() {
    const c = child;
    child = null;
    ready = false;
    if (!c) return;
    try { c.stdin.end(); } catch (_) {}
    try { c.kill('SIGTERM'); } catch (_) {}
  }
  /** Subscribe; returns the unsubscribe function. Events: ready | input {kind, at} | stop {why} | error | exit. */
  function on(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  /** Has the user touched anything since `t`? */
  function inputSince(t) { return lastInputAt > (Number(t) || 0); }
  function status() { return { running: !!child, ready, lastInputAt, lastKind, count, error: lastError }; }
  return { start, stop, on, inputSince, status, lastInputAt: () => lastInputAt, _onLine: onLine };
}

module.exports = { createMonitor };
