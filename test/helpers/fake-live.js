'use strict';
// A scripted realtime session and screen stream for the SwoopDive tests on Akron's side: no network, no screen.
// `script` is a list of [name, args] commands, one per answer the loop asks for; frame_id is filled with the
// newest frame's. With no command left the "model" stays silent, so the run lasts until it is stopped.
function fakeLive(script = [], { any = true } = {}) {
  const live = { opened: 0, frames: [], texts: [], results: [], closed: 0,
    available: () => ({ openai: any, gemini: false, any }),
    open: async ({ onEvent }) => {
      live.opened++;
      let handler = onEvent; let n = 0; let open = true;
      const answer = () => { const c = script.shift(); if (!c) return; setImmediate(() => { if (open) handler({ kind: 'toolCall', id: `c${++n}`, name: c[0], args: { frame_id: live.frames.length ? live.frames[live.frames.length - 1].frameId : 0, ...(c[1] || {}) } }); }); };
      return { backend: 'fake', coords: 'px', isOpen: () => open, setHandler: (f) => { handler = f || (() => {}); },
        sendFrame: (_jpeg, meta) => live.frames.push(meta), sendText: (t, { respond = true } = {}) => { live.texts.push(t); if (respond) answer(); },
        sendToolResults: (list, { respond = true } = {}) => { live.results.push(...list); if (respond) answer(); },
        respond: answer, sendAudio: () => {}, close: () => { open = false; live.closed++; } };
    } };
  return live;
}
function fakeWatcher() {
  let on = false; let id = 0;
  const w = { started: [], isOn: () => on, info: () => null, lastError: () => '',
    start: async (o) => { w.started.push(o); on = true; id++; return { ok: true, width: 200, height: 100, scope: 'window' }; },
    stop: async () => { on = false; return { ok: true }; },
    status: async () => ({ ok: true, frameId: id, width: 200, height: 100, stillMs: 500 }),
    frame: async ({ mask }) => { w.lastMask = mask; return { ok: true, jpeg: 'QUJD', width: 200, height: 100, scale: 1, pointsWidth: 200, pointsHeight: 100, originX: 0, originY: 0, frameId: id, capturedAt: Date.now() }; },
    settle: async () => ({ settled: true, waitedMs: 0 }) };
  return w;
}
module.exports = { fakeLive, fakeWatcher };
