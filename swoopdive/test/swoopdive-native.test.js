'use strict';
/** The hands and the pointer: what is held lets go with a stop. Without a screen; what only the helpers themselves do is read in their source. */
const { test } = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path'); const { EventEmitter } = require('events');
const { computer, button } = require('./helpers/computer'); const { createHelperClient } = require('../src/helper-client'); const { createMacNative } = require('../src/native-mac');
const mac = fs.readFileSync(['../native/computer-helper-mac', '../../native/computer-helper'].map((d) => path.join(__dirname, d, 'AkronComputerHelper.swift')).find((f) => fs.existsSync(f)), 'utf8'); const win = fs.readFileSync(path.join(__dirname, '../native/computer-helper-win/AkronWinHelper.cs'), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const part = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); return s.slice(i, s.indexOf(to, i + from.length)); };

/** A stand-in for the helper: one request at a time, and while something lasts only an empty line is heard. */
function slowHelper(lasts) {
  const log = []; const helper = createHelperClient({ platform: 'darwin', binPath: '/made/up', spawnFn: () => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; let wake = null;
    const line = async (l) => { if (!l.trim()) { if (wake) wake(); return; } const q = JSON.parse(l); const ms = lasts(q); if (ms) { const t = Date.now(); await new Promise((r) => { wake = r; setTimeout(r, ms); }); wake = null; log.push([q.cmd, Date.now() - t]); } c.stdout.emit('data', `${JSON.stringify({ id: q.id, ok: true })}\n`); };
    c.stdin = Object.assign(new EventEmitter(), { write: (s) => { s.split('\n').slice(0, -1).forEach(line); return true; }, end() {} }); return c;
  } }); return { helper, log };
}
/** One step that lasts, and a stop, or the person's hand, 100 ms after it has begun. */
async function cutShort(name, a, { lasts, by }) {
  const { helper, log } = slowHelper(lasts); const m = createMacNative({ helper, side: { call: async () => ({ front: { pid: 7 } }) } }); let hand = null; const monitor = { start() {}, stop() {}, on: (f) => { hand = f; return () => {}; } };
  const pc = computer({ controls: [button('Board', 100, 100)], native: { key: m.key, drag: m.drag, turn: m.turn, letGo: m.letGo }, deps: { monitor, now: Date.now, sleep: wait } }); await pc.begin('play'); const n = pc.results.length; const going = pc.do(name, a); going.catch(() => {});
  await wait(250); if (by === 'hand') hand({ type: 'input', kind: 'key', at: Date.now() }); else pc.loop.stop('esc2');
  for (let i = 0; i < 300 && !log.length; i++) await wait(10); for (let i = 0; i < (by === 'hand' ? 300 : 40) && pc.results.length === n; i++) await wait(10); /* the answer waits until they have let go */ const r = pc.results[n]; await pc.end().catch(() => {}); return { held: (log[0] || [])[1], r };
}

test('hands: a key that is held for seconds comes up with the stop and with the person\'s hand', async () => {
  const lasts = (q) => (q.cmd === 'key' && q.holdMs) || 0; const [stop, hand] = await Promise.all(['stop', 'hand'].map((by) => cutShort('key', { combo: 'w', ms: 2500 }, { lasts, by })));
  assert.ok(stop.held < 1000, `a stop: held for ${stop.held} ms`); assert.ok(hand.held < 1000, `their hand: held for ${hand.held} ms`); assert.ok(hand.r && hand.r.ok === false && /took over/.test(hand.r.reason), 'a key that came up early is not reported as held');
  // In the helpers themselves: a long hold listens; a tap does not, the reflex presses its keys from a thread of its own.
  assert.match(part(mac, 'func pressCombo', '\n}'), /holdOn\(holdMs\)/); const key = part(win, '> Key(', '\n  }'); assert.strictEqual(key.match(/Stay\(0, 0, hold, false\)/g).length, 2); assert.match(key, /hold > 30/);
});

