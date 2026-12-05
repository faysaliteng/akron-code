// Labels for Settings → Runtimes & Updates (item 70). The light Windows build
// ships without the agent CLIs: each row says it installs on first use, and the
// Install button shows roughly how much it downloads.

/** Where the CLI in effect comes from, in plain words. */
export function runtimeSourceLabel(row) {
  const src = row && row.source;
  if (src === 'installed') return 'self-updated';
  if (src === 'bundled') return 'bundled in app';
  if (src === 'system') return 'from PATH';
  if (row && row.onDemand) return 'installs on first use';
  return 'not found';
}

/** Text of the row's main button. */
export function runtimeActionLabel(row, busyId) {
  if (row && busyId === row.id) {
    if (row.source !== 'missing') return 'Updating…';
    return row.installFrom ? `Installing… (from ${row.installFrom})` : 'Installing…';
  }
  if (!row || row.source === 'missing') {
    const mb = Number(row && row.approxMB) || 0;
    return mb ? `Install (about ${mb} MB)` : 'Install';
  }
  const stale = row.latest && row.version && row.latest !== row.version;
  return stale ? 'Update' : 'Reinstall';
}

/** The paragraph above the list. */
export function runtimesIntro(lightBuild) {
  if (lightBuild) {
    return 'The agent CLIs (Claude Code, Codex, Grok, Gemini, Antigravity, Kimi, Copilot) are not inside the app, which keeps the download small. '
      + 'Each one downloads from its vendor (npm, x.ai, Google or GitHub) the first time you use it, or press Install below. After that it updates itself like the rest.';
  }
  return 'Official Claude Code, Codex, Grok CLI, Gemini CLI, and Kimi Code CLI binaries ship built-in, hydrate safely '
    + "for instant rollback, authenticate via native OAuth, and auto-update from each vendor's release feed. "
    + 'The Cursor Agent CLI (~175 MB) is not bundled: it installs the first time you sign in to Cursor or pick a Cursor model.';
}

// Sign-in provider id -> runtime id (electron/cli-runner.js PROVIDER_RUNTIME).
const PROVIDER_RUNTIME = { claude: 'claude-code', chatgpt: 'codex', grok: 'grok', antigravity: 'antigravity-cli', kimi: 'kimi-code', copilot: 'github-copilot', gemini: 'gemini-cli', cursor: 'cursor-agent', opencode: 'opencode' };
export function runtimeIdForProvider(pid) { return PROVIDER_RUNTIME[String(pid || '').toLowerCase()] || ''; }

/**
 * Item 80: the line a screen shows while a CLI installs on first use, from a
 * `runtime` event ({ id, label, from, phase, pct }): "Installing Claude Code… (from npm) 40%".
 * '' once it is done or failed (the caller then shows the result).
 */
export function installingLine(evt) {
  if (!evt || !evt.id || evt.phase === 'done' || evt.phase === 'error') return '';
  const what = evt.label || evt.id;
  const pct = evt.phase === 'download' && Number(evt.pct) > 0 && Number(evt.pct) < 100 ? ` ${Math.round(Number(evt.pct))}%` : '';
  const step = evt.phase === 'extract' || evt.phase === 'verify' || evt.phase === 'verify-bin' ? ' Checking and unpacking…' : '';
  return `Installing ${what}…${evt.from ? ` (from ${evt.from})` : ''}${pct}${step}`;
}
