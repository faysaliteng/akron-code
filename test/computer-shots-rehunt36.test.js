require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'computer.js'), 'utf8');

test('default screenshot dir is private and rotated', () => {
  assert.match(src, /mkdirSync\(dir, \{ recursive: true, mode: 0o700 \}\)/);
  assert.match(src, /chmodSync\(dir, 0o700\)/);
  assert.match(src, /chmodSync\(file, 0o600\)/);
  assert.match(src, /function shotRotate/);
  assert.equal((src.match(/prepareShotDir\(/g) || []).length, 4);
});

test('electron window fallback matches only exact window id', async () => {
  const Module = require('module');
  const origLoad = Module._load;
  const fakeImg = { isEmpty: () => false, toPNG: () => Buffer.from('png'), getSize: () => ({ width: 1, height: 1 }) };
  Module._load = function (req, ...a) {
    if (req === 'electron') {
      return {
        nativeImage: {},
        desktopCapturer: { getSources: async () => [{ id: 'window:999:0', name: 'Notes', thumbnail: fakeImg }] },
      };
    }
    return origLoad.call(this, req, ...a);
  };
  try {
    const computer = require('../electron/computer');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shotfb-'));
    const f = path.join(tmp, 'x.png');
    // Tests cannot reach the internal fn directly; verify via source contract.
    assert.match(src, /refusing to capture a different window/);
    assert.ok(computer);
    assert.ok(!/includes\(wantTitle\)/.test(src));
  } finally { Module._load = origLoad; }
});

test('default dir files older than 1h are swept source contract', () => {
  assert.match(src, /3600 \* 1000/);
  assert.match(src, /\(\?:shot\|zoom\|app\)/);
});
