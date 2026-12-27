'use strict';
// The wire format between the WebView, the Rust shell and the Node sidecar (docs/RUST-PORT.md, "The bridge").
// Electron's IPC uses the structured clone algorithm; JSON alone would turn a Buffer into {type,data:[...]},
// a Date into a string and drop Map/Set. Values that JSON cannot carry are written as tagged objects
// ({"\u0000t": kind, d: data}) and restored on the other side. Binary data travels as base64; in Node it comes
// back as a Buffer (which is a Uint8Array, as Electron's main process sees it), in the page as a Uint8Array. Any other
// typed array says its kind: the voice takes its sound only as a Float32Array.
const TAG = '\u0000t';
const hasBuffer = typeof Buffer !== 'undefined' && typeof Buffer.from === 'function';

function bytesToB64(u8) {
  if (hasBuffer) return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToBytes(b64) {
  if (hasBuffer) return Buffer.from(String(b64 || ''), 'base64');
  const s = atob(String(b64 || ''));
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
/** An ArrayBuffer of its own: a Buffer of Node may lie at any place in a larger one, and a Float32Array needs one that divides by 4. */
function b64ToBuffer(b64) { const u8 = b64ToBytes(b64); return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength); }
const VIEWS = Object.create(null);
for (const k of ['Int8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'DataView']) if (typeof globalThis[k] === 'function') VIEWS[k] = globalThis[k];
const viewName = (v) => Object.prototype.toString.call(v).slice(8, -1);

function toWire(v, depth = 0) {
  if (depth > 200) throw new Error('An object could not be cloned (nested too deeply).');
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : { [TAG]: 'num', d: String(v) };
  if (typeof v === 'bigint') return { [TAG]: 'big', d: String(v) };
  if (v === undefined) return { [TAG]: 'undef' };
  if (typeof v === 'function' || typeof v === 'symbol') return undefined;
  if (v instanceof Uint8Array) return { [TAG]: 'u8', d: bytesToB64(v) };
  if (typeof ArrayBuffer !== 'undefined' && v instanceof ArrayBuffer) return { [TAG]: 'ab', d: bytesToB64(new Uint8Array(v)) };
  if (ArrayBuffer.isView(v)) return { [TAG]: 'view', k: viewName(v), d: bytesToB64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
  if (v instanceof Date) return { [TAG]: 'date', d: v.getTime() };
  if (v instanceof RegExp) return { [TAG]: 're', d: v.source, f: v.flags };
  if (v instanceof Map) return { [TAG]: 'map', d: Array.from(v, ([k, x]) => [toWire(k, depth + 1), toWire(x, depth + 1)]) };
  if (v instanceof Set) return { [TAG]: 'set', d: Array.from(v, (x) => toWire(x, depth + 1)) };
  if (v instanceof Error) return { [TAG]: 'err', name: String(v.name || 'Error'), message: String(v.message || ''), stack: String(v.stack || ''), code: v.code };
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) { const x = toWire(v[i], depth + 1); out[i] = x === undefined ? null : x; }
    return out;
  }
  if (typeof v === 'object') {
    if (typeof v.toJSON === 'function' && Object.getPrototypeOf(v) !== Object.prototype) return toWire(v.toJSON(), depth + 1);
    const out = {};
    for (const k of Object.keys(v)) {
      const raw = v[k];
      if (raw === undefined) continue; // structured clone keeps it; every receiver here reads a missing key the same way
      const x = toWire(raw, depth + 1);
      if (x !== undefined) out[k] = x;
    }
    return out;
  }
  return undefined;
}

function fromWire(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(fromWire);
  if (Object.prototype.hasOwnProperty.call(v, TAG)) {
    switch (v[TAG]) {
      case 'u8': return b64ToBytes(v.d);
      case 'ab': return b64ToBuffer(v.d);
      case 'view': return VIEWS[v.k] ? new VIEWS[v.k](b64ToBuffer(v.d)) : b64ToBytes(v.d);
      case 'date': return new Date(v.d);
      case 're': return new RegExp(v.d, v.f);
      case 'map': return new Map(v.d.map(([k, x]) => [fromWire(k), fromWire(x)]));
      case 'set': return new Set(v.d.map(fromWire));
      case 'num': return Number(v.d);
      case 'big': return typeof BigInt === 'function' ? BigInt(v.d) : Number(v.d);
      case 'undef': return undefined;
      case 'err': { const e = new Error(v.message); e.name = v.name; if (v.stack) e.stack = v.stack; if (v.code !== undefined) e.code = v.code; return e; }
      default: return v;
    }
  }
  const out = {};
  for (const k of Object.keys(v)) out[k] = fromWire(v[k]);
  return out;
}

function encode(value) { return JSON.stringify(toWire(value) ?? null); }
function decode(str) { return fromWire(JSON.parse(String(str == null ? 'null' : str))); }

module.exports = { encode, decode, toWire, fromWire, TAG };
