'use strict';
/**
 * Drawing on top of the screen: arrows, circles, boxes, lines, a light mark and words, above every window and without touching what lies below. The AI writes a line (`draw arrow 300 200 > 500 320 | Here`);
 * here it becomes simple strokes, the same on a Mac, on Windows and on Linux, and the helper that shows SwoopDive's pointer puts them on the screen (badge.js). Clicks go through them, and SwoopDive's own pictures are without them.
 */
const COLORS = { red: [255, 59, 48], orange: [255, 149, 0], yellow: [255, 214, 10], green: [48, 209, 88], teal: [26, 204, 184], blue: [10, 132, 255], purple: [191, 90, 242], pink: [255, 55, 150], white: [255, 255, 255], black: [20, 20, 24], gray: [152, 152, 160], brown: [172, 122, 80] };
const ALSO = { grey: 'gray', violet: 'purple', magenta: 'pink', cyan: 'teal', turquoise: 'teal', lime: 'green', gold: 'yellow' };
const KINDS = { arrow: 'arrow', arrows: 'arrow', line: 'line', curve: 'curve', path: 'curve', circle: 'circle', ring: 'circle', ellipse: 'circle', oval: 'circle', box: 'box', rect: 'box', rectangle: 'box', square: 'box', frame: 'box', underline: 'underline', highlight: 'mark', marker: 'mark', cross: 'cross', x: 'cross', check: 'check', tick: 'check', text: 'text', words: 'text', note: 'text', label: 'text' };
const MOST = 200; const STAYS = 120000;
const AT = /^\(?\s*(-?\d+(?:\.\d+)?)[ ,;]+(-?\d+(?:\.\d+)?)\s*\)?$/;
const colorOf = (c) => { const s = String(c || '').toLowerCase(); const h = /^#([0-9a-f]{6})$/.exec(s); return h ? [0, 2, 4].map((i) => parseInt(h[1].slice(i, i + 2), 16)) : COLORS[ALSO[s] || s] || null; };

/** The words behind `draw`. → { kind, points: [[x, y], …], name, r, color, dashed, thick, text }, { kind: 'clear' } or null when it is no such line. */
function readDraw(t) {
  let s = String(t || '').trim(); if (/^(?:clear|off|nothing|none|away|erase|wipe)(?:\s+(?:all|everything|it|the (?:drawing|screen)))?[.!]?$/i.test(s)) return { kind: 'clear' };
  const cut = s.indexOf('|'); const text = cut < 0 ? '' : s.slice(cut + 1).trim().replace(/^(["“])(.*)(["”])$/, '$2'); if (cut >= 0) s = s.slice(0, cut).trim();
  const out = { points: [] }; let kind = null;
  for (let m; !kind && (m = /^(#[0-9a-f]{6}|[a-z]+)\s*/i.exec(s));) {
    const w = m[1].toLowerCase(); s = s.slice(m[0].length); if (/^(?:an?|the|big|small|solid)$/.test(w)) continue;
    if (/^(?:dashed|dotted)$/.test(w)) out.dashed = true; else if (/^(?:thick|bold)$/.test(w)) out.thick = true; else if (/^thin$/.test(w)) out.thin = true; else if (!out.color && colorOf(w)) out.color = w; else if (KINDS[w]) kind = KINDS[w]; else return null;
  }
  if (!kind) return null; out.kind = kind;
  const r = /[\s,]+r(?:adius)?[\s=]*(\d+(?:\.\d+)?)$/i.exec(s); if (r && kind === 'circle') { out.r = +r[1]; s = s.slice(0, r.index); } s = s.replace(/^(?:at|from|round|around|over|under|on|through|to)\s+(?=\S)/i, '').trim();
  const parts = s.split(/\s*(?:->|→|>|\bto\b)\s*(?=\(?\s*-?\d)/).map((x) => AT.exec(x.trim()));
  if (s && parts.every(Boolean)) out.points = parts.slice(0, 400).map((q) => [+q[1], +q[2]]); else { const to = /^(.+?)\s*(?:->|→|>)\s*(.+)$/.exec(s); const a = to && AT.exec(to[1].trim()); if (kind === 'arrow' && a) { out.points = [[+a[1], +a[2]]]; s = to[2]; } const n = s.replace(/^(["“])(.*)(["”])$/, '$2').trim(); if (/^(?:in|into|inside|with|using)\s/i.test(n)) return null; /* "in Paint": that is drawn with the mouse */ if (n) out.name = n.slice(0, 120); }
  if (text) out.text = text.slice(0, 600); const n = out.points.length;
  const fits = { arrow: n >= 2 || !!out.name, line: n >= 2, curve: n >= 2, circle: n === 1 || n === 2 || !!out.name, box: n === 2 || !!out.name, underline: n === 2 || !!out.name, mark: n === 2 || !!out.name, cross: n >= 1 || !!out.name, check: n >= 1 || !!out.name, text: (n === 1 || !!out.name) && !!text }[kind];
  return fits ? out : null;
}

/** Through all points without a corner. */
function smooth(p) {
  if (p.length < 3) return p; const out = [p[0]];
  for (let i = 0; i < p.length - 1; i++) {
    const [a, b, c, d] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(p.length - 1, i + 2)]]; const n = Math.max(2, Math.min(16, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / 8)));
    for (let k = 1; k <= n; k++) { const t = k / n; out.push([0, 1].map((j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t))); }
  } return out;
}
/** A line cut into dashes. */
function dashes(p, on, off) {
  const out = []; let piece = [p[0]]; let left = on; let ink = true;
  for (let i = 1; i < p.length; i++) {
    let [x, y] = p[i - 1]; let far = Math.hypot(p[i][0] - x, p[i][1] - y); if (!far) continue; const dx = (p[i][0] - x) / far; const dy = (p[i][1] - y) / far;
    while (far >= left && out.length < 400) { x += dx * left; y += dy * left; far -= left; if (ink) { piece.push([x, y]); out.push(piece); } ink = !ink; piece = [[x, y]]; left = ink ? on : off; }
    left -= far; if (ink) piece.push(p[i]);
  } if (ink && piece.length > 1) out.push(piece); return out.filter((l) => Math.hypot(l[l.length - 1][0] - l[0][0], l[l.length - 1][1] - l[0][1]) > 0.5 || l.length > 2);
}
/** Words in lines that are easy to read. */
function lines(t, most = 44) {
  const out = []; for (const l of String(t).split(/\\n|\n/)) { let now = ''; for (const w of l.trim().split(/\s+/)) { if (now && [...now, ...w].length + 1 > most) { out.push(now); now = w; } else now = now ? `${now} ${w}` : w; } out.push(now); } return out.slice(0, 14);
}
const round1 = (l) => l.map((p) => p.map((v) => Math.round(v * 10) / 10));

/**
 * One drawing as strokes of the screen. `pts` are points of the screen, `rect` { x, y, w, h } the thing it is about, `ui` how large a point is drawn there (1.5 on a Windows screen of 150 %).
 * → [{ c: [r, g, b], w: width, l: [line, …], f: how much is filled }, { t: [words, …], x, y, a: 'c' in the middle of x, y | 'l' from there on, c }]
 */
function strokes(d, pts, rect = null, ui = 1) {
  const c = colorOf(d.color) || (d.kind === 'mark' ? COLORS.yellow : d.kind === 'check' ? COLORS.green : COLORS.red); const w = (d.thick ? 7 : d.thin ? 2 : 4) * ui; const out = []; const words = (x, y, a) => { if (d.text) out.push({ t: lines(d.text), x: Math.round(x), y: Math.round(y), a, c }); };
  const stroke = (l, more = {}) => out.push({ c, w, l: (d.dashed && !more.whole ? dashes(l, 11 * ui, 8 * ui) : [l]).map(round1), ...(more.f ? { f: more.f } : {}) }); const mid = rect && [rect.x + rect.w / 2, rect.y + rect.h / 2];
  const box = rect ? [rect.x - 5 * ui, rect.y - 5 * ui, rect.x + rect.w + 5 * ui, rect.y + rect.h + 5 * ui] : pts.length > 1 ? [Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.max(pts[0][0], pts[1][0]), Math.max(pts[0][1], pts[1][1])] : null;
  switch (d.kind) {
    case 'arrow': {
      let l = pts.length > 2 ? smooth(pts) : pts; // to a thing: it ends at its edge, and without a beginning it comes from beside it
      if (rect) { const from = pts[0] || [mid[0] + (mid[0] > 260 * ui ? -1 : 1) * (rect.w / 2 + 110 * ui), mid[1] + (mid[1] > 200 * ui ? -80 : 80) * ui]; const v = [from[0] - mid[0], from[1] - mid[1]]; const k = Math.min(1, 1 / Math.max(Math.abs(v[0]) / (rect.w / 2 + 8 * ui), Math.abs(v[1]) / (rect.h / 2 + 8 * ui), 1e-6)); l = [from, [mid[0] + v[0] * k, mid[1] + v[1] * k]]; }
      const [a, b] = [l[l.length - 2], l[l.length - 1]]; const back = l.length > 6 ? l[l.length - 5] : a; const g = Math.atan2(b[1] - back[1], b[0] - back[0]); const whole = l.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - l[i][0], p[1] - l[i][1]), 0); const h = Math.min(20 * ui, Math.max(8 * ui, whole * 0.4));
      stroke(l); stroke([-1, 1].map((s) => [b[0] - h * Math.cos(g + s * 0.5), b[1] - h * Math.sin(g + s * 0.5)]).flatMap((p, i) => (i ? [b, p] : [p])), { whole: true }); { const v = [l[0][0] - l[1][0], l[0][1] - l[1][1]]; const n = Math.hypot(...v) || 1; words(l[0][0] + (v[0] / n) * 16 * ui, l[0][1] + (v[1] / n) * 20 * ui, 'c'); } break;
    }
    case 'line': case 'curve': stroke(d.kind === 'curve' || pts.length > 5 ? smooth(pts) : pts); words(pts[pts.length - 1][0] + 10 * ui, pts[pts.length - 1][1] - 12 * ui, 'l'); break;
    case 'circle': {
      const one = !rect && pts.length === 1; const r = one ? [(d.r || 40 * ui), (d.r || 40 * ui)] : [(box[2] - box[0]) / 2 * (rect ? 1.12 : 1) + (rect ? 4 * ui : 0), (box[3] - box[1]) / 2 * (rect ? 1.25 : 1) + (rect ? 4 * ui : 0)]; const m = one ? pts[0] : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
      stroke(Array.from({ length: 73 }, (_, i) => { const g = -Math.PI / 2 + (i / 72) * 2 * Math.PI; return [m[0] + r[0] * Math.cos(g), m[1] + r[1] * Math.sin(g)]; })); words(m[0], m[1] + r[1] + 20 * ui, 'c'); break;
    }
    case 'box': case 'mark': { const l = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]], [box[0], box[1]]]; if (d.kind === 'mark') out.push({ c, w: 0, l: [round1(l)], f: 0.32 }); else stroke(l); words((box[0] + box[2]) / 2, box[3] + 18 * ui, 'c'); break; }
    case 'underline': { const y = rect ? box[3] : pts[0][1]; stroke(rect ? [[box[0], y], [box[2], y]] : pts); words((box[0] + box[2]) / 2, Math.max(y, box[3]) + 18 * ui, 'c'); break; }
    case 'cross': case 'check': { const m = mid || pts[0]; const r = d.r || 16 * ui; if (d.kind === 'cross') { stroke([[m[0] - r, m[1] - r], [m[0] + r, m[1] + r]], { whole: true }); stroke([[m[0] + r, m[1] - r], [m[0] - r, m[1] + r]], { whole: true }); } else stroke([[m[0] - r, m[1]], [m[0] - r * 0.25, m[1] + r * 0.75], [m[0] + r, m[1] - r * 0.8]], { whole: true }); words(m[0], m[1] + r + 18 * ui, 'c'); break; }
    case 'text': if (rect) words(mid[0], box[3] + 18 * ui, 'c'); else words(pts[0][0], pts[0][1], 'l'); break;
    default: return [];
  } return out;
}
/** How one drawing is called when the AI is told what stands on the screen. */
const brief = (d) => `${d.color ? `${d.color} ` : ''}${d.kind === 'mark' ? 'highlight' : d.kind}${d.name ? ` at "${d.name.slice(0, 40)}"` : ''}${d.text ? ` | ${d.text.slice(0, 60)}` : ''}`;
/** "Clear the drawing", said or typed by the user: nobody has to think about that. */
const WIPE = /^(?:(?:please|ok(?:ay)?|now|and|bitte|por favor|s'il te plaît)[, ]+)*(?:(?:clear|remove|erase|delete|wipe|hide|take away|get rid of|clean)(?: (?:up|off|away))? (?:all |all of )?(?:the |your |my |this |that |these |those )?(?:drawings?|sketch(?:es)?|arrows?|marks|markings|annotations?|lines you drew|what you drew|circles)(?: (?:from|on|off) (?:the |my )?screen)?(?: away| off)?|(?:clear|clean|wipe) (?:the |my )?screen|(?:lösch|entfern)e? (?:die|deine) (?:zeichnung(?:en)?|pfeile?)|mach die zeichnung weg|efface (?:le|les|ton|tes) dessins?|borra (?:el|los|tu|tus) dibujos?)(?:[, ]+(?:please|now|bitte|again))*[.!]?$/i;
const wipes = (t) => { const s = String(t || '').normalize('NFC').trim(); return WIPE.test(s) || /^(?:ড্রইং|ড্রয়িং|আঁকা|দাগ|ছবি আঁকা)\S*\s*(?:টা|গুলো|গুলি)?\s*(?:মুছে|মোছ|সরাও|সরিয়ে)\S*(?:\s+(?:দাও|ফেলো|ফেল|দিন))?[।.!]?$/u.test(s) || /^(?:ड्रॉइंग|ड्राइंग|चित्र|निशान)\s*(?:को\s*)?(?:मिटा|हटा)\S*(?:\s+(?:दो|दीजिए))?[।.!]?$/u.test(s); };
module.exports = { readDraw, strokes, brief, wipes, colorOf, smooth, dashes, COLORS, MOST, STAYS };
