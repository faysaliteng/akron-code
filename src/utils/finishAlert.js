// Settings → Notifications → "Finished" alerts (item 46f). Mirrors electron/run-finish-alert.js:
// a config saved before 46f has only events.longRuns, and false there reads as 'off'.

export const FINISH_MODES = ['off', 'long', 'every'];

/** The default for runs nobody asked about: 'off' | 'long' (30 s or more) | 'every'. */
export function finishModeOf(cfg) {
  const ev = (cfg && cfg.events) || {};
  if (FINISH_MODES.includes(ev.finishMode)) return ev.finishMode;
  return ev.longRuns === false ? 'off' : 'long';
}

/** The push-config patch that saves a mode; longRuns stays in step for older builds. */
export function finishModePatch(mode, cfg) {
  const m = FINISH_MODES.includes(mode) ? mode : 'long';
  return { events: { ...((cfg && cfg.events) || {}), finishMode: m, longRuns: m !== 'off' } };
}

// The bell in a brand-new chat (no id yet). Its choice belongs to the chat that this same
// draft becomes on its first send, never to another chat: App fires DRAFT_CREATED_EVENT with
// the new id the moment the draft becomes a chat, and NEW_CHAT_EVENT when "New chat" starts
// another draft; switching to any chat clears it too.
export const DRAFT_CREATED_EVENT = 'akron:draft-chat-created';
export const NEW_CHAT_EVENT = 'akron:new-chat';

export function createPendingBell() {
  let pending = false;
  let saving = null;
  return {
    get on() { return pending; },
    set(on) { pending = Boolean(on); },
    clear() { pending = false; },
    /** The draft just became chat `convId`: save the bell for it (once) if it was on. */
    draftCreated(convId, save) {
      if (!pending || !convId) return null;
      pending = false;
      saving = Promise.resolve().then(() => save(convId, true)).catch(() => null);
      return saving;
    },
    /** Wait for a save started by draftCreated, so the new chat reads its bell after it. */
    settled() { const s = saving; saving = null; return s || Promise.resolve(null); },
  };
}

/** Listen on `target` (window) for the two draft events; returns an unsubscribe. */
export function wirePendingBell(target, bell, save) {
  if (!target || typeof target.addEventListener !== 'function') return () => {};
  const onCreated = (e) => { bell.draftCreated(e && e.detail && e.detail.convId, save); };
  const onNew = () => bell.clear();
  target.addEventListener(DRAFT_CREATED_EVENT, onCreated);
  target.addEventListener(NEW_CHAT_EVENT, onNew);
  return () => { target.removeEventListener(DRAFT_CREATED_EVENT, onCreated); target.removeEventListener(NEW_CHAT_EVENT, onNew); };
}
