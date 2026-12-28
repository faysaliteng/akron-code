'use strict';
// The clipboard of macOS and Windows through the Rust library (src-tauri/native/src/areas/clipboard.rs), which only moves
// bytes. Here is what they mean: text, HTML, RTF and pictures, several of them in one copy, as Electron writes them.
// `open()` answers null where the library has no clipboard (Linux: src-tauri/src/ops/system/clipboard.rs).

const FORMS = {
  darwin: { text: 'public.utf8-plain-text', html: 'public.html', rtf: 'public.rtf', png: 'public.png' },
  win32: { text: 'CF_UNICODETEXT', html: 'HTML Format', rtf: 'Rich Text Format', png: 'PNG' },
};
const MIME = { text: 'text/plain', html: 'text/html', rtf: 'text/rtf', png: 'image/png' };
const UTF8 = '<meta charset="utf-8">'; // macOS: many programs take HTML without it for Latin

// ---- "HTML Format" of Windows: a head with byte positions in front of the page
function toCfHtml(html) {
  const pre = '<html><body>\r\n<!--StartFragment-->'; const post = '<!--EndFragment-->\r\n</body></html>';
  const head = (a, b, c, d) => `Version:0.9\r\nStartHTML:${a}\r\nEndHTML:${b}\r\nStartFragment:${c}\r\nEndFragment:${d}\r\n`;
  const n = (v) => String(v).padStart(10, '0');
  const start = head(n(0), n(0), n(0), n(0)).length;
  const from = start + pre.length; const to = from + Buffer.byteLength(html);
  return Buffer.from(`${head(n(start), n(to + post.length), n(from), n(to))}${pre}${html}${post}\0`, 'utf8');
}
function fromCfHtml(buf) {
  const head = buf.subarray(0, 400).toString('latin1');
  const at = (k) => { const m = head.match(new RegExp(`${k}:\\s*(-?\\d+)`)); return m ? Number(m[1]) : -1; };
  const [a, b] = at('StartFragment') >= 0 ? [at('StartFragment'), at('EndFragment')] : [at('StartHTML'), at('EndHTML')];
  if (a < 0 || b < a || b > buf.length) return '';
  return buf.subarray(a, b).toString('utf8');
}

// ---- pictures as Windows' own programs give and take them (a DIB: a BMP file without its first 14 bytes)
/** 24 bits, bottom row first, on white: programs that know transparency take the PNG beside it. */
function toDib({ width, height, rgba }) {
  const row = (width * 3 + 3) & ~3;
  const out = Buffer.alloc(40 + row * height);
  out.writeUInt32LE(40, 0); out.writeInt32LE(width, 4); out.writeInt32LE(height, 8); out.writeUInt16LE(1, 12); out.writeUInt16LE(24, 14); out.writeUInt32LE(row * height, 20);
  for (let y = 0; y < height; y++) {
    let o = 40 + (height - 1 - y) * row; let i = y * width * 4;
    for (let x = 0; x < width; x++, i += 4, o += 3) {
      const a = rgba[i + 3]; const over = (c) => (a === 255 ? c : Math.round((c * a + 255 * (255 - a)) / 255));
      out[o] = over(rgba[i + 2]); out[o + 1] = over(rgba[i + 1]); out[o + 2] = over(rgba[i]);
    }
  }
  return out;
}
/** 24 and 32 bits, with any masks; null for the old kinds with a palette, which nothing copies any more. */
function fromDib(b) {
  if (!b || b.length < 40) return null;
  const size = b.readUInt32LE(0); const width = b.readInt32LE(4); const tall = b.readInt32LE(8); const bits = b.readUInt16LE(14); const kind = b.readUInt32LE(16);
  const height = Math.abs(tall);
  if (size < 40 || width <= 0 || !height || width * height > 268435456 || ![24, 32].includes(bits) || ![0, 3, 6].includes(kind)) return null;
  let from = size + b.readUInt32LE(32) * 4;
  let masks = [0xff0000, 0xff00, 0xff, bits === 32 ? 0xff000000 : 0];
  if (kind !== 0) {
    if (size === 40) from += kind === 6 ? 16 : 12;
    if (b.length < 56) return null;
    masks = [40, 44, 48].map((o) => b.readUInt32LE(o)).concat(size >= 56 || kind === 6 ? b.readUInt32LE(52) : 0);
  }
  const row = ((width * bits + 31) >>> 5) * 4;
  if (b.length < from + row * height) return null;
  const parts = masks.map((m) => { if (!m) return null; const shift = Math.log2((m & -m) >>> 0); return { m, shift, most: (m >>> shift) >>> 0 }; });
  const rgba = Buffer.alloc(width * height * 4); let seen = false;
  for (let y = 0; y < height; y++) {
    let i = from + (tall > 0 ? height - 1 - y : y) * row; let o = y * width * 4;
    for (let x = 0; x < width; x++, o += 4, i += bits / 8) {
      const v = bits === 32 ? b.readUInt32LE(i) : b.readUIntLE(i, 3);
      for (let c = 0; c < 4; c++) { const p = parts[c]; rgba[o + c] = p ? Math.round((((v & p.m) >>> 0) >>> p.shift) * 255 / p.most) : (c === 3 ? 255 : 0); }
      if (rgba[o + 3]) seen = true;
    }
  }
  if (!seen) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255; // the fourth byte was never meant as transparency
  return { width, height, rgba };
}

