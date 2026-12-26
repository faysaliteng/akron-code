'use strict';
// A test must never write to the clipboard of the person at this computer: what they had copied would be gone. In a test
// run the stand-in's clipboard is therefore this one, in the memory of the process, and no tool of the system is started.

/** Started by `node --test`, in a sealed test home (test/helpers/seal-home.js, scripts/tauri/drive.js), or as an app that nobody sees. */
const testRun = (env = process.env) => Boolean(env.NODE_TEST_CONTEXT) || env.AKRON_TEST === '1' || env.AKRON_UNSEEN === '1';

const KINDS = [['text', 'text/plain'], ['html', 'text/html'], ['rtf', 'text/rtf'], ['image', 'image/png']];

function inMemory() {
  let now = {}; let find = '';
  const { nativeImage } = require('./native-image');
  const put = (d) => { now = {}; for (const [k] of KINDS) if (d[k] != null) now[k] = k === 'image' ? d[k] : String(d[k]); };
  const c = {
    exact: true, // electron/native-clipboard.js: what is read here is what is there, no pbcopy or other tool beside it
    readText: () => now.text || '', writeText: (text) => put({ text: text == null ? '' : text }),
    readHTML: () => now.html || '', writeHTML: (html) => put({ html }),
    readRTF: () => now.rtf || '', writeRTF: (rtf) => put({ rtf }),
    readImage: () => now.image || nativeImage.createEmpty(), writeImage: (image) => { if (image) put({ image }); },
    readBookmark: () => ({ title: '', url: now.text || '' }), writeBookmark: (_title, url) => put({ text: url }),
    readFindText: () => find, writeFindText: (t) => { find = String(t); },
    availableFormats: () => KINDS.filter(([k]) => now[k] != null).map(([, mime]) => mime), has: (f) => c.availableFormats().includes(f),
    read: () => '', readBuffer: () => Buffer.alloc(0), writeBuffer() {},
    write: (d) => put(d || {}), clear: () => put({}),
  };
  return c;
}

module.exports = { testRun, inMemory };
