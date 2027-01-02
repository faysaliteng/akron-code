'use strict';
/**
 * How well the letters of an element can be read: the lowest ratio of its colour to what lies under it, over white and over black behind the glass, with every layer from the page up and the
 * lightest and the darkest place of each gradient. `reader` runs in the page (its source is sent there); it takes the colours from the computed styles, so it holds for every theme.
 */
function reader(css) {
  const num = (s) => { const t = String(s || '').trim(); const h = /^#([0-9a-f]{3,8})$/i.exec(t); if (h) { const x = h[1].length < 6 ? [...h[1]].map((c) => c + c).join('') : h[1]; return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)).concat(x.length > 6 ? parseInt(x.slice(6), 16) / 255 : 1); } const m = /rgba?\(([^)]+)\)/.exec(t); if (m) { const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number); return p.length > 3 ? p : [...p, 1]; } const k = /color\(srgb ([^)]+)\)/.exec(t); if (k) { const p = k[1].split(/[ /]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1]; } return null; };
  const over = (g, l) => (l ? g.slice(0, 3).map((v, i) => l[i] * l[3] + v * (1 - l[3])) : g); const light = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const stops = (img) => [...img.matchAll(/rgba?\([^)]+\)|color\(srgb [^)]+\)/g)].map((m) => num(m[0])).filter((x) => x && x[3] > 0);
  const own = (k) => num(getComputedStyle(document.documentElement).getPropertyValue(k));
  return (e) => {
    const chain = []; for (let p = e; p; p = p.parentElement) chain.unshift(p); let grounds = [[255, 255, 255], [0, 0, 0]]; let fade = 1;
    for (const p of chain) {
      const c = css(p); const b = num(c.backgroundColor); if (b && b[3] > 0) grounds = grounds.map((g) => over(g, b));
      if (p === document.body && !p.classList.contains('box')) grounds = grounds.flatMap((g) => [over(over(over(g, own('--pane')), own('--glow')), own('--gleam')), over(g, own('--pane-low'))]);
      else if (/gradient/.test(c.backgroundImage)) { const s = stops(c.backgroundImage); if (s.length) grounds = grounds.flatMap((g) => s.map((x) => over(g, x))); }
      if (Number(c.opacity) < 1) fade *= Number(c.opacity);
    }
    const t = num(css(e).color); const halo = /^(rgba?\([^)]+\))/.exec(css(e).textShadow || ''); // the letters bring a ground of their own: five shadows on each other cover four fifths and more of what is right beside them
    if (halo) grounds = grounds.map((g) => over(g, [...num(halo[1]).slice(0, 3), 0.8]));
    return Math.min(...grounds.map((g) => ratio(over(g, [t[0], t[1], t[2], t[3] * fade]), g)));
  };
}
module.exports = { reader };
