// Hunt 58 (d2): autobot:setWorkspace answers the folder string when the change worked, and
// { ok:false, refused?, error, dir } when it did not (the main process refuses the home folder itself,
// system folders, key stores and Akron's data folder, and any caller that is not the app's own window).
// The pickers used to ignore the answer, so a refused folder looked chosen. This reads both shapes,
// raises the app notice with the reason, and hands back the folder the conversation really keeps.

/** The refusal text of a setWorkspace answer ('' when the change worked). */
export function workspaceError(res) {
  if (!res || typeof res !== 'object') return '';
  if (res.ok === false || res.refused) return String(res.error || 'That folder could not be used.');
  return '';
}

/**
 * Handle a setWorkspace answer: on a refusal, show the reason and call `revert(dir)` with the folder the
 * conversation keeps (when it has one). Returns true when the change worked.
 */
export function applyWorkspaceResult(res, revert) {
  const err = workspaceError(res);
  if (!err) return true;
  try { window.dispatchEvent(new CustomEvent('akron:notice', { detail: { text: err } })); } catch (_) {}
  const keep = res && typeof res.dir === 'string' ? res.dir : '';
  if (keep && typeof revert === 'function') { try { revert(keep); } catch (_) {} }
  return false;
}
