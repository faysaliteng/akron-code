// OS-aware keyboard shortcut labels for macOS vs Windows/Linux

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
  return {
    isWin,
    mod: isWin ? 'Ctrl+' : '⌘',
    modShift: isWin ? 'Ctrl+Shift+' : '⇧⌘',
    quickOpen: isWin ? 'Ctrl+P' : '⌘P',
    inlineEdit: isWin ? 'Ctrl+K' : '⌘K',
    globalSearch: isWin ? 'Ctrl+Shift+F' : '⇧⌘F',
    goToSymbol: isWin ? 'Ctrl+Shift+O' : '⇧⌘O',
    toggleTerminal: isWin ? 'Ctrl+J' : '⌘J',
    jumpTo: isWin ? 'Ctrl+J' : '⌘J', // item 57f: in the agent view, the jump palette
    toggleAgent: isWin ? 'Ctrl+B' : '⌘B',
    save: isWin ? 'Ctrl+S' : '⌘S',
    saveAll: isWin ? 'Ctrl+Alt+S' : '⌥⌘S',
    commandPalette: isWin ? 'Ctrl+Shift+P' : '⇧⌘P',
    closeTab: isWin ? 'Ctrl+W' : '⌘W',
    reopenTab: isWin ? 'Ctrl+Shift+T' : '⇧⌘T',
    nextTab: isWin ? 'Ctrl+Tab' : '⌃Tab',
    prevTab: isWin ? 'Ctrl+Shift+Tab' : '⌃⇧Tab',
    goToLine: isWin ? 'Ctrl+G' : '⌃G',
    find: isWin ? 'Ctrl+F' : '⌘F',
    submit: isWin ? 'Ctrl+Enter' : '⌘⏎',
    newTab: isWin ? 'Ctrl+N' : '⌘N',
    settings: isWin ? 'Ctrl+,' : '⌘,',
    quickEntry: isWin ? 'Ctrl+Shift+Space' : '⌘⇧Space',
    revealLabel: isWin ? 'Reveal in Explorer' : 'Reveal in Finder',
  };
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
