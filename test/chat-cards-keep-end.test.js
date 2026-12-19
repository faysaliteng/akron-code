'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 90 F2 (hand test 4 Dec, 19:34): while `touch ~/ninety-skip.txt && sleep 8` (run_in_background) waited
// on the Allow card, the footer read "5 background tasks"; after Skip it read 4. A call on an Allow card has
// not started. Item 94 (hand test 4 Dec, 19:33 and 19:34): the Allow card opening under the chat made the chat
// shorter; the newest rows (the live command, the progress card) went out of sight under the card and the
// "Jump to live" bar repeated "Waiting for your OK …" right under the same line in the chat.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const load = (file) => {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', 'utils', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform',
    external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { backgroundTaskCount } = load('toolGroup.js');
const { awaitingOk } = load('liveStatus.js');

const bg = (id, status, extra = {}) => ({ id, name: 'Bash', status, args: { command: 'sleep 8', run_in_background: true }, ...extra });

test('awaitingOk lists every call waiting on an Allow card in the chat', () => {
  const w = awaitingOk([
    { id: 'p1', tool: 'Bash', args: { command: 'touch a' }, toolUseId: 'toolu_1' },
    { id: 'p2', tool: 'Write', args: { file_path: '/x/y.txt' }, toolUseId: 'toolu_2' },
    { id: 'p3', tool: 'Bash', args: { command: 'ls' } },
  ]);
  assert.deepStrictEqual(w.toolUseIds, ['toolu_1', 'toolu_2'], 'ids only where the card has one');
  assert.strictEqual(w.toolUseId, 'toolu_1');
  assert.strictEqual(awaitingOk([]), null);
});

test('F2: a background call still on the Allow card is not counted; it counts once it starts', () => {
  const earlier = [bg('a', 'done'), bg('b', 'done'), bg('c', 'done'), bg('d', 'done')];
  const waiting = { toolUseIds: ['e'] };
  assert.strictEqual(backgroundTaskCount([...earlier, bg('e', 'running')], waiting), 4, 'on the card: 4, not 5');
  assert.strictEqual(backgroundTaskCount([...earlier, bg('e', 'running')], null), 5, 'allowed and running: 5');
  assert.strictEqual(backgroundTaskCount([...earlier, bg('e', 'error', { result: 'The user declined Bash in Akron. Do not retry it unless they ask.' })], null), 4, 'skipped: 4');
  assert.strictEqual(backgroundTaskCount([...earlier, bg('e', 'done')], waiting), 5, 'a finished call with the same id still counts');
  assert.strictEqual(backgroundTaskCount([{ id: 'f', name: 'Bash', status: 'running', args: { command: 'ls' } }], null), 0, 'a plain command never counts');
  assert.strictEqual(backgroundTaskCount(null, waiting), 0);
});

test('F2: the chat view counts with the waiting calls left out', () => {
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(views, /const bgTasksCount = backgroundTaskCount\(allTools, waitingOk\);/);
  assert.match(views, /waitingOk = null \}\) \{/, 'the chat view receives waitingOk');
});

test('94: the Allow or question card coming or going keeps the chat at its end', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /const waitingOkKey = \(waitingOkActive \? \(waitingOkActive\.toolUseIds\.join\(','\) \|\| `\$\{waitingOkActive\.tool\}:\$\{waitingOkActive\.target\}:\$\{waitingOkActive\.count\}`\) : ''\)\n\s+\+ '\|' \+ questionQueue\.filter\(\(q\) => q && \(!q\.convId \|\| q\.convId === activeId\)\)\.map\(\(q\) => q\.id\)\.join\(','\);/);
  assert.match(app, /\}, \[messages, liveForActive, thinking, pendingScroll, activeId, waitingOkKey, panel, chatSurface, workbenchMode\]\);/, 'the scroll-to-end effect runs when this chat\'s cards change');
  assert.ok(app.indexOf('const waitingOkKey') < app.indexOf('waitingOkKey, panel, chatSurface, workbenchMode]);'), 'defined before the effect uses it');
  // Only this chat's cards: a card in another chat does not move this one.
  assert.doesNotMatch(app, /pendingScroll, activeId, waitingOkActive\]\);/);
});
