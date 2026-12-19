// Item 37: when every plan in a turn is at its limit, the chat offers to
// continue by itself when the first one resets (electron/limit-wait.js sends
// the time). One entry per chat; a scheduled entry is sent once, then removed.
import { fmtTime, fmtDate, fmtRelative } from './intl.js';
import { tr } from './r1-i18n.js';

export const CONTINUE_TEXT = "Continue where you stopped. The plan's usage limit has reset.";

export function addOffer(map, evt) {
  const m = map && typeof map === 'object' ? map : {};
  if (!evt || evt.type !== 'limit-wait' || !evt.convId || !(Number(evt.untilMs) > 0)) return m;
  // The sentence is written here, not taken from the main process: its "until 14:20" was a hand-built
  // 24-hour English clock. offerText writes the time and the wait the way the UI's language does.
  return { ...m, [evt.convId]: { untilMs: Number(evt.untilMs), text: offerText(Number(evt.untilMs)), scheduled: false } };
}

export function schedule(map, convId) {
  const e = map && map[convId];
  return e ? { ...map, [convId]: { ...e, scheduled: true } } : map;
}

export function drop(map, convId) {
  if (!map || !map[convId]) return map;
  const next = { ...map };
  delete next[convId];
  return next;
}

/** Scheduled entries whose time has come and whose chat is idle. */
export function due(map, now, isBusy) {
  return Object.entries(map || {})
    .filter(([convId, e]) => e && e.scheduled && e.untilMs <= now && !(isBusy && isBusy(convId)))
    .map(([convId]) => convId);
}

/** The time a plan resets, the way the UI's language writes a clock time (hunt 59 r4, item 13). */
export function clockOf(ms) {
  return fmtTime(new Date(ms));
}

/** clockOf, with the locale's short weekday in front when the time is not today ("Thu 09:05"). */
export function whenOf(ms, now = Date.now()) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? clockOf(ms) : `${fmtDate(d, { weekday: 'short' })} ${clockOf(ms)}`;
}

/** The wait bar's sentence for a reset at `untilMs`, in the UI's language. */
export function offerText(untilMs, now = Date.now()) {
  if (!(Number(untilMs) > 0)) return '';
  return tr('Every plan in this turn is at its limit until {time} ({wait}).', { time: whenOf(untilMs, now), wait: fmtRelative(untilMs, now) });
}
