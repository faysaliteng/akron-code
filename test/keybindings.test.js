require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Custom keybindings (Cursor parity, 11 Dec 2026): chord parsing and labels on Mac and PC, the
// effective map, conflicts, Monaco keybindings, the VS Code keybindings.json import, the stored
// file under AUTOBOT_HOME, the menu accelerators and the IPC. No window, no real home.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const esm = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const ev = (key, mods = {}) => ({ key, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, code: mods.code || '' });

test('chords: Mod is Cmd on a Mac and Ctrl on a PC; canonical order; event chords', async () => {
  const K = await esm('src/ide/keybindings.js');
  assert.strictEqual(K.normalizeChord('Mod+Shift+p', 'darwin'), 'Shift+Cmd+P');
  assert.strictEqual(K.normalizeChord('mod+shift+p', 'win32'), 'Ctrl+Shift+P');
  assert.strictEqual(K.normalizeChord('cmd+alt+ctrl+k', 'darwin'), 'Ctrl+Alt+Cmd+K');
  assert.strictEqual(K.normalizeChord('', 'darwin'), '');
  assert.strictEqual(K.eventChord(ev('p', { meta: true, shift: true }), 'darwin'), 'Shift+Cmd+P');
  assert.strictEqual(K.eventChord(ev('P', { ctrl: true, shift: true }), 'linux'), 'Ctrl+Shift+P');
  assert.strictEqual(K.eventChord(ev('F12'), 'darwin'), 'F12');
  // Labels: Mac glyphs, PC words.
  assert.strictEqual(K.chordLabel('Shift+Cmd+F', 'darwin'), '⇧⌘F');
  assert.strictEqual(K.chordLabel('Ctrl+Shift+F', 'win32'), 'Ctrl+Shift+F');
});

test('effective map: overrides win, null removes, matching follows the override', async () => {
  const K = await esm('src/ide/keybindings.js');
  K.setKeybindingOverrides({}, 'darwin');
  assert.strictEqual(K.effectiveChord('quickOpen', 'darwin'), 'Cmd+P');
  assert.ok(K.matchesShortcut(ev('p', { meta: true }), 'quickOpen', 'darwin'));
  K.setKeybindingOverrides({ quickOpen: 'Ctrl+Alt+O', commandPalette: null }, 'darwin');
  assert.strictEqual(K.effectiveChord('quickOpen', 'darwin'), 'Ctrl+Alt+O');
  assert.ok(!K.matchesShortcut(ev('p', { meta: true }), 'quickOpen', 'darwin'));
  assert.ok(K.matchesShortcut(ev('o', { ctrl: true, alt: true }), 'quickOpen', 'darwin'));
  assert.strictEqual(K.effectiveChord('commandPalette', 'darwin'), '');
  assert.strictEqual(K.shortcutLabel('quickOpen', 'darwin'), '⌃⌥O');
  // Saved map: only what differs from the defaults.
  assert.deepStrictEqual(K.compactOverrides({ quickOpen: 'Cmd+P', save: 'Ctrl+Alt+S', closeTab: null }, 'darwin'), { save: 'Ctrl+Alt+S', closeTab: null });
  K.setKeybindingOverrides({}, 'darwin');
  // Every command has an id, a label, a known scope and a default that parses.
  const ids = new Set();
  for (const c of K.KEY_COMMANDS) {
    assert.ok(/^[a-zA-Z]+$/.test(c.id) && !ids.has(c.id), c.id);
    ids.add(c.id);
    assert.ok(c.label && ['global', 'agent', 'ide', 'editor', 'terminal'].includes(c.scope), c.id);
    assert.ok(K.defaultChord(c.id, 'darwin') && K.defaultChord(c.id, 'win32'), c.id);
  }
});

