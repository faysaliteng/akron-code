'use strict';
/**
 * One computer has one mouse. Whoever starts SwoopDive (its app, Claude, a script), only one job works at a time: the
 * second one waits a moment and is then told so, instead of typing into the first one's window. A small file in the
 * user's own temporary folder says who has the turn; one left behind by a process that is gone counts for nothing.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = () => path.join(os.tmpdir(), `swoopdive-${typeof process.getuid === 'function' ? process.getuid() : 'user'}.turn`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const read = (file) => { try { const t = JSON.parse(fs.readFileSync(file, 'utf8')); return t && Number(t.pid) > 0 ? t : null; } catch (_) { return null; } };

/** @returns {Promise<null | (() => void)>}  gives the turn back; null when somebody else has it */
async function takeTurn({ file = FILE(), waitMs = 6000, holdMs = 1000000, stop = () => false, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const mine = JSON.stringify({ pid: process.pid, id: `${now()}-${Math.random().toString(36).slice(2)}`, until: now() + holdMs });
  for (const t0 = now(); ;) {
    try { fs.writeFileSync(file, mine, { flag: 'wx', mode: 0o600 }); return () => { try { if (fs.readFileSync(file, 'utf8') === mine) fs.unlinkSync(file); } catch (_) {} }; } catch (e) {
      if (e.code !== 'EEXIST') return () => {}; // no place for the file: better to work than to refuse
      const t = read(file); let old = false; if (!t) { try { old = now() - fs.statSync(file).mtimeMs > 2000; } catch (_) {} } // just being written, or broken
      if (old || (t && (!alive(t.pid) || now() > Number(t.until)))) { try { if (fs.readFileSync(file, 'utf8') === (t ? JSON.stringify(t) : fs.readFileSync(file, 'utf8'))) fs.unlinkSync(file); continue; } catch (x) { if (x.code === 'ENOENT') continue; if (now() - t0 >= waitMs) return () => {}; } } // it cannot be taken away (locked for a moment, or for good), and nobody is at work
    }
    if (now() - t0 >= waitMs || stop()) return null;
    await sleep(150);
  }
}
module.exports = { takeTurn };
