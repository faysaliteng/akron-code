'use strict';
// An app from the Dock or the Start menu does not have the PATH of a terminal. What the makers' installers, WinGet, npm and the Node managers put in place has to be found all the same.
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makerDirs, whichOnPath } = require('../electron/cli-runner');

const win = (bin, more = {}) => makerDirs(bin, { platform: 'win32', home: 'C:\\Users\\alice', env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', APPDATA: 'C:\\Users\\alice\\AppData\\Roaming', ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData' }, names: () => [], ...more });

test('Windows: each maker\'s own folder is looked at', () => {
  const at = 'C:\\Users\\alice\\';
  assert.ok(win('codex').includes(`${at}AppData\\Local\\Programs\\OpenAI\\Codex\\bin`));
  assert.ok(win('cursor-agent').includes(`${at}AppData\\Local\\cursor-agent`));
  assert.ok(win('copilot').includes(`${at}AppData\\Local\\GitHubCopilotCLI`));
  assert.ok(win('copilot').includes(`${at}AppData\\Local\\Programs\\Microsoft VS Code\\bin\\copilot-shim`));
  assert.ok(win('kimi').includes(`${at}.kimi-code\\bin`));
  assert.ok(win('opencode').includes(`${at}.opencode\\bin`));
  for (const bin of ['claude', 'gemini.cmd', 'codex']) assert.ok(win(bin).includes(`${at}AppData\\Roaming\\npm`), bin);
  assert.ok(!win('claude').some((d) => /copilot/i.test(d)), 'Copilot\'s folders are for Copilot');
});

test('Windows: a WinGet package without a link is found by its name', () => {
  const names = (d) => (/WinGet\\Packages$/.test(d) ? ['OpenAI.Codex_Microsoft.Winget.Source_8wekyb3d8bbwe', 'Mozilla.Firefox_x'] : []);
  assert.deepStrictEqual(win('codex', { names }).filter((d) => /Packages/.test(d)), ['C:\\Users\\alice\\AppData\\Local\\Microsoft\\WinGet\\Packages\\OpenAI.Codex_Microsoft.Winget.Source_8wekyb3d8bbwe']);
});

test('Mac and Linux: what npm put into a Node of nvm is found, the newest Node first', { skip: process.platform === 'win32' }, () => {
  const names = (d) => (d.endsWith('.nvm/versions/node') ? ['v9.11.2', 'v22.4.0', 'v24.1.0', 'alias'] : []);
  const dirs = makerDirs('copilot', { platform: 'darwin', home: '/Users/alice', env: {}, names });
  assert.deepStrictEqual(dirs.filter((d) => /nvm/.test(d)).map((d) => d.split('/').at(-2)), ['v24.1.0', 'v22.4.0', 'v9.11.2']);
  assert.ok(dirs.includes('/Users/alice/.volta/bin') && dirs.includes('/Users/alice/.asdf/shims'));
  assert.deepStrictEqual(makerDirs('codex', { platform: 'darwin', home: '', env: {}, names }), [], 'without a home nothing is guessed');
});

test('Mac and Linux: a program there is really found, and the PATH goes first', { skip: process.platform === 'win32' }, () => {
  const put = (dir) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'akron-try-cli'); fs.writeFileSync(f, '#!/bin/sh\n', { mode: 0o755 }); return f; };
  assert.strictEqual(whichOnPath('akron-try-cli'), '');
  const nvm = put(path.join(os.homedir(), '.nvm', 'versions', 'node', 'v24.1.0', 'bin'));
  assert.strictEqual(whichOnPath('akron-try-cli'), nvm);
  const first = put(fs.mkdtempSync(path.join(os.tmpdir(), 'path-'))); const was = process.env.PATH;
  try { process.env.PATH = `${path.dirname(first)}${path.delimiter}${was}`; assert.strictEqual(whichOnPath('akron-try-cli'), first); } finally { process.env.PATH = was; }
});
