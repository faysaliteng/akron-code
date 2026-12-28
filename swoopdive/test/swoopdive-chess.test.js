'use strict';
require('./helpers/seal');
const { test } = require('node:test'); const assert = require('node:assert');
const { createBoard, search, count, fromFen, at } = require('../src/chess'); const { readName, boardOn, readPlaces, createGame, sayMove } = require('../src/chess-board');
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR'; const say = ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
/** The board as the Mac's own chess names it, seen from the side of the white pieces a little from above. */
const screen = (pieces, { only = false, turned = false } = {}) => { const out = []; for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) { const s = r * 16 + f; const n = String.fromCharCode(97 + f) + (r + 1); const p = pieces.get(s); if (only && !p) continue; const x = turned ? 7 - f : f; const y = turned ? r : 7 - r; out.push({ kind: 'button', label: p ? `${p > 0 ? 'white' : 'black'} ${say[Math.abs(p)]}, ${n}` : n, frame: { x: 100 + x * 50, y: 80 + y * 50, w: 50, h: 50 } }); } return out; };
const FRAME = { scale: 1, originX: 0, originY: 0 };

test('chess: every rule is right, as the known numbers of games show', () => {
  assert.strictEqual(count(createBoard(fromFen(`${START} w KQkq -`)), 4), 197281); assert.strictEqual(count(createBoard(fromFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq -')), 3), 97862);
  assert.strictEqual(count(createBoard(fromFen('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - -')), 4), 43238); assert.strictEqual(count(createBoard(fromFen('rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ -')), 3), 62379);
});

test('chess: it finds a mate, takes what is given and gives nothing away', async () => {
  const best = async (fen, ms = 400) => sayMove((await search(createBoard(fromFen(fen)), { ms })).move);
  assert.strictEqual(await best('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - -'), 'd1 to d8'); assert.strictEqual(await best('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq -'), 'h5 to f7'); assert.strictEqual(await best('4k3/8/8/3q4/4P3/8/8/4K3 w - -'), 'e4 to d5');
  assert.strictEqual((await search(createBoard(fromFen('7k/5Q2/6K1/8/8/8/8/8 b - -')), { ms: 50 })).over, 'stalemate'); assert.strictEqual((await search(createBoard(fromFen('6k1/6Q1/6K1/8/8/8/8/8 b - -')), { ms: 50 })).over, 'mate');
});

test('chess: the names of squares are read in several ways, and lists of moves are none', () => {
  assert.deepStrictEqual(readName('white king, e1'), { square: 'e1', piece: 6 }); assert.deepStrictEqual(readName('f1'), { square: 'f1', piece: 0 }); assert.deepStrictEqual(readName('Black Knight on f6'), { square: 'f6', piece: -2 }); assert.deepStrictEqual(readName('E4, pawn, white'), { square: 'e4', piece: 1 }); assert.deepStrictEqual(readName('d5 (empty)'), { square: 'd5', piece: 0 });
  for (const t of ['Move 1: pawn E 2 to E 4.. pawn E 7 to E 5..', 'e4 e5', '1. e4', 'Game 2 | White to Move', 'B2B sales', 'a1 steak sauce', '']) assert.strictEqual(readName(t), null, t);
});

test('chess: a whole board is found on the screen, also turned round and when only the pieces have names; half a board is none', () => {
  const p = fromFen(START).pieces; const b = boardOn([...screen(p), { kind: 'text', label: 'Move 1: pawn E 2 to E 4..', frame: { x: 700, y: 90, w: 200, h: 14 } }], FRAME); assert.strictEqual(b.pieces.size, 32); assert.deepStrictEqual(b.at.get('e2'), [325, 405]); assert.deepStrictEqual(b.at.get('e4'), [325, 305]);
  /* Chess of the Mac gives the places upside down: the first row on top, the files to the right. They are turned over in the part that holds the board. */
  const over = screen(p).map((e) => ({ ...e, frame: { ...e.frame, y: 600 - e.frame.y - e.frame.h } })); const holds = [{ role: 'AXWindow', x: 0, y: 0, w: 900, h: 640 }, { role: 'AXGroup', x: 0, y: 40, w: 620, h: 520 }, { role: 'AXGroup', x: 620, y: 40, w: 280, h: 600 }]; const u = boardOn(over, FRAME, holds); assert.deepStrictEqual([u.at.get('e2'), u.at.get('a8'), u.at.get('e4')], [b.at.get('e2'), b.at.get('a8'), b.at.get('e4')]); assert.strictEqual(boardOn(over, FRAME, []), null, 'where the board lies is not guessed');
  const t = boardOn(screen(p, { only: true, turned: true }), FRAME); assert.deepStrictEqual(t.at.get('e4'), [275, 255]); assert.strictEqual(t.pieces.get(at('e8')), -6);
  assert.strictEqual(boardOn(screen(p).filter((e) => !/king/.test(e.label)), FRAME), null); assert.strictEqual(boardOn([...screen(p), ...screen(p).map((e) => ({ ...e, frame: { ...e.frame, x: e.frame.x + 500 } }))], FRAME), null, 'two boards: which one is meant is not guessed'); assert.strictEqual(boardOn([], FRAME), null);
});

test('chess: a game is followed: castling, a pawn taken in passing, and what stood there before', () => {
  const g = createGame(); const put = (l) => new Map(l.split(' ').map((x) => { const k = 'pnbrqk'.indexOf(x[0].toLowerCase()) + 1; return [at(x.slice(1)), x[0] === x[0].toLowerCase() ? -k : k]; }));
  assert.strictEqual(g.sees(put('Ke1 Rh1 Pe5 ke8 pd7'), false).on, false); const seen = g.sees(put('Ke1 Rh1 Pe5 ke8 pd5'), true); assert.deepStrictEqual([seen.on, seen.played.map(sayMove)], [true, ['d7 to d5']]);
  const l = g.legal().map(sayMove); assert.ok(l.includes('e5 to d6') && l.includes('e1 to g1')); const m = g.legal().find((x) => sayMove(x) === 'e1 to g1'); const after = g.after(m); assert.strictEqual(after.get(at('f1')), 4); assert.strictEqual(after.get(at('g1')), 6); g.play(m); assert.ok(g.answered(put('Kg1 Rf1 Pe5 ke7 pd5'))); assert.strictEqual(g.answered(put('Kg1 Rf1 Pe5 ke6 pd5')), 0);
  g.sees(put('Kg1 Rf1 Pe5 ke7 pd5'), true); assert.ok(!g.legal().map(sayMove).includes('e5 to d6'), 'only at once'); assert.strictEqual(g.over(), ''); assert.strictEqual(g.sees(put('Kh8 kh6 qg7'), true).on, false); assert.strictEqual(g.over(), 'mate');
  assert.strictEqual(readPlaces(START).size, 32); assert.strictEqual(readPlaces('8/8/8'), null);
});

/* The whole way: the AI writes one line, and the hands play on the board of a made-up window against somebody who answers. */
const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const put = (l) => new Map(l.split(' ').map((x) => { const p = 'pnbrqk'.indexOf(x[0].toLowerCase()) + 1; return [at(x.slice(1)), x[0] === x[0].toLowerCase() ? -p : p]; }));
/** `by`: how a piece is moved there; `late`: how long the other side thinks; `odd`: a board that nobody can have played stands there after the first move. */
function match(start, { by = 'drag', late = 40, odd = false, names = true, white = true, stuck = false } = {}) {
  const pieces = start instanceof Map ? start : fromFen(start).pieces; const g = { board: createBoard({ pieces, white: true, past: -1, rights: 0 }), moves: [], hold: null }; const where = (s) => [150 + (white ? s & 7 : 7 - (s & 7)) * 60, 100 + (white ? 7 - (s >> 4) : s >> 4) * 44]; const all = Array.from({ length: 64 }, (_, i) => (i >> 3) * 16 + (i & 7));
  const draw = () => [T('A game', 700, 40), B('New game', 760, 460), ...all.map((s) => { const p = g.board.b[s]; const n = String.fromCharCode(97 + (s & 7)) + ((s >> 4) + 1); return names ? B(p ? `${p > 0 ? 'white' : 'black'} ${say[Math.abs(p)]}, ${n}` : n, ...where(s)) : null; }).filter(Boolean)]; const w = k.screen(draw());
  const squareAt = (x, y) => all.find((s) => { const q = where(s); return Math.abs(q[0] - x) < 30 && Math.abs(q[1] - y) < 22; }); const answer = () => { const l = g.board.legal(); if (l.length) { g.board.make(l[(g.moves.length * 7) % l.length]); w.set(draw()); } };
  const go = (a, b) => { const m = g.board.legal().find((x) => (x & 127) === a && (x >> 7 & 127) === b); if (!m || stuck) return; g.board.make(m); g.moves.push(sayMove(m)); if (odd) { for (const n of ['h5', 'h6', 'h7']) g.board.b[at(n)] = 5; w.set(draw()); return; } w.set(draw()); setTimeout(answer, late); };
  return { w, g, go, squareAt, by, draw };
}
const run = async (o, answers) => { const f = k.claude(answers); const d = k.claudeDriver(f, o.w.tools); const r = await d.run({ task: 'play chess against the computer and win', model: 'opus' }); if (o.w.tools.stop) await o.w.tools.stop(); await sleep(10); return { r, f }; };
const wire = (o) => { let first = null; o.w.onDid = (kind, hit, e) => { const s = o.squareAt(e.x, e.y); if (kind === 'drag') { if (o.by === 'drag') o.go(s, o.squareAt(e.x2 != null ? e.x2 : e.toX, e.y2 != null ? e.y2 : e.toY)); return; } if (kind !== 'click' || o.by !== 'click' || s === undefined) return; if (first === null) first = s; else { const f = first; first = null; o.go(f, s); } }; return o; };
const END = 'stop | the game is over\n';

test('chess on the screen: one line, and the hands play the game to its end, each piece dragged by hand', async () => {
  const o = wire(match('7k/8/8/8/8/8/R7/1R4K1 w - -')); const { f } = await run(o, ['chess white\n', END, END]); assert.match(f.asked[1], /Checkmate: white has won/, f.asked[1].slice(0, 600)); assert.ok(o.g.moves.length >= 1 && o.g.moves.length < 12, String(o.g.moves)); assert.strictEqual(o.w.did.filter((d) => d[0] === 'drag').length, o.g.moves.length); assert.match(f.asked[1], /Played: white /);
});

test('chess on the screen: a board that wants two clicks gets them, and the board may stand turned round', async () => {
  const o = wire(match('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - -', { by: 'click', white: false })); const { f } = await run(o, ['chess white 1\n', END, END]); assert.deepStrictEqual(o.g.moves, ['d1 to d8']); assert.match(f.asked[1], /Checkmate: white has won/);
});

test('chess on the screen: black waits for the first move of white', async () => {
  const o = wire(match(START, { white: false })); setTimeout(() => { o.g.board.make(o.g.board.legal().find((m) => sayMove(m) === 'f2 to f3')); o.w.set(o.draw()); }, 500); const { f } = await run(o, ['chess black 1\n', END, END]); assert.strictEqual(o.g.moves.length, 1); assert.match(o.g.moves[0], /^[a-h][78] to /); assert.match(f.asked[1], /Done, and the other side has answered\. Played: white f2 to f3; black /);
});

test('chess on the screen: when the pieces do not move, or the board stands as nobody can have played it, it stops and says so', async () => {
  let o = wire(match('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - -', { stuck: true })); let x = await run(o, ['chess white\n', END, END]); assert.match(x.f.asked[1], /the piece does not move from d1 to d8, neither dragged nor with two clicks/); assert.strictEqual(o.w.did.filter((d) => d[0] === 'drag').length, 1);
  o = wire(match('k7/pppp4/8/8/8/8/PPPPQPPP/4K3 w - -', { odd: true })); x = await run(o, ['chess white\n', END, END]); assert.match(x.f.asked[1], /now the board stands another way/); assert.strictEqual(o.g.moves.length, 1);
  o = wire(match('4k3/pppp4/8/8/8/8/PPPPQPPP/4K3 w - -')); x = await run(o, ['chess white\n', END, END]); assert.match(x.f.asked[1], /it is black's turn, not white's/); assert.strictEqual(o.g.moves.length, 0);
});

test('chess on the screen: without names of squares the AI says how it stands, and one move is made from that', async () => {
  const o = wire(match('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - -', { names: false })); const { f } = await run(o, ['chess white\n', 'chess white 6k1/5ppp/8/8/8/8/5PPP/3R2K1 120 78 600 430\n', 'chess white 6k1/5ppp\n', END, END]);
  assert.match(f.asked[1], /no chess board stands on the screen whose squares have names/); assert.deepStrictEqual(o.g.moves, ['d1 to d8']); assert.match(f.asked[2], /d1 to d8 was dragged/); assert.match(f.asked[3], /that is no position/);
});