const encode = {
  darwin: { text: (s) => Buffer.from(s, 'utf8'), html: (s) => Buffer.from(/^\s*<meta charset/i.test(s) ? s : UTF8 + s, 'utf8') },
  win32: { text: (s) => Buffer.from(`${s}\0`, 'utf16le'), html: toCfHtml },
};
const decode = {
  darwin: { text: (b) => b.toString('utf8'), html: (b) => { const s = b.toString('utf8'); return s.startsWith(UTF8) ? s.slice(UTF8.length) : s; } },
  win32: { text: (b) => { const s = b.toString('utf16le'); const end = s.indexOf('\0'); return end < 0 ? s : s.slice(0, end); }, html: fromCfHtml },
};

/** `board` (macOS): a pasteboard of that name instead of the one everybody uses. */
function open({ board, platform = process.platform, area = require('./index').area('clipboard') } = {}) {
  const forms = FORMS[platform];
  if (!area || !forms) return null;
  const where = board ? { board } : {};
  const get = (format) => { const b = area.callSync('get', { ...where, format }); return Buffer.isBuffer(b) ? b : null; };
  const formats = () => area.callSync('formats', where).formats;
  const text = (k) => { const b = get(forms[k]); return b ? (decode[platform][k] || ((x) => x.toString('latin1').replace(/\0+$/, '')))(b) : ''; };
  const set = (items) => { area.callSync('set', { ...where, items: items.map(([format, b]) => ({ format, length: b.length })) }, Buffer.concat(items.map(([, b]) => b))); };
  return {
    get, set, formats,
    text: () => text('text'), html: () => text('html'), rtf: () => text('rtf'),
    /** The picture as PNG, whatever form it was copied in; null when there is none. */
    png() {
      const own = get(forms.png);
      if (own) return own;
      if (platform === 'darwin') {
        const other = formats().find((f) => ['public.tiff', 'public.jpeg', 'com.compuserve.gif', 'com.microsoft.bmp', 'public.heic'].includes(f));
        return other ? area.callSync('toPng', {}, get(other)) : null;
      }
      const dib = fromDib(get('CF_DIBV5') || get('CF_DIB'));
      if (!dib) return null;
      const { PNG } = require('pngjs');
      const p = new PNG({ width: dib.width, height: dib.height }); dib.rgba.copy(p.data);
      return PNG.sync.write(p);
    },
    /** All given forms are one copy: a program that pastes takes the one it likes best. Nothing given: empties it. */
    write({ text: t, html, rtf, png } = {}) {
      const items = []; const enc = encode[platform];
      if (t != null) items.push([forms.text, enc.text(String(t))]);
      if (html != null) items.push([forms.html, enc.html(String(html))]);
      if (rtf != null) items.push([forms.rtf, Buffer.from(String(rtf), 'latin1')]);
      if (png && png.length) {
        items.push([forms.png, Buffer.from(png)]);
        if (platform === 'win32') { const p = require('pngjs').PNG.sync.read(Buffer.from(png)); items.push(['CF_DIB', toDib({ width: p.width, height: p.height, rgba: p.data })]); }
      }
      set(items);
    },
    mimes: () => {
      const have = new Set(formats());
      const picture = ['public.png', 'public.tiff', 'public.jpeg', 'PNG', 'CF_DIB', 'CF_DIBV5'].some((f) => have.has(f));
      return ['text', 'html', 'rtf'].filter((k) => have.has(forms[k])).map((k) => MIME[k]).concat(picture ? [MIME.png] : []);
    },
    release: () => { if (board && platform === 'darwin') area.callSync('release', where); },
  };
}

module.exports = { open, toCfHtml, fromCfHtml, toDib, fromDib };
