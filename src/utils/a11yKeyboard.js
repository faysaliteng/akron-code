// One keyboard layer for every menu, pop-up and dialog in the window (roadmap Phase 2: full keyboard
// navigation). Components keep their own key handling; this only fills the gaps, the same way for all:
//   - focus moves into a dialog or menu when it opens (unless it put focus somewhere itself),
//   - focus goes back to the control that opened it when it closes,
//   - Tab stays inside a modal dialog (aria-modal="true"),
//   - arrow keys, Home and End move through the items of a menu, list box, tab list or toolbar,
//   - Escape closes the innermost open menu or dialog that a component did not close itself.
// It listens on window (after the components' own listeners) and never acts on a key a component
// already handled (event.defaultPrevented). Installed once from src/main.jsx.
import { focusableIn, moveFocusByArrow, trapTabKey, MENU_ITEMS } from './a11y.js';

export const OVERLAY = '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"]';
const ARROW_GROUP = '[role="menu"],[role="menubar"],[role="listbox"],[role="tablist"],[role="toolbar"],[role="radiogroup"],[role="tree"],[data-arrow-nav]';
// A dialog's own close button: marked data-dismiss, or named exactly "Close". (Menus never use this:
// a menu item called "Close tab" is an action, not the menu's close button.)
const CLOSE_CONTROL = '[data-dismiss],button[aria-label="Close"],button[title="Close"]';
const BACKDROP = /(^|[\s-])(backdrop|overlay|scrim)(\s|$|-)/;

const isEditable = (el) => Boolean(el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
  || (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file)$/i.test(el.type || ''))));
const isModal = (el) => el.getAttribute('aria-modal') === 'true';
const isMenu = (el) => el.getAttribute('role') === 'menu';

/** The element that closes this overlay when Escape is pressed: its close button, else its backdrop. */
export function closeTargetFor(el) {
  const btn = isMenu(el) ? null : el.querySelector(CLOSE_CONTROL);
  if (btn) return { kind: 'button', el: btn };
  for (let n = el, i = 0; n && i < 3; n = n.parentElement, i++) {
    if (typeof n.className === 'string' && BACKDROP.test(n.className)) return { kind: 'backdrop', el: n };
  }
  return { kind: 'outside', el: null };
}

