'use strict';
/** Colors in words and back: a model that cannot see reads "red", and may say "red" or "#e02030". */
const NAMED = { __proto__: null, red: [220, 40, 40], orange: [245, 140, 30], yellow: [245, 215, 40], green: [40, 170, 70], cyan: [40, 200, 220], blue: [40, 90, 220], purple: [130, 60, 190], pink: [240, 120, 180], brown: [130, 80, 40], black: [10, 10, 10], white: [250, 250, 250], gray: [128, 128, 128], grey: [128, 128, 128] };
/** "#e02030", "e02030" or a plain name, also "light blue" → [r, g, b]; anything else → null. */
function colorOf(t) {
  const s = String(t || '').trim().toLowerCase(); const m = /^#?([0-9a-f]{6})$/.exec(s) || null;
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const three = /^#([0-9a-f]{3})$/.exec(s); if (three) return [...three[1]].map((c) => parseInt(c + c, 16));
  // The screen is told with "light blue" and "dark gray" (below), so these can be said back.
  const shade = /^(light|dark)[ -]?([a-z]+)$/.exec(s); const c = shade && NAMED[shade[2]]; if (!c) return NAMED[s] || null;
  if (c[0] === c[1] && c[1] === c[2]) return c[0] === 128 ? Array(3).fill(shade[1] === 'light' ? 220 : 77) : null;
  return shade[1] === 'light' ? c.map((v) => Math.round(v + (255 - v) * 0.6)) : c.map((v) => Math.round(v * 90 / Math.max(...c)));
}
/** A plain color word is meant with its lighter shades: who has not seen the thing yet says "blue", and it is light blue. → how far the hue may lie beside it, in degrees; 0 for a shade that was named and for what has no hue. */
const BESIDE = { __proto__: null, red: 16, orange: 12, yellow: 14, green: 40, cyan: 24, blue: 38, purple: 26, pink: 24 }; const shadesOf = (t) => BESIDE[String(t || '').trim().toLowerCase()] || 0;
/** [r, g, b] → a plain word. */
function nameOfColor([r, g, b]) {
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  if (d < 28) return max < 45 ? 'black' : max < 110 ? 'dark gray' : max < 200 ? 'gray' : max < 240 ? 'light gray' : 'white';
  const h = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60; const light = max > 200 && min > 140 ? 'light ' : max < 110 ? 'dark ' : '';
  const n = h < 14 || h >= 345 ? 'red' : h < 42 ? (max < 170 ? 'brown' : 'orange') : h < 68 ? 'yellow' : h < 165 ? 'green' : h < 196 ? 'cyan' : h < 255 ? 'blue' : h < 295 || (h < 318 && max < 200) ? 'purple' : 'pink';
  return `${light}${n}`;
}
module.exports = { colorOf, nameOfColor, shadesOf };
