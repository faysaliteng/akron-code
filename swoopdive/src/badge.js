'use strict';
/**
 * What the user sees while Claude works through SwoopDive: a small sign at the top of the screen and a pointer that makes
 * waves where SwoopDive clicks (the helper's `--badge` process). Clicks go through both, and they are left out of the pictures. Without a helper there is no sign, and the job goes on.
 */
const { spawn } = require('child_process');

function createBadge({ binPath = null, spawnFn = spawn, readyMs = 1500, platform = process.platform } = {}) {
  const win = platform === 'win32'; const lin = platform === 'linux';
  let child = null; let ready = null; let up = null; let text = ''; let last = null; let ending = null; let idle = null; let side = false; const seen = [];
  function start() {
    // Unit tests never put anything on the real screen.
    if (spawnFn === spawn && process.env.NODE_TEST_CONTEXT) return false;
    if (!win && !lin && platform !== 'darwin' && spawnFn === spawn) return false;
    const w = win ? require('./win-helper') : null;
    const bin = binPath || (win ? w.scriptPath() : lin ? require('./linux-helper').locate() : require('./helper-client').locateHelper());
    if (!bin) return false;
    const io = { stdio: ['pipe', 'pipe', 'ignore'] };
    let c; try { c = win && spawnFn === spawn ? w.spawnWin(bin, ['--badge'], io) : spawnFn(bin, ['--badge'], io); } catch (_) { return null; }
    child = c; text = ''; if (side) setImmediate(() => { if (child === c) tell({ beside: true }); });
    up = new Promise((res) => {
      let buf = '';
      c.stdout.on('data', (d) => {
        buf += String(d); const lines = buf.split('\n'); buf = lines.pop();
        for (const l of lines) { let e; try { e = JSON.parse(l); } catch (_) { continue; } if (e.evt === 'ready') res(Number(e.pid) || 1); else if (e.evt === 'click') { seen.push([e.x, e.y]); if (seen.length > 500) seen.shift(); } }
      });
      const gone = () => { res(0); if (child === c) { child = null; ready = null; up = null; } };
      c.on('error', gone); c.on('exit', gone);
    });
    const mine = up; ready = Promise.race([mine, new Promise((res) => { const t = setTimeout(() => res(0), readyMs); mine.then(() => clearTimeout(t)); })]);
    c.stdin.on('error', () => {});
    for (const s of [c, c.stdin, c.stdout]) { try { if (s.unref) s.unref(); } catch (_) {} }
    return true;
  }
  const tell = (o) => { if (child) try { child.stdin.write(`${JSON.stringify(o)}\n`); } catch (_) {} };
  return {
    /** Show the sign, with `note` after its name. */
    show(note = '', title = '') { clearTimeout(idle); if (ending) { clearTimeout(ending); ending = null; text = null; } if (!child && !start()) return; if (`${title}|${note}` === text) return; text = `${title}|${note}`; last = { text: note, ...(title ? { title } : {}) }; tell(last); },
    /**
     * Is the pointer on the screen? Waits for it, and starts one that is gone again, once. False: it cannot be shown, and then
     * SwoopDive does not click. True also where there is none to show (unit tests, another platform).
     */
    async ready(ms = 15000) {
      for (let k = 0; k < 2; k++) {
        if (!child) { const s = start(); if (s === false) return true; if (s === null) continue; if (last) tell(last); tell({ cursor: true }); }
        const mine = up; let t; const on = await Promise.race([mine, new Promise((r) => { t = setTimeout(() => r(0), ms); })]); clearTimeout(t); if (on) return true;
      }
      return false;
    },
    /** The clicks that were shown, as the screen's points, oldest first. */
    seen: () => seen.slice(),
    /** The pointer clicks at a point of the screen; without a point it goes. */
    click(x, y) { tell(Number.isFinite(x) && Number.isFinite(y) ? { click: [x, y] } : { cursor: false }); },
    /** The pointer moves there without a click, in `ms` (0: longer for a longer way). */
    move(x, y, ms = 0) { if (Number.isFinite(x) && Number.isFinite(y)) tell({ move: [x, y], ms }); },
    /** The entries of the menu that is open for SwoopDive, each with its place; none: it goes. */
    menu(items) { tell({ menu: (items || []).slice(0, 300).map((m) => ({ title: m.title, x: m.x, y: m.y, w: m.w, h: m.h, enabled: m.enabled !== false, mark: m.mark === true, more: m.more === true })) }); },
    /** The pointer is on the screen, where the mouse is, also before the first click. */
    pointer() { tell({ cursor: true }); },
    /** Something is typed: a small wave where the pointer stands. */
    pulse() { tell({ pulse: true }); },
    /** The person keeps their own arrow: SwoopDive's works beside it. */
    beside(on) { side = !!on; tell({ beside: side }); },
    /** The user has the mouse: the pointer stays, pale, where it was. */
    dim() { tell({ dim: true }); },
    /** The job is over: the sign says so for a moment, so that also after a job of a second it is clear who it was. A task that goes on in a next job keeps the same sign. */
    done(ms = 4000, title = 'SwoopDive is done') { if (!child || ending) return; tell({ text: '', title }); tell({ cursor: false }); ending = setTimeout(() => (win ? this.rest() : this.hide()), ms); if (ending.unref) ending.unref(); },
    /** Nothing on the screen, but ready: on Windows a new one takes seconds to start. Ten minutes later it ends. */
    rest() { clearTimeout(ending); ending = null; text = null; if (!child) return; tell({ hide: true }); clearTimeout(idle); idle = setTimeout(() => this.hide(), 600000); if (idle.unref) idle.unref(); },
    hide() { clearTimeout(ending); clearTimeout(idle); ending = null; const c = child; child = null; ready = null; if (c) { try { c.stdin.end(); } catch (_) {} const kill = () => { try { c.kill('SIGTERM'); } catch (_) {} }; if (win) { const t = setTimeout(kill, 3000); if (t.unref) t.unref(); } else kill(); } }, // on Windows it first gives the user their own pointer back
    /** Its process id once it is on the screen; 0 when there is none. */
    pid: async () => (ready && !win && !lin ? ready : 0), // on Windows and Linux the sign keeps itself out of every picture
  };
}

