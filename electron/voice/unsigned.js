'use strict';
/**
 * The Precise model has its weights with a sign (-128 to 127). Processors without VNNI (Intel before 2020 or so, AMD before Zen 4, Intel Macs) add pairs of such products in 16 bits, and there the sums run over: the
 * model writes nonsense on them, in every language (measured on 31 December 2026: 6 of 6 sentences lost, none after this). Counted from 0 to 255 instead, with the middle moved along, it is the same model number for
 * number, w - m = (w + 128) - (m + 128), and those processors add it right. The file keeps its size. It is done once, on such a processor only, before the model is read for the first time; every other processor, and
 * SwoopDive, read the file as well. SwoopDive does the same in Rust (tiny/crates/speech/src/unsigned.rs).
 */
const fs = require('fs'); const path = require('path');

/** Whether this processor adds signed weights wrongly. The app in Rust asks the processor (AKRON_VNNI, src-tauri/src/bridge.rs); where nobody asked it, it may be one of these, and the change is right on all of them. */
const needed = (arch = process.arch, env = process.env) => arch === 'x64' && env.AKRON_VNNI !== '1';

/** Every table with a sign in the model: ModelProto.graph (7), GraphProto.initializer (5), TensorProto: dims (1), data_type (2: 3 = with a sign, 2 = without), int32_data (5), raw_data (9). `bytes`: single bytes that get another value; `moved`: stretches in which every byte moves by 128. */
function plan(fd, size) {
  const buf = Buffer.alloc(1 << 16); let from = 0; let have = 0; let at = 0; const bytes = []; const moved = [];
  const byte = () => { if (at < from || at >= from + have) { from = at; have = fs.readSync(fd, buf, 0, buf.length, at); if (!have) throw new Error('it ends too early'); } return buf[at++ - from]; };
  const number = () => { let n = 0; for (let i = 0; i < 10; i++) { const b = byte(); n += (b & 127) * 2 ** (7 * i); if (b < 128) return n; } throw new Error('a number in it has no end'); };
  /** The next field until `end`: number, kind, where it begins, where its content begins and ends; for a plain number the number itself is `a`. */
  const field = (end) => { if (at >= end) return null; const start = at; const tag = number(); const n = Math.floor(tag / 8); const kind = tag % 8; if (kind === 0) { const a = number(); return { n, kind, start, a, b: at }; } const l = { 1: 8, 5: 4 }[kind] || (kind === 2 ? number() : -1); if (l < 0) throw new Error('it is not a model of this kind'); if (at + l > end) throw new Error('a length in it is wrong'); return { n, kind, start, a: at, b: at + l }; };
  for (let g; (g = field(size));) { if (g.kind === 0) continue; if (g.n !== 7 || g.kind !== 2) { at = g.b; continue; }
    for (let t; (t = field(g.b));) { if (t.kind === 0) continue; if (t.n !== 5 || t.kind !== 2) { at = t.b; continue; }
      let many = 1; let signed = -1; let found = null;
      for (let f; (f = field(t.b));) { if (f.n === 1 && f.kind === 0) many *= f.a; else if (f.n === 1 && f.kind === 2) while (at < f.b) many *= number(); else if (f.n === 2 && f.kind === 0 && f.a === 3) signed = f.b - 1; else if ((f.n === 5 || f.n === 9) && f.kind === 2) found = f; if (f.kind) at = f.b; }
      if (signed < 0) continue; if (!found) throw new Error('a table in it has no numbers'); if (found.b - found.a !== many) throw new Error('a table in it has another length');
      bytes.push([signed, 2]); if (found.n === 5) bytes.push([found.start, (9 << 3) | 2]); if (many) moved.push([found.a, found.b]);
    }
  }
  const order = (x, y) => x[0] - y[0]; return { bytes: bytes.sort(order), moved: moved.sort(order) };
}
/** The file with the change made, written beside it and put in its place when it is whole. */
function make(file, { bytes, moved }) {
  const fresh = file.replace(/\.[^.]*$/, `.${process.pid}.part`); let r = null; let w = null;
  try {
    r = fs.openSync(file, 'r'); w = fs.openSync(fresh, 'w', 0o600); const buf = Buffer.alloc(1 << 22); let i = 0; let j = 0;
    for (let at = 0, n; (n = fs.readSync(r, buf, 0, buf.length, at)); at += n) {
      const end = at + n; for (; i < bytes.length && bytes[i][0] < end; i++) buf[bytes[i][0] - at] = bytes[i][1];
      for (; j < moved.length && moved[j][0] < end; j++) { const [a, b] = moved[j]; for (let k = Math.max(a, at) - at, to = Math.min(b, end) - at; k < to; k++) buf[k] ^= 0x80; if (b > end) break; }
      for (let done = 0; done < n;) done += fs.writeSync(w, buf, done, n - done);
    }
    fs.fsyncSync(w); fs.closeSync(w); w = null; fs.closeSync(r); r = null; fs.renameSync(fresh, file);
  } catch (e) { for (const f of [r, w]) if (f !== null) try { fs.closeSync(f); } catch (_) {} fs.rmSync(fresh, { force: true }); throw e; }
}
function look(file) { const fd = fs.openSync(file, 'r'); try { return plan(fd, fs.fstatSync(fd).size); } finally { fs.closeSync(fd); } }
/** What a process left behind that was ended in the middle: such a piece is as large as the model. */
function tidy(file, older) { const dir = path.dirname(file); const start = `${path.basename(file).replace(/\.[^.]*$/, '')}.`; for (const f of fs.readdirSync(dir)) if (f.startsWith(start) && /^\d+\.part$/.test(f.slice(start.length))) try { if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs >= older) fs.rmSync(path.join(dir, f), { force: true }); } catch (_) {} }
/** Makes the file right for this processor, once. Another process may do the same at the same time: whoever is second finds it done. */
function ready(file, older = 300000) {
  const c = look(file); if (!c.bytes.length) return false; tidy(file, older);
  try { make(file, c); } catch (e) { let done = false; try { done = !look(file).bytes.length; } catch (_) {} if (!done) throw e; } return true;
}
/** The files of a model as they are given to the engine (lib/models.js); only the Precise one has such weights. */
function forThis(model, { arch, env } = {}) { const q = model && model.qwen3Asr; if (!q || !needed(arch, env)) return; for (const f of [q.encoder, q.decoder]) try { ready(f); } catch (e) { throw new Error(`The speech model could not be made ready for this processor: ${e.message}`); } }

module.exports = { forThis, needed, ready, tidy };
