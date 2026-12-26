'use strict';
/**
 * "Which screen": with two or more displays the person can give SwoopDive one of them. Then the picture, the controls and the clicks are of that
 * one only; a window that opens on another is brought there, or the AI is told where it is. A display that is not there any more: back to
 * automatic, as without the setting, and the person is told once.
 *
 * All places are points of the desk that all displays make up together: the main one begins at 0, 0, one to its left has negative x, one above it
 * negative y. A picture says where its corner lies on that desk, so nothing here has to know the scale of a display.
 */
const { createChoice } = require('./choice');

const inside = (b, x, y) => x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
const middle = (n) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
const framed = (n) => [n.x, n.y, n.w, n.h].every(Number.isFinite) && n.w > 0 && n.h > 0;
/** The displays in the words of the settings: what they are called and where they stand, as seen from the main one. Two of the same name are told apart by that. */
function named(all = []) {
  const main = all.find((d) => d.main) || all[0]; if (!main) return [];
  const m = middle(main); const count = (n) => all.filter((d) => (d.name || '') === n).length; const taken = new Set();
  return all.map((d, i) => {
    const c = middle(d); const dx = c.x - m.x; const dy = c.y - m.y; const over = Math.min(d.x + d.w, main.x + main.w) - Math.max(d.x, main.x); // stands above or below when they share more than half of the narrower one's width
    const where = d === main ? 'main screen' : over > Math.min(d.w, main.w) / 2 ? (dy < 0 ? 'above' : 'below') : dx < 0 ? 'left' : 'right';
    let label = `${d.name || `Screen ${i + 1}`} (${where})`; if (taken.has(label) || (count(d.name || '') > 1 && taken.has(label))) label = `${d.name || 'Screen'} (${where}, ${i + 1})`; taken.add(label);
    return { ...d, where, label };
  });
}
/** The tree without the windows of other displays. `away`: those windows. What has no place (a menu that is closed) stays. */
function onlyOn(tree, box) {
  const nodes = (tree && tree.nodes) || []; const out = new Set(); const away = [];
  for (const n of nodes) {
    if (n.p >= 0) { if (out.has(n.p)) out.add(n.i); continue; }
    if (!framed(n)) continue; const c = middle(n);
    if (!inside(box, c.x, c.y)) { out.add(n.i); if (n.role === 'AXWindow') away.push(n); }
  }
  if (!out.size) return { tree, away };
  const left = nodes.filter((n) => !out.has(n.i)); const f = tree.focus; const focus = f && framed(f) && !inside(box, middle(f).x, middle(f).y) ? undefined : f;
  const front = away.some((w) => w.title && w.title === tree.focusedWindow) && !left.some((n) => n.p < 0 && n.title === tree.focusedWindow) ? { focusedWindow: '' } : {};
  return { tree: { ...tree, nodes: left, focus, ...front }, away };
}
const NOT_HERE = (name) => `that point is not on the screen the person has chosen for you${name ? ` (${name})` : ''}; only that one is yours`;

function createWhichScreen({ choice = null, off = () => false, every = 2000, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  const file = choice || createChoice(); const lost = new Set(); let job = null; let box = null; let name = '';
  /** The chosen display, while there is one and nothing else decides (a chosen window lies where it lies). */
  const current = () => { if (off()) return null; const s = job ? job.screen : file.read().screen; return s && !lost.has(s.key) ? s : null; };
  const on = () => !!current();
  const extra = () => { const s = current(); return s ? { display: s.key } : null; };
  const gone = (s) => { lost.add(s.key); box = null; const now = file.read({ fresh: true }).screen; if (now && now.key === s.key) { try { file.write({ screen: null }); } catch (_) {} } };

  /** Where the chosen display lies now; null: it is not there any more, and from here on it is automatic again. */
  async function find(native) {
    const s = current(); if (!s || typeof native.screens !== 'function') return null;
    let r = null; try { r = await native.screens(); } catch (_) { return box; }
    const all = named((r && r.screens) || []); if (!all.length) return box;
    const d = all.find((x) => x.key === s.key); if (d) { box = { x: d.x, y: d.y, w: d.w, h: d.h }; name = d.label; return box; }
    gone(s); if (job && job.lost) job.lost(`The screen ${s.name ? `"${s.name}" ` : ''}is not connected any more. SwoopDive uses the screens automatically again.`); return null;
  }
  function wrap(native) {
    if (!native) return native; const brought = new Map(); // which windows were asked to come: once each
    const at = async (points) => { if (!on()) return; const b = box || await find(native); if (b) for (const [x, y] of points) if (Number.isFinite(x) && Number.isFinite(y) && !inside(b, x, y)) throw Object.assign(new Error(NOT_HERE(name)), { code: 'other_screen' }); };
    const mine = {
      watchStart: async (a = {}) => { if (on()) await find(native); return native.watchStart(a); },
      clickAt: async (a) => { await at([[a.x, a.y]]); return native.clickAt(a); },
      drag: async (a) => { await at([[a.x, a.y], [a.x2, a.y2], ...((a.through || []))]); return native.drag(a); },
      scroll: async (a) => { await at([[a.x, a.y]]); return native.scroll(a); },
      move: async (a) => { await at([[a.x, a.y]]); return native.move(a); },
      tree: async (a) => {
        const t = await native.tree(a); if (!on() || !t || !Array.isArray(t.nodes)) return t;
        const b = box || await find(native); if (!b) return t;
        let r = onlyOn(t, b); const pid = t.app && t.app.pid;
        if (r.away.length && !r.tree.nodes.some((n) => n.role === 'AXWindow' && !(n.p >= 0)) && pid > 0 && typeof native.toScreen === 'function') {
          const w = r.away[0]; const id = `${pid} ${w.title || ''} ${w.w}x${w.h}`;
          if (!brought.has(id)) {
            if (brought.size > 200) brought.clear(); let m = null; try { m = await native.toScreen({ display: current().key, app: String(pid) }); } catch (_) {}
            brought.set(id, !!(m && m.there));
            if (m && m.there) { const again = await native.tree(a); if (again && Array.isArray(again.nodes)) r = onlyOn(again, b); } else if (job && job.say) job.say(`The window ${w.title ? JSON.stringify(String(w.title).slice(0, 80)) : `of ${(t.app && t.app.name) || 'this program'}`} is on another screen and could not be brought to yours, so you do not see it. Work in another window, or ask the person to move it.`);
          }
        }
        return r.tree;
      },
    };
    return new Proxy(native, { get: (o, k) => (Object.hasOwn(mine, k) && typeof o[k] === 'function' ? mine[k] : o[k]) });
  }
  /** `say(text)`: told to the AI; `tell(text)`: one sentence to the person. */
  async function begin(native, { say = () => {}, tell = () => {} } = {}) {
    const s = file.read({ fresh: true }).screen; if (!s || off()) return; lost.delete(s.key); box = null;
    const mine = { screen: s, say, timer: null, busy: false }; mine.lost = (t) => { if (mine.timer) clearTimer(mine.timer); tell(t); say(`${t} The pictures show the screen with the window in front from now on.`); }; job = mine;
    await find(native); if (!on()) return;
    mine.timer = setTimer(async () => { if (job !== mine || mine.busy) return; mine.busy = true; try { await find(native); } finally { mine.busy = false; } }, every); if (mine.timer && mine.timer.unref) mine.timer.unref();
  }
  function end() { if (job && job.timer) clearTimer(job.timer); job = null; box = null; }
  return { on, extra, wrap, begin, end, current };
}
module.exports = { createWhichScreen, onlyOn, named, inside };
