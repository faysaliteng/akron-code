'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 45: pictures reach the CLI agents as files; after the first use only the path is sent.
// Before, a pasted picture was dropped on the way to Claude Code, Codex and the other CLIs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-images-'));
process.env.AUTOBOT_HOME = home;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const { materializeImages, imageLine } = require('../electron/cli-images');

// A 1×1 PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('a picture becomes one file per chat and a path line; the same picture is the same file every turn', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'what is on this screen?' }, { type: 'image_url', image_url: { url: PNG } }] },
    { role: 'assistant', content: 'A blank page.' },
    { role: 'user', content: [{ type: 'text', text: 'and this one?' }, { type: 'image_url', image_url: { url: PNG } }] },
  ];
  const a = materializeImages(messages, 'chat-1');
  const file = path.join(home, 'attachments', 'chat-1', fs.readdirSync(path.join(home, 'attachments', 'chat-1'))[0]);
  assert.match(path.basename(file), /^img-[0-9a-f]{16}\.png$/);
  assert.equal(fs.readdirSync(path.join(home, 'attachments', 'chat-1')).length, 1, 'saved once');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(a.messages[0].content, [{ type: 'text', text: 'what is on this screen?' }, { type: 'text', text: imageLine(file) }]);
  assert.deepEqual(a.latestImages, [file], 'only the newest message\'s pictures go as pictures');
  assert.equal(a.messages[1], messages[1], 'text messages untouched');
  // Turn after turn the earlier message reads the same, so a kept CLI session sends only the new message.
  const b = materializeImages(messages.slice(0, 1), 'chat-1');
  assert.deepEqual(b.messages[0].content, a.messages[0].content);
  assert.match(imageLine(file), /open it with your file-reading or image tool/);
});

test('no pictures: the same array back; a picture by web address stays an address', () => {
  const plain = [{ role: 'user', content: 'hi' }];
  assert.equal(materializeImages(plain, 'c').messages, plain);
  const web = materializeImages([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }], 'c');
  assert.deepEqual(web.messages[0].content, [{ type: 'text', text: '[Image: https://example.com/a.png]' }]);
  assert.deepEqual(web.latestImages, []);
});

test('wired: every CLI turn gets the path lines; Codex\'s app-server gets the newest pictures as local images', () => {
  const runner = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(runner, /const mi = require\('\.\/cli-images'\)\.materializeImages\(messages, conversationId\); messages = mi\.messages; latestImages = mi\.latestImages;[\s\S]{0,40}\n\s+const split = formatMessagesPrompt\(messages\);/); // item 92 F7: the split then names Akron's Skill for Claude
  assert.match(runner, /images: latestImages, emit, onDelta/);
  const cas = fs.readFileSync(path.join(__dirname, '..', 'electron', 'codex-app-server.js'), 'utf8');
  assert.match(cas, /\.map\(\(p\) => \(\{ type: 'localImage', path: String\(p\) \}\)\)/);
});
