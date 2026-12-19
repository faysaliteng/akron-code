'use strict';
// nativeImage in plain Node: PNG and JPEG in (pngjs / jpeg-js, both already app dependencies), an RGBA bitmap
// in the middle, PNG / JPEG / data URL out; resize (bilinear) and crop. Enough for the back end's uses
// (screenshots, tray and dock icons, clipboard images, image normalising). Other formats come back empty.
const fs = require('fs');

let PNG = null; let jpeg = null;
function png() { if (!PNG) PNG = require('pngjs').PNG; return PNG; }
function jpg() { if (!jpeg) jpeg = require('jpeg-js'); return jpeg; }

function sniff(buf) {
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpeg';
  return '';
}

class NativeImage {
  constructor(bitmap = null, width = 0, height = 0, encoded = null) {
    this._rgba = bitmap; // Buffer RGBA, decoded lazily from _png when needed
    this._w = width; this._h = height;
    this._png = encoded && encoded.kind === 'png' ? encoded.buf : null;
    this._template = false;
  }
  static _fromBuffer(buf) {
    const kind = sniff(buf);
    try {
      if (kind === 'png') {
        // Width/height from the IHDR chunk; pixels are decoded only if something needs them.
        const w = buf.readUInt32BE(16); const h = buf.readUInt32BE(20);
        return new NativeImage(null, w, h, { kind: 'png', buf: Buffer.from(buf) });
      }
      if (kind === 'jpeg') {
        const d = jpg().decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
        return new NativeImage(Buffer.from(d.data), d.width, d.height);
      }
    } catch (_) {}
    return new NativeImage();
  }
  _bitmap() {
    if (!this._rgba && this._png) {
      const d = png().sync.read(this._png);
      this._rgba = d.data; this._w = d.width; this._h = d.height;
    }
    return this._rgba;
  }
  isEmpty() { return !(this._w > 0 && this._h > 0); }
  getSize() { return { width: this._w, height: this._h }; }
  getAspectRatio() { return this._h ? this._w / this._h : 1; }
  getScaleFactors() { return [1]; }
  isTemplateImage() { return this._template; }
  setTemplateImage(v) { this._template = !!v; }
  toPNG() {
    if (this.isEmpty()) return Buffer.alloc(0);
    if (this._png) return Buffer.from(this._png);
    const P = png();
    const img = new P({ width: this._w, height: this._h });
    this._bitmap().copy(img.data);
    this._png = P.sync.write(img);
    return Buffer.from(this._png);
  }
  toJPEG(quality = 90) {
    if (this.isEmpty()) return Buffer.alloc(0);
    return Buffer.from(jpg().encode({ data: this._bitmap(), width: this._w, height: this._h }, Math.max(1, Math.min(100, Number(quality) || 90))).data);
  }
  toBitmap() {
    // Electron gives BGRA on little-endian machines.
    const src = this._bitmap(); if (!src) return Buffer.alloc(0);
    const out = Buffer.from(src);
    for (let i = 0; i < out.length; i += 4) { const r = out[i]; out[i] = out[i + 2]; out[i + 2] = r; }
    return out;
  }
  getBitmap() { return this.toBitmap(); }
  toDataURL() { return this.isEmpty() ? 'data:image/png;base64,' : 'data:image/png;base64,' + this.toPNG().toString('base64'); }
  crop(r = {}) {
    if (this.isEmpty()) return new NativeImage();
    const x = Math.max(0, Math.floor(r.x || 0)); const y = Math.max(0, Math.floor(r.y || 0));
    const w = Math.max(0, Math.min(this._w - x, Math.floor(r.width || 0))); const h = Math.max(0, Math.min(this._h - y, Math.floor(r.height || 0)));
    if (!w || !h) return new NativeImage();
    const src = this._bitmap(); const out = Buffer.alloc(w * h * 4);
    for (let row = 0; row < h; row++) src.copy(out, row * w * 4, ((y + row) * this._w + x) * 4, ((y + row) * this._w + x + w) * 4);
    return new NativeImage(out, w, h);
  }
  resize(o = {}) {
    if (this.isEmpty()) return new NativeImage();
    let w = Math.floor(o.width || 0); let h = Math.floor(o.height || 0);
    if (!w && !h) return this;
    if (!w) w = Math.max(1, Math.round(this._w * h / this._h));
    if (!h) h = Math.max(1, Math.round(this._h * w / this._w));
    const src = this._bitmap(); const out = Buffer.alloc(w * h * 4);
    const sx = this._w / w; const sy = this._h / h;
    for (let j = 0; j < h; j++) {
      const fy = Math.min(this._h - 1, Math.max(0, (j + 0.5) * sy - 0.5)); const y0 = Math.floor(fy); const y1 = Math.min(this._h - 1, y0 + 1); const dy = fy - y0;
      for (let i = 0; i < w; i++) {
        const fx = Math.min(this._w - 1, Math.max(0, (i + 0.5) * sx - 0.5)); const x0 = Math.floor(fx); const x1 = Math.min(this._w - 1, x0 + 1); const dx = fx - x0;
        const o4 = (j * w + i) * 4;
        for (let c = 0; c < 4; c++) {
          const a = src[(y0 * this._w + x0) * 4 + c]; const b = src[(y0 * this._w + x1) * 4 + c];
          const d = src[(y1 * this._w + x0) * 4 + c]; const e = src[(y1 * this._w + x1) * 4 + c];
          out[o4 + c] = Math.round((a * (1 - dx) + b * dx) * (1 - dy) + (d * (1 - dx) + e * dx) * dy);
        }
      }
    }
    return new NativeImage(out, w, h);
  }
  addRepresentation() {}
}

const nativeImage = {
  createEmpty: () => new NativeImage(),
  createFromPath: (p) => {
    try {
      const img = NativeImage._fromBuffer(fs.readFileSync(String(p)));
      if (/Template(@\dx)?\.png$/.test(String(p))) img._template = true; // macOS template images, as Electron reads the name
      return img;
    } catch (_) { return new NativeImage(); }
  },
  createFromBuffer: (buf, o = {}) => {
    if (!buf || !buf.length) return new NativeImage();
    const b = Buffer.from(buf);
    if (sniff(b)) return NativeImage._fromBuffer(b);
    if (o.width && o.height && b.length === o.width * o.height * 4) { // raw BGRA, as Electron takes it
      const out = Buffer.from(b); for (let i = 0; i < out.length; i += 4) { const r = out[i]; out[i] = out[i + 2]; out[i + 2] = r; }
      return new NativeImage(out, o.width, o.height);
    }
    return new NativeImage();
  },
  createFromBitmap: (buf, o = {}) => nativeImage.createFromBuffer(buf, o),
  createFromDataURL: (u) => {
    const m = String(u || '').match(/^data:[^;,]*(;base64)?,(.*)$/s);
    if (!m) return new NativeImage();
    const buf = m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8');
    return NativeImage._fromBuffer(buf);
  },
  createFromNamedImage: () => new NativeImage(),
  createThumbnailFromPath: (p, size) => Promise.resolve(nativeImage.createFromPath(p).resize(size || {})),
};

module.exports = { nativeImage, NativeImage };
