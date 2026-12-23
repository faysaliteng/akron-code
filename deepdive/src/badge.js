'use strict';
/**
 * What the user sees while Claude works through Deepdive: a small sign at the top of the screen and a pointer that makes
 * waves where Deepdive clicks (the helper's `--badge` process, on macOS and Windows). Clicks go through both, and they are left out of the pictures. Without a helper there is no sign, and the job goes on.
 */
const { spawn } = require('child_process');

function createBadge({ binPath = null, spawnFn = spawn, readyMs = 1500, platform = process.platform } = {}) {
  const win = platform === 'win32';
  let child = null; let ready = null; let text = ''; let ending = null;
  function start() {
    // Unit tests never put anything on the real screen.
    if (spawnFn === spawn && process.env.NODE_TEST_CONTEXT) return false;
    if (!win && platform !== 'darwin' && spawnFn === spawn) return false;
    const w = win ? require('./win-helper') : null;
    const bin = binPath || (win ? w.scriptPath() : require('./helper-client').locateHelper());
    if (!bin) return false;
    const io = { stdio: ['pipe', 'pipe', 'ignore'] };
    let c; try { c = win && spawnFn === spawn ? w.spawnWin(bin, ['--badge'], io) : spawnFn(bin, ['--badge'], io); } catch (_) { return false; }
    child = c; text = '';
    ready = new Promise((res) => {
      const t = setTimeout(() => res(0), readyMs); let buf = '';
      const done = (pid) => { clearTimeout(t); res(pid); };
      c.stdout.on('data', (d) => { buf += String(d); const m = /"pid":\s*(\d+)/.exec(buf); if (m && /"ready"/.test(buf)) done(Number(m[1])); });
      const gone = () => { done(0); if (child === c) { child = null; ready = null; } };
      c.on('error', gone); c.on('exit', gone);
    });
    c.stdin.on('error', () => {});
    for (const s of [c, c.stdin, c.stdout]) { try { if (s.unref) s.unref(); } catch (_) {} }
    return true;
  }
  const tell = (o) => { if (child) try { child.stdin.write(`${JSON.stringify(o)}\n`); } catch (_) {} };
  return {
    /** Show the sign, with `note` after its name. */
    show(note = '') { if (ending) { clearTimeout(ending); ending = null; text = null; } if (!child && !start()) return; if (note === text) return; text = note; tell({ text: note }); },
    /** The pointer clicks at a point of the screen; without a point it goes. */
    click(x, y) { tell(Number.isFinite(x) && Number.isFinite(y) ? { click: [x, y] } : { cursor: false }); },
    /** The pointer moves there without a click, in `ms` (0: longer for a longer way). */
    move(x, y, ms = 0) { if (Number.isFinite(x) && Number.isFinite(y)) tell({ move: [x, y], ms }); },
    /** The pointer is on the screen, where the mouse is, also before the first click. */
    pointer() { tell({ cursor: true }); },
    /** Something is typed: a small wave where the pointer stands. */
    pulse() { tell({ pulse: true }); },
    /** The user has the mouse: the pointer stays, pale, where it was. */
    dim() { tell({ dim: true }); },
    /** The task is done: the sign says so for a moment. A task that goes on in a next job keeps the same sign. */
    done(ms = 2500) { if (!child || ending) return; tell({ text: '', title: 'Deepdive is done' }); tell({ cursor: false }); ending = setTimeout(() => this.hide(), ms); if (ending.unref) ending.unref(); },
    hide() { clearTimeout(ending); ending = null; const c = child; child = null; ready = null; if (c) { try { c.stdin.end(); } catch (_) {} const kill = () => { try { c.kill('SIGTERM'); } catch (_) {} }; if (win) { const t = setTimeout(kill, 3000); if (t.unref) t.unref(); } else kill(); } }, // on Windows it first gives the user their own pointer back
    /** Its process id once it is on the screen; 0 when there is none. */
    pid: async () => (ready && !win ? ready : 0), // on Windows the sign keeps itself out of every picture
  };
}

/** The sign and the pointer as an agent's `hud` and `emit`: up for the whole job, saying what it waits for, "done" only when it is. */
const NOTE = 'Press Esc twice to stop';
function createSign(badge, onEvent = () => {}) {
  let endedWell = false;
  const working = () => { badge.show(NOTE); if (badge.pointer) badge.pointer(); };
  return {
    hud: {
      label: (t) => { badge.show(/approval/i.test(t) ? 'Waiting for your approval' : /^About to /.test(t) ? t.slice(0, 60) : NOTE); if (badge.pointer) badge.pointer(); },
      cursor: (c) => (c.ripple === false && badge.move ? badge.move(c.x, c.y, c.ms) : badge.click(c.x, c.y)),
      pulse: () => { if (badge.pulse) badge.pulse(); },
      clear: () => (endedWell && badge.done ? badge.done() : badge.hide()),
      pid: () => badge.pid(),
    },
    emit: (e) => {
      if (e.kind === 'ended') endedWell = e.status === 'done';
      else if (e.kind === 'paused') { badge.show('Paused while you use the mouse or keyboard'); if (badge.dim) badge.dim(); else badge.click(); } else if (e.kind === 'resumed') working();
      onEvent(e);
    },
  };
}
module.exports = { createBadge, createSign, NOTE };