export function installKeyboardAccess(win = typeof window !== 'undefined' ? window : null) {
  if (!win || !win.document || win.__akronKeyboardAccess) return () => {};
  const doc = win.document;
  const tracked = []; // { el, opener }
  let current = null;
  let previous = null;

  const onFocusIn = (e) => {
    if (e.target === current) return;
    previous = current;
    current = e.target;
  };

  const track = (el) => {
    if (tracked.some((t) => t.el === el)) return;
    const active = doc.activeElement;
    const opener = active && el.contains(active) ? previous : active;
    const entry = { el, opener: opener && opener !== doc.body ? opener : null };
    tracked.push(entry);
    // After the component's own effects: only move focus if nothing inside has it yet.
    win.setTimeout(() => {
      if (!el.isConnected || el.contains(doc.activeElement)) return;
      // Never pull the caret out of a text box for a menu or pop-up that is not modal.
      if (!isModal(el) && isEditable(doc.activeElement)) return;
      if (el.closest('[hidden],[aria-hidden="true"]')) return;
      const first = el.querySelector('[autofocus],[data-autofocus]')
        || (isMenu(el) ? [...el.querySelectorAll(MENU_ITEMS)].find((x) => !x.disabled && x.getClientRects().length) : null)
        || el.querySelector('[aria-current="page"],[aria-selected="true"][role="tab"]')
        || focusableIn(el)[0];
      if (first && first.focus) first.focus({ preventScroll: true });
      else if (isModal(el)) { if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1'); el.focus({ preventScroll: true }); }
    }, 40);
  };

  const sweep = () => {
    for (let i = tracked.length - 1; i >= 0; i--) {
      const t = tracked[i];
      if (t.el.isConnected) continue;
      tracked.splice(i, 1);
      const a = doc.activeElement;
      const lost = !a || a === doc.body || !a.isConnected;
      if (lost && t.opener && t.opener.isConnected && typeof t.opener.focus === 'function') t.opener.focus({ preventScroll: true });
    }
  };

  const mo = new win.MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(OVERLAY)) track(n);
        for (const x of n.querySelectorAll(OVERLAY)) track(x);
      }
    }
    sweep();
  });

  const topModal = () => {
    for (let i = tracked.length - 1; i >= 0; i--) if (tracked[i].el.isConnected && isModal(tracked[i].el)) return tracked[i].el;
    return null;
  };

  const overlayFor = (target) => {
    if (target && target !== doc.body && target.isConnected) {
      for (let i = tracked.length - 1; i >= 0; i--) {
        const el = tracked[i].el;
        if (el.isConnected && el.contains(target)) return el;
      }
      return null;
    }
    // Focus was lost (on <body>): the newest open menu or modal dialog.
    for (let i = tracked.length - 1; i >= 0; i--) {
      const el = tracked[i].el;
      if (el.isConnected && (isMenu(el) || isModal(el))) return el;
    }
    return null;
  };

  const press = (el, types) => {
    for (const type of types) {
      const Ev = type.startsWith('pointer') && win.PointerEvent ? win.PointerEvent : win.MouseEvent;
      el.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, view: win, button: 0 }));
    }
  };

  const onKeyDown = (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const target = e.target && e.target.nodeType === 1 ? e.target : doc.activeElement;
    if (e.key === 'Tab') {
      const modal = topModal();
      if (modal) trapTabKey(e, modal);
      return;
    }
    if (e.key === 'Escape') {
      const el = overlayFor(target);
      if (!el) return;
      // A draft in a text area inside a dialog is never thrown away by Escape.
      if (!isMenu(el) && target && (target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const how = closeTargetFor(el);
      e.preventDefault();
      if (how.kind === 'button') how.el.click();
      else if (how.kind === 'backdrop') press(how.el, ['pointerdown', 'mousedown', 'mouseup', 'click']);
      else press(doc.body, ['pointerdown', 'mousedown', 'mouseup', 'click']);
      return;
    }
    if (!/^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End)$/.test(e.key) || e.altKey || e.metaKey || e.ctrlKey) return;
    const group = target && target.closest ? target.closest(ARROW_GROUP) : null;
    if (!group) return;
    const role = group.getAttribute('role');
    const orientation = group.getAttribute('aria-orientation') || (/^(menubar|tablist|toolbar)$/.test(role || '') ? 'horizontal' : 'vertical');
    if (isEditable(target)) {
      // From a search box at the top of a menu, Down goes to the first item; other keys move the caret.
      if (!(e.key === 'ArrowDown' && role === 'menu')) return;
    }
    const selector = role === 'tablist' ? '[role="tab"]' : role === 'tree' ? '[role="treeitem"]' : role === 'radiogroup' ? '[role="radio"],input[type="radio"]' : MENU_ITEMS;
    // In a tree, Left/Right fold and unfold (the tree item handles them); only Up/Down/Home/End move.
    if (role === 'tree' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    moveFocusByArrow(e, group, { selector, orientation });
  };

  doc.addEventListener('focusin', onFocusIn, true);
  win.addEventListener('keydown', onKeyDown);
  mo.observe(doc.body, { childList: true, subtree: true });
  for (const el of doc.querySelectorAll(OVERLAY)) tracked.push({ el, opener: null });
  win.__akronKeyboardAccess = true;
  return () => {
    mo.disconnect();
    doc.removeEventListener('focusin', onFocusIn, true);
    win.removeEventListener('keydown', onKeyDown);
    win.__akronKeyboardAccess = false;
  };
}
