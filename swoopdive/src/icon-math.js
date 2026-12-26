'use strict';
/**
 * The one sum the recogniser of icons spends its time on, out[o][j] += w[o][k] * x[k][j], four numbers at a time. It is a WebAssembly function of a
 * few lines, put together here byte by byte so that nothing has to be compiled or installed; every Node this package runs on has it. Without it
 * icons.js does the same sum in plain JavaScript, only slower.
 *
 *   for each o:  for k = 0, 4, 8 ... :  for j over a row, four at a time:
 *     out[j] += w[k] * x[k][j] + w[k+1] * x[k+1][j] + w[k+2] * x[k+2][j] + w[k+3] * x[k+3][j]
 */
const num = (n) => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return o; }; // unsigned LEB128
const int = (n) => { const o = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { o.push(b); return o; } o.push(b | 128); } }; // signed
const part = (id, bytes) => [id, ...num(bytes.length), ...bytes];
function bytes() {
  const I32 = 0x7f; const V128 = 0x7b; const NOTHING = 0x40; // parameters: 0 w, 1 x, 2 out, 3 how many o, 4 how many k, 5 bytes in a row; then our own
  const [W, X, OUT, TO, K, ROW, k, j, p, p1, p2, p3, a, a1, a2, a3] = Array.from({ length: 16 }, (_, i) => i);
  const get = (i) => [0x20, i]; const set = (i) => [0x21, i]; const c = (n) => [0x41, ...int(n)]; const add = [0x6a]; const less = [0x48]; const loop = (...b) => [0x03, NOTHING, ...b.flat(), 0x0b]; const again = [0x0d, 0]; const plus = (i, ...b) => [...get(i), ...b.flat(), ...add, ...set(i)];
  const simd = (n) => [0xfd, ...num(n)]; const load = [...simd(0), 2, 0]; const store = [...simd(11), 2, 0]; const splat = (o) => [...simd(9), 2, o]; const vadd = simd(228); const vmul = simd(230);
  const term = (v, q) => [...get(v), ...get(q), ...get(j), ...add, ...load, ...vmul, ...vadd];
  const body = [
    ...loop( // o
      get(X), set(p), c(0), set(k),
      loop( // k
        get(W), splat(0), set(a), get(W), splat(4), set(a1), get(W), splat(8), set(a2), get(W), splat(12), set(a3), get(p), get(ROW), add, set(p1), get(p1), get(ROW), add, set(p2), get(p2), get(ROW), add, set(p3), c(0), set(j),
        loop( // j
          get(OUT), get(j), add, get(OUT), get(j), add, load, term(a, p), term(a1, p1), term(a2, p2), term(a3, p3), store,
          plus(j, c(16)), get(j), get(ROW), less, again),
        get(p3), get(ROW), add, set(p), plus(W, c(16)), plus(k, c(4)), get(k), get(K), less, again),
      plus(OUT, get(ROW)), plus(TO, c(-1)), get(TO), again),
  ];
  const code = [2, 6, I32, 4, V128, ...body, 0x0b];
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...part(1, [1, 0x60, 6, ...Array(6).fill(I32), 0]), ...part(2, [1, 1, 0x65, 1, 0x6d, 2, 0, 1]), ...part(3, [1, 0]), ...part(7, [1, 1, 0x66, 0, 0]), ...part(10, [1, ...num(code.length), ...code])]);
}
/** `{ floats, sum }`: the numbers it works on, and the sum (places counted in numbers, not bytes); null where there is no WebAssembly with vectors. */
function createSums(size) {
  try {
    const memory = new WebAssembly.Memory({ initial: Math.ceil(size * 4 / 65536) }); const { f } = new WebAssembly.Instance(new WebAssembly.Module(bytes()), { e: { m: memory } }).exports;
    return { floats: new Float32Array(memory.buffer), sum: (w, x, out, to, k, row) => f(w * 4, x * 4, out * 4, to, k, row * 4) };
  } catch (_) { return null; }
}
module.exports = { createSums };
