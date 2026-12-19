'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 9b (owner, 3 Dec 14:30: "the android and ios app must have all kinds of features like change
// settings remotely … also model selections and all"): the window's side of state/set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');

test('the window answers state and set; Full access and keys stay on the computer', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /const PHONE_PERMS = \['ask', 'auto', 'acceptEdits', 'plan'\];/);
  assert.doesNotMatch(app.slice(app.indexOf('const PHONE_PERMS'), app.indexOf('const PHONE_PERMS') + 200), /bypass/);
  assert.match(app, /if \(req\.op === 'state'\) return phoneState\(req\.convId \|\| null\);/);
  for (const f of ['swarm', 'permissions', 'effort', 'model', 'mode', 'cwd']) assert.match(app, new RegExp(`if \\(field === '${f}'\\)`), f);
  assert.match(app, /return \{ error: 'Full access can be turned on only at the computer\.' \};/);
  assert.match(app, /if \(req\.cwd\) setSessionCwd\(String\(req\.cwd\), null\);/, 'a new chat in the chosen folder');
  const input = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  assert.match(input, /window\.addEventListener\('akron:set-mode', onMode\);/);
  assert.doesNotMatch(app.slice(app.indexOf('const phoneState'), app.indexOf("if (req.op === 'state')")), /apiKey|accessToken|secret/i, 'no keys in what the phone sees');
});

test('the phone shows Chat settings and New chat', () => {
  const html = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'index.html'), 'utf8');
  for (const id of ['setBtn', 'newChatBtn', 'sheet', 'sheetBody', 'sheetClose']) assert.match(html, new RegExp(`id="${id}"`), id);
  const js = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
  for (const f of ['openChatSettings', 'openNewChat', 'modelList', 'refreshSetLabel']) assert.match(js, new RegExp(`function ${f}\\(`), f);
  assert.match(js, /request\('set', \{ convId: state\.convId, field, value \}\)/);
  // Hunt 46: with a request id, so a retry after a timeout is not run twice on the computer.
  assert.match(js, /request\('send', \{ newChat: true, text, cwd: pick\.cwd, model: pick\.model, rid: sendRid\(/);
});

test('a change shows on the phone at once and is put back if the computer refuses it', () => {
  const js = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
  const setOne = js.slice(js.indexOf('async function setOne('), js.indexOf('let confirmTimers'));
  assert.match(setOne, /state\.settings = \{ \.\.\.before, \.\.\.patch \};[^\n]*redrawSettings\(\);/, 'drawn before the answer');
  assert.ok(setOne.indexOf('redrawSettings()') < setOne.indexOf("request('set'"), 'the tap shows before the request');
  assert.match(setOne, /catch \(e\) \{\s*toast\(e\.message\);\s*if \(patch && before\) \{ state\.settings = before;/, 'a refusal puts the old value back');
  assert.match(js, /if \(search && document\.activeElement === search\) return;/, 'a redraw never wipes the model search being typed');
  const open = js.slice(js.indexOf('async function openChatSettings('), js.indexOf('async function openNewChat('));
  assert.ok(open.indexOf('drawChatSettings(cached)') < open.indexOf("request('state'"), 'the sheet opens before the computer answers');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /if \(Date\.now\(\) - cache\.at > 60000\) readPhoneModels\(\)\.catch/, 'the model list is read again after a minute, not on every request');
});

// Item 82 F48 (hand test 4 Dec, 13:56): after Akron restarted, a chat opened on the Remote page
// showed only the settings icon for 2 to 7 s: the computer read every provider's models before it
// answered, also when it had a list from a minute ago.
test('F48: a phone gets the chat settings at once; the model list is read in the background', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  const h = app.slice(app.indexOf('phoneHandlerRef.current = (req) => {'), app.indexOf("if (req.op === 'state') return phoneState("));
  assert.match(h, /if \(cache\.pending\) return cache\.pending;/, 'one read at a time');
  assert.match(h, /if \(!cache\.list\.length\) return readPhoneModels\(\);\s*if \(Date\.now\(\) - cache\.at > 60000\) readPhoneModels\(\)\.catch\(\(\) => \{\}\);\s*return Promise\.resolve\(cache\.list\);/, 'a kept list is answered at once, refreshed behind it');
  assert.match(h, /if \(req\.op === 'list'\) \{\s*if \(!phoneModelsRef\.current\.list\.length\) readPhoneModels\(\)\.catch/, 'the chat list starts the first read');
  assert.match(h, /models = await phoneModels\(\);/);
  assert.ok(h.indexOf('const readPhoneModels') < h.indexOf("if (req.op === 'list')"), 'defined before the chat list uses it');
  const ps = h.slice(h.indexOf('const phoneState = async'));
  assert.ok(ps.length > 0 && !ps.includes('providerStatus'), 'phoneState no longer reads the providers itself');
});

test('picking Auto with the model list open no longer leaves "One model" marked', () => {
  const js = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(js, /const single = st\.mode === 'single' \|\| \(keep\.single && state\.pickingModel\);/);
  assert.match(js, /state\.pickingModel = false;\s*setOne\('mode', v,/);
});
