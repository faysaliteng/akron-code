'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 46w: Akron bundles only its own or open-licensed fonts and icons. The app once
// shipped font files taken from another company's web app (its interface fonts and icon font);
// they were replaced by Inter (SIL OFL) and Lucide outline SVGs (ISC). This test fails if any
// font or asset under src/ or resources/ is named after, or carries metadata pointing at,
// another company again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const SCAN_DIRS = ['src', 'resources'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', 'vendor']);

// Other companies whose fonts or icons must never be bundled again.
const FOREIGN = /anthropic|claude|openai|chatgpt|cursor|(?:^|[^a-z])orca(?:[^a-z]|$)|windsurf|codeium/i;

const FONT_EXT = new Set(['.woff', '.woff2', '.ttf', '.otf', '.ttc', '.eot']);
const IMAGE_EXT = new Set(['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.icns', '.bmp']);

// Provider marks that label which provider's model is selected (open set from
// @lobehub/icons-static-svg, MIT; see src/components/ModelLogo.jsx). They identify a
// provider; they are not a copied interface font or icon set.
const ALLOWED_DIRS = [path.join('src', 'assets', 'brands') + path.sep];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

// ---- font metadata: every string of the OpenType 'name' table ----
function nameStrings(sfnt, offset, length) {
  const out = [];
  if (!sfnt || offset + 6 > sfnt.length) return out;
  const count = sfnt.readUInt16BE(offset + 2);
  const strBase = offset + sfnt.readUInt16BE(offset + 4);
  for (let i = 0; i < count; i++) {
    const r = offset + 6 + i * 12;
    if (r + 12 > offset + length || r + 12 > sfnt.length) break;
    const platform = sfnt.readUInt16BE(r);
    const len = sfnt.readUInt16BE(r + 8);
    const off = sfnt.readUInt16BE(r + 10);
    const bytes = sfnt.subarray(strBase + off, strBase + off + len);
    if (platform === 0 || platform === 3) {
      let s = '';
      for (let j = 0; j + 1 < bytes.length; j += 2) s += String.fromCharCode(bytes.readUInt16BE(j));
      out.push(s);
    } else {
      out.push(bytes.toString('latin1'));
    }
  }
  return out;
}

function sfntStrings(buf) {
  const tag = buf.toString('latin1', 0, 4);
  if (tag === 'ttcf') {
    const n = buf.readUInt32BE(8);
    const out = [];
    for (let i = 0; i < n; i++) out.push(...sfntStrings(buf.subarray(buf.readUInt32BE(12 + i * 4))));
    return out;
  }
  const numTables = buf.readUInt16BE(4);
  for (let i = 0; i < numTables; i++) {
    const r = 12 + i * 16;
    if (buf.toString('latin1', r, r + 4) === 'name') return nameStrings(buf, buf.readUInt32BE(r + 8), buf.readUInt32BE(r + 12));
  }
  return [];
}

function woffStrings(buf) {
  const out = [];
  const numTables = buf.readUInt16BE(12);
  for (let i = 0; i < numTables; i++) {
    const r = 44 + i * 20;
    if (buf.toString('latin1', r, r + 4) !== 'name') continue;
    const off = buf.readUInt32BE(r + 4);
    const compLen = buf.readUInt32BE(r + 8);
    const origLen = buf.readUInt32BE(r + 12);
    let data = buf.subarray(off, off + compLen);
    if (compLen < origLen) data = zlib.inflateSync(data);
    out.push(...nameStrings(data, 0, data.length));
  }
  const metaOff = buf.readUInt32BE(24);
  const metaLen = buf.readUInt32BE(28);
  if (metaOff && metaLen) out.push(zlib.inflateSync(buf.subarray(metaOff, metaOff + metaLen)).toString('utf8'));
  return out;
}

const WOFF2_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

