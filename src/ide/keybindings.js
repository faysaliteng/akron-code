// Custom keybindings (Cursor parity, 11 Dec 2026). One list of Akron's keyboard commands with their
// default chords; the user's own chords (Settings › Shortcuts, or imported from VS Code's
// keybindings.json) are kept in ~/.autobot/keybindings.json by electron/keybindings.js and loaded
// here. Every shortcut handler asks matchesShortcut(event, id), so a changed chord works at once.
//
// A chord is written "Mod+Shift+P": Mod is ⌘ on a Mac and Ctrl elsewhere. Stored chords are
// resolved for this computer ("Cmd+Shift+P" on a Mac, "Ctrl+Shift+P" on Windows and Linux).
// Only single chords: VS Code's two-step chords ("cmd+k cmd+s") are reported as not supported.

// scope: where the command listens. 'global' = anywhere in the window, 'agent' = the agent view,
// 'ide' = the IDE view, 'editor' = inside the code editor, 'terminal' = inside an IDE terminal.
// menu: the command is an application-menu item (its accelerator is set by the main process).
export const KEY_COMMANDS = [
  { id: 'newWindow', label: 'New window', scope: 'global', def: 'Mod+N', menu: true },
  { id: 'settings', label: 'Open Settings', scope: 'global', def: 'Mod+,', menu: true },
  { id: 'toggleWorkbench', label: 'Switch between Agent and IDE view', scope: 'global', def: 'Mod+Shift+E' },
  { id: 'paneBrowser', label: 'Toggle the Browser pane', scope: 'global', def: 'Mod+Shift+B' },
  { id: 'paneReview', label: 'Toggle the Changes (review) pane', scope: 'global', def: 'Mod+Shift+D' },
  { id: 'paneRunlog', label: 'Toggle Background tasks', scope: 'global', def: 'Mod+Shift+K' },
  { id: 'paneSubagents', label: 'Toggle Subagents', scope: 'global', def: 'Mod+Shift+U' },
  { id: 'paneSideChat', label: 'Toggle the side chat', scope: 'global', def: 'Mod+;' },
  { id: 'dictate', label: 'Voice typing on or off', scope: 'global', def: 'Mod+Shift+M' },
  { id: 'commandCenter', label: 'Command palette (agent view)', scope: 'agent', def: 'Mod+K' },
  { id: 'jumpTo', label: 'Jump to a chat, branch, PR or port', scope: 'agent', def: 'Mod+J' },
  { id: 'findInChat', label: 'Find in chat', scope: 'agent', def: 'Mod+F' },
  { id: 'searchChats', label: 'Search all chats', scope: 'agent', def: 'Mod+Shift+F' },
  { id: 'quickOpen', label: 'Quick Open file', scope: 'ide', def: 'Mod+P' },
  { id: 'commandPalette', label: 'Command palette (IDE)', scope: 'ide', def: 'Mod+Shift+P' },
  { id: 'goToSymbol', label: 'Go to Symbol in Editor', scope: 'ide', def: 'Mod+Shift+O' },
  { id: 'globalSearch', label: 'Project Search & Replace', scope: 'ide', def: 'Mod+Shift+F' },
  { id: 'toggleTerminal', label: 'Toggle Terminal / Problems', scope: 'ide', def: 'Mod+J' },
  { id: 'toggleAgent', label: 'Toggle the Agent Dock', scope: 'ide', def: 'Mod+B' },
  { id: 'saveAll', label: 'Save all files', scope: 'ide', def: 'Mod+Alt+S' },
  { id: 'goToLine', label: 'Go to Line', scope: 'ide', def: 'Ctrl+G' },
  { id: 'closeTab', label: 'Close editor tab', scope: 'ide', def: 'Mod+W' },
  { id: 'reopenTab', label: 'Reopen closed tab', scope: 'ide', def: 'Mod+Shift+T' },
  { id: 'nextTab', label: 'Next editor tab', scope: 'ide', def: 'Ctrl+Tab' },
  { id: 'prevTab', label: 'Previous editor tab', scope: 'ide', def: 'Ctrl+Shift+Tab' },
  { id: 'save', label: 'Save file', scope: 'editor', def: 'Mod+S' },
  { id: 'inlineEdit', label: 'Inline AI Edit', scope: 'editor', def: 'Mod+K' },
  { id: 'terminalCmdK', label: 'Terminal: command from plain English', scope: 'terminal', def: 'Mod+K' },
  { id: 'terminalFind', label: 'Find in Terminal', scope: 'terminal', def: 'Mod+F' },
];

