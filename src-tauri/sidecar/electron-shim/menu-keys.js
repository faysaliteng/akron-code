'use strict';
// The application menu and its shortcuts, as Electron gives them.
// macOS: the shell knows Electron's roles as ready items of the system, which bring keys of their own (its "close" is
// always Command+W) and lack some; those become items of ours, so that name, key and effect are the ones of today.
// Windows and Linux: Akron never shows its menu bar there, so the shell gets no menu. A shortcut goes to the page
// first, and what the page leaves alone comes here (src-tauri/bridge/preload-entry.js) and is looked up in the menu.
const zoom = (by) => (w) => { const wc = w.webContents; wc.setZoomLevel(by ? wc.getZoomLevel() + by : 0); };
const ROLES = {
  close: { label: 'Close Window', key: 'CmdOrCtrl+W', run: (w) => w.close() },
  reload: { label: 'Reload', key: 'CmdOrCtrl+R', run: (w) => w.webContents.reload() },
  forcereload: { label: 'Force Reload', key: 'Shift+CmdOrCtrl+R', run: (w) => w.webContents.reloadIgnoringCache() },
  resetzoom: { label: 'Actual Size', key: 'CmdOrCtrl+0', run: zoom(0) },
  zoomin: { label: 'Zoom In', key: 'CmdOrCtrl+Plus', run: zoom(0.5) },
  zoomout: { label: 'Zoom Out', key: 'CmdOrCtrl+-', run: zoom(-0.5) },
  delete: { label: 'Delete', run: (w) => w.webContents.delete() },
  pasteandmatchstyle: { label: 'Paste and Match Style', key: { darwin: 'Cmd+Alt+Shift+V' }, run: (w) => { const wc = w.webContents; (wc.pasteAndMatchStyle || wc.paste).call(wc); } },
  toggledevtools: { label: 'Toggle Developer Tools', key: { darwin: 'Alt+Cmd+I', win32: 'Ctrl+Shift+I', linux: 'Ctrl+Shift+I' }, run: (w) => w.webContents.toggleDevTools(), on: (electron) => !electron.app.mayInspect || electron.app.mayInspect() },
  // The system's own on macOS:
  minimize: { key: 'CmdOrCtrl+M', system: true, run: (w) => w.minimize() },
  togglefullscreen: { key: 'F11', system: true, run: (w) => w.setFullScreen(!w.isFullScreen()) },
  quit: { key: { linux: 'CmdOrCtrl+Q' }, system: true, run: (_w, electron) => electron.app.quit() },
};
const NAMES = { help: 'Help', filemenu: 'File', editmenu: 'Edit', viewmenu: 'View', windowmenu: 'Window' };
const roleOf = (it) => ROLES[String(it.role || '').toLowerCase()];
const keyOf = (it, platform) => { const r = roleOf(it); return it.accelerator || (r && (typeof r.key === 'object' ? r.key[platform] : r.key)) || ''; };

/** The menu in the shell's words (menu.js `_wire`), with the roles above as items of ours. */
function template(menu, electron, platform) {
  const out = menu._wire();
  const go = (items, wires) => items.forEach((it, i) => {
    const w = wires[i]; const role = String(it.role || '').toLowerCase(); const r = ROLES[role];
    if (!w.label && NAMES[role]) w.label = NAMES[role];
    if (it.submenu) { go(it.submenu.items, w.submenu); return; }
    if (!r || r.system) return;
    delete w.role; w.label = it.label || r.label; w.accelerator = keyOf(it, platform); if (!w.accelerator) delete w.accelerator;
    if (/\+Plus$/i.test(w.accelerator || '')) w.accelerator = w.accelerator.replace(/Plus$/i, '='); // the key that has the plus
    if (r.on && !r.on(electron)) w.enabled = false; // grey, rather than an item that does nothing
    if (!it.click) it.click = (_i, win) => { if (win) r.run(win, electron); };
  });
  go(menu.items, out);
  return out;
}