function woff2Strings(buf) {
  const numTables = buf.readUInt16BE(12);
  const flavor = buf.toString('latin1', 4, 8);
  const totalCompressed = buf.readUInt32BE(20);
  let p = 48;
  const base128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) { const b = buf[p++]; v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; }
    throw new Error('bad UIntBase128');
  };
  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[p++];
    let tag = WOFF2_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 0x3f) { tag = buf.toString('latin1', p, p + 4); p += 4; }
    const origLength = base128();
    const version = flags >> 6;
    const transformed = (tag === 'glyf' || tag === 'loca') ? version === 0 : version !== 0;
    const length = transformed ? base128() : origLength;
    tables.push({ tag, length });
  }
  if (flavor === 'ttcf') {
    // Collection directory: skip it (version, numFonts, then per font a table index list).
    p += 4;
    const read255 = () => {
      const c = buf[p++];
      if (c === 253) { const v = buf.readUInt16BE(p); p += 2; return v; }
      if (c === 255) return buf[p++] + 253;
      if (c === 254) return buf[p++] + 506;
      return c;
    };
    const numFonts = read255();
    for (let f = 0; f < numFonts; f++) { const n = read255(); p += 4; for (let k = 0; k < n; k++) read255(); }
  }
  const data = zlib.brotliDecompressSync(buf.subarray(p, p + totalCompressed));
  const out = [];
  let off = 0;
  for (const t of tables) {
    if (t.tag === 'name') out.push(...nameStrings(data, off, t.length));
    off += t.length;
  }
  const metaOff = buf.readUInt32BE(28);
  const metaLen = buf.readUInt32BE(32);
  if (metaOff && metaLen) out.push(zlib.brotliDecompressSync(buf.subarray(metaOff, metaOff + metaLen)).toString('utf8'));
  return out;
}

function fontStrings(buf) {
  const sig = buf.toString('latin1', 0, 4);
  if (sig === 'wOF2') return woff2Strings(buf);
  if (sig === 'wOFF') return woffStrings(buf);
  if (sig === '\x00\x01\x00\x00' || sig === 'OTTO' || sig === 'true' || sig === 'ttcf') return sfntStrings(buf);
  return [buf.toString('latin1')]; // .eot and anything unknown: the raw bytes, names are plain text there
}

// ---- image metadata ----
function svgStrings(text) {
  const out = [];
  for (const re of [/<!--([\s\S]*?)-->/g, /<title[^>]*>([\s\S]*?)<\/title>/gi, /<desc[^>]*>([\s\S]*?)<\/desc>/gi, /<metadata[^>]*>([\s\S]*?)<\/metadata>/gi, /\b(?:id|class|inkscape:label|sodipodi:docname|data-name)="([^"]*)"/g]) {
    for (const m of text.matchAll(re)) out.push(m[1]);
  }
  return out;
}

function pngStrings(buf) {
  const out = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'tEXt' || type === 'iTXt') out.push(data.toString('latin1'));
    if (type === 'zTXt') {
      const z = data.indexOf(0);
      out.push(data.toString('latin1', 0, z));
      try { out.push(zlib.inflateSync(data.subarray(z + 2)).toString('latin1')); } catch (_) { /* unreadable chunk */ }
    }
    if (type === 'eXIf') out.push(data.toString('latin1'));
    if (type === 'IEND') break;
    p += 12 + len;
  }
  return out;
}

function jpegStrings(buf) {
  const out = [];
  let p = 2;
  while (p + 4 <= buf.length && buf[p] === 0xff) {
    const marker = buf[p + 1];
    if (marker === 0xda || marker === 0xd9) break; // image data starts / end
    const len = buf.readUInt16BE(p + 2);
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) out.push(buf.toString('latin1', p + 4, p + 2 + len));
    p += 2 + len;
  }
  return out;
}

function webpStrings(buf) {
  const out = [];
  let p = 12;
  while (p + 8 <= buf.length) {
    const type = buf.toString('latin1', p, p + 4);
    const len = buf.readUInt32LE(p + 4);
    if (type === 'EXIF' || type === 'XMP ') out.push(buf.toString('latin1', p + 8, p + 8 + len));
    p += 8 + len + (len & 1);
  }
  return out;
}

function imageStrings(file, buf) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.svg') return svgStrings(buf.toString('utf8'));
  if (ext === '.png') return pngStrings(buf);
  if (ext === '.jpg' || ext === '.jpeg') return jpegStrings(buf);
  if (ext === '.webp') return webpStrings(buf);
  return [];
}