const BY_ID = new Map(KEY_COMMANDS.map((c) => [c.id, c]));
export const keyCommand = (id) => BY_ID.get(id) || null;

export function isMacPlatform(overridePlatform) {
  if (overridePlatform) return overridePlatform === 'darwin' || /^mac/i.test(String(overridePlatform));
  try {
    const dp = typeof document !== 'undefined' && document.querySelector('.app')?.dataset?.platform;
    if (dp) return dp === 'darwin';
  } catch (_) {}
  try {
    const p = typeof navigator !== 'undefined' ? (navigator.platform || navigator.userAgent || '') : '';
    return /Mac/i.test(p);
  } catch (_) {}
  return false;
}

// ---- chords ---------------------------------------------------------------------------------
const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];
const MOD_ALIASES = {
  ctrl: 'Ctrl', control: 'Ctrl', ctl: 'Ctrl', alt: 'Alt', option: 'Alt', opt: 'Alt', shift: 'Shift',
  cmd: 'Cmd', command: 'Cmd', meta: 'Cmd', win: 'Cmd', super: 'Cmd', mod: 'Mod', cmdorctrl: 'Mod', commandorcontrol: 'Mod',
};
const KEY_ALIASES = {
  esc: 'Escape', escape: 'Escape', enter: 'Enter', return: 'Enter', tab: 'Tab', space: 'Space', ' ': 'Space',
  backspace: 'Backspace', delete: 'Delete', del: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', plus: 'Plus', '+': 'Plus',
  oem_comma: ',', oem_period: '.', oem_1: ';', oem_2: '/', oem_3: '`', oem_4: '[', oem_5: '\\', oem_6: ']', oem_7: "'", oem_minus: '-', oem_plus: '=',
};
const PUNCT = new Set([',', '.', ';', '/', '`', '[', ']', '\\', "'", '-', '=']);

function normKey(raw) {
  const s = String(raw == null ? '' : raw);
  if (!s) return '';
  const low = s.toLowerCase();
  if (KEY_ALIASES[low]) return KEY_ALIASES[low];
  if (/^[a-z0-9]$/i.test(s)) return s.toUpperCase();
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(s)) return s.toUpperCase();
  if (/^numpad[0-9]$/i.test(s)) return 'Numpad' + s.slice(6);
  if (PUNCT.has(s)) return s;
  return '';
}

/**
 * "mod+shift+p" / "Shift+Cmd+P" → "Cmd+Shift+P" (Mac) or "Ctrl+Shift+P"; '' when it is not one
 * chord Akron can use (no key, a two-step chord, or a key it does not know).
 */
export function normalizeChord(raw, overridePlatform) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || /\s/.test(s.replace(/\s*\+\s*/g, '+'))) return '';
  const mac = isMacPlatform(overridePlatform);
  // "+" as the key: "Ctrl++" or "Ctrl+Plus".
  const parts = s.replace(/\s*\+\s*/g, '+').replace(/\+\+$/, '+Plus').split('+').filter(Boolean);
  const mods = new Set();
  let key = '';
  for (const p of parts) {
    const m = MOD_ALIASES[p.toLowerCase()];
    if (m) {
      if (key) return '';
      if (m === 'Mod') mods.add(mac ? 'Cmd' : 'Ctrl');
      else if (m === 'Cmd' && !mac && p.toLowerCase() === 'cmd') mods.add('Ctrl'); // a Mac chord read on a PC
      else mods.add(m);
      continue;
    }
    if (key) return '';
    key = normKey(p);
    if (!key) return '';
  }
  if (!key) return '';
  return [...MOD_ORDER.filter((m) => mods.has(m)), key].join('+');
}

