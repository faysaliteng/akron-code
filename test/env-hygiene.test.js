'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 3 Dec 2026: Akron Code started from inside a Claude Code session inherited its private variables
// (session id, messaging socket and token, account id and e-mail, ANTHROPIC_BASE_URL) and passed them
// to every CLI and terminal. They are dropped at start; a user's own settings stay.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { stripInheritedClaudeSession, launchedFromClaudeSession } = require('../electron/env-hygiene');

test('a parent Claude Code session\'s variables are dropped; the user\'s own settings stay', () => {
  const env = {
    PATH: '/usr/bin', HOME: '/Users/x',
    CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_SESSION_ID: 's1',
    CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/s.sock', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CODE_USER_EMAIL: 'someone@example.com',
    CLAUDE_CODE_ACCOUNT_UUID: 'a', CLAUDE_AGENT_SDK_VERSION: '1', CLAUDE_PID: '9', CLAUDE_EFFORT: 'high',
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com', MCP_CONNECTION_NONBLOCKING: '1',
    CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000', CLAUDE_CONFIG_DIR: '/Users/x/.claude-work',
    ANTHROPIC_API_KEY: 'kept-here-the-cli-runner-decides',
  };
  const removed = stripInheritedClaudeSession(env);
  assert.deepStrictEqual(removed, ['ANTHROPIC_BASE_URL', 'CLAUDECODE', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_USER_EMAIL', 'CLAUDE_EFFORT', 'CLAUDE_PID', 'MCP_CONNECTION_NONBLOCKING']);
  assert.deepStrictEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'HOME', 'PATH']);
  assert.strictEqual(launchedFromClaudeSession(env), false);
});

test('started normally (Dock, Finder, a plain terminal): nothing is touched', () => {
  const env = { PATH: '/usr/bin', ANTHROPIC_BASE_URL: 'https://proxy.example', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9' };
  assert.deepStrictEqual(stripInheritedClaudeSession(env), []);
  assert.deepStrictEqual(env, { PATH: '/usr/bin', ANTHROPIC_BASE_URL: 'https://proxy.example', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9' }, 'a user\'s own proxy setting stays');
});

test('wired: it runs first thing in the main process, before anything is spawned', () => {
  const lines = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8').split('\n');
  assert.match(lines[0], /^'use strict'; require\('\.\/win-hide-console'\)\.install\(\); try \{ require\('\.\/env-hygiene'\)\.stripInheritedClaudeSession\(process\.env\); \} catch \(_\) \{\}/);
});
