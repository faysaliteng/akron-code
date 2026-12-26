'use strict';
/**
 * Unpacks the named files of a .tar.bz2 in a thread of its own. Written here because the tar of older Windows versions
 * has no bzip2; the archive's SHA-256 has been checked before. Nothing but the names asked for is ever written.
 */
const fs = require('fs');
const path = require('path');

/** A bzip2 file as pieces of output. */
function* bunzip(fd) {
  const buf = Buffer.alloc(1 << 20); let have = 0; let p = 0; let bits = 0; let n = 0; // `n` waiting bits, in `bits`
  const byte = () => { if (p === have) { have = fs.readSync(fd, buf, 0, buf.length, null); p = 0; if (!have) throw new Error('The file ends too early.'); } return buf[p++]; };
  const take = (k) => { while (n < k) { bits = ((bits << 8) | byte()) >>> 0; n += 8; } n -= k; const v = (bits >>> n) & ((1 << k) - 1); bits &= (1 << n) - 1; return v; }; // k ≤ 24
  const bad = () => { throw new Error('The file is damaged.'); };
  if (take(8) !== 0x42 || take(8) !== 0x5a || take(8) !== 0x68) bad();
  const size = (take(8) - 48) * 100000; if (!(size >= 100000 && size <= 900000)) bad();
  const tt = new Uint32Array(size); const sel = new Uint8Array(32768);
  for (;;) {
    const m1 = take(24); const m2 = take(24);
    if (m1 === 0x177245 && m2 === 0x385090) return; // the end; the sums are not needed after the SHA-256
    if (m1 !== 0x314159 || m2 !== 0x265359) bad();
    take(16); take(16); if (take(1)) bad(); const start = take(24);
    const map = take(16); const seq = []; for (let i = 0; i < 16; i++) if (map & (0x8000 >> i)) { const w = take(16); for (let j = 0; j < 16; j++) if (w & (0x8000 >> j)) seq.push(i * 16 + j); }
    if (!seq.length) bad();
    const groups = take(3); const count = take(15); if (groups < 2 || groups > 6 || !count) bad();
    const order = [0, 1, 2, 3, 4, 5]; for (let i = 0; i < count; i++) { let j = 0; while (take(1)) if (++j >= groups) bad(); const v = order[j]; for (; j; j--) order[j] = order[j - 1]; order[0] = v; sel[i] = v; }
    const kinds = seq.length + 2; const tables = [];
    for (let g = 0; g < groups; g++) {
      const lens = new Uint8Array(kinds); let l = take(5); for (let i = 0; i < kinds; i++) { while (take(1)) l += take(1) ? -1 : 1; if (l < 1 || l > 20) bad(); lens[i] = l; }
      const limit = new Int32Array(22).fill(-1); const base = new Int32Array(22); const perm = new Uint16Array(kinds); let code = 0; let k = 0; let min = 20;
      for (let len = 1; len <= 20; len++) { const from = k; for (let i = 0; i < kinds; i++) if (lens[i] === len) perm[k++] = i; if (k > from && len < min) min = len; base[len] = code - from; code += k - from; limit[len] = k > from ? code - 1 : -1; code <<= 1; }
      tables.push({ limit, base, perm, min });
    }
    const mtf = Uint8Array.from(seq); const freq = new Uint32Array(257); let len = 0; let run = 0; let add = 1; let gi = 0; let left = 0; let t = null; const eob = kinds - 1;
    for (;;) {
      if (!left) { if (gi >= count) bad(); t = tables[sel[gi++]]; left = 50; }
      left--;
      let l = t.min; let v = take(l); while (v > t.limit[l]) { if (++l > 20) bad(); v = (v << 1) | take(1); }
      const s = t.perm[v - t.base[l]];
      if (s < 2) { run += add << s; add <<= 1; if (run > size) bad(); continue; }
      if (run) { const c = mtf[0]; if (len + run > size) bad(); freq[c + 1] += run; tt.fill(c, len, len + run); len += run; run = 0; add = 1; }
      if (s === eob) break;
      const i = s - 1; if (i >= mtf.length) bad(); const c = mtf[i]; mtf.copyWithin(1, 0, i); mtf[0] = c; if (len >= size) bad(); freq[c + 1]++; tt[len++] = c;
    }
    if (start >= len) bad();
    for (let i = 1; i < 257; i++) freq[i] += freq[i - 1];
    for (let i = 0; i < len; i++) tt[freq[tt[i] & 0xff]++] |= i << 8;
    // Undo the transform, then the runs of equal bytes.
    let out = Buffer.allocUnsafe(1 << 20); let o = 0; let q = tt[start] >>> 8; let last = -1; let same = 0;
    for (let i = 0; i < len; i++) {
      const e = tt[q]; const c = e & 0xff; q = e >>> 8;
      if (same === 4) { for (let r = 0; r < c; r++) { out[o++] = last; if (o === out.length) { yield out; out = Buffer.allocUnsafe(1 << 20); o = 0; } } same = 0; last = -1; continue; }
      if (c === last) same++; else { last = c; same = 1; }
      out[o++] = c; if (o === out.length) { yield out; out = Buffer.allocUnsafe(1 << 20); o = 0; }
    }
    if (o) yield out.subarray(0, o);
  }
}
/** `files`: { 'path in the archive': bytes }. They land in `dir` by their path below the archive's own top folder. */
function untar({ archive, dir, files, step = () => {} }) {
  const fd = fs.openSync(archive, 'r'); const found = new Set(); let to = null; let left = 0; let pad = 0; let head = Buffer.alloc(0); let seen = 0;
  try {
    for (const piece of bunzip(fd)) {
      let i = 0;
      while (i < piece.length) {
        if (left) { const k = Math.min(left, piece.length - i); if (to) fs.writeSync(to, piece, i, k); left -= k; i += k; seen += to ? k : 0; if (!left && to) { fs.closeSync(to); to = null; step(seen); if (found.size === Object.keys(files).length) return; } continue; }
        if (pad) { const k = Math.min(pad, piece.length - i); pad -= k; i += k; continue; }
        const k = Math.min(512 - head.length, piece.length - i); head = Buffer.concat([head, piece.subarray(i, i + k)]); i += k; if (head.length < 512) continue;
        const h = head; head = Buffer.alloc(0); const text = (a, b) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
        if (!h[0]) continue;
        const name = `${text(345, 500) ? `${text(345, 500)}/` : ''}${text(0, 100)}`.replace(/^\.\//, ''); left = parseInt(text(124, 136).trim() || '0', 8); if (!Number.isFinite(left) || left < 0) throw new Error('The file is damaged.');
        pad = (512 - (left % 512)) % 512; const kind = h[156];
        if ((kind === 48 || kind === 0) && Object.prototype.hasOwnProperty.call(files, name)) {
          if (files[name] !== left) throw new Error('A file in the download has another size than expected.');
          const at = path.join(dir, ...name.split('/').slice(1)); fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 }); to = fs.openSync(at, 'w', 0o600); found.add(name);
        }
      }
      if (to) step(seen);
    }
  } finally { if (to) fs.closeSync(to); fs.closeSync(fd); }
  if (found.size !== Object.keys(files).length) throw new Error('A file is missing in the download.');
}
module.exports = { untar, bunzip };

const { isMainThread, parentPort, workerData } = require('worker_threads');
if (!isMainThread && parentPort && workerData && workerData.swoopdiveUnpack) {
  let told = 0; untar({ ...workerData.swoopdiveUnpack, step: (n) => { if (Date.now() - told > 200) { told = Date.now(); parentPort.postMessage({ done: n }); } } }); parentPort.postMessage({ ok: true });
}