/** A chord safe to bind globally: has Ctrl/Alt/Cmd (or Mod), or is an F-key (F1-F24, Shift+F-key), so plain typing is never taken over. Same rule as the Shortcuts editor. */
export function isSafeChord(chord) {
  const c = String(chord || '');
  return /(^|\+)(Ctrl|Alt|Cmd|Mod|Meta)\+/.test(c) || /^(Shift\+)?F([1-9]|1\d|2[0-4])$/.test(c);
}

const LONE_KEYS = ['Control', 'Shift', 'Alt', 'Meta', 'OS', 'Hyper', 'Super', 'CapsLock', 'Fn', 'FnLock', 'AltGraph', 'Process'];
const PUNCT_BY_CODE = { Comma: ',', Period: '.', Semicolon: ';', Slash: '/', Backquote: '`', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Quote: "'", Minus: '-', Equal: '=', Space: 'Space' };

/** The key a physical position gives on a US keyboard (KeyW -> W, Digit1 -> 1, Comma -> ','). */
function keyFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return PUNCT_BY_CODE[code] || '';
}

/** The typed character as a chord key, or '' when the layout gave no usable Latin character. */
function typedKey(k, macOption) {
  if (/^[a-z]$/i.test(k)) return k.toUpperCase();
  if (macOption) return ''; // Option changes digits and punctuation on a Mac (Option+5 is "[" on German): use the key's place
  if (/^[0-9]$/.test(k)) return k;
  if (k === ' ') return 'Space';
  if (PUNCT.has(k)) return k;
  return '';
}

/**
 * The chord a keydown event makes, in normalizeChord's form ('' for a lone modifier).
 * Letters, digits and punctuation come from the typed key (e.key), so Cmd+Z is undo on AZERTY and
 * Dvorak too, the same as Monaco's own layout-aware bindings. The key's place (e.code) is used only
 * when the layout gives no Latin character: Cyrillic or Greek letters, a shifted symbol ("!", "<"),
 * a dead key, or a character the Mac Option key changed.
 */
export function eventChord(e, overridePlatform) {
  if (!e) return '';
  const mac = isMacPlatform(overridePlatform);
  const code = String(e.code || '');
  const k = String(e.key || '');
  if (LONE_KEYS.includes(k)) return '';
  let key = '';
  if (/^Numpad[0-9]$/.test(code)) key = code;
  else if (k.length === 1 || k === 'Dead' || k === 'Unidentified' || !k) key = typedKey(k, mac && !!e.altKey) || keyFromCode(code);
  else key = normKey(k);
  if (!key) return '';
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Cmd'); // on Windows and Linux the Windows key reads as Cmd (shown "Win")
  return [...MOD_ORDER.filter((m) => mods.includes(m)), key].join('+');
}

// ---- the user's map --------------------------------------------------------------------------
let overrides = {}; // id -> chord | null (null = no shortcut)
const listeners = new Set();

