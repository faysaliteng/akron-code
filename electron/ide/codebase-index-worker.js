'use strict';
// The code index engine's thread (re-hunt 41). Walking the project, chunking files, writing the
// SQLite index and ranking a search are synchronous and could take seconds on a large repository;
// here they never stall Electron's main process. codebase-index.js starts this worker and sends it
// one operation at a time per project; each runs to completion before the next message is read.
const { parentPort } = require('worker_threads');

let idx = null;
const ready = (async () => {
  idx = require('./codebase-index');
  await idx._engineReady();
})();

ready.then(
  () => parentPort.postMessage({ ready: true, ok: true }),
  (e) => parentPort.postMessage({ ready: true, ok: false, error: String((e && e.message) || e) }),
);

parentPort.on('message', async (m) => {
  if (!m || typeof m !== 'object' || !m.id) return;
  try {
    await ready;
    parentPort.postMessage({ id: m.id, ok: true, value: idx._engineRun(m.op, m.args) });
  } catch (e) {
    parentPort.postMessage({ id: m.id, ok: false, error: String((e && e.message) || e), code: e && e.code ? String(e.code) : undefined });
  }
});
