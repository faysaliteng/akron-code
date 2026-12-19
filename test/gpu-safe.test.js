'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron 1.7.0 opened a black window in a Windows 11 ARM VM (Red Hat VirtIO GPU
// DOD controller) until started with --disable-gpu. Safe mode is now automatic.
const test = require('node:test');
const assert = require('node:assert');
const { decide, isVirtualAdapter } = require('../electron/gpu-safe');

test('virtual and display-only adapters are recognised; real GPUs are not', () => {
  for (const a of ['Red Hat VirtIO GPU DOD controller', 'Microsoft Basic Display Adapter', 'VMware SVGA 3D', 'Parallels Display Adapter (WDDM)', 'Microsoft Hyper-V Video', 'VirtualBox Graphics Adapter (WDDM)', 'Red Hat QXL controller', 'Microsoft Remote Display Adapter']) {
    assert.ok(isVirtualAdapter(a), a);
  }
  for (const a of ['NVIDIA GeForce RTX 4070', 'Intel(R) Iris(R) Xe Graphics', 'AMD Radeon RX 7800 XT', 'Qualcomm(R) Adreno(TM) X1-85 GPU']) assert.ok(!isVirtualAdapter(a), a);
});

test('the Windows VM from the live test gets software rendering', () => {
  const v = decide({ platform: 'win32', adapters: ['Parallels Display Adapter (WDDM)', 'Red Hat VirtIO GPU DOD controller'] });
  assert.strictEqual(v.disable, true);
  assert.match(v.reason, /VirtIO/);
});

test('a real GPU keeps acceleration, even alongside a remote-display adapter', () => {
  assert.strictEqual(decide({ platform: 'win32', adapters: ['NVIDIA GeForce RTX 4070', 'Microsoft Remote Display Adapter'] }).disable, false);
  assert.strictEqual(decide({ platform: 'darwin' }).disable, false);
});

test('overrides and remembered crashes', () => {
  assert.strictEqual(decide({ platform: 'win32', adapters: ['Red Hat VirtIO GPU DOD controller'], env: { AKRON_FORCE_GPU: '1' } }).disable, false);
  assert.strictEqual(decide({ platform: 'darwin', env: { AKRON_DISABLE_GPU: '1' } }).disable, true);
  assert.strictEqual(decide({ platform: 'darwin', crashedBefore: true }).disable, true);
  assert.strictEqual(decide({ platform: 'linux', hasDri: false }).disable, true);
  assert.strictEqual(decide({ platform: 'linux', hasDri: true }).disable, false);
});
