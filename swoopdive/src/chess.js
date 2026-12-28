'use strict';
/**
 * Works out a move in chess: the rules, and a search some moves ahead. An AI that writes a line in a second knows the game well enough to talk about it and still gives a queen
 * away; what is needed is counting, and a computer counts. It knows nothing of any game played before, no openings and no answers: only the pieces as they stand.
 * For games against the computer, for learning and for looking a game through. Against people it is unfair, and the sites where people play forbid it: the guide says so.
 */
const P = 1; const N = 2; const B = 3; const R = 4; const Q = 5; const K = 6; const LETTERS = { p: P, n: N, b: B, r: R, q: Q, k: K }; const NAMES = ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
const DIRS = [null, null, [31, 33, 14, 18, -31, -33, -14, -18], [15, 17, -15, -17], [1, -1, 16, -16], [1, -1, 16, -16, 15, 17, -15, -17], [1, -1, 16, -16, 15, 17, -15, -17]].map((l) => (l ? Int32Array.from(l) : null));
const MATE = 30000; const SURE = MATE - 600; const at = (name) => (name.charCodeAt(1) - 49) * 16 + name.charCodeAt(0) - 97; const nameOf = (s) => String.fromCharCode(97 + (s & 7), 49 + (s >> 4));
/** What a piece is worth in the middle of the game and at its end, and how much of the game it still makes. */
const MID = [0, 84, 335, 350, 490, 1000, 0]; const END = [0, 112, 290, 315, 540, 960, 0]; const PHASE = [0, 0, 1, 1, 2, 4, 0]; const PLAIN = [0, 100, 325, 335, 510, 975, 20000];
/** What a place is worth to a piece, for white, worked out from a few plain rules: to the middle, forward, the king into his corner, and at the end out of it. */
const [MIDDLE, LATE] = (() => {
  const m = []; const e = []; for (let k = 0; k <= 6; k++) { m.push(new Int16Array(128)); e.push(new Int16Array(128)); }
  for (let s = 0; s < 128; s++) {
    if (s & 0x88) continue; const f = s & 7; const r = s >> 4; const df = Math.abs(f - 3.5); const dr = Math.abs(r - 3.5); const near = 7 - df - dr; const ring = 3.5 - Math.max(df, dr); const heart = (f === 3 || f === 4) && (r === 3 || r === 4);
    m[P][s] = r === 0 || r === 7 ? 0 : [0, 0, 2, 8, 18, 34, 62][r] + (heart ? 16 : 0) + (r === 1 && (f === 3 || f === 4) ? -16 : 0) + (r === 2 && f === 5 ? -6 : 0) + (r === 3 && f === 2 ? 8 : 0) - (f === 0 || f === 7 ? 6 : 0) + (r === 1 && f > 4 ? 6 : 0); e[P][s] = [0, 0, 6, 16, 34, 62, 104, 0][r];
    m[N][s] = Math.round(near * 9 - 38 - (r === 0 ? 10 : 0) + (r >= 3 && r <= 5 && df < 2.6 ? 10 : 0)); e[N][s] = Math.round(near * 7 - 30); m[B][s] = Math.round(near * 3 - 8 - (r === 0 ? 12 : 0) + ((r === 1 && (f === 1 || f === 6)) ? 16 : 0) + (f + r === 7 || f === r ? 5 : 0)); e[B][s] = Math.round(near * 3 - 10);
    m[R][s] = (r === 6 ? 22 : 0) + (r === 0 && df < 2 ? 10 : 0) - (r === 0 && df > 3 ? 4 : 0); e[R][s] = r === 6 ? 14 : r > 3 ? 6 : 0; m[Q][s] = Math.round(ring * 2 - 4 - (r > 2 && r < 6 ? 4 : 0)); e[Q][s] = Math.round(near * 5 - 14);
    m[K][s] = r === 0 ? [28, 40, 22, -8, -4, -14, 44, 32][f] : -22 * Math.min(r, 4) - 10; e[K][s] = Math.round(near * 9 - 34);
  } return [m, e];
})();
const TM = new Int16Array(13 * 128); const TE = new Int16Array(13 * 128); for (let p = -6; p <= 6; p++) for (let s = 0; s < 128; s++) { if (!p || s & 0x88) continue; const k = Math.abs(p); const w = p > 0 ? s : s ^ 0x70; const g = p > 0 ? 1 : -1; TM[(p + 6) * 128 + s] = g * (MID[k] + MIDDLE[k][w]); TE[(p + 6) * 128 + s] = g * (END[k] + LATE[k][w]); }
let seed = 20261227; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return (x ^ (x >>> 14)) | 0; };
const HA = new Int32Array(13 * 128).map(rnd); const HB = new Int32Array(13 * 128).map(rnd); const RA = new Int32Array(16).map(rnd); const RB = new Int32Array(16).map(rnd); const EA = new Int32Array(128).map(rnd); const EB = new Int32Array(128).map(rnd); const SA = rnd(); const SB = rnd();
const PASSED = [0, 6, 10, 22, 44, 80, 130, 0]; const GIVES = new Uint8Array(128).fill(15); GIVES[4] = 12; GIVES[7] = 14; GIVES[0] = 13; GIVES[116] = 3; GIVES[119] = 11; GIVES[112] = 7;