/** The sign and the pointer as an agent's `hud` and `emit`: up for the whole job, saying what it waits for, "done" only when it is. */
const NOTE = 'Press Esc twice to stop';
function createSign(badge, onEvent = () => {}) {
  let endedWell = false; let title = ''; let beside = false;
  const working = () => { badge.show(NOTE, title); if (badge.pointer) badge.pointer(); };
  return {
    hud: {
      label: (t) => { const theirs = /^Your turn: /.test(t); badge.show(/approval/i.test(t) ? 'Waiting for your approval' : theirs || /^About to:? /.test(t) ? t.slice(0, 70) : /^Here: /.test(t) ? t.slice(6, 76) : NOTE, title); if (theirs && badge.dim) badge.dim(); else if (badge.pointer) badge.pointer(); },
      cursor: (c) => (c.ripple === false && badge.move ? badge.move(c.x, c.y, c.ms) : badge.click(c.x, c.y)),
      pulse: () => { if (badge.pulse) badge.pulse(); },
      menu: (items) => { if (badge.menu) badge.menu(items); },
      beside: (on, inFront = false) => { beside = on ? (inFront ? 'mouse' : 'app') : false; if (badge.beside) badge.beside(on); },
      clear: () => (badge.done ? badge.done(4000, endedWell ? 'SwoopDive is done' : 'SwoopDive has stopped') : badge.hide()),
      pid: () => badge.pid(),
      ...(badge.ready ? { ready: () => badge.ready() } : {}),
    },
    emit: (e) => {
      if (e.kind === 'started') title = e.show ? 'SwoopDive is showing you how' : '';
      if (e.kind === 'ended') endedWell = e.status === 'done' || /\(answered\)/.test(e.message || ''); // a question that needed only an answer was not stopped
      else if (e.kind === 'paused') { badge.show(e.dark ? `Paused: ${e.reason}. I go on when ${e.until}` : e.still ? 'Still paused: let go of mouse and keyboard, and I go on' : beside === 'app' ? 'Paused while you work in this app. Let go, and I go on' : beside ? 'Paused while you click or type. Let go, and I go on' : 'Paused. Let go of mouse and keyboard, and I go on', title); if (badge.dim) badge.dim(); else badge.click(); } else if (e.kind === 'resumed') working();
      else if (e.kind === 'system_asks') badge.show(e.reason, title);
      onEvent(e);
    },
  };
}
/**
 * The first rule of SwoopDive: no click without its pointer. Every click and drag of an agent goes through here, whatever asked for it:
 * the pointer is on the screen, and at that point, or the click is not made. `hud.ready` may be missing (a host with its own overlay).
 */
function withPointer(native, hud) {
  let last = null; const now = () => performance.now();
  const cursor = (c) => { if (c && c.ripple !== false) last = { x: c.x, y: c.y, at: now() }; if (hud.cursor) hud.cursor(c); };
  const show = async (a) => {
    if (a && a.pid == null && !Number.isFinite(a.x)) return;
    if (hud.makeWay) { try { await hud.makeWay([a, ...(Number.isFinite(a.x2) ? [{ x: a.x2, y: a.y2 }] : [])]); } catch (_) {} }
    const t = now(); if (hud.ready && !(await hud.ready())) throw Object.assign(new Error("SwoopDive's pointer cannot be shown on this screen, so it did not click"), { code: 'no_pointer' });
    if (!last || last.x !== a.x || last.y !== a.y || now() - last.at > 1000 || now() - t > 60) { try { cursor({ x: a.x, y: a.y, label: '', ripple: true }); } catch (_) {} }
    last = null;
  };
  return {
    hud: { ...hud, cursor },
    native: new Proxy(native, { get: (o, k) => ((k === 'clickAt' || k === 'drag') && typeof o[k] === 'function' ? async (a) => { await show(a); return o[k](a); } : k === 'move' && typeof o[k] === 'function' ? (a) => { if (a && Number.isFinite(a.x)) cursor({ x: a.x, y: a.y, label: '', ripple: false }); return o[k](a); } : o[k]) }),
  };
}
module.exports = { createBadge, createSign, withPointer, NOTE };
