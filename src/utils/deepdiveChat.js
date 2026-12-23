// The Deepdive button at the message box: which chats work only through Deepdive.
//
// The choice is kept here, in the window, and told to the main process when a chat is opened (electron/deepdive-chat.js
// keeps it in memory only). A brand-new chat has no id until its first message: its choice waits here and goes to
// exactly the chat that draft becomes, before that chat's first run starts (App fires the event first).
import { DRAFT_CREATED_EVENT, NEW_CHAT_EVENT } from './finishAlert.js';

export const DEEPDIVE_CHATS_KEY = 'akron:deepdive-chats';
/** `/deepdive <task>` turns the button of the open chat on. */
export const DEEPDIVE_ON_EVENT = 'akron:deepdive-on';
const MAX = 300;

export function readDeepdiveChats(ls) {
  try { const l = JSON.parse(ls.getItem(DEEPDIVE_CHATS_KEY) || '[]'); return Array.isArray(l) ? l.filter((x) => typeof x === 'string' && x) : []; } catch (_) { return []; }
}
export const deepdiveOnFor = (ls, convId) => !!convId && readDeepdiveChats(ls).includes(String(convId));
export function rememberDeepdive(ls, convId, on) {
  if (!convId) return;
  const rest = readDeepdiveChats(ls).filter((x) => x !== String(convId));
  try { ls.setItem(DEEPDIVE_CHATS_KEY, JSON.stringify(on ? [...rest, String(convId)].slice(-MAX) : rest)); } catch (_) {}
}

/** The choice made in a chat that does not exist yet. */
export function createDeepdiveDraft() {
  let on = false;
  return { get on() { return on; }, set(v) { on = !!v; }, clear() { on = false; }, take() { const was = on; on = false; return was; } };
}
/** `save(convId, true)` runs in the same tick as the event, so it reaches the main process before the run does. */
export function wireDeepdiveDraft(target, draft, save) {
  if (!target || typeof target.addEventListener !== 'function') return () => {};
  const created = (e) => { const id = e && e.detail && e.detail.convId; if (id && draft.take()) save(id, true); };
  const fresh = () => draft.clear();
  target.addEventListener(DRAFT_CREATED_EVENT, created);
  target.addEventListener(NEW_CHAT_EVENT, fresh);
  return () => { target.removeEventListener(DRAFT_CREATED_EVENT, created); target.removeEventListener(NEW_CHAT_EVENT, fresh); };
}
