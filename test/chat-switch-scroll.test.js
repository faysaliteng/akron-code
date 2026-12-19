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
  const effect = app.slice(start, app.indexOf('}, [messages, liveForActive, thinking, pendingScroll, activeId, waitingOkKey, panel, chatSurface, workbenchMode]);', start));
  assert.match(effect, /const viewKey = `\$\{activeId\}\|\$\{panel\}\|\$\{chatSurface\}\|\$\{workbenchMode\}`;/, 'coming back from another page (round 142) or from the IDE (item 117) counts as opening the chat');
  assert.match(effect, /if \(convSwitchRef\.current\.id !== viewKey\) convSwitchRef\.current = \{ id: viewKey, at: Date\.now\(\), user: \(messages\[messages\.length - 1\] \|\| \{\}\)\.id \};/);
  assert.match(effect, /Date\.now\(\) - convSwitchRef\.current\.at > 1500/, 'new messages in the same chat still scroll smoothly');
  assert.match(effect, /scrollIntoView\(\{ block: 'end' \}\)/, 'a switch jumps without animation');
  assert.match(effect, /requestAnimationFrame\(\(\) => requestAnimationFrame\(toEnd\)\)/);
  assert.match(effect, /setTimeout\(toEnd, 250\)/);
});

// Hand test 5 Dec 20:17 (1.7.58): after a turn with auto-compaction the view stayed mid-chat, because
// the smooth scroll to the new message stopped part-way while the list reshaped. A reader who was
// following the chat is settled at the end once it is drawn; one who scrolled up is left alone.
test('a new message settles a following reader at the end, and leaves one who scrolled up alone', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /const scrolledAwayRef = useRef\(false\); scrolledAwayRef\.current = scrolledAway;/);
  const start = app.indexOf('const convSwitchRef = useRef');
  const effect = app.slice(start, app.indexOf('}, [messages, liveForActive, thinking, pendingScroll, activeId, waitingOkKey, panel, chatSurface, workbenchMode]);', start));
  const smooth = effect.slice(effect.indexOf('> 1500) {'));
  // Owner, 7 Dec 2026: "i scroll up and why it does not stay? it goes down auto": live updates scrolled a reader
  // who had scrolled up back to the end every few seconds. Now only a message they send brings them down.
  assert.match(smooth, /if \(scrolledAwayRef\.current && !sent\) return undefined;\s*\n\s*bottomRef\.current\?\.scrollIntoView\(\{ behavior: 'smooth' \}\);/, 'a reader who scrolled up is left alone');
  assert.match(smooth, /const sent = Boolean\(last && last\.role === 'user' && last\.id !== convSwitchRef\.current\.user\);/, 'their own new message still brings them down');
  assert.match(smooth, /const settle = setTimeout\(toEnd, 700\);\s*\n\s*return \(\) => clearTimeout\(settle\);/, 'a newer change replaces the pending settle');
});

test('the Swarm board follows its newest post inside its own box, never by scrolling the chat', () => {
  const views = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.doesNotMatch(views, /boardEndRef\.current\.scrollIntoView/);
  assert.match(views, /const feed = boardEndRef\.current\.parentElement;\s*\n\s*if \(feed\) feed\.scrollTop = feed\.scrollHeight;/);
});

test('a note or an "update?" sent while scrolled up brings the reader to the answer', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /inputRef\.current\.value = ''; setScrolledAway\(false\); \/\/ the answer shows at the end \(7 Dec\)\n\s*if \(steerRefused\(/);
  assert.match(app, /setScrolledAway\(false\); if \(await answeredWhileBusy\(targetRun, text, atts\)\) return;/);
});
