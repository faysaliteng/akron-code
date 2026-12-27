'use strict';
/**
 * What a small picture on a button looks like: a gear, a bin, three dots. It runs on this computer, in this process, without a
 * graphics card and without any service: a small network of its own (icon-model.bin, made by scripts/icons) that has seen the
 * drawings of free icon collections in many sizes and colors.
 *
 * It only ever guesses, and says nothing when it is not sure: a wrong name is worse than none.
 */
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { createSums } = require('./icon-math'); const { frontOf } = require('./rows');

const SIDE = 24; // the picture the network sees
const FILL = 22; // the drawing in it: its longer side

/** The most frequent color of some pixels, as the mean of those that are like it. */
function modeOf(px, at) {
  const many = new Map(); let top = -1; let most = 0;
  for (const i of at) { const k = (px[i] >> 4) << 8 | (px[i + 1] >> 4) << 4 | px[i + 2] >> 4; const n = (many.get(k) || 0) + 1; many.set(k, n); if (n > most) { most = n; top = k; } }
  if (top < 0) return null; const c = [(top >> 8) * 16 + 8, (top >> 4 & 15) * 16 + 8, (top & 15) * 16 + 8]; const s = [0, 0, 0]; let m = 0;
  for (const i of at) if (Math.abs(px[i] - c[0]) + Math.abs(px[i + 1] - c[1]) + Math.abs(px[i + 2] - c[2]) <= 40) { s[0] += px[i]; s[1] += px[i + 1]; s[2] += px[i + 2]; m++; }
  return m ? s.map((v) => v / m) : c;
}
const FAINT = 60; // less than this from the ground is no drawing
/** How much each pixel differs from the ground, 0 to 1; null when nothing does. */
function inkOn(p, ground) {
  const n = p.w * p.h; const d = new Float32Array(n); let max = 0;
  for (let i = 0, j = 0; i < n; i++, j += 3) { const v = Math.abs(p.px[j] - ground[0]) + Math.abs(p.px[j + 1] - ground[1]) + Math.abs(p.px[j + 2] - ground[2]); d[i] = v; if (v > max) max = v; }
  return max < FAINT ? null : d;
}
/** The connected pieces of what is not ground. */
function piecesOf(d, w, h, floor) {
  const mark = new Int16Array(w * h); const list = []; const todo = [];
  for (let k = 0; k < w * h; k++) {
    if (mark[k] || d[k] < floor) continue; const id = list.length + 1; const b = { id, x0: w, y0: h, x1: 0, y1: 0, n: 0, max: 0 }; mark[k] = id; todo.push(k);
    while (todo.length) {
      const q = todo.pop(); const x = q % w; const y = (q - x) / w; b.n++; if (d[q] > b.max) b.max = d[q]; if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) { const o = yy * w + xx; if (!mark[o] && d[o] >= floor) { mark[o] = id; todo.push(o); } }
    }
    list.push(b);
  }
  return { mark, list };
}
/** The kept pieces, as large as they fit into the picture the network sees. Their proportions stay. */
function fitted(d, w, h, mark, keep) {
  const has = new Set(keep.map((b) => b.id)); let x0 = w; let y0 = h; let x1 = -1; let y1 = -1; let max = 0;
  for (const b of keep) { x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); max = Math.max(max, b.max); }
  const bw = x1 - x0 + 1; const bh = y1 - y0 + 1; const long = Math.max(bw, bh); const thin = Math.min(bw, bh); if (long < 8 || thin < 2 || long / thin > 9) return null;
  // Only what belongs to the drawing; the soft edge around it too, so that thin lines keep their weight.
  const v = (x, y) => { if (x < x0 - 1 || y < y0 - 1 || x > x1 + 1 || y > y1 + 1 || x < 0 || y < 0 || x >= w || y >= h) return 0; const i = y * w + x; const m = mark[i]; if (m) return has.has(m) ? Math.min(1, d[i] / (max * 0.92)) : 0; for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (has.has(mark[yy * w + xx])) return d[i] / (max * 0.92); return 0; };
  const k = long / FILL; const out = new Float32Array(SIDE * SIDE); const ox = x0 + bw / 2 - (SIDE / 2) * k; const oy = y0 + bh / 2 - (SIDE / 2) * k; const S = k > 1.2 ? 3 : 2;
  const soft = (x, y) => { const fx = Math.floor(x - 0.5); const fy = Math.floor(y - 0.5); const ax = x - 0.5 - fx; const ay = y - 0.5 - fy; return (v(fx, fy) * (1 - ax) + v(fx + 1, fy) * ax) * (1 - ay) + (v(fx, fy + 1) * (1 - ax) + v(fx + 1, fy + 1) * ax) * ay; };
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) { let s = 0; for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) s += soft(ox + (x + (i + 0.5) / S) * k, oy + (y + (j + 0.5) / S) * k); out[y * SIDE + x] = s / (S * S); }
  return out;
}
/**
 * The drawings that may be meant on a cut-out of the screen.
 * @param {{ w, h, px }} p     red, green, blue for each pixel
 * @param {{ x, y, w, h }} f   where the button or the shape lies in it; around it is a little of what it stands on
 * @returns {Array<{ how: string, pic: Float32Array }>}
 */
