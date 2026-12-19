'use strict';
/**
 * Settings → Worktrees → "Branch prefix" (Claude-app parity): prepended to
 * every branch name Akron creates on its own (Swarm and sub-agent
 * worktrees). Branches the user names are left as typed. Empty = no prefix.
 * A project's own prefix (Projects → Settings) wins inside that project.
 */
function readPrefix(cwd) {
  // Item 58 (b): a project's own branch prefix wins for work inside that project.
  if (cwd) {
    try { const own = require('./project-lookup').prefixFor(cwd); if (own) return own; } catch (_) {}
  }
  try {
    const s = require('./store').getSettings() || {};
    const ui = s.uiSettings || {};
    const raw = ui.branchPrefix !== undefined ? ui.branchPrefix : s.branchPrefix;
    return require('./project-lookup').cleanPrefix(raw); // the same git-safe cleaning as a project's own prefix
  } catch (_) {
    return '';
  }
}

/** `swm-x` -> `akron/swm-x` with prefix "akron"; unchanged without one. */
function withBranchPrefix(name, prefix = readPrefix()) {
  const n = String(name || '');
  if (!prefix || n.startsWith(prefix + '/')) return n;
  return prefix + '/' + n;
}

module.exports = { withBranchPrefix, readPrefix };
