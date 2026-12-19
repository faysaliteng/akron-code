// Where web links open: beside the chat in Akron's own browser (the agent can
// see and act on the page), or in the computer's default browser. Asked once,
// the first time a link is clicked; changeable in Settings → General. ⌘-click
// (Ctrl-click on Windows and Linux) always does the other one.

import { platformKeys } from '../ide/shortcuts.js';

const KEY = 'autobot:linkOpen';

export function linkPreference() {
  try { const v = localStorage.getItem(KEY); return v === 'app' || v === 'browser' ? v : ''; } catch (_) { return ''; }
}
export function setLinkPreference(v) {
  try { localStorage.setItem(KEY, v === 'browser' ? 'browser' : 'app'); } catch (_) {}
  try { window.dispatchEvent(new CustomEvent('akron:link-open-changed', { detail: v })); } catch (_) {}
}

/** 'app' or 'browser' for one click, given the saved choice and the modifier keys. */
export function linkTarget(pref, { metaKey = false, ctrlKey = false, altKey = false } = {}) {
  const base = pref === 'browser' ? 'browser' : 'app';
  const flip = metaKey || ctrlKey || altKey;
  return flip ? (base === 'app' ? 'browser' : 'app') : base;
}

/**
 * The first-click question, as a small dialog built without React so the link
 * router can show it anywhere. Resolves to 'app', 'browser', or '' if cancelled.
 */
export function askLinkPreference() {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'link-choice-backdrop';
    back.setAttribute('data-testid', 'link-choice');
    back.innerHTML = `
      <div class="link-choice" role="dialog" aria-modal="true" aria-labelledby="link-choice-title">
        <h3 id="link-choice-title">Where should links open?</h3>
        <p class="link-choice-sub">Choose what happens when you click a link.</p>
        <label class="link-choice-opt"><input type="radio" name="link-open" value="app" checked>
          <span><b>Open in Akron</b><small>Opens beside the chat. The agent can see and act on the page.</small></span></label>
        <label class="link-choice-opt"><input type="radio" name="link-open" value="browser">
          <span><b>Open in your browser</b><small>Opens outside the app, in your default browser.</small></span></label>
        <p class="link-choice-hint">${platformKeys('⌘-click')} a link to open it the other way.</p>
        <div class="link-choice-actions"><button type="button" data-act="cancel">Cancel</button><button type="button" data-act="done" class="primary">Done</button></div>
      </div>`;
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(''); } else if (e.key === 'Enter') { e.preventDefault(); done(); } };
    const done = () => { const v = (back.querySelector('input[name="link-open"]:checked') || {}).value || 'app'; setLinkPreference(v); close(v); };
    back.addEventListener('click', (e) => {
      if (e.target === back) return close('');
      const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'cancel') close('');
      if (act === 'done') done();
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(back);
    const first = back.querySelector('button.primary');
    if (first) first.focus();
  });
}