function drawings(p, f) {
  const out = []; const inner = []; const outer = []; const x1 = f.x + f.w; const y1 = f.y + f.h;
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) (x >= f.x && x < x1 && y >= f.y && y < y1 ? inner : outer).push((y * p.w + x) * 3);
  const g1 = modeOf(p.px, inner); const g2 = outer.length > p.w ? modeOf(p.px, outer) : null; if (!g1) return out;
  const edge = (b) => b.x0 <= 0 || b.y0 <= 0 || b.x1 >= p.w - 1 || b.y1 >= p.h - 1;
  const on = (g, how) => {
    const d = inkOn(p, g); if (!d) return; let max = 0; for (const i of inner) if (d[i / 3] > max) max = d[i / 3]; if (max < FAINT) return;
    const { mark, list } = piecesOf(d, p.w, p.h, Math.max(24, max * 0.22)); const strong = Math.max(FAINT, max * 0.35);
    // What goes on beyond the cut-out is the page, a neighbour or the corners of the button.
    const own = list.filter((b) => !edge(b) && b.max >= strong && b.x1 >= f.x && b.x0 < x1 && b.y1 >= f.y && b.y0 < y1 && (b.n > 1 || list.length < 4)); if (!own.length) return;
    const whole = fitted(d, p.w, p.h, mark, own); if (whole) out.push({ how, pic: whole });
    // The line around a button is no part of the drawing on it.
    const ring = own.filter((b) => b.x0 <= f.x + 3 && b.y0 <= f.y + 3 && b.x1 >= x1 - 4 && b.y1 >= y1 - 4 && b.n < (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * 0.4);
    if (ring.length && ring.length < own.length) { const pic = fitted(d, p.w, p.h, mark, own.filter((b) => !ring.includes(b))); if (pic) out.push({ how: `${how} inside`, pic }); }
  };
  on(g1, 'on'); if (g2 && Math.abs(g1[0] - g2[0]) + Math.abs(g1[1] - g2[1]) + Math.abs(g1[2] - g2[2]) > 40) on(g2, 'whole');
  return out;
}

