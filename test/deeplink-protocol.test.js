'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the packaged app declares the deep-link scheme main.js registers (macOS routes only declared schemes)', () => {
  const scheme = /const PROTOCOL = '([a-z]+)'/.exec(read('electron', 'main.js'))[1];
  const build = JSON.parse(read('package.json')).build;
  assert.ok(Array.isArray(build.protocols), 'build.protocols missing: helio:// links never reach an installed Mac app');
  assert.ok(build.protocols.some((p) => (p.schemes || []).includes(scheme)), 'scheme ' + scheme + ' not declared');
});

test('renderer routes helio://open?path= to a new chat in that folder, sending nothing', () => {
  const src = read('src', 'hooks', 'useAutobotEventStream.js');
  const open = src.slice(src.indexOf("link.action === 'confirm'"), src.indexOf("link.action === 'confirm'") + 1100);
  assert.match(open, /window\.confirm\(/);
  assert.match(open, /setCwd\(dir\); newChat\(\)/);
  assert.doesNotMatch(open, /send\(|runTurn|submit/);
});

test('akron:// is the scheme, and older helio:// links still open the app', () => {
  const main = read('electron', 'main.js');
  assert.match(main, /const PROTOCOL = 'akron'/);
  assert.match(main, /const PROTOCOLS = \[PROTOCOL, 'helio'\]/);
  const schemes = JSON.parse(read('package.json')).build.protocols.flatMap((p) => p.schemes || []);
  assert.ok(schemes.includes('akron') && schemes.includes('helio'), schemes.join(','));
});
