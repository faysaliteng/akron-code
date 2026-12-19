// Hunt 59 (round 21, group r0): small pure helpers behind the renderer fixes, kept here so
// test/hunt59-r0.test.js can check them without a DOM.
import { isComposingEvent } from './imeGuard.js';

/**
 * Browser pane: a <webview> ref callback must (re)bind when React hands it an element it has not
 * bound yet. Switching "Keep cookies" remounts every guest under a new partition; the old check
 * ("an entry exists for this tab id") skipped the new element, so the tab stopped following its page.
 */
export function webviewNeedsBind(map, id, el) {
  return Boolean(el && map && map[id] !== el);
}

/** A webview event from an iframe (pushState in an embed, a blocked ad failing): not the tab's page. */
export function isSubFrameEvent(e) {
  return Boolean(e && e.isMainFrame === false);
}

/** A page's popup (window.open / target=_blank) opens in a new tab only for http(s); javascript:, file:, data: … are dropped. */
export function popupUrlAction(url) {
  const u = String(url || '').trim();
  if (/^https?:\/\//i.test(u)) return 'tab';
  return 'drop';
}

/** Find bar keys: Enter = next match, Shift+Enter = previous, Escape = close; never while an IME composes. */
export function findKeyAction(e) {
  if (!e || isComposingEvent(e)) return null;
  if (e.key === 'Enter') return e.shiftKey ? 'prev' : 'next';
  if (e.key === 'Escape') return 'close';
  return null;
}

/**
 * The automation suggester only reads the user's own text: send just that (clipped), never whole
 * chats with tool output, images and assistant answers (every chat used to be structured-cloned to
 * the main process on each change of the chat list).
 */
export function slimConvsForSuggest(convs, { perConv = 40, maxChars = 2000 } = {}) {
  const out = [];
  for (const c of Array.isArray(convs) ? convs : []) {
    if (!c || !Array.isArray(c.messages)) continue;
    const msgs = [];
    for (const m of c.messages) {
      if (!m || m.role !== 'user') continue;
      let text = '';
      if (typeof m.content === 'string') text = m.content;
      else if (Array.isArray(m.content)) text = m.content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
      text = text.trim();
      if (text) msgs.push({ role: 'user', content: text.slice(0, maxChars) });
    }
    if (msgs.length) out.push({ id: c.id, messages: msgs.slice(-perConv) });
  }
  return out;
}

/** A request counter: only the newest answer may update the screen (older ones arrive late and are dropped). */
export function createLatestGate() {
  let seq = 0;
  return {
    next() { seq += 1; return seq; },
    isLatest(n) { return n === seq; },
    bump() { seq += 1; },
  };
}

/**
 * Project trust card, after "Allow for this folder": clear it only when the main process answered
 * ok; a changed list asks again; a failed call or a "No" in the confirmation box keeps the card.
 */
export function trustApproveOutcome(r, error) {
  if (error || !r || r.ok === false) {
    return { action: 'keep', error: (r && r.error) || (error && error.message) || 'Could not save the approval. Nothing was allowed.' };
  }
  if (r.declined) return { action: 'keep', error: '' };
  if (Array.isArray(r.changed) && r.changed.length && Array.isArray(r.pending) && r.pending.length) return { action: 'again', items: r.pending };
  return { action: 'clear' };
}

/** A modal closes from its backdrop only when the press AND the release both landed on the backdrop itself. */
export function isBackdropDismiss(downTarget, upTarget, backdrop) {
  return Boolean(backdrop && downTarget === backdrop && upTarget === backdrop);
}

/** The automation form's fields as one comparable key (dirty check before discarding it). */
export function automationFormKey(f) {
  const v = f || {};
  return JSON.stringify([v.name || '', v.description || '', v.prompt || '', v.triggers || []]);
}

/**
 * Media library Delete on a card that shows an edit (Remove BG, Upscale, AI edit): remove the file
 * the card shows, by its path. The original's id would have removed the original instead.
 */
export function mediaDeleteTarget(item, shownPath) {
  const it = item || {};
  const p = String(shownPath || '') || String(it.path || '');
  if (p && p !== it.path) return { id: '', path: p };
  return { id: it.id || '', path: it.path || '' };
}

/** Slack settings save: only a successful answer may replace the fields (an error reply has no token and wiped them). */
export function slackSaveAccepted(r) {
  return Boolean(r && r.ok !== false);
}

/** A rewind that failed (no answer, or ok:false with its errors list): the text to show, or '' when it worked. */
export function rewindFailureText(r) {
  if (r && r.ok !== false) return '';
  const errs = r && Array.isArray(r.errors) ? r.errors.filter(Boolean).map(String) : [];
  return (r && r.error) || errs.slice(0, 3).join('; ') || 'Rewind failed';
}
