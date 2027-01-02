'use strict';
// A line can die without a word: the computer slept, changed its network, or something on the way forgot it. Nothing is closed
// then, and a program that only waits goes on believing it is connected. So the line is asked every BEAT_MS (every WebSocket
// server answers a ping), and ended when nothing at all was heard for MISSES beats; an opening nobody answers ends after OPEN_MS.
// The owner of the socket hears its ordinary "close" and connects again as after any other.
const BEAT_MS = 10000, MISSES = 3, OPEN_MS = 20000;

function watchLine(sock, { timers = { setTimeout, clearTimeout }, now = Date.now } = {}) {
  let timer = null; let quiet = 0; let last = 0;
  const later = (fn, ms) => { timer = timers.setTimeout(fn, ms); if (timer && typeof timer.unref === 'function') timer.unref(); };
  const end = () => { timer = null; try { sock.terminate(); } catch (_) {} };
  const beat = () => {
    if (quiet >= MISSES) { end(); return; }
    const t = now(); if (t - last > BEAT_MS * MISSES) quiet = MISSES - 1; // the computer slept: one answer decides, not three
    last = t; quiet += 1;
    try { sock.ping(); } catch (_) {}
    later(beat, BEAT_MS);
  };
  if (typeof sock.terminate !== 'function') return;
  later(end, OPEN_MS);
  sock.on('open', () => { timers.clearTimeout(timer); last = now(); if (typeof sock.ping === 'function') later(beat, BEAT_MS); });
  for (const ev of ['message', 'ping', 'pong']) sock.on(ev, () => { quiet = 0; });
  sock.on('close', () => { timers.clearTimeout(timer); timer = null; });
}

module.exports = { watchLine, BEAT_MS, MISSES, OPEN_MS };