test('hands: a long line that is drawn and a long turn of the mouse end with the stop and with the person\'s hand', async () => {
  const lasts = (q) => (q.cmd === 'drag' && q.through && 2500) || (q.cmd === 'turn' && q.ms) || 0; const line = { x: 100, y: 100, x2: 700, y2: 400, path: [[200, 400], [300, 100], [400, 400]], target: 'Board' };
  const got = await Promise.all([['drag', line], ['turn', { dx: 3000, dy: 0, ms: 2500 }]].flatMap(([name, a]) => ['stop', 'hand'].map(async (by) => [name, by, await cutShort(name, a, { lasts, by })])));
  for (const [name, by, x] of got) { assert.ok(x.held < 1000, `${name}, ${by}: went on for ${x.held} ms`); if (by === 'hand') assert.ok(x.r && x.r.ok === false && /took over/.test(x.r.reason), `${name}: not reported as done`); }
  // The helpers look between two points, and the button comes up where the line has ended, not at the far end of it.
  const drag = part(mac, 'case "drag":', 'case "scroll":'); assert.match(drag, /if calledOff\(\) \{ end = [^}]*break line \}/); assert.match(drag, /postMouse\(t\.up, end,/); assert.match(part(mac, 'func turnMouse', '\n}'), /calledOff\(\)/);
  assert.match(part(win, '> Drag(', '\n  }'), /off = Called\(\)/); assert.match(part(win, '> Turn(', '\n  }'), /!Called\(\)/);
});

test('pointer: on the Mac it sets out from where it is seen, also pale after a pause and from another display', () => {
  const go = part(mac, 'func go(_ x: Double', '\n    }'); assert.match(go, /seen = arrow\.opacity > 0/); assert.match(go, /glide: Double = calm \|\| !seen \? 0/);
  assert.match(go, /at\.x \+= win\.frame\.minX - on\.frame\.minX; at\.y \+= win\.frame\.minY - on\.frame\.minY/); assert.doesNotMatch(go, /shown = false/, 'a pointer on another display is still seen');
  assert.match(part(mac, 'func rest()', '\n    }'), /if beside && arrow\.opacity > 0 \{.*return \}/, 'after a pause it does not run over to the arrow of the person');
});

test('hands: after a file was dragged beside the person their mouse is free at once, and not before it has landed', () => {
  const escort = part(mac, 'final class DragEscort', '\n}'); const free = /CGAssociateMouseAndMouseCursorPosition\(1\)/; assert.match(part(escort, 'func back()', '\n'), /CGWarpMouseCursorPosition\(h\); CGAssociateMouseAndMouseCursorPosition\(1\)/);
  assert.doesNotMatch(part(escort, 'func to(', '\n    }'), free, 'a hand that starts to move on the way would take the file along to another place');
});

test('pointer: on Windows it sets out from where it stands just now, also when the next place comes while it is on its way', () => {
  const go = part(win, 'go = delegate', '\n    };'); assert.doesNotMatch(go, /from = placed \? new double\[\] \{ to\[0\], to\[1\] \}/); assert.match(go, /double\[\] here = way\(now\); .*from = placed \? here : /); assert.match(part(win, 'Action draw = delegate', 'if (want == null)'), /way\(now\)/, 'drawn and set out by the same reckoning');
});

test('pointer: on Windows each arrow that is made for the system is freed again', () => {
  const arrow = part(win, 'static void OurArrow', '\n  }'); assert.match(win, /static extern bool DestroyIcon\(IntPtr \w+\);/); assert.match(arrow, /CreateIconIndirect[\s\S]*Native\.DestroyIcon\(cur\)/); assert.match(arrow, /SetSystemCursor\(Native\.CopyIcon\(cur\), id\)/, 'the system keeps a copy of its own');
});

test('hands: on Windows a shortcut with a digit is that shortcut on a keyboard that types digits with Shift too', () => {
  const combo = part(win, 'static void Combo(', '\n  }'); assert.match(combo, /if \(mods\.Count > 0 && p\.Length == 1 && p\[0\] >= '0' && p\[0\] <= '9'\) \{ key = p\[0\]; continue; \}/); assert.ok(combo.indexOf("key = p[0]; continue;") < combo.indexOf('Native.VkKeyScan('), 'before the layout is asked');
});

test('hands: on the Mac a Windows line end in a short text is the Return key, as in a long one', () => {
  const type = part(mac, 'func typeText', '\n}'); assert.match(type, /let str = stroke == "\\r\\n" \? "\\n" : stroke/); assert.match(part(mac, 'func typeChunks', '\n}'), /ch == "\\r\\n"/);
});

test('a notice in the corner takes only the clicks that are on it: its clear window lies over the whole screen', () => {
  const at = part(mac, 'func windowAt(', '\n}'); assert.match(at, /pid != notices \|\| \$0\.layer < 1 \|\| noticeAt\(p, notices\)/);
  const notice = part(mac, 'func noticeAt(', '\n}'); assert.match(notice, /contains\(p\) && s\.width < 700/); assert.match(mac, /com\.apple\.notificationcenterui/);
});