test('conflicts: same chord in overlapping places only; the defaults have none', async () => {
  const K = await esm('src/ide/keybindings.js');
  assert.deepStrictEqual(K.findConflicts({}, 'darwin'), [], 'no conflicts in the defaults (Mac)');
  assert.deepStrictEqual(K.findConflicts({}, 'win32'), [], 'no conflicts in the defaults (PC)');
  // quickOpen (ide) onto saveAll's chord (ide): clash.
  const saveAll = K.effectiveChord('saveAll', 'darwin', {});
  assert.deepStrictEqual(K.conflictsFor('quickOpen', saveAll, {}, 'darwin'), ['saveAll']);
  const c = K.findConflicts({ quickOpen: saveAll }, 'darwin');
  assert.strictEqual(c.length, 1);
  assert.deepStrictEqual(c[0].ids.sort(), ['quickOpen', 'saveAll'].sort());
  // Terminal Cmd-K and the editor's inline edit share Cmd+K by design: different places.
  assert.strictEqual(K.effectiveChord('terminalCmdK', 'darwin', {}), K.effectiveChord('inlineEdit', 'darwin', {}));
  // A global command clashes with everything.
  assert.ok(K.conflictsFor('settings', K.effectiveChord('save', 'darwin', {}), {}, 'darwin').includes('save'));
});

test('Monaco keybinding numbers from chords (Cmd = CtrlCmd on a Mac, Ctrl = WinCtrl)', async () => {
  const K = await esm('src/ide/keybindings.js');
  const monaco = {
    KeyMod: { CtrlCmd: 1 << 11, Shift: 1 << 10, Alt: 1 << 9, WinCtrl: 1 << 8 },
    KeyCode: new Proxy({}, { get: (_t, k) => (k === 'KeyS' ? 49 : k === 'KeyK' ? 41 : k === 'F12' ? 70 : k === 'Comma' ? 87 : undefined) }),
  };
  assert.strictEqual(K.toMonacoKeybinding('Cmd+S', monaco, 'darwin'), (1 << 11) | 49);
  assert.strictEqual(K.toMonacoKeybinding('Ctrl+S', monaco, 'darwin'), (1 << 8) | 49);
  assert.strictEqual(K.toMonacoKeybinding('Ctrl+S', monaco, 'win32'), (1 << 11) | 49);
  assert.strictEqual(K.toMonacoKeybinding('Shift+Alt+K', monaco, 'win32'), (1 << 10) | (1 << 9) | 41);
  assert.strictEqual(K.toMonacoKeybinding('F12', monaco, 'darwin'), 70);
});

test('VS Code keybindings.json import: mapped, not in Akron, two-step, and removals', async () => {
  const K = await esm('src/ide/keybindings.js');
  const entries = [
    { key: 'cmd+t', command: 'workbench.action.quickOpen' },
    { key: 'ctrl+alt+s', command: 'workbench.action.files.save', when: 'editorTextFocus' },
    { key: 'cmd+k cmd+s', command: 'workbench.action.files.saveAll' },
    { key: 'cmd+shift+y', command: 'gitlens.showCommitSearch' },
    { key: 'cmd+g', command: '-workbench.action.gotoLine' },
    { key: 'cmd+;', command: 'workbench.action.terminal.toggleTerminal' },
    { key: 'hyper+q', command: 'workbench.action.showCommands' },
  ];
  const r = K.importVsCodeKeybindings(entries, 'darwin');
  assert.strictEqual(r.bindings.quickOpen, 'Cmd+T');
  assert.strictEqual(r.bindings.save, 'Ctrl+Alt+S');
  assert.strictEqual(r.bindings.toggleTerminal, 'Cmd+;');
  // A "-command" entry removes that command's shortcut in Akron too (Cmd+G read as Akron's Ctrl+G: a
  // file from the other platform), and the removal is listed.
  assert.strictEqual(r.bindings.goToLine, null);
  assert.deepStrictEqual(r.unmapped, ['gitlens.showCommitSearch']);
  assert.deepStrictEqual(r.unsupported.map((u) => [u.command, u.reason]), [
    ['workbench.action.files.saveAll', 'two-step chord'],
    ['workbench.action.showCommands', 'key not understood'],
  ]);
  assert.ok(r.mapped.some((m) => m.id === 'quickOpen' && m.chord === 'Cmd+T'));
  assert.deepStrictEqual(r.removed, ['workbench.action.gotoLine']);
  // Garbage in: nothing breaks.
  assert.deepStrictEqual(K.importVsCodeKeybindings(null, 'darwin').bindings, {});
});

