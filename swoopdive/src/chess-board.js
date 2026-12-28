'use strict';
/**
 * A chess board as it stands on the screen: which piece on which square, and where each square is. Read from the names that a program gives its squares ("white king, e1", "e4", "Knight f3, black"),
 * so no picture is guessed at. `createGame` follows a game from one look to the next: what was played in between, who may still castle, which positions stood there before.
 */
const { createBoard, at, nameOf, NAMES, LETTERS } = require('./chess');
const PIECE = /\b(white|black)\b[\s,'’]*(?:s\s+)?\b(pawn|knight|bishop|rook|queen|king)\b|\b(pawn|knight|bishop|rook|queen|king)\b[^a-z]*(?:[a-h][1-8][^a-z]*)?\b(white|black)\b/i; const SQUARE = /(?:^|[^a-z0-9])([a-h][1-8])(?![a-z0-9])/ig;

/** One name of the screen → { square, piece } or null. A line of moves ("e4 e5 Nf3") is no square: it has more than one. */
function readName(t) {
  const text = String(t || '').replace(/\s+/g, ' ').trim(); if (!text || text.length > 48) return null; const l = [...text.matchAll(SQUARE)].map((m) => m[1].toLowerCase()); if (l.length !== 1) return null; const p = PIECE.exec(text);
  if (!p) return /^\W*[a-h][1-8]\W*(?:\(?(?:empty|free|square)\)?|,? ?(?:light|dark|white|black) square)?\W*$/i.test(text) ? { square: l[0], piece: 0 } : null; const k = NAMES.indexOf((p[2] || p[3]).toLowerCase()); return { square: l[0], piece: /white/i.test(p[1] || p[4]) ? k : -k };
}
/** All the things on the screen → { pieces: Map(square number → piece), at: Map(square name → [x, y]) }, or null when there is no whole board. Points are those of the picture of `frame`. */
/**
 * Some programs (Chess of the Mac) give the places of their squares upside down: the files run to the right and the first row lies on top, which no board that is only turned round can look like.
 * What is meant lies as far from the middle of the part that holds the board, on the other side of it. False: it is such a board, and where that part is is not known.
 */
function upright(where, holds, frame, k) {
  const p = (n) => where.get(n); const [a1, h1, a8] = [p('a1'), p('h1'), p('a8')]; if (!a1 || !h1 || !a8 || (h1[0] > a1[0]) === (a1[1] > a8[1])) return true;
  const ys = [...where.values()].map((q) => q[1]); const xs = [...where.values()].map((q) => q[0]); const in1 = (b) => b.x <= Math.min(...xs) && b.x + b.w >= Math.max(...xs) && b.y <= Math.min(...ys) && b.y + b.h >= Math.max(...ys);
  const box = (holds || []).filter((n) => n && n.w > 0 && n.h > 0 && !/Window$/.test(n.role || '')).map((n) => ({ x: (n.x - (frame && frame.originX || 0)) * k, y: (n.y - (frame && frame.originY || 0)) * k, w: n.w * k, h: n.h * k })).filter(in1).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  if (!box) return false; for (const [n, q] of where) where.set(n, [q[0], Math.round(2 * box.y + box.h - q[1])]); return true;
}
function boardOn(elements, frame, holds = null) {
  const k = Number(frame && frame.scale) || 1; const pieces = new Map(); const where = new Map(); let two = false;
  for (const e of elements || []) {
    const n = e && e.frame && !e.off && !e.secure ? readName(e.label || e.value) : null; if (!n) continue; const x = (e.frame.x + e.frame.w / 2 - (frame.originX || 0)) * k; const y = (e.frame.y + e.frame.h / 2 - (frame.originY || 0)) * k; const s = at(n.square); const old = where.get(n.square);
    if (old && Math.hypot(old[0] - x, old[1] - y) > 12) { if (n.piece || pieces.get(s)) two = true; continue; } if (!old) where.set(n.square, [Math.round(x), Math.round(y)]); if (n.piece) { if (pieces.get(s) && pieces.get(s) !== n.piece) two = true; pieces.set(s, n.piece); }
  }
  if (two || where.size < 3) return null; const all = [...pieces.values()]; if (all.filter((p) => p === 6).length !== 1 || all.filter((p) => p === -6).length !== 1 || all.length > 32) return null;
  if (where.size < 64) { const f = evenly(where); if (!f) return null; for (let i = 0; i < 64; i++) { const name = nameOf((i >> 3) * 16 + (i & 7)); if (!where.has(name)) where.set(name, f(i & 7, i >> 3)); } } // only the pieces have names there: the free squares lie between them
  if (!upright(where, holds, frame, k)) return null; return { pieces, at: where };
}
/** Squares that lie evenly: from some of them, where the others are. Null when these do not. */
function evenly(where) {
  const l = [...where].map(([n, p]) => [n.charCodeAt(0) - 97, n.charCodeAt(1) - 49, p[0], p[1]]); const line = (i, j) => { const n = l.length; const a = l.reduce((s, q) => s + q[i], 0) / n; const b = l.reduce((s, q) => s + q[j], 0) / n; const d = l.reduce((s, q) => s + (q[i] - a) ** 2, 0); if (!d) return null; const m = l.reduce((s, q) => s + (q[i] - a) * (q[j] - b), 0) / d; return [m, b - m * a]; };
  const fx = line(0, 2); const fy = line(1, 3); if (!fx || !fy || Math.abs(fx[0]) < 8 || Math.abs(Math.abs(fx[0]) - Math.abs(fy[0])) > Math.abs(fx[0]) * 0.15) return null;
  if (l.some(([f, r, x, y]) => Math.abs(fx[0] * f + fx[1] - x) > Math.abs(fx[0]) * 0.2 || Math.abs(fy[0] * r + fy[1] - y) > Math.abs(fy[0]) * 0.2)) return null; return (f, r) => [Math.round(fx[0] * f + fx[1]), Math.round(fy[0] * r + fy[1])];
}
const same = (a, b) => a.size === b.size && [...a].every(([s, p]) => b.get(s) === p);
/** A position as the AI writes it down where the screen gives no names: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR". */
function readPlaces(t) { const rows = String(t || '').trim().split(/\s+/)[0].split('/'); if (rows.length !== 8) return null; const pieces = new Map(); for (let r = 0; r < 8; r++) { let f = 0; for (const c of rows[r]) { if (/[1-8]/.test(c)) { f += Number(c); continue; } const k = LETTERS[c.toLowerCase()]; if (!k || f > 7) return null; pieces.set((7 - r) * 16 + f, c === c.toLowerCase() ? -k : k); f++; } if (f !== 8) return null; } const all = [...pieces.values()]; return all.filter((p) => p === 6).length === 1 && all.filter((p) => p === -6).length === 1 ? pieces : null; }

const from = (m) => nameOf(m & 127); const to = (m) => nameOf(m >> 7 & 127); const becomes = (m) => NAMES[m >> 14 & 7] || '';
const sayMove = (m) => (m ? `${from(m)} to ${to(m)}${becomes(m) ? `, a ${becomes(m)}` : ''}` : '');

/** One game, followed. */
function createGame() {
  let board = null; let before = [];
  const mapOf = (b) => { const m = new Map(); for (let s = 0; s < 128; s++) if (!(s & 0x88) && b.b[s]) m.set(s, b.b[s]); return m; };
  /** Nobody has seen how it came to stand like this: whoever stands at home may still castle. */
  const fresh = (pieces, white) => { const h = (s, p) => pieces.get(at(s)) === p; const w = h('e1', 6); const z = h('e8', -6); return createBoard({ pieces, white, past: -1, rights: (w && h('h1', 4) ? 1 : 0) | (w && h('a1', 4) ? 2 : 0) | (z && h('h8', -4) ? 4 : 0) | (z && h('a8', -4) ? 8 : 0) }); };
  const play = (m) => { before.push(board.key()); board.make(m); };
  /** The one move that leads from the position known to this one, or 0. */
  const between = (pieces) => { for (const m of board.legal()) { board.make(m); const is = same(mapOf(board), pieces); board.undo(); if (is) return m; } return 0; };
  return {
    /** What stands there now, and whose turn it is. Follows on from what is known when one or two moves lead there; else it begins anew. → { on: does it go on from before, played: the moves in between } */
    sees(pieces, white) {
      if (board) {
        if (same(mapOf(board), pieces) && (board.side() > 0) === white) return { on: true, played: [] };
        const one = between(pieces); if (one) { board.make(one); const right = (board.side() > 0) === white; board.undo(); if (right) { play(one); return { on: true, played: [one] }; } }
        for (const m of board.legal()) { board.make(m); const n = (board.side() > 0) !== white ? between(pieces) : 0; board.undo(); if (n) { play(m); play(n); return { on: true, played: [m, n] }; } }
      }
      board = fresh(pieces, white); before = []; return { on: false, played: [] };
    },
    board: () => board, before: () => before, play, legal: () => board.legal(), pieces: () => mapOf(board),
    after(m) { board.make(m); const p = mapOf(board); board.undo(); return p; },
    /** Does this position follow from the one known by one move of the side whose turn it is? */
    answered: (pieces) => between(pieces),
    over() { if (board.bare()) return 'draw'; if (board.legal().length) return board.quiet() > 99 ? 'draw' : ''; return board.check() ? 'mate' : 'stalemate'; },
  };
}
module.exports = { readName, boardOn, readPlaces, createGame, sayMove, same, from, to, becomes };