/** Load the saved map (electron/keybindings.js); unknown ids and unusable chords are dropped. */
export function setKeybindingOverrides(map, overridePlatform) {
  const next = {};
  if (map && typeof map === 'object') {
    for (const [id, v] of Object.entries(map)) {
      if (!BY_ID.has(id)) continue;
      if (v === null || v === '') { next[id] = null; continue; }
      const c = normalizeChord(v, overridePlatform);
      if (c) next[id] = c;
    }
  }
  overrides = next;
  for (const fn of listeners) { try { fn(overrides); } catch (_) {} }
  return overrides;
}
export const getKeybindingOverrides = () => ({ ...overrides });
export function subscribeKeybindings(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export const defaultChord = (id, overridePlatform) => { const c = BY_ID.get(id); return c ? normalizeChord(c.def, overridePlatform) : ''; };

/** The chord in use for a command ('' when the user removed it). */
export function effectiveChord(id, overridePlatform, map = overrides) {
  if (map && Object.prototype.hasOwnProperty.call(map, id)) return map[id] || '';
  return defaultChord(id, overridePlatform);
}

/** Does this keydown trigger the command? */
export function matchesShortcut(e, id, overridePlatform) {
  const want = effectiveChord(id, overridePlatform);
  return Boolean(want) && eventChord(e, overridePlatform) === want;
}

// ---- display ---------------------------------------------------------------------------------
const MAC_GLYPH = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Cmd: '⌘' };
const MAC_KEY = { Enter: '⏎', Backspace: '⌫', Delete: '⌦', Escape: '⎋', Up: '↑', Down: '↓', Left: '←', Right: '→', Plus: '+' };

/** "⇧⌘P" on a Mac, "Ctrl+Shift+P" elsewhere; '' for no chord. */
export function chordLabel(chord, overridePlatform) {
  const c = normalizeChord(chord, overridePlatform);
  if (!c) return '';
  const parts = c.split('+');
  const key = parts.pop();
  if (isMacPlatform(overridePlatform)) return parts.map((m) => MAC_GLYPH[m]).join('') + (MAC_KEY[key] || key);
  return [...parts.map((m) => (m === 'Cmd' ? 'Win' : m)), key === 'Plus' ? '+' : key].join('+');
}
export const shortcutLabel = (id, overridePlatform) => chordLabel(effectiveChord(id, overridePlatform), overridePlatform);

// ---- conflicts -------------------------------------------------------------------------------
function scopesOverlap(a, b) {
  if (a === b || a === 'global' || b === 'global') return true;
  const inIde = (s) => s === 'ide' || s === 'editor' || s === 'terminal';
  return (a === 'ide' && inIde(b)) || (b === 'ide' && inIde(a));
}

/** [{ chord, ids: [a, b] }] for commands that would answer the same chord in the same place. */
export function findConflicts(map = overrides, overridePlatform) {
  const out = [];
  const rows = KEY_COMMANDS.map((c) => ({ c, chord: effectiveChord(c.id, overridePlatform, map) })).filter((r) => r.chord);
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[i].chord === rows[j].chord && scopesOverlap(rows[i].c.scope, rows[j].c.scope)) out.push({ chord: rows[i].chord, ids: [rows[i].c.id, rows[j].c.id] });
    }
  }
  return out;
}
/** Commands that `chord` would clash with if `id` took it. */
export function conflictsFor(id, chord, map = overrides, overridePlatform) {
  const c = BY_ID.get(id);
  const want = normalizeChord(chord, overridePlatform);
  if (!c || !want) return [];
  return KEY_COMMANDS.filter((o) => o.id !== id && effectiveChord(o.id, overridePlatform, map) === want && scopesOverlap(o.scope, c.scope)).map((o) => o.id);
}

/** The map to save: only chords that differ from the defaults. */
export function compactOverrides(map, overridePlatform) {
  const out = {};
  for (const [id, v] of Object.entries(map || {})) {
    if (!BY_ID.has(id)) continue;
    if (v === null || v === '') { if (defaultChord(id, overridePlatform)) out[id] = null; continue; }
    const c = normalizeChord(v, overridePlatform);
    if (c && c !== defaultChord(id, overridePlatform)) out[id] = c;
  }
  return out;
}

