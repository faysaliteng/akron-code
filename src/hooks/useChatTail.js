import { startTransition, useEffect, useRef, useState } from 'react';
import { typing } from '../utils/typing.js';

// Opening a chat with 400 messages drew all of them (31,000 elements) before its first picture. A chat opens at its end, so its
// last messages are drawn at once and the earlier ones follow above them in small parts; the browser keeps the text in place.
export const TAIL_FIRST = 24;
export const TAIL_STEP = 40;
/** How many come in the next time: fewer where the last ones held the page up for long (a slow computer), up to TAIL_STEP where they did not. */
export const nextStep = (step, ms) => (ms > 60 ? Math.max(5, Math.round(step / 2)) : ms < 30 ? Math.min(TAIL_STEP, step * 2) : step);

/** The index of the first message to draw. `all`: a message is being looked for (search, a link), so every one is needed now. */
export function useChatTail(convId, count, all = false) {
  const [tail, setTail] = useState({ id: convId, shown: TAIL_FIRST });
  // Another chat was opened: how far this one had been drawn the last time does not count. Without this a chat of 2,000
  // messages that was left while its beginning still came in was drawn whole at once when it was opened again.
  const [open, setOpen] = useState(convId);
  if (open !== convId) { setOpen(convId); setTail({ id: convId, shown: TAIL_FIRST }); }
  const whole = useRef(null); // the chat that stands there complete: what is added to it later never hides its beginning
  const shown = all || whole.current === convId ? Infinity : tail.id === convId && open === convId ? tail.shown : TAIL_FIRST;
  const from = Math.max(0, count - shown);
  const pace = useRef({ step: TAIL_STEP, began: 0 });
  useEffect(() => {
    const p = pace.current; if (p.began) { p.step = nextStep(p.step, performance.now() - p.began); p.began = 0; }
    if (from === 0) { whole.current = count > 0 ? convId : null; return undefined; }
    whole.current = null;
    let t = null;
    const more = () => {
      if (typing()) { t = setTimeout(more, 250); return; } // the letters somebody writes come first
      p.began = performance.now(); startTransition(() => setTail({ id: convId, shown: shown + p.step }));
    };
    t = setTimeout(more, shown === TAIL_FIRST ? 90 : 20);
    return () => clearTimeout(t);
  }, [convId, shown, from === 0, count > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return from;
}

/** The same functions for as long as the view stands, each calling today's handler. The app makes new ones on every update, and
 *  with them React.memo held back no message: each word of a reply drew all messages of the chat again. */
export function useSteadyHandlers(handlers) {
  const now = useRef(handlers);
  now.current = handlers;
  const made = useRef({});
  const out = {};
  for (const [k, f] of Object.entries(handlers)) {
    out[k] = typeof f !== 'function' ? f : (made.current[k] = made.current[k] || ((...a) => (typeof now.current[k] === 'function' ? now.current[k](...a) : undefined)));
  }
  return out;
}
