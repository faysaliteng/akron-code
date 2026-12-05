'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test, 4 Dec: switching back to a long chat stopped near its first message, because the
// chat was smooth-scrolled to the end and the animation stopped part-way while it laid out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('opening another chat jumps to its latest message, and again once it has laid out', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const start = app.indexOf('const convSwitchRef = useRef');
  assert.ok(start > 0);
  const effect = app.slice(start, app.indexOf('}, [messages, liveForActive, thinking, pendingScroll, activeId, waitingOkKey, panel, chatSurface]);', start));
  assert.match(effect, /const viewKey = `\$\{activeId\}\|\$\{panel\}\|\$\{chatSurface\}`;/, 'coming back from another page counts as opening the chat (round 142)');
  assert.match(effect, /if \(convSwitchRef\.current\.id !== viewKey\) convSwitchRef\.current = \{ id: viewKey, at: Date\.now\(\) \};/);
  assert.match(effect, /Date\.now\(\) - convSwitchRef\.current\.at > 1500/, 'new messages in the same chat still scroll smoothly');
  assert.match(effect, /scrollIntoView\(\{ block: 'end' \}\)/, 'a switch jumps without animation');
  assert.match(effect, /requestAnimationFrame\(\(\) => requestAnimationFrame\(toEnd\)\)/);
  assert.match(effect, /setTimeout\(toEnd, 250\)/);
});
