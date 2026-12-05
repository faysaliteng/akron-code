// Item 83: every teammate has its own bot avatar, in Akron's own design. A teammate keeps one
// number, 0 … AVATAR_COUNT - 1, which electron/teammates.js picks so that no two teammates look
// alike. The number chooses a colour, a head, an antenna, the eyes and the mouth.

/** How many of each part there are: colour, head, antenna, eyes, mouth (electron/teammates.js has the same list). */
export const AVATAR_PARTS = [8, 4, 4, 5, 4];
export const AVATAR_COUNT = AVATAR_PARTS.reduce((a, b) => a * b, 1);
// Spread round the colour wheel; electron/teammates.js picks by the same list.
export const AVATAR_HUES = [22, 45, 100, 158, 200, 250, 295, 340];

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The teammate's own number, or one made from its id or name when it has none yet. */
export function avatarNumber(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return ((Math.floor(seed) % AVATAR_COUNT) + AVATAR_COUNT) % AVATAR_COUNT;
  return fnv1a(seed == null ? '?' : seed) % AVATAR_COUNT;
}

export function botParts(seed) {
  let n = avatarNumber(seed);
  const d = AVATAR_PARTS.map((r) => { const v = n % r; n = Math.floor(n / r); return v; });
  return { hue: AVATAR_HUES[d[0]], hueIndex: d[0], head: d[1], antenna: d[2], eyes: d[3], mouth: d[4] };
}

// Heads, on a 40 × 40 grid: top edge and half width, for the antenna and the side bolts.
export const HEADS = [
  { top: 12, half: 11 }, // rounded square
  { top: 11, half: 11 }, // round
  { top: 14, half: 13 }, // wide
  { top: 10, half: 10 }, // six-sided
];
