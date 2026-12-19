'use strict';
// Can a CLI sign-in started from this process save its login on macOS?
//
// 5 Dec 2026 18:35 (owner report): a test copy of Akron runs with HOME set to a sealed
// test folder. Its "Sign in to Claude" ran `claude auth login`, which then could not find
// a keychain under that HOME: macOS showed two "Keychain Not Found ... Reset To Defaults"
// boxes (Reset would replace the user's login keychain) and the sign-in failed with
// "Couldn't save your login". The sign-in now stops before the CLI starts, with a plain
// reason, whenever HOME has no login keychain.

const path = require('path');
const fs = require('fs');

const KEYCHAIN_FILES = ['login.keychain-db', 'login.keychain'];

/** Pure: null when a login keychain exists under `home` (or not macOS), else the reason. */
function keychainProblem({ platform = process.platform, home = process.env.HOME, existsSync = fs.existsSync } = {}) {
  if (platform !== 'darwin') return null;
  if (!home) return 'This copy of Akron has no home folder set, so macOS has no keychain to save the login in.';
  const dir = path.join(home, 'Library', 'Keychains');
  if (KEYCHAIN_FILES.some((f) => existsSync(path.join(dir, f)))) return null;
  return `This copy of Akron runs with a home folder that has no macOS login keychain (${home}), so the CLI could not save your login and macOS would ask to reset the keychain. Sign in from your normal Akron Code instead, or use an API key here.`;
}

module.exports = { keychainProblem, KEYCHAIN_FILES };
