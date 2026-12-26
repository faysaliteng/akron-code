require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// No test may write to the clipboard of the person at this computer (src-tauri/sidecar/electron-shim/test-clipboard.js).
// The system's tools are replaced before anything is loaded, so this file is harmless even when the guard is gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');

const started = [];
for (const k of ['spawnSync', 'execFileSync', 'spawn', 'execFile']) cp[k] = (cmd) => { started.push(`${k} ${cmd}`); return { status: 1, stdout: '' }; };
const { clipboard } = require('../src-tauri/sidecar/electron-shim/dialog-shell-clipboard');
const { nativeImage } = require('../src-tauri/sidecar/electron-shim/native-image');
const { testRun } = require('../src-tauri/sidecar/electron-shim/test-clipboard');

test('in a test the stand-in keeps its copies to itself and starts no tool', () => {
  const png = new (require('pngjs').PNG)({ width: 2, height: 1 }); png.data.fill(255);
  clipboard.writeText('alice'); const text = clipboard.readText();
  assert.deepEqual(started, []);
  assert.equal(text, 'alice');
  clipboard.writeHTML('<b>x</b>'); clipboard.writeRTF('{}'); clipboard.writeBookmark('t', 'https://example.com'); clipboard.clear();
  assert.equal(clipboard.readText(), ''); assert.deepEqual(clipboard.availableFormats(), []);
  clipboard.writeImage(nativeImage.createFromBuffer(require('pngjs').PNG.sync.write(png)));
  assert.deepEqual(clipboard.readImage().getSize(), { width: 2, height: 1 });
  clipboard.write({ text: 'bob', html: '<i>bob</i>' });
  assert.deepEqual([clipboard.readText(), clipboard.readHTML(), clipboard.availableFormats()], ['bob', '<i>bob</i>', ['text/plain', 'text/html']]);
  assert.deepEqual(started, []);
});

test('the app\'s copy and paste on top of it start none either, on any system, also when it is empty', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const c = require('../electron/native-clipboard').createNativeClipboard({ clipboardImpl: clipboard, spawnSyncImpl: (cmd) => { started.push(cmd); return { status: 1, stdout: '' }; }, platform });
    clipboard.clear(); assert.equal(c.readNativeClipboard(), '');
    const r = c.writeNativeClipboard(`you ${platform}`, '<b>you</b>', { detailed: true });
    assert.ok(r === true || r.ok, JSON.stringify(r));
    assert.equal(c.readNativeClipboard(), `you ${platform}`); assert.equal(clipboard.readHTML(), '<b>you</b>');
  }
  assert.deepEqual(started, []);
});

test('every kind of test run counts, the app of a person does not', () => {
  assert.ok(process.env.NODE_TEST_CONTEXT || process.env.AKRON_TEST === '1');
  for (const env of [{ NODE_TEST_CONTEXT: 'child-v8' }, { AKRON_TEST: '1' }, { AKRON_UNSEEN: '1' }]) assert.equal(testRun(env), true, JSON.stringify(env));
  assert.equal(testRun({ AKRON_TEST: '', PATH: '/usr/bin' }), false);
});
