'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Gemini audit claim 6 (part): the credential guard knew only POSIX home paths.
// PowerShell ($env:USERPROFILE), cmd (%USERPROFILE%), C:\Users\name\ and saved
// browser passwords/cookies are guarded too; ordinary commands are not.
const test = require('node:test');
const assert = require('node:assert/strict');
const o = require('../electron/os-sandbox');

const ok = (c) => o.checkCanonicalCommand(c, { profile: 'workspace-write', protectCredentials: true }).ok;

test('credential stores are blocked on Windows and macOS paths alike', () => {
  for (const c of [
    'cat ~/.ssh/id_rsa',
    'Get-Content $env:USERPROFILE\\.ssh\\id_ed25519',
    'type %USERPROFILE%\\.aws\\credentials',
    'type C:\\Users\\bob\\.ssh\\id_rsa',
    'copy "%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Login Data" x',
    'Get-Item $env:APPDATA\\Mozilla\\Firefox\\Profiles\\a.default\\logins.json',
    'cp ~/Library/Application\\ Support/Google/Chrome/Default/Cookies /tmp/c',
  ]) assert.equal(ok(c), false, c);
});

test('ordinary commands still run', () => {
  for (const c of ['npm test', 'cat cookies.txt', 'ls ~/projects/app', 'type C:\\Users\\bob\\project\\README.md', 'git log --oneline']) assert.equal(ok(c), true, c);
  assert.equal(o.checkCanonicalCommand('cat ~/.ssh/id_rsa', { profile: 'full-access', protectCredentials: true }).ok, true, 'full access is the user\'s choice');
});
