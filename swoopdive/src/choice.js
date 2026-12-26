'use strict';
/**
 * What the person has chosen for "One window only" and "Which screen". One small file in SwoopDive's folder, so that every job goes by it,
 * whoever starts it: the window of SwoopDive, the command line, Claude over MCP. Only the window of SwoopDive writes it at the person's word;
 * no tool and no line of the AI leads here. Without the file both are off.
 *
 *   window: null (off) | { id, pid, began, app, bundle, title } | {} (on, and no window chosen, or the chosen one is gone)
 *   screen: null (automatic) | { key, name }
 */
const fs = require('fs'); const path = require('path');
const { folder } = require('./home');

const OFF = Object.freeze({ window: null, screen: null });
const text = (v, n = 300) => String(v == null ? '' : v).slice(0, n);
const windowOf = (w) => (!w || typeof w !== 'object' ? null : w.id > 0 && w.pid > 0 ? { id: Math.round(w.id), pid: Math.round(w.pid), began: Number(w.began) || 0, app: text(w.app, 120), bundle: text(w.bundle, 200), title: text(w.title) } : {});
const screenOf = (s) => (s && typeof s === 'object' && s.key ? { key: text(s.key, 200), name: text(s.name, 120) } : null);

function createChoice({ file = '', now = Date.now, keepMs = 200 } = {}) {
  const at = () => file || path.join(folder(), 'window-and-screen.json');
  let asked = -Infinity; let mark = null; let said = OFF;
  /** Asked before every request, so the file is looked at five times a second at most. */
  function read({ fresh = false } = {}) {
    if (!fresh && now() - asked < keepMs) return said;
    asked = now(); let st = null;
    try { st = fs.statSync(at()); } catch (e) { mark = null; said = e && e.code !== 'ENOENT' && e.code !== 'ENOTDIR' ? { window: {}, screen: null } : OFF; return said; }
    const m = `${st.mtimeMs} ${st.size} ${st.ino}`; if (m === mark) return said;
    // A file that cannot be read may have said "one window only": then it is on, and no window is open to the AI until the person has chosen again.
    try { const o = JSON.parse(fs.readFileSync(at(), 'utf8')); said = { window: windowOf(o.window), screen: screenOf(o.screen) }; mark = m; } catch (_) { said = { window: {}, screen: null }; mark = null; }
    return said;
  }
  function write(patch = {}) {
    const next = { ...read({ fresh: true }) }; if ('window' in patch) next.window = windowOf(patch.window); if ('screen' in patch) next.screen = screenOf(patch.screen);
    fs.mkdirSync(path.dirname(at()), { recursive: true, mode: 0o700 }); const tmp = `${at()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 }); fs.renameSync(tmp, at()); mark = null; asked = -Infinity;
    return read({ fresh: true });
  }
  return { read, write, file: at };
}
module.exports = { createChoice, OFF };