/** 'CmdOrCtrl+Shift+W' as { control, alt, shift, meta, key }. */
function parse(accelerator, platform) {
  const parts = String(accelerator).replace(/\+\+$/, '+Plus').split('+').map((p) => p.trim()).filter(Boolean); const k = { control: false, alt: false, shift: false, meta: false, key: '' };
  for (const p of parts) {
    if (/^(?:cmdorctrl|commandorcontrol)$/i.test(p)) k[platform === 'darwin' ? 'meta' : 'control'] = true;
    else if (/^(?:ctrl|control)$/i.test(p)) k.control = true;
    else if (/^(?:alt|option|altgr)$/i.test(p)) k.alt = true;
    else if (/^shift$/i.test(p)) k.shift = true;
    else if (/^(?:cmd|command|super|meta)$/i.test(p)) k.meta = true;
    else k.key = p.toUpperCase();
  }
  return k;
}
const OTHER = { ' ': 'SPACE', '+': 'PLUS', '=': 'PLUS', _: '-', ESCAPE: 'ESC', ARROWUP: 'UP', ARROWDOWN: 'DOWN', ARROWLEFT: 'LEFT', ARROWRIGHT: 'RIGHT', RETURN: 'ENTER' };
/** What a pressed key may be called: by its letter; by its place where the keyboard writes no Latin ones, and for digits. */
function names(input) {
  const key = String(input.key || '').toUpperCase(); const at = /^(?:Key([A-Z])|Digit(\d))$/.exec(String(input.code || '')); const all = [key, OTHER[key]];
  if (at && (at[2] || !/^[A-Z]$/.test(key))) all.push(at[1] || at[2]);
  return all.filter(Boolean);
}
/** The item whose shortcut this is, or null. */
function find(menu, input, platform) {
  const pressed = names(input);
  for (const it of (menu && menu.items) || []) {
    if (!it.visible || !it.enabled) continue;
    if (it.submenu) { const x = find(it.submenu, input, platform); if (x) return x; continue; }
    const acc = keyOf(it, platform); if (!acc || !(it.click || roleOf(it))) continue;
    const k = parse(acc, platform); const name = OTHER[k.key] || k.key;
    const shift = !!input.shift === k.shift || (name === 'PLUS' && !!input.shift); // "+" is written with Shift on most keyboards
    if (shift && !!input.control === k.control && !!input.alt === k.alt && !!input.meta === k.meta && pressed.includes(name)) return it;
  }
  return null;
}

function install(electron, platform, channel) {
  const mac = platform === 'darwin'; const { Menu, BrowserWindow, ipcMain } = electron; let current = null;
  const real = Menu.setApplicationMenu;
  Menu.getApplicationMenu = () => current;
  Menu.setApplicationMenu = (menu) => {
    current = menu || null;
    if (!mac) return;
    if (!menu) real.call(Menu, null); else channel.hostInTurn('menu', 'menu.setApplication', { template: template(menu, electron, platform) });
  };
  if (mac) return;
  const press = (w, input) => {
    const it = find(current, input, platform); if (!it || !w) return false;
    try { if (it.click) { if (it.type === 'checkbox') it.checked = !it.checked; it.click(it, w, { triggeredByAccelerator: true, ctrlKey: !!input.control, altKey: !!input.alt, shiftKey: !!input.shift, metaKey: !!input.meta }); } else roleOf(it).run(w, electron); } catch (e) { console.error('[tauri-bridge] shortcut failed:', e); }
    return true;
  };
  ipcMain.on('akron-shell:key', (e, input) => { if (input && typeof input === 'object') press(BrowserWindow.fromWebContents(e.sender), input); });
  // A window without the app's own script (an artifact, a document): what `page` hears of it.
  electron.app.on('web-contents-created', (_e, wc) => {
    const w = BrowserWindow.fromWebContents(wc); if (!w || w._preload === 'main') return;
    wc.on('before-input-event', (ev, input) => { if (input && input.type === 'keyDown' && !input.isAutoRepeat && !ev.defaultPrevented) press(w, input); });
  });
}

module.exports = { install, template, find, parse };
