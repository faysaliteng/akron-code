// Item 85: a short Workspace menu that learns (owner, 4 Dec 10:02: "reduce to 1-2,
// the others show when the user clicks More, or a smart system"). Two entries show:
// the ones this person opens most, recent use counting more; any pinned entry always
// shows; the open one shows too while it is open. The rest wait behind "More".
// Pure helpers, so the choice can be tested.

export const SIDENAV_IDS = ['scheduled', 'customizations', 'search', 'mission', 'projects', 'notepads', 'teammates', 'artifacts', 'media', 'tutorial'];
export const DEFAULT_SHORT = ['projects', 'customizations'];
export const SHORT_LIMIT = 2;
const HALF_LIFE_MS = 7 * 86400000; // a use a week ago counts half
// A default holds its place until another entry has been opened twice lately.
const DEFAULT_WEIGHT = 1.5;

function decayed(entry, now) {
  if (!entry || typeof entry !== 'object') return 0;
  const s = Number(entry.s) || 0;
  const t = Number(entry.t) || 0;
  if (s <= 0) return 0;
  const age = Math.max(0, now - t);
  return s * 0.5 ** (age / HALF_LIFE_MS);
}

/** How much an entry has been used lately (a decayed count). */
export function scoreOf(use, id, now = Date.now()) {
  return decayed(use && use[id], now);
}

/** Count one more opening of `id`; returns a new object (old, unknown ids dropped). */
export function bumpUse(use, id, now = Date.now()) {
  const out = {};
  for (const k of SIDENAV_IDS) {
    const s = k === id ? scoreOf(use, k, now) + 1 : scoreOf(use, k, now);
    if (s >= 0.05) out[k] = { s: Math.round(s * 1000) / 1000, t: now };
  }
  return out;
}

/** Pin or unpin an entry; returns the new pinned list. */
export function togglePin(pinned, id) {
  const list = Array.isArray(pinned) ? pinned.filter((k) => SIDENAV_IDS.includes(k)) : [];
  return list.includes(id) ? list.filter((k) => k !== id) : [...list, id];
}

/**
 * Which entries show and which wait behind More.
 * `shown` keeps the menu's own order so entries never swap places as counts change;
 * `here` is the open entry when it would otherwise be hidden (shown until it closes).
 */
export function pickShort({ use = {}, pinned = [], active = '', now = Date.now(), limit = SHORT_LIMIT } = {}) {
  const pins = (Array.isArray(pinned) ? pinned : []).filter((k, i, a) => SIDENAV_IDS.includes(k) && a.indexOf(k) === i);
  const rank = (k) => scoreOf(use, k, now) + (DEFAULT_SHORT.includes(k) ? DEFAULT_WEIGHT : 0);
  const chosen = new Set(pins);
  const rest = SIDENAV_IDS.filter((k) => !chosen.has(k)).sort((a, b) => rank(b) - rank(a) || SIDENAV_IDS.indexOf(a) - SIDENAV_IDS.indexOf(b));
  for (const k of rest) {
    if (chosen.size >= Math.max(limit, pins.length)) break;
    chosen.add(k);
  }
  const here = active && SIDENAV_IDS.includes(active) && !chosen.has(active) ? active : '';
  const shown = SIDENAV_IDS.filter((k) => chosen.has(k) || k === here);
  const hidden = SIDENAV_IDS.filter((k) => !shown.includes(k));
  return { shown, hidden, here, pinned: pins };
}