// ---- Monaco ----------------------------------------------------------------------------------
/** A Monaco keybinding number for a chord, or 0 when Monaco cannot take it. */
export function toMonacoKeybinding(chord, monaco, overridePlatform) {
  const c = normalizeChord(chord, overridePlatform);
  if (!c || !monaco || !monaco.KeyMod || !monaco.KeyCode) return 0;
  const mac = isMacPlatform(overridePlatform);
  const parts = c.split('+');
  const key = parts.pop();
  const { KeyMod, KeyCode } = monaco;
  let n = 0;
  for (const m of parts) {
    if (m === 'Shift') n |= KeyMod.Shift;
    else if (m === 'Alt') n |= KeyMod.Alt;
    else if (m === 'Cmd') n |= mac ? KeyMod.CtrlCmd : KeyMod.WinCtrl;
    else if (m === 'Ctrl') n |= mac ? KeyMod.WinCtrl : KeyMod.CtrlCmd;
  }
  const named = {
    ',': 'Comma', '.': 'Period', ';': 'Semicolon', '/': 'Slash', '`': 'Backquote', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', "'": 'Quote', '-': 'Minus', '=': 'Equal',
    Up: 'UpArrow', Down: 'DownArrow', Left: 'LeftArrow', Right: 'RightArrow', Plus: 'Equal',
  };
  let name = named[key] || key;
  if (/^[A-Z]$/.test(key)) name = 'Key' + key;
  else if (/^[0-9]$/.test(key)) name = 'Digit' + key;
  const code = KeyCode[name];
  return typeof code === 'number' ? (n | code) : 0;
}

// ---- VS Code keybindings.json ----------------------------------------------------------------
// VS Code command → Akron command. Commands Akron does not have are reported, not guessed.
export const VSCODE_COMMAND_MAP = {
  'workbench.action.quickOpen': 'quickOpen',
  'workbench.action.showCommands': 'commandPalette',
  'workbench.action.gotoSymbol': 'goToSymbol',
  'workbench.action.findInFiles': 'globalSearch',
  'workbench.view.search': 'globalSearch',
  'workbench.action.replaceInFiles': 'globalSearch',
  'workbench.action.terminal.toggleTerminal': 'toggleTerminal',
  'workbench.action.togglePanel': 'toggleTerminal',
  'workbench.action.toggleAuxiliaryBar': 'toggleAgent',
  'workbench.action.toggleSidebarVisibility': 'toggleAgent',
  'workbench.action.files.saveAll': 'saveAll',
  'workbench.action.files.save': 'save',
  'workbench.action.gotoLine': 'goToLine',
  'workbench.action.closeActiveEditor': 'closeTab',
  'workbench.action.reopenClosedEditor': 'reopenTab',
  'workbench.action.nextEditor': 'nextTab',
  'workbench.action.previousEditor': 'prevTab',
  'workbench.action.openSettings': 'settings',
  'workbench.action.openSettings2': 'settings',
  'workbench.action.newWindow': 'newWindow',
  'workbench.action.terminal.find': 'terminalFind',
  'workbench.action.terminal.chat.start': 'terminalCmdK',
  'inlineChat.start': 'inlineEdit',
  'aipopup.action.modal.generate': 'inlineEdit', // Cursor's Cmd-K
};

/** Two chords are the same key when they differ only in Cmd vs Ctrl (a keybindings.json from the other platform). */
function sameKeyAcrossPlatforms(a, b) {
  if (!a || !b) return false;
  const swap = (c) => c.split('+').map((p) => (p === 'Cmd' ? 'Ctrl' : p)).sort().join('+');
  return a === b || swap(a) === swap(b);
}

/**
 * entries: VS Code keybindings.json (already parsed: an array of { key, command, when? }).
 * Returns { bindings: { id: chord | null }, mapped: [{ command, id, chord }], unmapped: [command],
 * unsupported: [{ command, key, reason }], removed: [command], removedIds: [id], kept: [{ command, key }] }.
 * Entries apply in order and the last one for a command wins, as in VS Code. A "-command" entry
 * removes that command's shortcut in Akron too (bindings[id] = null): when it names no key, or the key
 * the command has at that point (Akron's default or one set earlier in the file; Cmd and Ctrl are taken
 * as the same key, so a file from the other platform works). A removal of some other key changes
 * nothing and is listed in `kept`.
 */
