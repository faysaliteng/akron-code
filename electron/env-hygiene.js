'use strict';
// 3 Dec 2026, hand test: Akron Code started from inside a Claude Code session (a developer typing
// `open -a "Akron Code"` in Claude Code's terminal, or an install script run there) inherited that
// session's private environment: CLAUDECODE, ~30 CLAUDE_CODE_* values (the session's id, its
// messaging socket and token, the account's id and e-mail address), ANTHROPIC_BASE_URL and MCP
// tuning. Every Claude CLI, terminal and tool Akron started carried them, so the terminal's Claude
// Code said "Transcript saving is off — inherited CLAUDE_CODE…" and the CLIs behaved as the parent
// session's children. They belong to the parent session only: drop them once, at start.

// Settings a user may really keep in their shell profile; everything else under these prefixes is
// the parent session's own.
const KEEP = new Set([
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
  'CLAUDE_CODE_GIT_BASH_PATH',
]);

const SESSION_EXACT = new Set([
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_PREVIEW_CLASSIFIER_FLOOR',
  'ANTHROPIC_BASE_URL',
  'MCP_CONNECTION_NONBLOCKING',
  'MCP_SERVER_CONNECTION_BATCH_SIZE',
]);

/** True when this process was started by a Claude Code session (its marker variables are set). */
function launchedFromClaudeSession(env = process.env) {
  return Boolean(env && (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_CODE_SESSION_ID));
}

/** Removes the parent Claude Code session's variables from `env` (in place); returns their names. */
function stripInheritedClaudeSession(env = process.env) {
  if (!launchedFromClaudeSession(env)) return [];
  const removed = [];
  for (const k of Object.keys(env)) {
    const session = SESSION_EXACT.has(k) || ((k.startsWith('CLAUDE_CODE_') || k.startsWith('CLAUDE_AGENT_SDK_')) && !KEEP.has(k));
    if (session) { delete env[k]; removed.push(k); }
  }
  return removed.sort();
}

module.exports = { stripInheritedClaudeSession, launchedFromClaudeSession, KEEP };
