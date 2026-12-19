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
export async function newChatResult(sendPromise, getId, { tries = 40, stepMs = 50 } = {}) {
  const done = Promise.resolve(sendPromise).then(() => true, () => true);
  let finished = false;
  done.then(() => { finished = true; });
  for (let i = 0; i < tries && !getId() && !finished; i += 1) {
    await Promise.race([done, new Promise((r) => setTimeout(r, stepMs))]);
  }
  const id = getId();
  return id ? { ok: true, convId: id } : { ok: false, error: 'no chat was created' };
}
