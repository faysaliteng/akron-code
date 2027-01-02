'use strict';
// The sealed test environment, shared by scripts/run-tests.js (the whole npm test run) and
// test/helpers/seal-home.js (a test file run directly). Requiring this has no side effects.
const fs = require('fs');
const path = require('path');

/** Hunt 57 (21): environment names that carry credentials; a test process never sees them. */
const CREDENTIAL_ENV = /^(SSH_AUTH_SOCK|SSH_AGENT_PID|GH_TOKEN|GITHUB_TOKEN|GIT_ASKPASS|SSH_ASKPASS|NPM_TOKEN|NODE_AUTH_TOKEN|AWS_.*|.*_API_KEY|.*_TOKEN|.*_SECRET|.*_PASSWORD)$/i;
function isCredentialEnv(name) { return CREDENTIAL_ENV.test(String(name)); }

/** The environment of a sealed test process, with its folders made under `root`. */
function sealedEnv(baseEnv, { root, realHome, keepHome = false, execPath = process.execPath } = {}) {
  const env = { AKRON_TEST: '1', AKRON_REAL_HOME: realHome };
  for (const [k, v] of Object.entries(baseEnv || {})) if (!isCredentialEnv(k)) env[k] = v;
  env.AKRON_TEST = '1';
  env.AKRON_REAL_HOME = realHome;
  env.AKRON_PARTS_LIST = path.join(root, 'no-parts.json'); // no test fetches a part (electron/parts.js) from the internet
  // node, npm and npx next to the running node come first, so a version-manager shim that looks
  // in the real home (Volta, nvm, fnm) is never needed to find them.
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = [path.dirname(execPath), env[pathKey] || ''].filter(Boolean).join(path.delimiter);
  if (keepHome) {
    const data = path.join(root, 'autobot');
    fs.mkdirSync(data, { recursive: true });
    return { ...env, AUTOBOT_HOME: data };
  }
  const home = path.join(root, 'home');
  const sub = (...p) => { const d = path.join(home, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    AUTOBOT_HOME: sub('.autobot'),
    CLAUDE_CONFIG_DIR: sub('.claude'),
    CODEX_HOME: sub('.codex'),
    XDG_CONFIG_HOME: sub('.config'),
    XDG_DATA_HOME: sub('.local', 'share'),
    XDG_STATE_HOME: sub('.local', 'state'),
    XDG_CACHE_HOME: sub('.cache'),
    // git with no ~/.gitconfig still needs a name for commits; set it here, never in a real config.
    GIT_AUTHOR_NAME: 'Akron Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Akron Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  });
  delete env.GIT_CONFIG_GLOBAL;
  delete env.ZDOTDIR;
  if (process.platform === 'win32') {
    const { root: drive } = path.parse(home);
    Object.assign(env, {
      HOMEDRIVE: drive.replace(/[\\/]+$/, ''),
      HOMEPATH: home.slice(drive.length - 1),
      APPDATA: sub('AppData', 'Roaming'),
      LOCALAPPDATA: sub('AppData', 'Local'),
    });
  }
  return env;
}

const AI_PROGRAMS = ['claude', 'codex', 'grok', 'agent', 'cursor-agent', 'copilot', 'kimi', 'opencode', 'gemini', 'agy', 'antigravity', 'zcode'];
/** A folder with a program for each of these names that says what it is and ends; whoever started one stands in stand-ins.log beside it. */
function standIns(root) {
  const dir = path.join(root, 'stand-ins'); const log = path.join(root, 'stand-ins.log'); fs.mkdirSync(dir, { recursive: true });
  for (const n of AI_PROGRAMS) {
    const says = `a stand-in for ${n}: no AI program is started with a made-up home`;
    if (process.platform === 'win32') fs.writeFileSync(path.join(dir, `${n}.cmd`), `@echo ${n} %* >> "${log}"\r\n@echo ${says} 1>&2\r\n@exit /b 1\r\n`);
    else fs.writeFileSync(path.join(dir, n), `#!/bin/sh\necho "${n} $*" >> "${log}"\necho "${says}" >&2\nexit 1\n`, { mode: 0o755 });
  }
  return dir;
}

/**
 * The same for a script that starts the app: it looks by itself which AI programs are there and who is signed in. A program of
 * the person at this computer that is started with a made-up home finds no sign-in, and some then open their maker's
 * login page in the person's browser (1 Jan 2027, Cursor). So stand-ins are found first. GitHub's machines are nobody's.
 */
function sealedForApp(baseEnv, opts) {
  const env = sealedEnv(baseEnv, opts); if (process.env.GITHUB_ACTIONS) return env;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = [standIns(opts.root), env[key]].filter(Boolean).join(path.delimiter);
  return env;
}

module.exports = { sealedEnv, sealedForApp, standIns, isCredentialEnv, CREDENTIAL_ENV };