test('stored map: AUTOBOT_HOME/keybindings.json, sanitised, atomic; menu accelerators', () => {
  const kb = require('../electron/keybindings');
  assert.ok(kb.file().startsWith(process.env.AUTOBOT_HOME), 'inside the sealed home');
  assert.deepStrictEqual(kb.readKeybindings(), {});
  assert.strictEqual(kb.menuAccelerator('settings'), 'CmdOrCtrl+,');
  const saved = kb.writeKeybindings({ settings: 'Cmd+Shift+,', newWindow: null, 'bad id!': 'Cmd+X', save: 'Cmd+S\nrm -rf', quickOpen: 42 });
  assert.deepStrictEqual(saved, { settings: 'Cmd+Shift+,', newWindow: null });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(kb.file(), 'utf8')), { version: 1, bindings: saved });
  assert.deepStrictEqual(kb.readKeybindings(), saved);
  assert.strictEqual(kb.menuAccelerator('settings'), process.platform === 'darwin' ? 'Command+Shift+,' : 'Super+Shift+,');
  assert.strictEqual(kb.menuAccelerator('newWindow'), undefined, 'removed: no accelerator');
  assert.strictEqual(kb.toAccelerator('Ctrl+Alt+Up', 'win32'), 'Control+Alt+Up');
  assert.strictEqual(kb.toAccelerator('Hyper+K', 'win32'), '');
  fs.writeFileSync(kb.file(), '{ not json');
  assert.deepStrictEqual(kb.readKeybindings(), {}, 'a broken file reads as no overrides');
  fs.rmSync(kb.file());
});

test('VS Code keybindings.json is read with comments; the Code / Cursor paths per platform', () => {
  const kb = require('../electron/keybindings');
  const dir = fs.mkdtempSync(path.join(process.env.AUTOBOT_HOME, 'vs-'));
  const f = path.join(dir, 'keybindings.json');
  fs.writeFileSync(f, '// mine\n[\n  { "key": "cmd+t", "command": "workbench.action.quickOpen" }, // open\n  { "key": "cmd+1" },\n]\n');
  const r = kb.readVsCodeKeybindings({ filePath: f });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.entries[0], { key: 'cmd+t', command: 'workbench.action.quickOpen', when: '' });
  fs.writeFileSync(f, '{"a":1}');
  assert.strictEqual(kb.readVsCodeKeybindings({ filePath: f }).ok, false);
  const none = kb.readVsCodeKeybindings({ homeDir: dir, platform: 'linux' });
  assert.strictEqual(none.notFound, true);
  assert.ok(kb.vsCodeKeybindingsPaths('/h', 'darwin')[0].endsWith(path.join('Code', 'User', 'keybindings.json')));
  assert.ok(kb.vsCodeKeybindingsPaths('/h', 'linux')[1].includes(path.join('.config', 'Cursor')));
});

test('IPC: get / set tell every window and rebuild the menu; readVsCode asks for a file when none is found', async () => {
  const kb = require('../electron/keybindings');
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const sent = [];
  let rebuilt = 0;
  const win = { isDestroyed: () => false, webContents: { send: (ch, data) => sent.push([ch, data]) } };
  let dialogAsked = 0;
  const dialog = { showOpenDialog: async () => { dialogAsked++; return { canceled: true, filePaths: [] }; } };
  kb.register({ ipcMain, rebuildMenu: () => { rebuilt++; }, getWindows: () => [win], dialog });
  assert.deepStrictEqual(Object.keys(handlers).sort(), ['keybindings:get', 'keybindings:readVsCode', 'keybindings:set']);
  const set = await handlers['keybindings:set']({}, { quickOpen: 'Cmd+T' });
  assert.deepStrictEqual(set, { ok: true, bindings: { quickOpen: 'Cmd+T' } });
  assert.strictEqual(rebuilt, 1);
  assert.deepStrictEqual(sent, [['autobot:keybindingsChanged', { bindings: { quickOpen: 'Cmd+T' } }]]);
  assert.deepStrictEqual((await handlers['keybindings:get']({})).bindings, { quickOpen: 'Cmd+T' });
  const read = await handlers['keybindings:readVsCode']({}, {});
  assert.deepStrictEqual(read, { ok: false, canceled: true });
  assert.strictEqual(dialogAsked, 1);
  fs.rmSync(kb.file());
});