/** @param {{pieces: Map<number, number>|object, white: boolean, rights: number, past: number}} o  rights: 1 white short, 2 white long, 4 black short, 8 black long; past: the square behind a pawn that has just gone two, or -1 */
function createBoard({ pieces, white = true, rights = 0, past = -1 }) {
  const b = new Int8Array(128); const list = new Int32Array(32); const place = new Int32Array(128); const many = [0, 0]; const kings = [0, 0]; let side = white ? 1 : -1; let mid = 0; let end = 0; let phase = 0; let ka = 0; let kb = 0; let quiet = 0;
  const DEEP = 1200; const uM = new Int32Array(DEEP); const uX = new Int32Array(DEEP); const uR = new Int32Array(DEEP); const uP = new Int32Array(DEEP); const uA = new Int32Array(DEEP); const uB = new Int32Array(DEEP); const uQ = new Int32Array(DEEP); let u = 0;
  // Each side has its own list of squares, sixteen long: so nobody has to look at the empty ones.
  const put = (s, p) => { const i = (p + 6) * 128 + s; b[s] = p; ka ^= HA[i]; kb ^= HB[i]; mid += TM[i]; end += TE[i]; const c = p > 0 ? 0 : 1; const k = p > 0 ? p : -p; phase += PHASE[k]; const n = c * 16 + many[c]++; list[n] = s; place[s] = n; if (k === K) kings[c] = s; };
  const take = (s) => { const p = b[s]; const i = (p + 6) * 128 + s; b[s] = 0; ka ^= HA[i]; kb ^= HB[i]; mid -= TM[i]; end -= TE[i]; const c = p > 0 ? 0 : 1; phase -= PHASE[p > 0 ? p : -p]; const n = place[s]; const l = c * 16 + --many[c]; const z = list[l]; list[n] = z; place[z] = n; return p; };
  const go = (f, t) => { const p = b[f]; const i = (p + 6) * 128; b[f] = 0; b[t] = p; ka ^= HA[i + f] ^ HA[i + t]; kb ^= HB[i + f] ^ HB[i + t]; mid += TM[i + t] - TM[i + f]; end += TE[i + t] - TE[i + f]; const n = place[f]; list[n] = t; place[t] = n; if (p === K) kings[0] = t; else if (p === -K) kings[1] = t; };
  for (const [s, p] of pieces instanceof Map ? pieces : Object.entries(pieces)) put(Number(s), p); ka ^= RA[rights]; kb ^= RB[rights]; if (past >= 0) { ka ^= EA[past]; kb ^= EB[past]; } if (side < 0) { ka ^= SA; kb ^= SB; }
  /** Can the pieces of `by` go to s? */
  const hit = (s, by) => {
    let f = s - 15 * by; if (!(f & 0x88) && b[f] === by) return true; f = s - 17 * by; if (!(f & 0x88) && b[f] === by) return true; const n = N * by; let d = DIRS[N]; for (let i = 0; i < 8; i++) { f = s + d[i]; if (!(f & 0x88) && b[f] === n) return true; } d = DIRS[K];
    for (let i = 0; i < 8; i++) { const o = d[i]; f = s + o; if (f & 0x88) continue; let p = b[f]; if (p === K * by) return true; while (!p) { f += o; if (f & 0x88) break; p = b[f]; } if (f & 0x88) continue; p *= by; if (p === Q || p === (i > 3 ? B : R)) return true; } return false;
  };
  const check = (who = side) => hit(kings[who > 0 ? 0 : 1], -who);
  /** Every move into l from n on, some of them perhaps leaving the own king in check: from | to << 7 | new piece << 14 | kind << 17 (1 two on, 2 in passing, 3 castling). Gives back where the list ends. */
  const gen = (l, n, onlyTakes) => {
    const c = side > 0 ? 0 : 16; const z = c + many[side > 0 ? 0 : 1]; const up = 16 * side; for (let i = c; i < z; i++) {
      const s = list[i]; const p = b[s] * side; if (p === P) {
        const row = side > 0 ? s >> 4 : 7 - (s >> 4); let t = s + up; if (!b[t]) { if (row === 6) { l[n++] = s | t << 7 | Q << 14; if (!onlyTakes) { l[n++] = s | t << 7 | N << 14; l[n++] = s | t << 7 | R << 14; l[n++] = s | t << 7 | B << 14; } } else if (!onlyTakes) { l[n++] = s | t << 7; if (row === 1 && !b[t + up]) l[n++] = s | (t + up) << 7 | 1 << 17; } }
        for (let d = up - 1; d <= up + 1; d += 2) { t = s + d; if (t & 0x88) continue; if (b[t] * side < 0) { if (row === 6) { l[n++] = s | t << 7 | Q << 14; if (!onlyTakes) { l[n++] = s | t << 7 | N << 14; l[n++] = s | t << 7 | R << 14; l[n++] = s | t << 7 | B << 14; } } else l[n++] = s | t << 7; } else if (t === past && !b[t]) l[n++] = s | t << 7 | 2 << 17; } continue;
      }
      const ds = DIRS[p]; const one = p === N || p === K; for (let j = 0; j < ds.length; j++) { const d = ds[j]; for (let t = s + d; !(t & 0x88); t += d) { const x = b[t] * side; if (x > 0) break; if (x < 0) { l[n++] = s | t << 7; break; } if (!onlyTakes) l[n++] = s | t << 7; if (one) break; } }
      if (p === K && !onlyTakes) { const own = side > 0 ? rights & 3 : rights >> 2; if (own && s === (side > 0 ? 4 : 116) && !hit(s, -side)) { if (own & 1 && !b[s + 1] && !b[s + 2] && b[s + 3] === R * side && !hit(s + 1, -side)) l[n++] = s | (s + 2) << 7 | 3 << 17; if (own & 2 && !b[s - 1] && !b[s - 2] && !b[s - 3] && b[s - 4] === R * side && !hit(s - 1, -side)) l[n++] = s | (s - 2) << 7 | 3 << 17; } }
    } return n;
  };
  const keep = (m) => { uM[u] = m; uX[u] = 0; uR[u] = rights; uP[u] = past; uA[u] = ka; uB[u] = kb; uQ[u] = quiet; u++; };
  /** Makes a move; false, and nothing is changed, when it leaves the own king in check. */
  const make = (m) => {
    const f = m & 127; const t = m >> 7 & 127; const up = m >> 14 & 7; const kind = m >> 17; keep(m); quiet++; if (b[f] === side) quiet = 0; if (kind === 2) uX[u - 1] = take(t - 16 * side); else if (b[t]) { uX[u - 1] = take(t); quiet = 0; } if (up) { take(f); put(t, up * side); } else go(f, t);
    if (kind === 3) { if (t > f) go(t + 1, t - 1); else go(t - 2, t + 1); } if (past >= 0) { ka ^= EA[past]; kb ^= EB[past]; } past = -1; if (kind === 1) { const g = t + side; const h = t - side; if ((!(g & 0x88) && b[g] === -side) || (!(h & 0x88) && b[h] === -side)) { past = f + 16 * side; ka ^= EA[past]; kb ^= EB[past]; } }
    const now = rights & GIVES[f] & GIVES[t]; if (now !== rights) { ka ^= RA[rights] ^ RA[now]; kb ^= RB[rights] ^ RB[now]; rights = now; } side = -side; ka ^= SA; kb ^= SB; if (hit(kings[side > 0 ? 1 : 0], side)) { undo(); return false; } return true;
  };
  const undo = () => { const m = uM[--u]; side = -side; const f = m & 127; const t = m >> 7 & 127; const kind = m >> 17; if (m >> 14 & 7) { take(t); put(f, side); } else go(t, f); if (kind === 3) { if (t > f) go(t - 1, t + 1); else go(t + 1, t - 2); } if (uX[u]) put(kind === 2 ? t - 16 * side : t, uX[u]); rights = uR[u]; past = uP[u]; ka = uA[u]; kb = uB[u]; quiet = uQ[u]; };
  const pass = () => { keep(0); if (past >= 0) { ka ^= EA[past]; kb ^= EB[past]; } past = -1; side = -side; ka ^= SA; kb ^= SB; quiet++; }; const unpass = () => { u--; side = -side; past = uP[u]; ka = uA[u]; kb = uB[u]; quiet = uQ[u]; };
  /** Did this position stand here before, in the line that is looked at? */
  const again = () => { for (let i = u - 2, n = 0; i >= 0 && n < quiet; i -= 2, n += 2) if (uA[i] === ka && uB[i] === kb) return true; return false; };
  const pawnsA = new Int8Array(10); const pawnsB = new Int8Array(10); const lowA = new Int8Array(10); const lowB = new Int8Array(10);
  /** Who stands better, for the side whose turn it is, in hundredths of a pawn. */
  const worth = () => {
    let vm = mid; let ve = end; pawnsA.fill(0); pawnsB.fill(0); lowA.fill(9); lowB.fill(-1); let ba = 0; let bb = 0; const w = many[0]; const z = 16 + many[1];
    for (let i = 0; i < w; i++) { const s = list[i]; if (b[s] === P) { const f = (s & 7) + 1; const r = s >> 4; pawnsA[f]++; if (r < lowA[f]) lowA[f] = r; } } for (let i = 16; i < z; i++) { const s = list[i]; if (b[s] === -P) { const f = (s & 7) + 1; const r = s >> 4; pawnsB[f]++; if (r > lowB[f]) lowB[f] = r; } }
    const ownA = kings[0]; const ownB = kings[1]; let atA = 0; let atB = 0;
    for (let c = 0; c < 2; c++) {
      const g = c ? -1 : 1; const from = c ? 16 : 0; const to = c ? z : w; const mine = c ? pawnsB : pawnsA; const his = c ? pawnsA : pawnsB; const target = c ? ownA : ownB; const tf = target & 7; const tr = target >> 4; let sm = 0; let se = 0; let press = 0; let count = 0;
      for (let i = from; i < to; i++) {
        const s = list[i]; const p = b[s] * g; const f = (s & 7) + 1; const r = c ? 7 - (s >> 4) : s >> 4;
        if (p === P) {
          if (!mine[f - 1] && !mine[f + 1]) { sm -= 12; se -= 14; } if (mine[f] > 1) { sm -= 6; se -= 12; }
          const free = c ? lowA[f - 1] >= (s >> 4) && lowA[f] >= (s >> 4) && lowA[f + 1] >= (s >> 4) : lowB[f - 1] <= (s >> 4) && lowB[f] <= (s >> 4) && lowB[f + 1] <= (s >> 4);
          if (free) { const x = PASSED[r]; sm += x >> 1; const k = c ? ownB : ownA; const front = s + 16 * g; const near = Math.max(Math.abs((k & 7) - (front & 7)), Math.abs((k >> 4) - (front >> 4))); const far = Math.max(Math.abs(tf - (front & 7)), Math.abs(tr - (front >> 4))); se += x + (r > 2 ? (far * 5 - near * 3) * (r - 2) : 0) - (b[front] ? x >> 2 : 0); } continue;
        }
        if (p === K) continue; const ds = DIRS[p]; let moves = 0; let close = 0;
        if (p === N) { for (let j = 0; j < 8; j++) { const t = s + ds[j]; if (t & 0x88) continue; if (b[t] * g <= 0) moves++; if (Math.abs((t & 7) - tf) < 2 && Math.abs((t >> 4) - tr) < 2) close++; } sm += moves * 4 - 16; se += moves * 4 - 16; } else {
          for (let j = 0; j < ds.length; j++) { const d = ds[j]; for (let t = s + d; !(t & 0x88); t += d) { const x = b[t] * g; if (Math.abs((t & 7) - tf) < 2 && Math.abs((t >> 4) - tr) < 2) close++; if (x > 0) break; moves++; if (x) break; } }
          if (p === B) { sm += moves * 5 - 30; se += moves * 5 - 30; if (c) bb++; else ba++; } else if (p === R) { sm += moves * 2 - 14; se += moves * 4 - 26; if (!mine[f]) { sm += his[f] ? 10 : 22; se += 8; } } else { sm += moves - 10; se += moves * 2 - 20; }
        }
        if (close) { count++; press += close * (p === Q ? 5 : p === R ? 3 : 2) * 2; }
      }
      // His king: who looks at the squares round him, and whether pawns stand before him.
      const k = c ? ownB : ownA; const kf = (k & 7) + 1; const kr = c ? 7 - (k >> 4) : k >> 4; let bare = 0; for (let f = Math.max(1, kf - 1); f <= Math.min(8, kf + 1); f++) { const low = c ? (lowB[f] < 0 ? 9 : 7 - lowB[f]) : lowA[f]; if (!mine[f]) bare += 16; else if (low > kr + 2) bare += 9; else if (low > kr + 1) bare += 3; if (!mine[f] && !his[f]) bare += 8; } sm -= bare;
      if (c) atB = count > 1 ? Math.min(420, press * press * count / 24) : press; else atA = count > 1 ? Math.min(420, press * press * count / 24) : press; vm += g * sm; ve += g * se;
    }
    vm += atA - atB; if (ba > 1) { vm += 26; ve += 44; } if (bb > 1) { vm -= 26; ve -= 44; } const ph = phase > 24 ? 24 : phase; let v = (vm * ph + ve * (24 - ph)) / 24;
    // With much more than the other side at the end: his king to the edge, the own one near it. That is how a won game gets won.
    if (ph < 10 && Math.abs(end) > 380) { const s = end > 0 ? 1 : -1; const o = s > 0 ? ownB : ownA; const e = Math.max(Math.abs((o & 7) - 3.5), Math.abs((o >> 4) - 3.5)); const apart = Math.abs((ownA & 7) - (ownB & 7)) + Math.abs((ownA >> 4) - (ownB >> 4)); v += s * (e * 18 - apart * 7); if ((s > 0 ? w : z - 16) < 3 && phase < 2 && !pawnsA.some(Boolean) && !pawnsB.some(Boolean)) v = 0; }
    return Math.round(v * side) + 10;
  };
  /** What a take is worth when both sides go on taking there, the cheapest first. */
  const least = (t, by, gone) => {
    let best = 9; let where = -1; const see = (f, k) => { if (k < best && !gone.includes(f)) { best = k; where = f; } }; for (let d = 15; d <= 17; d += 2) { const f = t - d * by; if (!(f & 0x88) && b[f] === by) see(f, P); } if (best === P) return where; let ds = DIRS[N]; for (let i = 0; i < 8; i++) { const f = t + ds[i]; if (!(f & 0x88) && b[f] === N * by) see(f, N); }
    if (best === N) return where; ds = DIRS[Q]; for (let i = 0; i < 8; i++) { const d = ds[i]; for (let f = t + d, n = 0; !(f & 0x88); f += d, n++) { const p = b[f] * by; if (!b[f] || gone.includes(f)) continue; if (p === (i > 3 ? B : R) || p === Q || (p === K && !n)) see(f, p); break; } } return where;
  };
  const trade = (m) => { const f0 = m & 127; const t = m >> 7 & 127; const gain = [m >> 17 === 2 ? PLAIN[P] : PLAIN[Math.abs(b[t])]]; let on = PLAIN[Math.abs(b[f0])]; let by = -side; const gone = [f0]; for (let n = 1; n < 20; n++) { const f = least(t, by, gone); if (f < 0) break; gain[n] = on - gain[n - 1]; if (Math.max(-gain[n - 1], gain[n]) < 0) break; on = PLAIN[Math.abs(b[f])]; gone.push(f); by = -by; } for (let n = gain.length - 1; n > 0; n--) gain[n - 1] = -Math.max(-gain[n - 1], gain[n]); return gain[0]; };
  const moves = (onlyTakes) => { const l = new Int32Array(256); return [...l.subarray(0, gen(l, 0, onlyTakes))]; };
  return { b, gen, moves, make, undo, pass, unpass, check, worth, hit, again, trade, key: () => `${ka},${kb}`, a: () => ka, z: () => kb, side: () => side, quiet: () => quiet, big: () => phase, legal: () => moves(false).filter((m) => { if (!make(m)) return false; undo(); return true; }), bare: () => phase === 0 && !b.includes(P) && !b.includes(-P), rights: () => rights };
}

