// Where web links open: beside the chat in Akron's own browser (the agent can
// see and act on the page), or in the computer's default browser. Asked once,
// the first time a link is clicked; changeable in Settings → General. ⌘-click
// (Ctrl-click on Windows and Linux) always does the other one.

import { platformKeys } from '../ide/shortcuts.js';
import { isComposingEvent } from './imeGuard.js';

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
        <p class="link-choice-hint"><kbd>${platformKeys('⌘-click')}</kbd> a link to open it the other way.</p>
        <div class="link-choice-actions"><button type="button" data-act="cancel">Cancel</button><button type="button" data-act="done" class="primary">Done</button></div>
      </div>`;
    // Hunt 59 r4, item 5: Enter on a focused button is that button (Cancel cancels), not Done; an
    // IME's Enter picks a candidate; Tab stays inside the dialog; focus goes back where it was.
    const opener = document.activeElement;
    const close = (v) => {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      try { if (opener && typeof opener.focus === 'function' && opener.isConnected !== false) opener.focus(); } catch (_) {}
      resolve(v);
    };
    const focusables = () => [...back.querySelectorAll('input[name="link-open"]:checked, button')];
    const onKey = (e) => {
      if (isComposingEvent(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); close(''); return; }
      if (e.key === 'Tab') {
        const f = focusables();
        if (!f.length) return;
        const i = f.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i < 0 || i >= f.length - 1 ? 0 : i + 1);
        e.preventDefault();
        f[next].focus();
        return;
      }
      if (e.key === 'Enter') {
        const t = e.target;
        if (t && t.tagName === 'BUTTON' && back.contains(t)) return; // the button's own click runs
        e.preventDefault();
        if (t && back.contains(t)) done(); // Enter from outside the dialog commits nothing
      }
    };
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
