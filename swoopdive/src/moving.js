'use strict';
/**
 * What moves on the screen, in words and numbers. In a picture nothing moves, and an AI gets one now and then; the eyes of the computer see every one of them (Movers in the helper).
 * So with its next look the AI is told what is on its way, where it is, how fast it goes and where that leads: something any AI can work with, also one that cannot see.
 */
const { nameOfColor } = require('./colors');
const MOST = 8; const SLOW = 4; // points a second: slower than that it hardly moves

/** [vx, vy] → "to the right", "down and to the left" */
function wayOf(vx, vy) {
  const a = Math.abs(vx); const b = Math.abs(vy); const side = a >= b * 0.27 ? `to the ${vx > 0 ? 'right' : 'left'}` : ''; const up = b >= a * 0.27 ? (vy > 0 ? 'down' : 'up') : '';
  return [up, side].filter(Boolean).join(' and ');
}
/**
 * @param {Array} moves  { x, y, w, h, vx, vy, color } in points of the screen and points a second
 * @param {(p: {x: number, y: number}) => string} at  a point of the screen → the place as the AI writes it
 * @param {number} scale  how many of the AI's own steps make one point
 */
function moving(moves, at, scale = 1) {
  const l = (moves || []).filter((m) => m && Math.hypot(m.vx, m.vy) >= SLOW); if (!l.length) return ''; const k = Number(scale) || 1;
  const all = l.slice(0, MOST).map((m) => `${nameOfColor(m.color)} ${Math.round(m.w * k)}x${Math.round(m.h * k)} at ${at(m)}, ${Math.round(Math.hypot(m.vx, m.vy) * k)} a second ${wayOf(m.vx, m.vy)}, so in 1 s at ${at({ x: m.x + m.vx, y: m.y + m.vy })}`);
  return `(What moves on the screen, measured from every picture of the last second, up to this moment: ${all.join('; ')}${l.length > MOST ? `; and ${l.length - MOST} more` : ''}. It goes on while you write. Click it at the place it has in your picture, never at one you reckoned: the hands know which thing that was and hit it where it is by then. To stay on it, use follow.)`;
}
module.exports = { moving, wayOf };