/** How many games of so many moves there are: the known numbers show whether every rule is right. */
function count(board, depth) { if (!depth) return 1; let n = 0; for (const m of board.moves(false)) if (board.make(m)) { n += count(board, depth - 1); board.undo(); } return n; }

const LESS = Array.from({ length: 64 }, (_, d) => Int8Array.from({ length: 64 }, (__, n) => (d < 3 || n < 3 ? 0 : Math.floor(0.6 + Math.log(d) * Math.log(n) / 2.1)))); const SIZE = 1 << 20;
let store = null; const tables = () => store || (store = { a: new Int32Array(SIZE), b: new Int32Array(SIZE), m: new Int32Array(SIZE), v: new Int16Array(SIZE), d: new Int8Array(SIZE), k: new Int8Array(SIZE) });
/**
 * The best move that is found within `ms`. It thinks in slices of `slice` ms and lets everything else have its turn in between: what a slice has found out stays in the table, so the next one goes on from there.
 * `before`: the keys of positions that stood on the board earlier in this game, so that a won game is not repeated into a draw.
 */
async function search(board, { ms = 1500, depth = 60, before = [], slice = 25, now = Date.now, rest = () => new Promise((r) => { setTimeout(r, 0); }) } = {}) {
  const began = now(); const end = began + ms; const T = tables(); T.m.fill(0); T.d.fill(-1); const killers = new Int32Array(256); const past = new Int32Array(2 * 128 * 128); const answers = new Int32Array(128 * 128); const L = new Int32Array(140 * 256); const V = new Int32Array(140 * 256); let nodes = 0; let until = 0; let over = false; const once = new Set(before);
  const tick = () => { if (now() >= until) over = true; }; const score = (n, z, first, ply, last) => { const s = board.side() > 0 ? 0 : 16384; for (let i = n; i < z; i++) { const m = L[i]; const x = Math.abs(board.b[m >> 7 & 127]); V[i] = m === first ? 1e9 : x || m >> 17 === 2 ? (PLAIN[x || P] >= PLAIN[Math.abs(board.b[m & 127])] || board.trade(m) >= 0 ? 5e8 : -5e8) + PLAIN[x || P] * 16 - Math.abs(board.b[m & 127]) : m >> 14 & 7 ? 4e8 + (m >> 14 & 7) : m === killers[ply * 2] ? 3e8 : m === killers[ply * 2 + 1] ? 2.9e8 : last && m === answers[last & 16383] ? 2.8e8 : past[s + (m & 16383)]; } };
  const pick = (i, z) => { let k = i; for (let j = i + 1; j < z; j++) if (V[j] > V[k]) k = j; const m = L[k]; if (k !== i) { L[k] = L[i]; L[i] = m; const v = V[k]; V[k] = V[i]; V[i] = v; } return m; };
  const calm = (a, z, ply) => {
    if ((++nodes & 511) === 0) tick(); if (over) return 0; if (ply > 130) return board.worth(); const inCheck = board.check(); let best = inCheck ? -MATE + ply : board.worth(); const stand = best; if (!inCheck) { if (best >= z) return best; if (best > a) a = best; } const n = ply * 256; const e = board.gen(L, n, !inCheck); score(n, e, 0, ply, 0);
    for (let i = n; i < e; i++) { const m = pick(i, e); if (!inCheck) { if (V[i] < 0) break; if (stand + PLAIN[Math.abs(board.b[m >> 7 & 127])] + (m >> 14 & 7 ? 860 : 0) + 160 < a && !(m >> 17)) continue; } if (!board.make(m)) continue; const v = -calm(-z, -a, ply + 1); board.undo(); if (over) return 0; if (v > best) { best = v; if (v > a) a = v; if (a >= z) break; } } return best;
  };
  const look = (d, a, z, ply, empty, last) => {
    if (ply && (board.again() || board.quiet() > 99 || board.bare() || (ply < 3 && once.size && once.has(board.key())))) return 0; const inCheck = board.check(); if (inCheck) d++; if (d <= 0 || ply > 100) return calm(a, z, ply); if ((++nodes & 511) === 0) tick(); if (over) return 0;
    const ka = board.a(); const kb = board.z(); const h = ka & (SIZE - 1); let first = 0; if (T.a[h] === ka && T.b[h] === kb) { first = T.m[h]; if (T.d[h] >= d && ply) { let v = T.v[h]; if (v > SURE) v -= ply; else if (v < -SURE) v += ply; const k = T.k[h]; if (k === 0 || (k === 1 && v >= z) || (k === 2 && v <= a)) return v; } }
    const wide = z - a > 1; const stand = inCheck ? -MATE : board.worth(); if (!wide && !inCheck && Math.abs(z) < SURE) {
      if (d < 7 && stand - 85 * d >= z) return stand; if (d < 4 && stand + 220 * d < a) { const v = calm(a, z, ply); if (over) return 0; if (v <= a) return v; }
      if (empty && d > 2 && stand >= z && board.big() > 1) { board.pass(); const v = -look(d - 3 - (d >> 2) - Math.min(2, (stand - z) / 200 | 0), -z, -z + 1, ply + 1, false, 0); board.unpass(); if (over) return 0; if (v >= z) return v > SURE ? z : v; }
    }
    if (!first && d > 5) d--; const n = ply * 256; const e = board.gen(L, n, false); score(n, e, first, ply, last); let best = -MATE * 2; let bestMove = 0; const a0 = a; let c = 0; const s = board.side() > 0 ? 0 : 16384;
    for (let i = n; i < e; i++) {
      const m = pick(i, e); const quiet = !board.b[m >> 7 & 127] && !(m >> 14 & 7) && m >> 17 !== 2; if (!wide && !inCheck && best > -SURE && quiet && ((d < 4 && c > 4 + d * d * 2) || (d < 6 && stand + 110 * d + 60 < a && c))) continue; if (!wide && !inCheck && best > -SURE && V[i] < -4e8 && d < 5 && c > 1) continue; if (!board.make(m)) continue; c++;
      let v; if (c === 1) v = -look(d - 1, -z, -a, ply + 1, true, m); else { let r = quiet && !inCheck ? LESS[Math.min(63, d)][Math.min(63, c)] : 0; if (r) { if (wide) r--; if (V[i] > 2e8) r--; else if (past[s + (m & 16383)] < 0) r++; if (board.check()) r = 0; r = Math.max(0, Math.min(r, d - 2)); } v = -look(d - 1 - r, -a - 1, -a, ply + 1, true, m); if (!over && r && v > a) v = -look(d - 1, -a - 1, -a, ply + 1, true, m); if (!over && v > a && v < z) v = -look(d - 1, -z, -a, ply + 1, true, m); }
      board.undo(); if (over) { if (!ply && bestMove && best > a0) top = [bestMove, best]; return 0; }
      if (v > best) { best = v; bestMove = m; if (v > a) a = v; if (a >= z) { if (quiet) { if (killers[ply * 2] !== m) { killers[ply * 2 + 1] = killers[ply * 2]; killers[ply * 2] = m; } if (last) answers[last & 16383] = m; const g = Math.min(400, d * d); const x = s + (m & 16383); past[x] += g - (past[x] * g / 16384 | 0); for (let j = n; j < i; j++) { const o = L[j]; if (!board.b[o >> 7 & 127]) { const y = s + (o & 16383); past[y] -= g + (past[y] * g / 16384 | 0); } } } break; } }
    }
    if (!c) return inCheck ? -MATE + ply : 0; T.a[h] = ka; T.b[h] = kb; T.m[h] = bestMove; T.v[h] = best > SURE ? best + ply : best < -SURE ? best - ply : best; T.d[h] = d; T.k[h] = best <= a0 ? 2 : best >= z ? 1 : 0; return best;
  };
  const legal = board.legal(); if (!legal.length) return { move: 0, over: board.check() ? 'mate' : 'stalemate', value: board.check() ? -MATE : 0, depth: 0, nodes }; let top = null; let move = legal[0]; let value = 0; let done = 0;
  for (let d = 1; d <= depth; d++) {
    let w = d > 4 ? 30 : MATE * 2; let v = 0; let a = value - w; let z = value + w; top = null;
    for (;;) { over = false; until = Math.min(end, now() + slice); v = look(d, Math.max(-MATE * 2, a), Math.min(MATE * 2, z), 0, false, 0); if (over) { if (now() >= end) break; await rest(); continue; } if (v <= a && a > -MATE) { w *= 3; a = v - w; continue; } if (v >= z && z < MATE) { w *= 3; z = v + w; continue; } break; }
    const h = board.a() & (SIZE - 1); const m = !over && T.a[h] === board.a() && T.b[h] === board.z() ? T.m[h] : top ? top[0] : 0; if (m && legal.includes(m)) { move = m; if (!over) value = v; else if (top) value = top[1]; } if (over) break; done = d; if (legal.length === 1 || (Math.abs(v) > SURE && MATE - Math.abs(v) <= d) || now() > began + ms * 0.6) break; if (now() - began > slice) await rest();
  }
  return { move, value, depth: done, nodes, over: '' };
}
function fromFen(fen) {
  const [rows, turn = 'w', castles = '-', past = '-'] = String(fen).trim().split(/\s+/); const pieces = new Map(); const l = rows.split('/'); if (l.length !== 8) return null;
  for (let r = 0; r < 8; r++) { let f = 0; for (const c of l[r]) { if (/[1-8]/.test(c)) { f += Number(c); continue; } const k = LETTERS[c.toLowerCase()]; if (!k || f > 7) return null; pieces.set((7 - r) * 16 + f, c === c.toLowerCase() ? -k : k); f++; } if (f !== 8) return null; }
  return { pieces, white: turn !== 'b', rights: (castles.includes('K') ? 1 : 0) | (castles.includes('Q') ? 2 : 0) | (castles.includes('k') ? 4 : 0) | (castles.includes('q') ? 8 : 0), past: /^[a-h][36]$/.test(past) ? at(past) : -1 };
}
module.exports = { createBoard, search, count, fromFen, at, nameOf, NAMES, MATE, SURE, LETTERS };
