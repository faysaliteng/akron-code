'use strict';
// Electron's clipboard. macOS and Windows: the Rust library, at once (electron/native/clipboard.js). Linux: the shell has
// it (src-tauri/src/ops/system/clipboard.rs) and answers later, so a read there is `await refresh()` and then the call
// (electron/native-clipboard.js does that). Without either, the tools of ../../dialog-shell-clipboard.js stay.
const { nativeImage } = require('../../native-image');
const { testRun } = require('../../test-clipboard');

const FRESH_MS = 1500; // Linux: how long an answer counts as "what is on the clipboard"

const pngOf = (img) => (img && typeof img.toPNG === 'function' && !(img.isEmpty && img.isEmpty()) ? img.toPNG() : null);
const forms = (d = {}) => ({ text: d.text, html: d.html, rtf: d.rtf, png: d.image ? pngOf(d.image) : null });

function direct(own) {
  return {
    exact: true,
    readText: () => own.text(), readHTML: () => own.html(), readRTF: () => own.rtf(),
    readImage: () => { const png = own.png(); return png ? nativeImage.createFromBuffer(png) : nativeImage.createEmpty(); },
    writeText: (t) => own.write({ text: t == null ? '' : t }), writeHTML: (html) => own.write({ html }), writeRTF: (rtf) => own.write({ rtf }),
    writeImage: (img) => { const png = pngOf(img); if (png) own.write({ png }); },
    write: (d) => own.write(forms(d)),
    clear: () => own.write({}),
    availableFormats: () => own.mimes(), has: (f) => own.mimes().includes(f) || own.formats().includes(f),
    read: (f) => { const b = own.get(f); return b ? b.toString('utf8') : ''; }, readBuffer: (f) => own.get(f) || Buffer.alloc(0), writeBuffer: (f, b) => own.set([[f, Buffer.from(b)]]),
  };
}

function later(area) {
  let now = { at: 0 }; let last = Promise.resolve();
  const have = () => (Date.now() - now.at < FRESH_MS ? now : {});
  const put = ({ text, html, png }) => {
    now = { at: Date.now(), text: text == null ? '' : String(text), html: html == null ? '' : String(html), png: png || null };
    last = area.call('clipWrite', { ...(text == null ? {} : { text: String(text) }), ...(html == null ? {} : { html: String(html) }), ...(png ? { png: png.toString('base64') } : {}) });
    last.catch((e) => { now = { at: 0 }; console.warn(`[tauri-bridge] clipboard: ${e.message}`); });
  };
  return {
    exact: true,
    refresh: async () => { const v = (await area.call('clipRead')) || {}; now = { at: Date.now(), text: v.text || '', html: v.html || '', png: v.png ? Buffer.from(v.png, 'base64') : null }; },
    written: () => last,
    readText: () => have().text || '', readHTML: () => have().html || '',
    readImage: () => (have().png ? nativeImage.createFromBuffer(have().png) : nativeImage.createEmpty()),
    writeText: (t) => put({ text: t == null ? '' : t }), writeHTML: (html) => put({ html }),
    writeImage: (img) => { const png = pngOf(img); if (png) put({ png }); },
    write: (d) => put(forms(d)), clear: () => put({}),
    availableFormats: () => [['text', 'text/plain'], ['html', 'text/html'], ['png', 'image/png']].filter(([k]) => have()[k]).map(([, m]) => m),
  };
}

/**
 * In a test run `clipboard` is already the one in memory (../../test-clipboard.js). macOS can give a test a pasteboard of
 * its own; Windows and Linux have one clipboard only, so there the real one is used on GitHub's machines alone.
 */
function install(clipboard, area, { platform = process.platform, test = testRun(), github = Boolean(process.env.GITHUB_ACTIONS) } = {}) {
  if (test && platform !== 'darwin' && !github) return clipboard;
  if (platform === 'linux') return Object.assign(clipboard, later(area));
  let own = null;
  try { own = require('../../../../../electron/native/clipboard').open({ platform, board: test && platform === 'darwin' && !github ? `akron-test-${process.pid}` : undefined }); } catch (e) { console.warn(`[tauri-bridge] clipboard: ${e.message}`); }
  return own ? Object.assign(clipboard, direct(own)) : clipboard;
}

module.exports = { install };
