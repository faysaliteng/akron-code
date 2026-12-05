// Item 37: when every plan in a turn is at its limit, the chat offers to
// continue by itself when the first one resets (electron/limit-wait.js sends
// the time). One entry per chat; a scheduled entry is sent once, then removed.
export const CONTINUE_TEXT = "Continue where you stopped. The plan's usage limit has reset.";

export function addOffer(map, evt) {
  const m = map && typeof map === 'object' ? map : {};
  if (!evt || evt.type !== 'limit-wait' || !evt.convId || !(Number(evt.untilMs) > 0)) return m;
  return { ...m, [evt.convId]: { untilMs: Number(evt.untilMs), text: String(evt.text || ''), scheduled: false } };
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

export function clockOf(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
