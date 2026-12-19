// Collects run-end work and runs it after a quiet period (the last message lands just after the run flag
// drops). Unlike a cancelled timer, nothing collected is ever lost: every item added before the timer
// fires is handed to `onDrain` in one batch, even when several runs end within the delay.
export function createEndDrain(delayMs, onDrain) {
  const pending = new Set();
  let timer = null;
  const drain = {
    onDrain,
    add(items) {
      for (const it of items || []) pending.add(it);
      if (!pending.size) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const batch = [...pending];
        pending.clear();
        if (typeof drain.onDrain === 'function') drain.onDrain(batch);
      }, delayMs);
    },
    size: () => pending.size,
  };
  return drain;
}

// Waits for a send() that starts a brand-new chat until the chat id exists (send() may keep running for the
// whole turn, so this does not wait for it to finish), then reports ok or an error for the phone.
// It keeps waiting while send() is still running (hunt 59 r4, item 16: it gave up after 2 s and said "no
// chat was created" for a chat that was still being made, and the phone's retry made a second one); only
// a send() that ended without a chat is "no chat was created". `maxMs` is a last-resort ceiling.
export async function newChatResult(sendPromise, getId, { maxMs = 120000, stepMs = 50 } = {}) {
  const done = Promise.resolve(sendPromise).then(() => true, () => true);
  let finished = false;
  done.then(() => { finished = true; });
  const until = Date.now() + Math.max(0, Number(maxMs) || 0);
  while (!getId() && !finished && Date.now() < until) {
    await Promise.race([done, new Promise((r) => setTimeout(r, stepMs))]);
  }
  const id = getId();
  if (id) return { ok: true, convId: id };
  return finished ? { ok: false, error: 'no chat was created' } : { ok: false, error: 'the chat is still starting' };
}