function findForeign() {
  const hits = [];
  let fonts = 0;
  let images = 0;
  for (const dir of SCAN_DIRS) {
    for (const abs of walk(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, abs);
      const ext = path.extname(abs).toLowerCase();
      const isFont = FONT_EXT.has(ext);
      if (!isFont && !IMAGE_EXT.has(ext)) continue;
      if (ALLOWED_DIRS.some((d) => rel.startsWith(d))) continue;
      if (isFont) fonts++; else images++;
      if (FOREIGN.test(path.basename(abs))) { hits.push(`${rel} (file name)`); continue; }
      const buf = fs.readFileSync(abs);
      let strings;
      try { strings = isFont ? fontStrings(buf) : imageStrings(abs, buf); } catch (e) { hits.push(`${rel} (unreadable ${isFont ? 'font' : 'image'}: ${e.message})`); continue; }
      const bad = strings.find((s) => FOREIGN.test(s));
      if (bad) hits.push(`${rel} (metadata: ${JSON.stringify(bad.slice(0, 80))})`);
    }
  }
  return { hits, fonts, images };
}

test('no font or image under src/ or resources/ points to another company', () => {
  const { hits, fonts, images } = findForeign();
  assert.deepEqual(hits, []);
  assert.ok(fonts >= 2, `expected the bundled Inter fonts, saw ${fonts} font files`);
  assert.ok(images >= 100, `expected the icon SVGs, saw ${images} image files`);
});

test('the font check reads font names (a font named after another company is caught)', () => {
  // A minimal sfnt with only a 'name' table holding one Windows (UTF-16BE) family name.
  const family = Buffer.from('Anthropicons', 'utf16le').swap16();
  const name = Buffer.alloc(6 + 12 + family.length);
  name.writeUInt16BE(0, 0); name.writeUInt16BE(1, 2); name.writeUInt16BE(18, 4);
  name.writeUInt16BE(3, 6); name.writeUInt16BE(1, 8); name.writeUInt16BE(0x409, 10); name.writeUInt16BE(1, 12);
  name.writeUInt16BE(family.length, 14); name.writeUInt16BE(0, 16);
  family.copy(name, 18);
  const head = Buffer.alloc(12 + 16);
  head.writeUInt32BE(0x00010000, 0); head.writeUInt16BE(1, 4);
  head.write('name', 12, 'latin1'); head.writeUInt32BE(28, 20); head.writeUInt32BE(name.length, 24);
  const sfnt = Buffer.concat([head, name]);
  assert.deepEqual(fontStrings(sfnt), ['Anthropicons']);
  assert.ok(FOREIGN.test(fontStrings(sfnt)[0]));
});

test('the bundled Inter fonts are read and carry their own names and licence', () => {
  const dir = path.join(ROOT, 'src', 'assets', 'fonts', 'inter');
  for (const f of ['InterVariable.woff2', 'InterVariable-Italic.woff2']) {
    const names = fontStrings(fs.readFileSync(path.join(dir, f)));
    assert.ok(names.some((s) => /^Inter/.test(s)), `${f} names: ${names.slice(0, 4).join(' | ')}`);
  }
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE.txt'), 'utf8'), /SIL Open Font License/);
});

test('every icon name maps to a bundled SVG, and the icon set ships its licence', () => {
  const icons = require('../src/icons.json');
  const dir = path.join(ROOT, 'src', 'assets', 'icons-svg');
  const missing = Object.entries(icons).filter(([, f]) => !fs.existsSync(path.join(dir, `${f}.svg`)));
  assert.deepEqual(missing, []);
  assert.ok(Object.keys(icons).length >= 150, 'icon names kept');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.svg'))) {
    const svg = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.match(svg, /viewBox="0 0 24 24"/, `${f} is on the 24 px grid`);
    assert.match(svg, /stroke="currentColor"/, `${f} draws in currentColor`);
  }
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /ISC License/);
  const iconJsx = fs.readFileSync(path.join(ROOT, 'src', 'components', 'Icon.jsx'), 'utf8');
  assert.match(iconJsx, /import\.meta\.glob\('\.\.\/assets\/icons-svg\/\*\.svg'/);
  assert.doesNotMatch(iconJsx, /fromCodePoint/);
});

test('no stylesheet declares a font named after another company', () => {
  const css = require('./helpers/app-css').readAppCss();
  for (const m of css.matchAll(/font-family:\s*([^;}]+)/g)) assert.doesNotMatch(m[1], FOREIGN, m[0]);
  assert.match(css, /font-family: 'Inter';\s*\n\s*src: url\('\.\.\/assets\/fonts\/inter\/InterVariable\.woff2'\)/);
});

module.exports = { fontStrings, FOREIGN };
