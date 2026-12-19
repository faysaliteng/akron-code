'use strict';
// Custom keybindings (Cursor parity): the user's chords live in <AUTOBOT_HOME>/keybindings.json
//   { "version": 1, "bindings": { "<commandId>": "<chord>" | null } }
// (only the ones that differ from the defaults; null = the command has no shortcut). The command
// list, defaults, matching and the VS Code mapping are in src/ide/keybindings.js; this module
// stores the map, gives the application menu its accelerators (New Window, Settings), reads VS
// Code's keybindings.json for the import, and tells every window when the map changed
// (settings sync writes it through writeKeybindings too).
const fs = require('fs');
const os = require('os');
const path = require('path');

const ID_RE = /^[A-Za-z][A-Za-z0-9]{1,40}$/;
const CHORD_RE = /^[A-Za-z0-9+,.;/`[\]\\'=-]{1,40}$/;
const MAX_BINDINGS = 200;
// Same rule as the Shortcuts editor (src/ide/keybindings.js isSafeChord): a modifier, or an F-key.
const SAFE_CHORD_RE = /(^|\+)(Ctrl|Alt|Cmd|Mod|Meta|CmdOrCtrl|CommandOrControl)\+|^(Shift\+)?F([1-9]|1\d|2[0-4])$/i;

const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const file = () => path.join(home(), 'keybindings.json');

/** Keep only well-formed ids and chords (the renderer normalises chords; this guards the file). */
function sanitize(bindings) {
  const out = {};
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return out;
  for (const [id, v] of Object.entries(bindings).slice(0, MAX_BINDINGS)) {
    if (!ID_RE.test(id)) continue;
    if (v === null) out[id] = null;
    else if (typeof v === 'string' && CHORD_RE.test(v) && SAFE_CHORD_RE.test(v)) out[id] = v;
  }
  return out;
}

function readKeybindings() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return sanitize(j && j.bindings);
  } catch (_) { return {}; }
}

let onChange = null;
function writeKeybindings(bindings) {
  const clean = sanitize(bindings);
  const f = file();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, bindings: clean }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
  if (onChange) { try { onChange(clean); } catch (_) {} }
  return clean;
}

// ---- application menu ----------------------------------------------------------------------
const MENU_DEFAULTS = { newWindow: 'CmdOrCtrl+N', settings: 'CmdOrCtrl+,' };

/** An Electron accelerator for a stored chord ("Cmd+Shift+P" → "Command+Shift+P"); '' when unusable. */
function toAccelerator(chord, platform = process.platform) {
  const parts = String(chord || '').split('+').filter(Boolean);
  const key = parts.pop();
  if (!key) return '';
  const mods = parts.map((m) => ({ Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift', Cmd: platform === 'darwin' ? 'Command' : 'Super' }[m]));
  if (mods.some((m) => !m)) return '';
  const k = { Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right', Plus: 'Plus', Escape: 'Escape', Enter: 'Enter', Space: 'Space', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete' }[key] || key;
  return [...mods, k].join('+');
}

/** The menu accelerator for a menu command: the user's chord, none (undefined) if removed, else the default. */
function menuAccelerator(id, bindings = readKeybindings()) {
  if (Object.prototype.hasOwnProperty.call(bindings, id)) {
    if (bindings[id] === null) return undefined;
    return toAccelerator(bindings[id]) || MENU_DEFAULTS[id];
  }
  return MENU_DEFAULTS[id];
}

// ---- VS Code keybindings.json --------------------------------------------------------------
function vsCodeKeybindingsPaths(homeDir = os.homedir(), platform = process.platform) {
  const rel = ['User', 'keybindings.json'];
  const roots = platform === 'darwin'
    ? [path.join(homeDir, 'Library', 'Application Support', 'Code'), path.join(homeDir, 'Library', 'Application Support', 'Cursor')]
    : platform === 'win32'
      ? [path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Code'), path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Cursor')]
      : [path.join(homeDir, '.config', 'Code'), path.join(homeDir, '.config', 'Cursor')];
  return roots.map((r) => path.join(r, ...rel));
}

/** { ok, path, entries } from the first keybindings.json found (or the given file); JSONC accepted. */
function readVsCodeKeybindings({ filePath = '', homeDir, platform } = {}) {
  const candidates = filePath ? [filePath] : vsCodeKeybindingsPaths(homeDir, platform);
  const { parseJsonc } = require('./import-sources');
  for (const p of candidates) {
    let txt;
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
      txt = fs.readFileSync(p, 'utf8');
    } catch (_) { continue; }
    let entries;
    try { entries = parseJsonc(txt); } catch (e) { return { ok: false, path: p, error: `Could not read ${p}: it is not valid JSON.` }; }
    if (!Array.isArray(entries)) return { ok: false, path: p, error: `${p} is not a list of keybindings.` };
    return { ok: true, path: p, entries: entries.filter((e) => e && typeof e === 'object').slice(0, 5000).map((e) => ({ key: String(e.key || ''), command: String(e.command || ''), when: e.when ? String(e.when) : '' })) };
  }
  return { ok: false, notFound: true, error: 'No VS Code keybindings.json found. Choose the file instead.' };
}

/**
 * register({ ipcMain, rebuildMenu, broadcast, dialog }): IPC for the renderer, and the menu is
 * rebuilt and every window told whenever the map changes (Settings › Shortcuts or settings sync).
 */
function register({ ipcMain, rebuildMenu, getWindows, dialog } = {}) {
  onChange = (bindings) => {
    try { if (typeof rebuildMenu === 'function') rebuildMenu(); } catch (_) {}
    try {
      for (const w of (typeof getWindows === 'function' ? getWindows() : [])) {
        if (w && !w.isDestroyed()) w.webContents.send('autobot:keybindingsChanged', { bindings });
      }
    } catch (_) {}
  };
  if (!ipcMain) return;
  ipcMain.handle('keybindings:get', () => ({ ok: true, bindings: readKeybindings(), file: file() }));
  ipcMain.handle('keybindings:set', (_e, bindings) => {
    try { return { ok: true, bindings: writeKeybindings(bindings) }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('keybindings:readVsCode', async (_e, opts = {}) => {
    let r = readVsCodeKeybindings({});
    if ((!r.ok && r.notFound) || (opts && opts.choose)) {
      if (!dialog) return r;
      const pick = await dialog.showOpenDialog({ title: 'Choose VS Code keybindings.json', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json', 'jsonc'] }] });
      if (pick.canceled || !pick.filePaths || !pick.filePaths[0]) return { ok: false, canceled: true };
      r = readVsCodeKeybindings({ filePath: pick.filePaths[0] });
    }
    return r;
  });
}

module.exports = { register, readKeybindings, writeKeybindings, menuAccelerator, toAccelerator, readVsCodeKeybindings, vsCodeKeybindingsPaths, sanitize, file };
