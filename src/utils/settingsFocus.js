// Item 46p: one-click jumps into Settings from a notice ("Add a key" when Akron's routing model is
// Pro-only) or a button (the model picker's "Use a routing key"). Settings may not be open yet, so the
// target waits here until the card that owns it mounts and takes it.

let pending = '';

/** Remember a focus target (e.g. 'deepseek-router') and tell an already-open Settings. */
export function requestSettingsFocus(id) {
  pending = String(id || '').slice(0, 60);
  if (!pending) return;
  try { window.dispatchEvent(new CustomEvent('akron:settings-focus', { detail: { id: pending } })); } catch (_) { /* not in a browser */ }
}

/** True once for the card whose target is waiting (it then scrolls itself into view). */
export function takeSettingsFocus(id) {
  if (!pending || pending !== id) return false;
  pending = '';
  return true;
}

/** A notice action from the main process, kept to plain, known fields. */
export function cleanNoticeAction(a) {
  if (!a || typeof a !== 'object') return null;
  const label = String(a.label || '').trim().slice(0, 40);
  const section = String(a.section || '').trim();
  if (!label || !/^[a-z][\w-]{0,40}$/.test(section)) return null;
  const focus = /^[a-z][\w-]{0,40}$/.test(String(a.focus || '')) ? String(a.focus) : '';
  return { label, section, ...(focus ? { focus } : {}) };
}

/** setNotice() options for a 'notice' event: its action, if it has a valid one. */
export function noticeOpts(evt) {
  const action = cleanNoticeAction(evt && evt.action);
  // A notice may say how serious it is (a rescued turn is a warning, not an error, even when
  // its reason quotes "rejected"); otherwise the words decide (classifyNotification).
  const kind = ['info', 'success', 'warning', 'error'].includes(evt && evt.kind) ? evt.kind : '';
  if (action) return { action, kind: kind || 'warning' };
  return kind ? { kind } : undefined;
}

/** Runs a notice action: opens Settings at its section and focuses its target. */
export function runNoticeAction(action) {
  const a = cleanNoticeAction(action);
  if (!a) return false;
  if (a.focus) requestSettingsFocus(a.focus);
  try { window.dispatchEvent(new CustomEvent('akron:open-settings', { detail: { section: a.section, focus: a.focus || '' } })); } catch (_) { return false; }
  return true;
}
