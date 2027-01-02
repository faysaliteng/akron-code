#!/usr/bin/env node
// Says what font files tell about themselves: family, style, weight, maker's licence text, embedding bits.
//   node font-info.mjs <file> [<file> ...]
// Reads .ttf, .otf, .ttc, .woff and .woff2. Plain Node 18 or newer, no packages, no network.
// It reports; whether a file may be passed on is decided by the licence the brand holds.
import fs from 'node:fs';
import zlib from 'node:zlib';

/** { tag: Buffer } for the tables asked for, from any of the formats. */
function tables(b, want) {
  const sig = b.toString('latin1', 0, 4); const out = {};
  if (sig === 'wOFF') {
    for (let i = 0, p = 44; i < b.readUInt16BE(12); i++, p += 20) {
      const tag = b.toString('latin1', p, p + 4); if (!want.includes(tag)) continue;
      const [at, packed, full] = [4, 8, 12].map((o) => b.readUInt32BE(p + o));
      const part = b.subarray(at, at + packed); out[tag] = packed < full ? zlib.inflateSync(part) : part;
    }
  } else if (sig === 'wOF2') {
    const known = ('cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC '
      + 'JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill');
    let p = 48; let at = 0; const found = [];
    const size = () => { let n = 0; for (let i = 0; i < 5; i++) { const x = b[p++]; n = n * 128 + (x & 127); if (!(x & 128)) break; } return n; };
    for (let i = 0; i < b.readUInt16BE(12); i++) {
      const flags = b[p++]; let tag = known.slice((flags & 63) * 5, (flags & 63) * 5 + 4); // four letters and a space each
      if ((flags & 63) === 63) { tag = b.toString('latin1', p, p + 4); p += 4; }
      const version = flags >> 6; let length = size();
      if (tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0) length = size();
      found.push([tag, at, length]); at += length;
    }
    if (b.toString('latin1', 4, 8) === 'ttcf') throw new Error('a collection inside .woff2 is not read by this script');
    const data = zlib.brotliDecompressSync(b.subarray(p, p + b.readUInt32BE(20)));
    for (const [tag, from, length] of found) if (want.includes(tag)) out[tag] = data.subarray(from, from + length);
  } else {
    const start = sig === 'ttcf' ? b.readUInt32BE(12) : 0;
    if (!['\0\x01\0\0', 'OTTO', 'true', 'ttcf'].includes(sig)) throw new Error('is no font file this script knows');
    for (let i = 0, p = start + 12; i < b.readUInt16BE(start + 4); i++, p += 16) {
      const tag = b.toString('latin1', p, p + 4);
      if (want.includes(tag)) { const at = b.readUInt32BE(p + 8); out[tag] = b.subarray(at, at + b.readUInt32BE(p + 12)); }
    }
  }
  return out;
}

/** The name table as { id: text }, English first. */
function names(t) {
  const out = {}; const rank = {}; const base = t.readUInt16BE(4);
  for (let i = 0, p = 6; i < t.readUInt16BE(2); i++, p += 12) {
    const [platform, , language, id, length, at] = [0, 2, 4, 6, 8, 10].map((o) => t.readUInt16BE(p + o));
    const raw = Buffer.from(t.subarray(base + at, base + at + length));
    const value = platform === 1 ? raw.toString('latin1') : raw.subarray(0, raw.length & ~1).swap16().toString('utf16le');
    const r = platform === 3 && language === 0x409 ? 3 : platform === 0 ? 2 : platform === 1 && language === 0 ? 1 : 0;
    if (value.trim() && r >= (rank[id] ?? -1)) { out[id] = value.replace(/\s+/g, ' ').trim(); rank[id] = r; }
  }
  return out;
}

const cut = (s) => (s.length > 300 ? `${s.slice(0, 300)} ...` : s);
const args = process.argv.slice(2);
if (!args.length) { console.error('Use: node font-info.mjs <font file> [<font file> ...]'); process.exit(2); }
for (const file of args) {
  try {
    const t = tables(fs.readFileSync(file), ['name', 'OS/2', 'fvar']);
    const n = t.name ? names(t.name) : {}; const os2 = t['OS/2'];
    console.log(`${file}\n  family     ${n[16] || n[1] || 'not named'}, ${n[17] || n[2] || 'style not named'}${os2 ? `, weight ${os2.readUInt16BE(4)}` : ''}`);
    if (t.fvar) {
      const axes = [];
      for (let i = 0, p = t.fvar.readUInt16BE(4); i < t.fvar.readUInt16BE(8); i++, p += t.fvar.readUInt16BE(10)) axes.push(`${t.fvar.toString('latin1', p, p + 4)} ${t.fvar.readInt32BE(p + 4) / 65536} to ${t.fvar.readInt32BE(p + 12) / 65536}`);
      console.log(`  variable   ${axes.join(', ')}`);
    }
    console.log(`  copyright  ${cut(n[0] || 'nothing in the file')}\n  licence    ${cut(n[13] || 'nothing in the file')}${n[14] ? `\n  see        ${n[14]}` : ''}`);
    if (os2) {
      const bits = os2.readUInt16BE(8);
      console.log(`  embedding  ${bits & 2 ? 'restricted: not without the maker\'s permission' : bits & 4 ? 'for viewing and printing a document only' : bits & 8 ? 'in documents that may be edited' : 'no restriction set'} (fsType ${bits}; a hint, not a licence)`);
    }
  } catch (e) { console.log(`${file}\n  cannot be read: ${e.message}`); process.exitCode = 1; }
}