export function importVsCodeKeybindings(entries, overridePlatform) {
  const state = {}; // id -> chord | null, in file order
  const mappedBy = new Map(); // id -> { command, id, chord }
  const removedBy = new Map(); // id -> command
  const unmapped = new Set();
  const unsupported = [];
  const kept = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e !== 'object' || typeof e.command !== 'string') continue;
    let command = e.command.trim();
    if (!command) continue;
    const raw = String(e.key || '').trim();
    if (command.startsWith('-')) { // "-command": removes a binding of that command
      command = command.slice(1).trim();
      const id = VSCODE_COMMAND_MAP[command];
      if (!id) continue;
      const current = Object.prototype.hasOwnProperty.call(state, id) ? state[id] : defaultChord(id, overridePlatform);
      if (current === null) { removedBy.set(id, command); continue; }
      const chord = raw ? normalizeChord(raw, overridePlatform) : '';
      if (!raw || sameKeyAcrossPlatforms(chord, current)) {
        state[id] = null;
        mappedBy.delete(id);
        removedBy.set(id, command);
      } else kept.push({ command, key: raw });
      continue;
    }
    const id = VSCODE_COMMAND_MAP[command];
    if (!id) { unmapped.add(command); continue; }
    if (/\S\s+\S/.test(raw.replace(/\s*\+\s*/g, '+'))) { unsupported.push({ command, key: raw, reason: 'two-step chord' }); continue; }
    const chord = normalizeChord(raw, overridePlatform);
    if (!chord) { unsupported.push({ command, key: raw, reason: 'key not understood' }); continue; }
    if (!isSafeChord(chord)) { unsupported.push({ command, key: raw, reason: 'needs Ctrl, Alt or Cmd' }); continue; }
    state[id] = chord;
    removedBy.delete(id);
    mappedBy.delete(id); // keep the latest last
    mappedBy.set(id, { command, id, chord });
  }
  const bindings = {};
  for (const [id, v] of Object.entries(state)) bindings[id] = v;
  return {
    bindings,
    mapped: [...mappedBy.values()],
    unmapped: [...unmapped].sort(),
    unsupported,
    removed: [...new Set(removedBy.values())].sort(),
    removedIds: [...removedBy.keys()],
    kept,
  };
}

// ---- start-up --------------------------------------------------------------------------------
let started = false;
/** Load the saved map from the main process and follow its changes (Settings, settings sync). */
export function startKeybindings() {
  if (started || typeof window === 'undefined' || !window.autobot) return () => {};
  started = true;
  const api = window.autobot;
  try { Promise.resolve(api.keybindingsGet && api.keybindingsGet()).then((r) => { if (r && r.ok) setKeybindingOverrides(r.bindings); }).catch(() => {}); } catch (_) {}
  const off = api.onKeybindingsChanged ? api.onKeybindingsChanged((info) => {
    if (info && info.bindings) setKeybindingOverrides(info.bindings);
    else if (api.keybindingsGet) api.keybindingsGet().then((r) => { if (r && r.ok) setKeybindingOverrides(r.bindings); }).catch(() => {});
  }) : null;
  return () => { started = false; if (typeof off === 'function') off(); };
}

/** Save a map (compacted to the chords that differ from the defaults) and use it at once. */
export async function saveKeybindings(map) {
  const compact = compactOverrides(map);
  const before = { ...overrides };
  setKeybindingOverrides(compact);
  const api = typeof window !== 'undefined' ? window.autobot : null;
  if (api && api.keybindingsSet) {
    let r;
    try { r = await api.keybindingsSet(compact); } catch (err) { setKeybindingOverrides(before); throw err; }
    // Not saved: put the shortcuts back to the saved map, so what works now is what works after a restart.
    if (r && r.ok === false) { setKeybindingOverrides(before); throw new Error(r.error || 'Could not save the shortcuts.'); }
  }
  return compact;
}
