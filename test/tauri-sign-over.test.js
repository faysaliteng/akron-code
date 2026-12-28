'use strict';
require('./helpers/seal-home');
// Windows and Linux know one level "on top". While SwoopDive works, the app's own small window lies there too (window-modes.js),
// so the sign with its Stop must come up again after it. Seen on GitHub's Linux machine, 27 December 2026.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('after the app\'s window has gone on top, the sign comes up again, and not on a Mac', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'computer-hud.js'), 'utf8');
  const body = src.slice(src.indexOf('let overTimer = null;'), src.indexOf('function hideHud()'));
  assert.ok(src.indexOf('activityListeners) { try { fn(lastLabel); } catch (_) {} }\n  stayOver();') > 0, 'called after everybody who hears of the work');
  const ran = async (platform, visible = true) => {
    const up = []; const w = (name) => ({ isDestroyed: () => false, isVisible: () => visible, moveTop: () => up.push(name) });
    new Function('process', 'overlayWin', 'pillWin', 'setTimeout', 'clearTimeout', `${body}; stayOver();`)({ platform }, w('pointer'), w('stop'), (f) => { f(); return {}; }, () => {});
    return up;
  };
  assert.deepStrictEqual(await ran('linux'), ['pointer', 'stop', 'pointer', 'stop']);
  assert.deepStrictEqual(await ran('win32'), ['pointer', 'stop', 'pointer', 'stop']);
  assert.deepStrictEqual(await ran('linux', false), []);
  assert.deepStrictEqual(await ran('darwin'), []);
});
