// The SwoopDive button at the message box: which chats work only through SwoopDive.
//
// The choice is kept here, in the window, and told to the main process when a chat is opened (electron/swoopdive-chat.js
// keeps it in memory only). A brand-new chat has no id until its first message: its choice waits here and goes to
// exactly the chat that draft becomes, before that chat's first run starts (App fires the event first).
import { DRAFT_CREATED_EVENT, NEW_CHAT_EVENT } from './finishAlert.js';

export const SWOOPDIVE_CHATS_KEY = 'akron:deepdive-chats';
/** `/swoopdive <task>` turns the button of the open chat on. */
export const SWOOPDIVE_ON_EVENT = 'akron:swoopdive-on';
/** The button was pressed in one message box: the others of the same chat (IDE, Agent view) show it too. */
export const SWOOPDIVE_CHANGED_EVENT = 'akron:swoopdive-changed';
/** The chats in which an agent's own job is running have changed. */
export const SWOOPDIVE_WORKING_EVENT = 'akron:swoopdive-working';
const MAX = 300;

export function readSwoopDiveChats(ls) {
  try { const l = JSON.parse(ls.getItem(SWOOPDIVE_CHATS_KEY) || '[]'); return Array.isArray(l) ? l.filter((x) => typeof x === 'string' && x) : []; } catch (_) { return []; }
}
export const swoopdiveOnFor = (ls, convId) => !!convId && readSwoopDiveChats(ls).includes(String(convId));
export function rememberSwoopDive(ls, convId, on) {
  if (!convId) return;
  const rest = readSwoopDiveChats(ls).filter((x) => x !== String(convId));
  try { ls.setItem(SWOOPDIVE_CHATS_KEY, JSON.stringify(on ? [...rest, String(convId)].slice(-MAX) : rest)); } catch (_) {}
}

/** Which chats' agents are using SwoopDive by themselves: kept for the whole window, so a message box that is built again still knows it. */
export function createSwoopDiveWorking(target) {
  let list = [];
  return { get list() { return list; }, see(evt) {
    if (!evt || evt.type !== 'swoopdive' || evt.kind !== 'agent') return;
    list = [...list.filter((x) => x !== evt.convId), ...(evt.on ? [evt.convId] : [])];
    if (target && typeof target.dispatchEvent === 'function') target.dispatchEvent(new CustomEvent(SWOOPDIVE_WORKING_EVENT));
  } };
}
/** What a chat's box shows about SwoopDive: a question that waits for a yes, a job that rests, a call during which nothing is read aloud, a job of the agent itself. */
const NOTHING = Object.freeze({ waits: '', yes: '', quiet: false, rests: false, working: false });
export const SWOOPDIVE_STATE_EVENT = 'akron:swoopdive-state';
export function createSwoopDiveState(target) {
  const chats = new Map(); let sends = 'auto';
  const said = () => { if (target && typeof target.dispatchEvent === 'function') target.dispatchEvent(new CustomEvent(SWOOPDIVE_STATE_EVENT)); };
  const of = (convId) => chats.get(String(convId || '')) || NOTHING;
  const put = (convId, patch) => {
    const was = of(convId); const next = { ...was, ...patch }; if (Object.keys(NOTHING).every((k) => next[k] === was[k])) return;
    if (Object.keys(NOTHING).every((k) => next[k] === NOTHING[k])) chats.delete(String(convId || '')); else chats.set(String(convId || ''), next); said();
  };
  const mode = (v) => { const m = v === 'ask' ? 'ask' : 'auto'; if (m !== sends) { sends = m; said(); } };
  return {
    of, get sends() { return sends; },
    see(evt) {
      if (!evt || evt.type !== 'swoopdive') return;
      if (evt.kind === 'waits') put(evt.convId, { waits: evt.what || '', yes: evt.yes || '' });
      else if (evt.kind === 'quiet') put(evt.convId, { quiet: !!evt.on });
      else if (evt.kind === 'rests') put(evt.convId, { rests: !!evt.on });
      else if (evt.kind === 'agent') put(evt.convId, { working: !!evt.on });
      else if (evt.kind === 'sends') mode(evt.sends);
    },
    /** What the main process says when a chat is opened. */
    take(convId, r) { if (!r || !r.ok) return r; if (r.sends) mode(r.sends); if (convId) put(convId, { waits: (r.waits && r.waits.what) || '', yes: (r.waits && r.waits.yes) || '', quiet: !!r.quiet }); return r; },
  };
}
export const swoopdiveState = createSwoopDiveState(typeof window !== 'undefined' ? window : null);

/** Somebody who talks on the phone while Akron Code listens: only words that call it by its name are for it. */
export const callsSwoopDive = (text) => /(?:^|[^\p{L}])(?:swoop\s?-?div(?:e|er|es)?|akron|acron|swoop)(?![\p{L}])|स्वूप|অ্যাক্রন|স্যুপ ?ডাইভ|সুপ ?ডাইভ|एक्रॉन|斯沃普|スウープ|أكرون/iu.test(String(text || ''));

/** Is a window event meant for the message box of this chat? */
export const forThisChat = (e, convId) => ((e && e.detail && e.detail.convId) || null) === (convId || null);

/** The choice made in a chat that does not exist yet. */
export function createSwoopDiveDraft() {
  let on = false;
  return { get on() { return on; }, set(v) { on = !!v; }, clear() { on = false; }, take() { const was = on; on = false; return was; } };
}
/** `save(convId, true)` runs in the same tick as the event, so it reaches the main process before the run does. */
export function wireSwoopDiveDraft(target, draft, save) {
  if (!target || typeof target.addEventListener !== 'function') return () => {};
  const created = (e) => { const id = e && e.detail && e.detail.convId; if (id && draft.take()) save(id, true); };
  const fresh = () => draft.clear();
  target.addEventListener(DRAFT_CREATED_EVENT, created);
  target.addEventListener(NEW_CHAT_EVENT, fresh);
  return () => { target.removeEventListener(DRAFT_CREATED_EVENT, created); target.removeEventListener(NEW_CHAT_EVENT, fresh); };
}
