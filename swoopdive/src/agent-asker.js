'use strict';
/**
 * Short questions to the other command-line agents (Codex, Grok ...), where somebody waits for the answer: a person in a call. To start such an agent and to open a talk with it takes
 * longer than the answer itself, so the ones for the next answers stand ready, signed in and with their rules read. The same face as ask.js has for Claude Code.
 */
const { spawn } = require('node:child_process'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');

/**
 * @param {object} o
 * @param {string} o.kind     'codex' | 'grok' | ...
 * @param {string} o.command  its program
 * @param {string} [o.model]
 * @param {string} [o.effort] how long it thinks
 * @param {boolean} [o.fast]  the quick lane of the plan, where it has one
 * @param {number} [o.idleMs] how long one that was started ahead waits for its question
 * @param {Function} o.open   from cli-lines.js: starts one, in the shape of a Claude Code process
 */
function createAgentAsker({ kind, command, model = '', effort = 'low', fast = false, idleMs = 300000, open, name = kind, plain = (t) => t, spawnFn = spawn, env = process.env, home = os.homedir(), tmp = os.tmpdir() }) {
  const ready = new Map(); const all = new Set(); let closed = false;
  function start(rules) {
    const dir = fs.mkdtempSync(path.join(tmp, 'swoopdive-ask-')); const c = open({ kind, command, model, effort, fast, rules, dir, spawnFn, env, home }); const me = { c, gone: false, onLine: null, onGone: null, timer: null }; all.add(me);
    const over = (why) => { if (me.gone) return; me.gone = true; all.delete(me); clearTimeout(me.timer); for (const list of ready.values()) { const i = list.indexOf(me); if (i >= 0) list.splice(i, 1); } fs.rm(dir, { recursive: true, force: true }, () => {}); if (me.onGone) me.onGone(why); };
    c.stdout.on('data', (l) => { let m; try { m = JSON.parse(l); } catch (_) { return; } if (me.onLine) me.onLine(m); }); c.on('error', () => over(`${name} could not be started.`)); c.on('close', () => over(`${name} ended without an answer.`)); return me;
  }
  const end = (me) => { if (me.gone) return; try { me.c.stdin.end(); } catch (_) {} try { me.c.kill(); } catch (_) {} };
  /** So many wait for a question with these rules. */
  function warm(rules, { n = 1 } = {}) {
    if (!command || closed) return; if (!ready.has(rules)) ready.set(rules, []); const list = ready.get(rules);
    while (list.length < n) { let me; try { me = start(rules); } catch (_) { return; } list.push(me); me.timer = setTimeout(() => { const i = list.indexOf(me); if (i >= 0) list.splice(i, 1); end(me); }, idleMs); if (me.timer.unref) me.timer.unref(); }
  }
  return {
    installed: () => !!command, warm,
    /** `onText`: all that is written so far, while it is being written. → { text, found } */
    ask(text, { rules = '', ms = 60000, keep = 0, onText = null } = {}) {
      if (closed) return Promise.reject(new Error('closed')); const list = ready.get(rules) || []; let me; try { me = list.shift() || start(rules); } catch (e) { return Promise.reject(e); } clearTimeout(me.timer); if (keep) warm(rules, { n: keep });
      return new Promise((yes, no) => {
        let late = null; let far = ''; const over = (f, x) => { clearTimeout(late); me.onLine = null; me.onGone = null; end(me); f(x); }; late = setTimeout(() => over(no, new Error(`${name} did not answer.`)), ms); me.onGone = (why) => over(no, new Error(why));
        me.onLine = (m) => { const d = m.event && m.event.delta; if (d && d.type === 'text_delta') { far += d.text; if (onText) onText(far); } if (m.type === 'result') { if (m.is_error) over(no, new Error(plain(m.result))); else over(yes, { text: far.trim(), found: [] }); } };
        me.c.stdin.write(JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text }] } }));
      });
    },
    close() { closed = true; for (const me of [...all]) end(me); ready.clear(); },
  };
}
module.exports = { createAgentAsker };
