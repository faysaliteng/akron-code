'use strict';
// The data folder of somebody who has used the Electron version, from saved records; that version itself is never started.
// Its page storage is a real one of a made-up user (test/fixtures/old-page-storage.json). What a test needs besides is
// added here the way Chromium does it: a batch at the end of LevelDB's log. (LevelDB, doc/log_format.md, write_batch.cc.)
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BLOCK = 32768;
const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; return c >>> 0; }); // CRC-32C
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); c = (c ^ 0xffffffff) >>> 0; return ((((c >>> 15) | (c << 17)) >>> 0) + 0xa282ead8) >>> 0; };
const varint = (n) => { const out = []; for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128); out.push(n); return Buffer.from(out); };
const long = (b) => Buffer.concat([varint(b.length), b]);
/** A text as Chromium keeps it: 1 and Latin-1 where that is enough, else 0 and UTF-16. */
const text = (s) => (/^[\u0000-\u00ff]*$/.test(s) ? Buffer.concat([Buffer.from([1]), Buffer.from(s, 'latin1')]) : Buffer.concat([Buffer.from([0]), Buffer.from(s, 'utf16le')]));

/** One record, in as many pieces as the blocks of the log ask for. */
function record(at, body) {
  const out = []; let first = true;
  do {
    let room = BLOCK - (at % BLOCK);
    if (room < 7) { out.push(Buffer.alloc(room)); at += room; room = BLOCK; }
    const part = body.subarray(0, room - 7); body = body.subarray(part.length);
    const type = Buffer.from([body.length ? (first ? 2 : 3) : (first ? 1 : 4)]);
    const head = Buffer.alloc(6); head.writeUInt32LE(crc(Buffer.concat([type, part])), 0); head.writeUInt16LE(part.length, 4);
    out.push(head, type, part); at += 7 + part.length; first = false;
  } while (body.length);
  return Buffer.concat(out);
}

/** Fills `userData` and returns it. `starts`: one object per start of the old version, { key: text, or null for deleted }. */
function profile(userData, starts = [], { origin = 'file://' } = {}) {
  const dir = path.join(userData, 'Local Storage', 'leveldb'); fs.mkdirSync(dir, { recursive: true });
  const { files } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'old-page-storage.json'), 'utf8'));
  for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), zlib.gunzipSync(Buffer.from(b, 'base64')));
  const log = path.join(dir, Object.keys(files).filter((n) => n.endsWith('.log')).pop());
  let seq = 10_000_000;
  for (const items of starts) {
    const ops = Object.entries(items).map(([k, v]) => { const key = long(Buffer.concat([Buffer.from(`_${origin}\0`, 'latin1'), text(k)])); return v === null ? Buffer.concat([Buffer.from([0]), key]) : Buffer.concat([Buffer.from([1]), key, long(text(v))]); });
    const head = Buffer.alloc(12); head.writeBigUInt64LE(BigInt(seq), 0); head.writeUInt32LE(ops.length, 8); seq += ops.length;
    fs.appendFileSync(log, record(fs.statSync(log).size, Buffer.concat([head, ...ops])));
  }
  return userData;
}

module.exports = { profile };
