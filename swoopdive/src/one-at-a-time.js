'use strict';
/**
 * One computer has one mouse. Whoever starts SwoopDive (its app, Claude, a script), only one job works at a time: the
 * second one waits a moment and is then told so, instead of typing into the first one's window. A small file in the
 * user's own temporary folder says who has the turn; one left behind by a process that is gone counts for nothing.
 * The number of a process is no proof: after a crash or a power cut the system gives it to another program. So whoever
 * has the turn touches the file every two seconds, and one that nobody touches any more is left behind.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = () => path.join(os.tmpdir(), `swoopdive-${typeof process.getuid === 'function' ? process.getuid() : 'user'}.turn`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const read = (file) => { try { const t = JSON.parse(fs.readFileSync(file, 'utf8')); return t && Number(t.pid) > 0 ? t : null; } catch (_) { return null; } };

const BEAT = 2000; // so often the file is touched
const COLD = 30000; // so long nobody touched it …
const SEEN = 4500; // … and so long we have looked on ourselves: after the computer slept, the one who works needs a moment
const touched = (file) => { try { return fs.statSync(file).mtimeMs; } catch (_) { return NaN; } };

/** @returns {Promise<null | (() => void)>}  gives the turn back; null when somebody else has it */
async function takeTurn({ file = FILE(), waitMs = 6000, holdMs = 1000000, stop = () => false, beatMs = BEAT, now = Date.now, up = os.uptime, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const mine = JSON.stringify({ pid: process.pid, id: `${now()}-${Math.random().toString(36).slice(2)}`, until: now() + holdMs, beat: 1 }); let at = NaN; let since = now();
  for (const t0 = now(); ;) {
    try { fs.writeFileSync(file, mine, { flag: 'wx', mode: 0o600 }); const isMine = () => { try { return fs.readFileSync(file, 'utf8') === mine; } catch (_) { return false; } }; const pulse = setInterval(() => { if (isMine()) try { const d = new Date(); fs.utimesSync(file, d, d); } catch (_) {} }, beatMs); if (pulse.unref) pulse.unref(); return () => { clearInterval(pulse); try { if (isMine()) fs.unlinkSync(file); } catch (_) {} }; } catch (e) {
      if (e.code !== 'EEXIST') return () => {}; // no place for the file: better to work than to refuse
      const t = read(file); let old = false; if (!t) { try { old = now() - fs.statSync(file).mtimeMs > 2000; } catch (_) {} } // just being written, or broken
      const m = touched(file); if (m !== at) { at = m; since = now(); } if (t && m < now() - up() * 1000 - 5000) old = true; // from before the computer was started
      if (t && t.beat && now() - m > COLD && now() - since >= SEEN) old = true;
      if (old || (t && (!alive(t.pid) || now() > Number(t.until)))) { try { if (fs.readFileSync(file, 'utf8') === (t ? JSON.stringify(t) : fs.readFileSync(file, 'utf8'))) fs.unlinkSync(file); continue; } catch (x) { if (x.code === 'ENOENT') continue; if (now() - t0 >= waitMs) return () => {}; } } // it cannot be taken away (locked for a moment, or for good), and nobody is at work
    }
    if (now() - t0 >= waitMs || stop()) return null;
    await sleep(150);
  }
}
module.exports = { takeTurn };
