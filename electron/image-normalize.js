'use strict';
// Hunt 53: Anthropic accepts image/jpeg, image/png, image/gif and image/webp of at most 5 MB each.
// pickFiles attached bmp/avif/ico/tiff with their own media type and anything up to 8 MB (10.7 MB of
// base64), so the provider rejected the request, and kept rejecting it on every later turn of the chat
// because the picture stayed in the history. Pictures are normalised when they are attached: an
// unsupported type is re-encoded as PNG, a big one is re-encoded (JPEG q85 for photos) and downscaled
// until it fits. The decoder (Electron's nativeImage) is injected so the logic runs in tests without it.

const PROVIDER_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const MAX_BASE64_BYTES = Math.floor(4.5 * 1024 * 1024); // under Anthropic's 5 MB with room for the request
const JPEG_QUALITY = 85;
const MIN_SIDE = 64;

function base64Length(bytes) { return Math.ceil(bytes / 3) * 4; }
function fits(buf) { return Buffer.isBuffer(buf) && buf.length > 0 && base64Length(buf.length) <= MAX_BASE64_BYTES; }
function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

/**
 * { ok: true, buffer, mime, converted, resized } or { ok: false, error }.
 * `nativeImage` is Electron's, or any object with createFromBuffer(buf) → image { isEmpty(), getSize(),
 * toPNG(), toJPEG(quality), resize({ width, height, quality }) }.
 */
function normalizeImageForProviders(buffer, mime, nativeImage) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { ok: false, error: 'the image file is empty' };
  const type = String(mime || '').toLowerCase().trim();
  if (PROVIDER_MIMES.has(type) && fits(buffer)) return { ok: true, buffer, mime: type, converted: false, resized: false };
  const why = PROVIDER_MIMES.has(type)
    ? `${mb(buffer.length)} is over the model's limit (${mb(MAX_BASE64_BYTES)} once base64-encoded)`
    : `${type || 'this image type'} is not accepted by the model (jpeg, png, gif or webp)`;
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return { ok: false, error: `${why}; it could not be converted here. Save it as PNG or JPEG and attach that.` };
  let img;
  try { img = nativeImage.createFromBuffer(buffer); } catch (_) { img = null; }
  if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return { ok: false, error: `${why}, and it could not be decoded for conversion on this system. Save it as PNG or JPEG and attach that.` };
  let cur = img;
  let resized = false;
  for (let step = 0; step < 12; step++) {
    let png = null;
    try { png = cur.toPNG(); } catch (_) {}
    if (fits(png)) return { ok: true, buffer: png, mime: 'image/png', converted: true, resized };
    let jpg = null;
    try { jpg = cur.toJPEG(JPEG_QUALITY); } catch (_) {}
    if (fits(jpg)) return { ok: true, buffer: jpg, mime: 'image/jpeg', converted: true, resized };
    let size = null;
    try { size = cur.getSize(); } catch (_) {}
    const w = size && Number(size.width) || 0;
    const h = size && Number(size.height) || 0;
    if (w < MIN_SIDE * 1.5 || h < MIN_SIDE * 1.5) break;
    try { cur = cur.resize({ width: Math.max(MIN_SIDE, Math.round(w * 0.7)), height: Math.max(MIN_SIDE, Math.round(h * 0.7)), quality: 'good' }); } catch (_) { break; }
    if (!cur || (typeof cur.isEmpty === 'function' && cur.isEmpty())) break;
    resized = true;
  }
  return { ok: false, error: `${why}, and it was still too big after re-encoding and downscaling. Crop it or save a smaller copy and attach that.` };
}

module.exports = { normalizeImageForProviders, PROVIDER_MIMES, MAX_BASE64_BYTES, base64Length };
