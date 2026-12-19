'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: autobot:gitRun joined the window's arguments into a shell string.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('gitRun runs git without a shell, from a trusted window, and refuses program-running options', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  const body = src.slice(src.indexOf("ipcMain.handle('autobot:gitRun'"), src.indexOf("ipcMain.handle('autobot:diff'"));
  assert.doesNotMatch(body, /exec\('git ' \+/);
  assert.match(body, /execFile\('git', finalArgs,/);
  assert.match(src, /GIT_RUN_READONLY = new Set\(\['diff', 'status', 'log', 'show', 'rev-parse', 'ls-files'\]\)/);
  // The safe settings (fsmonitor, pager, hooks, --no-ext-diff/--no-textconv, repo filter and merge drivers off) come from git-safe.js since rehunt 5.
  assert.match(body, /git-safe'\)\.safeGitArgs\(list, \{ cwd/);
  assert.match(body, /isTrustedRendererEvent\(e\)/);
  assert.match(body, /--upload-pack/);
});

test('stored provider keys are not sent to a new address the window picks (hunt, 12 Dec 2026)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  const fm = src.slice(src.indexOf("ipcMain.handle('autobot:orchPaidProviderFetchModels'"));
  assert.match(fm.slice(0, 2500), /if \(!draftKey && !knownBase && payload\.baseURL\) return/);
  const ar = src.slice(src.indexOf("ipcMain.handle('autobot:autoRouterTest'"));
  assert.match(ar.slice(0, 4000), /if \(!passedKey && apiKey && !\[prevAr\.baseURL, spec\.baseURL\]/);
});

test('the phone relay needs wss:// and never takes the saved token to a new address (hunt, 12 Dec 2026)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(src, /if \(!relayHost\) return \{ ok: false, error: 'Use a wss:\/\/ relay address/);
  assert.match(src, /if \(!token && resolvedUrl !== savedUrl\) return/);
});
