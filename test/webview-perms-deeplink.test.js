'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const winSec = require('../electron/window-security');

function fakeSession() {
  const s = { on: {}, ons: {} };
  s.setPermissionRequestHandler = (h) => { s.req = h; };
  s.setPermissionCheckHandler = (h) => { s.chk = h; };
  s.setDevicePermissionHandler = (h) => { s.dev = h; };
  s.on = (k, h) => { s.ons[k] = h; };
  return s;
}

test('webview partitions deny powerful permissions, allow only harmless ones', () => {
  const s = fakeSession();
  assert.equal(winSec.guardSessionPermissions(s), true);
  for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'hid', 'serial', 'usb']) {
    let got = null; s.req(null, p, (v) => { got = v; }, {});
    assert.equal(got, false, p);
    assert.equal(s.chk(null, p, 'https://x.test'), false, p);
  }
  for (const p of ['clipboard-sanitized-write', 'fullscreen']) {
    let got = null; s.req(null, p, (v) => { got = v; }, {});
    assert.equal(got, true, p);
    assert.equal(s.chk(null, p, 'https://x.test'), true, p);
  }
  assert.equal(s.dev({}), false);
  for (const k of ['select-hid-device', 'select-serial-port', 'select-usb-device']) {
    let prevented = false; let picked = 'x';
    s.ons[k]({ preventDefault() { prevented = true; } }, {}, (v) => { picked = v; });
    assert.ok(prevented); assert.equal(picked, '');
  }
});

test('preview-net does not loosen the permission handlers', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../electron/ide/preview-net.js'), 'utf8');
  assert.match(src, /clipboard-sanitized-write/);
});

test('deep links never throw and "open" only asks for confirmation', async () => {
  const { parseDeepLink, safeDecode } = await import('../src/utils/deepLink.js');
  assert.equal(safeDecode('%E0%A4%A'), '%E0%A4%A');
  assert.doesNotThrow(() => parseDeepLink('akron://chat/%E0%A4%A'));
  assert.deepEqual(parseDeepLink('akron://chat/%E0%A4%A'), { action: 'chat', id: '%E0%A4%A' });
  assert.deepEqual(parseDeepLink('akron://chat/abc%20d'), { action: 'chat', id: 'abc d' });
  assert.deepEqual(parseDeepLink('akron://open?path=/tmp/proj'), { action: 'confirm', dir: '/tmp/proj' });
  assert.deepEqual(parseDeepLink('akron://open?path=relative'), { action: 'none' });
  assert.deepEqual(parseDeepLink('akron://ask?q=hi'), { action: 'ask', q: 'hi' });
  for (const bad of ['', null, 'not a url', 'akron://%', 'akron://open?path=%E0%A4%A']) assert.doesNotThrow(() => parseDeepLink(bad));
});