// ------------------------------------------------------------------ the network
/** Reads the model: a line of JSON that says what follows, then the weights, one byte each. */
function readModel(buf) {
  const end = buf.indexOf(10); const head = JSON.parse(buf.subarray(0, end).toString('utf8')); let at = end + 1;
  const layers = head.layers.map((l) => {
    const n = l.shape.reduce((a, b) => a * b, 1); const q = new Int8Array(buf.buffer, buf.byteOffset + at, n); at += n; const w = new Float32Array(n); const per = n / l.scale.length;
    for (let i = 0; i < n; i++) w[i] = q[i] * l.scale[Math.floor(i / per)]; return { ...l, w, b: Float32Array.from(l.bias) };
  });
  return { ...head, layers };
}
/** 3x3 convolution with a border of zeros, then everything below zero is cut off; `src` is [channel][y][x]. */
function conv(src, side, { shape: [to, from], w, b }) {
  const S = side + 2; const pad = new Float32Array(from * S * S); for (let c = 0; c < from; c++) for (let y = 0; y < side; y++) pad.set(src.subarray((c * side + y) * side, (c * side + y + 1) * side), (c * S + y + 1) * S + 1);
  const out = new Float32Array(to * side * side);
  for (let o = 0; o < to; o++) {
    const at = o * side * side;
    for (let c = 0; c < from; c++) {
      const k = (o * from + c) * 9; const a = w[k]; const a1 = w[k + 1]; const a2 = w[k + 2]; const a3 = w[k + 3]; const a4 = w[k + 4]; const a5 = w[k + 5]; const a6 = w[k + 6]; const a7 = w[k + 7]; const a8 = w[k + 8];
      for (let y = 0; y < side; y++) { let i = (c * S + y) * S; let j = at + y * side; for (let x = 0; x < side; x++, i++, j++) out[j] += pad[i] * a + pad[i + 1] * a1 + pad[i + 2] * a2 + pad[i + S] * a3 + pad[i + S + 1] * a4 + pad[i + S + 2] * a5 + pad[i + 2 * S] * a6 + pad[i + 2 * S + 1] * a7 + pad[i + 2 * S + 2] * a8; }
    }
    for (let j = at; j < at + side * side; j++) { const v = out[j] + b[o]; out[j] = v > 0 ? v : 0; }
  }
  return out;
}
/** The largest of every four neighbours. */
function halve(src, side, n) {
  const h = side >> 1; const out = new Float32Array(n * h * h);
  for (let c = 0; c < n; c++) for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) { const i = c * side * side + y * 2 * side + x * 2; out[(c * h + y) * h + x] = Math.max(src[i], src[i + 1], src[i + side], src[i + side + 1]); }
  return out;
}
const up4 = (n) => (n + 3) & ~3;
/** The same network laid out for the quick sums of icon-math.js; null where they are not to be had. */
function quick(model) {
  let side = SIDE; let at = 0; const plan = []; const room = (n) => { const o = at; at += up4(n); return o; }; const last = model.layers.length - 1;
  model.layers.forEach((l, i) => { const [to, from] = l.shape; if (i === last) plan.push({ to, from, row: up4(to), w: room(from * up4(to)) }); else { plan.push({ to, from, side, row: side * side, k: up4(from * 9), w: room(to * up4(from * 9)) }); if (l.halve) side >>= 1; } });
  const x = room(Math.max(...plan.map((q) => (q.side ? q.k * q.row : q.from)))); const out = room(Math.max(...plan.map((q) => (q.side ? q.to * q.row : q.row)))); const s = createSums(at); if (!s) return null; const F = s.floats;
  model.layers.forEach((l, i) => { const q = plan[i]; if (q.side) for (let o = 0; o < q.to; o++) for (let k = 0; k < q.from * 9; k++) F[q.w + o * q.k + k] = l.w[o * q.from * 9 + k]; else for (let o = 0; o < q.to; o++) for (let k = 0; k < q.from; k++) F[q.w + k * q.row + o] = l.w[o * q.from + k]; });
  return (pic) => {
    let src = pic; let n = 1;
    for (let i = 0; i < last; i++) {
      const { to, from, side: d, row, k, w } = plan[i]; const { b, halve: half } = model.layers[i]; F.fill(0, out, out + to * row); if (k > from * 9) F.fill(0, x + from * 9 * row, x + k * row);
      // Each row of x is the picture moved by one of the nine places of the window.
      for (let c = 0, r = x; c < from; c++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (let y = 0; y < d; y++) { const v = y + dy; if (v < 0 || v >= d) { for (let e = r + d; r < e; r++) F[r] = 0; continue; } const o = (c * d + v) * d + dx; for (let u = 0; u < d; u++, r++) F[r] = u + dx < 0 || u + dx >= d ? 0 : src[o + u]; }
      s.sum(w, x, out, to, k, row); const h = half ? d >> 1 : d; const next = new Float32Array(to * h * h);
      for (let o = 0, j = 0; o < to; o++) { const a = out + o * row; const e = b[o]; if (half) for (let y = 0; y < h; y++) for (let u = 0; u < h; u++, j++) { const g = a + y * 2 * d + u * 2; const m = Math.max(F[g], F[g + 1], F[g + d], F[g + d + 1]) + e; next[j] = m > 0 ? m : 0; } else for (let g = a; g < a + row; g++, j++) { const m = F[g] + e; next[j] = m > 0 ? m : 0; } }
      src = next; n = to * h * h;
    }
    const { to, row, w } = plan[last]; F.set(src, x); F.fill(0, out, out + row); s.sum(x, w, out, 1, n, row); const res = new Float32Array(to); for (let o = 0; o < to; o++) res[o] = F[out + o] + model.layers[last].b[o]; return res;
  };
}
/** Scores → shares that make one. */
function shares(out) { let max = -Infinity; for (const v of out) if (v > max) max = v; let sum = 0; for (let o = 0; o < out.length; o++) { out[o] = Math.exp(out[o] - max); sum += out[o]; } for (let o = 0; o < out.length; o++) out[o] /= sum; return out; }
/** One picture → how likely each meaning is; the last one is "none of them". `plain`: without the quick sums. */
function classify(model, pic, plain = false) {
  if (!plain) { if (model.quick === undefined) model.quick = quick(model); if (model.quick) return shares(model.quick(pic)); }
  let x = pic; let side = SIDE; const last = model.layers.length - 1;
  for (let i = 0; i < last; i++) { const l = model.layers[i]; x = conv(x, side, l); if (l.halve) { x = halve(x, side, l.shape[0]); side >>= 1; } }
  const { shape: [to, from], w, b } = model.layers[last]; const out = new Float32Array(to); for (let o = 0; o < to; o++) { let s = b[o]; for (let i = 0, k = o * from; i < from; i++, k++) s += x[i] * w[k]; out[o] = s; } return shares(out);
}

/** The most likely meaning of each drawing that may be meant: `[{ how, i, p }]`, `i` is the place in `model.names`. "None" only counts against the others. */
function votes(model, p, f) {
  return drawings(p, f).map(({ how, pic }) => { const l = classify(model, pic); let i = 0; for (let k = 1; k < l.length; k++) if (l[k] > l[i]) i = k; let j = i ? 0 : 1; for (let k = 0; k < l.length; k++) if (k !== i && l[k] > l[j]) j = k; return { how, i, p: l[i], next: j, q: l[j] }; });
}
/**
 * What is said in the end, or nothing. What stands on the button counts first. The line round it or the whole button may be part of the
 * drawing (a cross in a ring), and then they say it; two different answers that are both sure are no answer.
 */
function decide(l, none, sure) {
  let best = null; for (const v of l) { if (v.i === none || v.p < (v.how === 'on' ? sure : Math.max(sure, 0.9))) continue; if (best && best.i !== v.i) return null; if (!best) best = v; }
  return best ? best.i : null;
}

// ------------------------------------------------------------------ in the product
const SURE = 0.85; // chosen on collections the network had not learned from: scripts/icons/README.md says what came of it
const MARGIN = 4; // screen points round the thing that are cut out with it
const LEAST = 9; const LARGEST = 64; const MOST = 64; // screen points on the longer side; cut-outs in one look
let net; // undefined: not read yet; null: there is none
const theNet = () => { if (net === undefined) { try { net = readModel(fs.readFileSync(path.join(__dirname, 'icon-model.bin'))); } catch (_) { net = null; } } return net; };
const known = new Map(); // what was recognised before, by its pixels: a button that stays there costs nothing the next time

const sayOf = (looks, means) => `looks like ${looks}${means && !looks.toLowerCase().includes(means.toLowerCase()) ? `: ${means}` : ''}?`;
/** One cut-out `{ x, y, w, h, pw, ph, px }` of the helper and the thing in it, both in screen points → `{ id, say }` or null. */
function recognise(c, f, m = theNet()) {
  if (!m || !c || !(c.pw > 0) || !(c.ph > 0) || !(c.w > 0) || !(c.h > 0)) return null; const px = Buffer.from(String(c.px || ''), 'base64'); if (px.length !== c.pw * c.ph * 3) return null;
  const kx = c.pw / c.w; const ky = c.ph / c.h; const q = { x: Math.max(0, Math.round((f.x - c.x) * kx)), y: Math.max(0, Math.round((f.y - c.y) * ky)), w: Math.max(1, Math.round(f.w * kx)), h: Math.max(1, Math.round(f.h * ky)) };
  const key = createHash('sha1').update(px).update(`${c.pw},${q.x},${q.y},${q.w},${q.h}`).digest('base64'); if (known.has(key)) { const was = known.get(key); known.delete(key); known.set(key, was); return was; }
  const i = decide(votes(m, { w: c.pw, h: c.ph, px }, q), m.names.length, SURE); const n = i == null ? null : m.names[i]; const got = n ? { id: n[0], say: sayOf(n[1], n[2]) } : null;
  known.set(key, got); if (known.size > 600) known.delete(known.keys().next().value); return got;
}
const seen = new WeakMap(); // helper → what was recognised in the last look, with its places
/**
 * What these places of the screen look like, in their order, null where nothing is certain. The pictures come from the helper of this computer
 * and stay in this process. `ms`: after that time only what is known already is said; the rest has its turn in the next look.
 */
async function nameIcons(native, boxes, { ms = 60, model, clock = () => Date.now() } = {}) {
  const none = boxes.map(() => null); if (!native || typeof native.shapes !== 'function' || !boxes.length || !(model || theNet())) return none;
  const l = boxes.slice(0, MOST); const r = await native.shapes({ cuts: l.map((b) => ({ x: b.x - MARGIN, y: b.y - MARGIN, w: b.w + 2 * MARGIN, h: b.h + 2 * MARGIN })) }); if (!r || !Array.isArray(r.cuts)) return none; // an older helper
  const from = clock(); return none.map((_, i) => (i < l.length && r.cuts[i] && clock() - from < ms ? recognise(r.cuts[i], l[i], model || theNet()) : null));
}
const inside = (x, y, b) => !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
/** Signs of an icon font are no words: they stand in a range of their own. */
const wordless = (e) => ![e.label, e.value, e.placeholder].some((t) => String(t || '').replace(/[\p{Co}\uFFFC\uFFFD\s]+/gu, ''));
const PRESSED = /button|link|image|pop-?up|menu item|check|radio|switch|toggle|tab$|cell/;
const HOLDS = /^(web area|group|window|scroll area|tab group|split group|splitter|application|layout area|list|table|outline|row|toolbar|canvas|unknown|sheet|dialog|article|section|main|region)$/;
/**
 * Which places are worth a look: buttons, links and pictures without a name, and what stands on the picture where no control is told, as in a
 * window whose program says nothing about itself. What has a name keeps it, and what is secret is not looked at.
 */
function wanted({ snapshot = null, shapes = null, marks = null } = {}) {
  const box = snapshot && snapshot.windowFrame; const secret = (snapshot && snapshot.secureFrames) || []; const out = []; const mid = (f) => [f.x + f.w / 2, f.y + f.h / 2]; const fits = (f) => { const l = Math.max(f.w, f.h); return l >= LEAST && l <= LARGEST && Math.min(f.w, f.h) >= 4; };
  const here = frontOf(snapshot); const all = ((snapshot && snapshot.elements) || []).filter((e) => here(e) && e.frame && e.frame.w > 0 && e.frame.h > 0 && !HOLDS.test(e.kind)); const free = (f) => !(box && !inside(...mid(f), box)) && !secret.some((s) => f.x < s.x + s.w && f.x + f.w > s.x && f.y < s.y + s.h && f.y + f.h > s.y);
  const small = (e) => e.frame.w <= LARGEST * 1.5 && e.frame.h <= LARGEST; const own = (e) => PRESSED.test(e.kind) && !e.secure && wordless(e) && small(e);
  const named = all.filter((e) => !own(e) && !wordless(e)); const put = (f, of) => { if (fits(f) && free(f) && !out.some((o) => inside(...mid(f), o) && inside(...mid(o), f))) out.push({ x: f.x, y: f.y, w: f.w, h: f.h, of }); };
  // The picture on a named button is that button; the picture on one without a name is told by the button round it.
  const pressed = all.filter(own).filter((e) => !named.some((n) => /button|link|item|check|radio|tab|cell|combo|field/.test(n.kind) && inside(...mid(e.frame), n.frame) && n.frame.w * n.frame.h >= e.frame.w * e.frame.h * 0.8 && n.frame.w * n.frame.h < (box ? box.w * box.h * 0.2 : 160000))); const outer = pressed.filter((e) => !pressed.some((o) => o !== e && inside(...mid(e.frame), o.frame) && o.frame.w * o.frame.h > e.frame.w * e.frame.h && /button|link/.test(o.kind)));
  for (const e of outer) put(e.frame, 'control');
  // The whole drawing first: the shape in it may be only the space inside a ring.
  const drawn = [...(marks || []).map((s) => [s, 'mark']), ...(shapes || []).filter((s) => fits(s)).map((s) => [s, 'shape'])]; const told = [...named, ...outer].map((e) => e.frame);
  // Edge on Windows gives the page itself as one large field with a name: what lies in it is not told by it.
  const page = (f) => f.w * f.h >= (box ? box.w * box.h * 0.2 : 160000); told.splice(0, Infinity, ...told.filter((f) => !page(f)));
  for (const [s, of] of drawn) { const [x, y] = mid(s); if (told.some((f) => inside(x, y, f)) || out.some((o) => o.of !== 'control' && inside(x, y, o))) continue; put(s, of); }
  return out;
}
/** Reads the model and works it in with a few made-up drawings, one at a time, so that the first look at a screen does not have to wait for it. */
async function ahead(rounds = 24) {
  const m = theNet(); if (!m) return false; const n = 34;
  for (let i = 0; i < rounds; i++) {
    const px = Buffer.alloc(n * n * 3, 250); for (let k = 0; k < 24; k++) for (let w = 0; w < 3; w++) for (const [x, y] of [[5 + k, 5 + ((k * (i + 1)) >> 2) % 24 + w], [5 + ((k * i) >> 1) % 22 + w, 5 + k]]) px.fill(40 + i, (y * n + x) * 3, (y * n + x) * 3 + 3);
    votes(m, { w: n, h: n, px }, { x: 4, y: 4, w: 26, h: 26 }); await new Promise((r) => setImmediate(r));
  }
  return true;
}
/** Looks at them and keeps what came of it for the next click. Returns `[{ x, y, w, h, of, id, say }]`, only what was recognised. */
async function lookAt(native, view, o) { const l = wanted(view); const said = l.length ? await nameIcons(native, l, o) : []; const got = l.map((b, i) => (said[i] ? { ...b, ...said[i] } : null)).filter(Boolean); if (native && typeof native === 'object') seen.set(native, got); return got; }

const CAREFUL = { delete: 'delete', 'person-remove': 'remove', send: 'send', logout: 'log out' }; // the word such a button would carry, for the rules of gate.js
/**
 * A press on something that has no name but looks like a bin is judged like a press on "Delete". This only ever adds care: what has a name is
 * judged by that, and a guess never makes a step allowed that was not.
 */
async function careAt(native, el, pt) {
  const has = !!el && !wordless(el); if (has && !HOLDS.test(el.kind)) return null; let g = ((native && seen.get(native)) || []).filter((b) => inside(pt.x, pt.y, b)).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  if (!g && el && el.frame && !el.secure && !has && Math.max(el.frame.w, el.frame.h) <= LARGEST && Math.max(el.frame.w, el.frame.h) >= LEAST) { const [n] = await nameIcons(native, [el.frame]); if (n) g = { ...el.frame, ...n }; }
  return g && CAREFUL[g.id] ? { word: CAREFUL[g.id], say: g.say, frame: { x: g.x, y: g.y, w: g.w, h: g.h } } : null;
}
// Signs that mean "send" in one program or another. What the model does not know for sure counts as one of them.
const MAY_SEND = new Set(['send', 'arrow-up', 'arrow-right', 'chevron-up', 'chevron-right', 'chevrons-right', 'triangle-up', 'arrowhead', 'play', 'fast-forward', 'next-track', 'check', 'check-double', 'share', 'share-out', 'upload', 'cloud-up', 'reply-all', 'mail', 'mail-open', 'chat', 'chats', 'telegram', 'whatsapp', 'messenger', 'signal', 'megaphone', 'broadcast', 'rocket', 'locate', 'compass', 'plane', 'thumb-up', 'login', 'open-outside']);
const FIELDS = /field|combo|text ?area|check|radio|switch|slider|tab$|pop-?up|menu|cell|stepper/;
/**
 * "Ask first", and something is written that could go out: may a press on this send it, though no word on it says so? A button whose sign is known and harmless (a bin has its own rule, a magnifier, a cross) goes on;
 * an arrow in a circle or a sign nobody has seen does not. Like careAt it only ever adds care.
 */
async function maySend(native, el, pt) {
  const f = el && el.frame; if (el && (el.secure || FIELDS.test(el.kind || '') || (!wordless(el) && !HOLDS.test(el.kind || '')))) return null; // it has a name, and is judged by that
  const g = ((native && seen.get(native)) || []).filter((b) => inside(pt.x, pt.y, b)).sort((p, q) => p.w * p.h - q.w * q.h)[0]; if (g) return MAY_SEND.has(g.id) ? { say: g.say, frame: { x: g.x, y: g.y, w: g.w, h: g.h } } : null;
  const control = !!el && !!f && wordless(el) && (PRESSED.test(el.kind || '') ? f.h <= LARGEST * 1.5 && f.w <= LARGEST * 6 : Math.max(f.w, f.h) <= LARGEST); if (!control) return null; // a field to paint in, a page, a map: nothing there says that it is a button
  const [n] = Math.max(f.w, f.h) <= LARGEST && Math.max(f.w, f.h) >= LEAST ? await nameIcons(native, [f]) : []; return !n || MAY_SEND.has(n.id) ? { say: n ? n.say : '', frame: f } : null;
}
module.exports = { maySend, nameIcons, lookAt, ahead, wanted, careAt, wordless, recognise, sayOf, CAREFUL, SURE, drawings, classify, votes, decide, readModel, SIDE };
