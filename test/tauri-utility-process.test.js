'use strict';
require('./helpers/seal-home');
// The Rust version starts the speech engine as a child of its own (electron/voice/voice-worker.js). What is sent to it and
// back has to arrive as Electron's utilityProcess hands it over: sound as a Float32Array, not as JSON.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SHIM = path.join(__dirname, '..', 'src-tauri', 'sidecar', 'electron-shim');

/** Only the part under test: misc.js as a whole wants the running shell. */
function utilityProcess() {
  const src = fs.readFileSync(path.join(SHIM, 'misc.js'), 'utf8');
  const from = src.indexOf('const utilityProcess = {'); const to = src.indexOf('\n};\n', from) + 4;
  assert.ok(from > 0 && to > from, 'utilityProcess is not where it was');
  return new Function('path', 'fork', 'EventEmitter', '__dirname', `${src.slice(from, to)}return utilityProcess;`)(path, require('node:child_process').fork, require('node:events'), SHIM);
}

test('sound, buffers and dates go to a child of the app and back as what they are', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-utility-')); const file = path.join(dir, 'child.js');
  fs.writeFileSync(file, `process.parentPort.on('message', ({ data: m }) => process.parentPort.postMessage({
    kind: m.samples && m.samples.constructor.name, n: m.samples && m.samples.length, date: m.at instanceof Date, bytes: Buffer.isBuffer(m.png) || m.png instanceof Uint8Array, back: m.samples }));`);
  const child = utilityProcess().fork(file, [], { stdio: 'ignore' });
  try {
    const got = await new Promise((done, bad) => {
      child.on('message', done); child.on('exit', (c) => bad(new Error(`the child ended (${c})`)));
      child.on('spawn', () => child.postMessage({ samples: Float32Array.from([0.25, -0.5, 1]), at: new Date(0), png: Buffer.from('png') }));
    });
    assert.deepStrictEqual([got.kind, got.n, got.date, got.bytes], ['Float32Array', 3, true, true]);
    assert.ok(got.back instanceof Float32Array); assert.deepStrictEqual([...got.back], [0.25, -0.5, 1]);
  } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});
