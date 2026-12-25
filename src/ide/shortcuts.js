// OS-aware keyboard shortcut labels for macOS vs Windows/Linux. Commands the user can rebind
// (Settings › Shortcuts, src/ide/keybindings.js) show the chord in use.
import { shortcutLabel } from './keybindings.js';
export { matchesShortcut, shortcutLabel } from './keybindings.js';

export function isWinPlatform(overridePlatform) {
  if (overridePlatform) {
    return overridePlatform === 'win32' || overridePlatform === 'linux' || /^win/i.test(String(overridePlatform));
  }
  try {
    const dp = typeof document !== 'undefined' && document.querySelector('.app')?.dataset?.platform;
    if (dp) return dp !== 'darwin';
  } catch (_) {}
  try {
    const navPlat = typeof navigator !== 'undefined' ? (navigator.platform || navigator.userAgent || '') : '';
    if (/Win|Linux|X11/i.test(navPlat) && !/Mac/i.test(navPlat)) return true;
  } catch (_) {}
  return false;
}

export function shortcutLabels(overridePlatform) {
  const isWin = isWinPlatform(overridePlatform);
  const plat = overridePlatform || (isWin ? 'win32' : 'darwin');
  const k = (id) => shortcutLabel(id, plat);
  return {
    isWin,
    mod: isWin ? 'Ctrl+' : '⌘',
    modShift: isWin ? 'Ctrl+Shift+' : '⇧⌘',
    quickOpen: k('quickOpen'),
    inlineEdit: k('inlineEdit'),
    terminalCmdK: k('terminalCmdK'),
    globalSearch: k('globalSearch'),
    goToSymbol: k('goToSymbol'),
    toggleTerminal: k('toggleTerminal'),
    jumpTo: k('jumpTo'), // item 57f: in the agent view, the jump palette
    toggleAgent: k('toggleAgent'),
    save: k('save'),
    saveAll: k('saveAll'),
    commandPalette: k('commandPalette'),
    closeTab: k('closeTab'),
    reopenTab: k('reopenTab'),
    nextTab: k('nextTab'),
    prevTab: k('prevTab'),
    goToLine: k('goToLine'),
    find: k('findInChat'),
    submit: isWin ? 'Ctrl+Enter' : '⌘⏎',
    newTab: k('newWindow'),
    settings: k('settings'),
    quickEntry: isWin ? 'Ctrl+Shift+Space' : '⌘⇧Space',
    revealLabel: isWin ? 'Reveal in Explorer' : 'Reveal in Finder',
  };
}

/** ' (⇧⌘E)' behind a button's name: the chord in use, '' when the user removed it. */
export function keyHint(id, overridePlatform) {
  const label = shortcutLabel(id, overridePlatform || (isWinPlatform() ? 'win32' : 'darwin'));
  return label ? ` (${label})` : '';
}

// Mac key glyphs and the words Windows and Linux use for them (item 70: a
// Windows user saw "⌘⏎" and "⇧⌘D", keys that do not exist on a PC keyboard).
const MAC_MODS = { '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift', '⌘': 'Ctrl' };
const MAC_KEYS = { '⏎': 'Enter', '↵': 'Enter', '⌫': 'Backspace', '⌦': 'Delete', '⎋': 'Esc', '⇥': 'Tab' };
const CHORD = /([⌃⌥⇧⌘]+)([A-Za-z0-9]+|[^\sA-Za-z0-9⌃⌥⇧⌘-])?/g;

/**
 * A shortcut label written the Mac way ("⇧⌘D", "⌘⏎ Approve", "⌘-click") as this
 * computer writes it: unchanged on a Mac, "Ctrl+Shift+D", "Ctrl+Enter Approve",
 * "Ctrl-click" on Windows and Linux.
 */
export function platformKeys(label, overridePlatform) {
  const s = String(label == null ? '' : label);
  if (!isWinPlatform(overridePlatform)) return s;
  return s
    .replace(CHORD, (_m, mods, key) => {
      const set = new Set([...mods].map((c) => MAC_MODS[c]));
      const names = ['Ctrl', 'Alt', 'Shift'].filter((x) => set.has(x));
      const k = key ? (MAC_KEYS[key] || key) : '';
      return names.join('+') + (k ? '+' + k : '');
    })
    .replace(/[⏎↵⌫⌦⎋⇥]/g, (c) => MAC_KEYS[c]);
}
