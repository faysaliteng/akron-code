'use strict';
// Menu, MenuItem and Tray as templates for the Rust shell (src-tauri/src/menu.rs). Clicks come back as
// `menu {id}` / `tray {id, e}` and run the item's own click(menuItem, focusedWindow, event).
const { EventEmitter } = require('events');
const channel = require('../channel');

const items = new Map(); // id -> MenuItem (only clickable ones)
let seq = 1;
let appMenu = null;

class MenuItem {
  constructor(o = {}) {
    this.id = o.id ? String(o.id) : `m${seq++}`;
    this._wireId = `m${seq++}`;
    this.label = o.label || '';
    this.sublabel = o.sublabel || '';
    this.type = o.type || (o.submenu ? 'submenu' : 'normal');
    this.role = o.role;
    this.accelerator = o.accelerator;
    this.enabled = o.enabled !== false;
    this.visible = o.visible !== false;
    this.checked = !!o.checked;
    this.click = typeof o.click === 'function' ? o.click : null;
    this.submenu = o.submenu ? (o.submenu instanceof Menu ? o.submenu : Menu.buildFromTemplate(o.submenu)) : null;
    items.set(this._wireId, this);
  }
  _wire() {
    const w = { id: this._wireId, label: this.label, type: this.type, enabled: this.enabled, visible: this.visible, checked: this.checked };
    if (this.role) w.role = this.role;
    if (this.accelerator) w.accelerator = String(this.accelerator);
    if (this.submenu) w.submenu = this.submenu._wire();
    return w;
  }
}

class Menu extends EventEmitter {
  constructor() { super(); this.items = []; }
  append(item) { this.items.push(item instanceof MenuItem ? item : new MenuItem(item)); }
  insert(pos, item) { this.items.splice(pos, 0, item instanceof MenuItem ? item : new MenuItem(item)); }
  getMenuItemById(id) {
    for (const it of this.items) {
      if (it.id === id) return it;
      if (it.submenu) { const x = it.submenu.getMenuItemById(id); if (x) return x; }
    }
    return null;
  }
  _wire() { return this.items.map((i) => i._wire()); }
  popup(o = {}) {
    const { BrowserWindow } = require('./browser-window');
    const win = o.window || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (!win) return;
    channel.host('menu.popup', { label: win._label, template: this._wire() }).then(() => { if (typeof o.callback === 'function') o.callback(); }, () => {});
    this.emit('menu-will-show');
  }
  closePopup() {}
  static buildFromTemplate(tpl = []) {
    const m = new Menu();
    for (const t of tpl) m.append(t instanceof MenuItem ? t : new MenuItem(t));
    return m;
  }
  static setApplicationMenu(menu) {
    appMenu = menu || null;
    // null keeps the standard app/Edit/Window menus: without them the macOS WebView has no Cmd+C / Cmd+V.
    channel.hostInTurn('menu', 'menu.setApplication', { template: menu ? menu._wire() : null });
  }
  static getApplicationMenu() { return appMenu; }
  static sendActionToFirstResponder() {}
}

function onMenuClick(m) {
  const it = items.get(String(m.id));
  if (!it) return;
  if (it.type === 'checkbox') it.checked = !it.checked;
  if (it.click) {
    const { BrowserWindow } = require('./browser-window');
    try { it.click(it, BrowserWindow.getFocusedWindow(), { triggeredByAccelerator: false }); } catch (e) { console.error('[tauri-bridge] menu click failed:', e); }
  }
}

const trays = new Map();
let traySeq = 1;
class Tray extends EventEmitter {
  constructor(image) {
    super();
    this._id = `tray${traySeq++}`;
    this._destroyed = false;
    trays.set(this._id, this);
    channel.hostInTurn(this._id, 'tray.create', { id: this._id, ...imageWire(image) });
  }
  setImage(image) { channel.hostInTurn(this._id, 'tray.setImage', { id: this._id, ...imageWire(image) }); }
  setPressedImage() {}
  setToolTip(t) { channel.hostInTurn(this._id, 'tray.setToolTip', { id: this._id, text: String(t || '') }); }
  setTitle() {} getTitle() { return ''; }
  setContextMenu(menu) { this._menu = menu; channel.hostInTurn(this._id, 'tray.setMenu', { id: this._id, template: menu ? menu._wire() : [] }); }
  popUpContextMenu() {} closeContextMenu() {}
  setIgnoreDoubleClickEvents() {}
  getBounds() { return { x: 0, y: 0, width: 0, height: 0 }; }
  displayBalloon() {} removeBalloon() {} focus() {}
  isDestroyed() { return this._destroyed; }
  destroy() { if (this._destroyed) return; this._destroyed = true; trays.delete(this._id); channel.hostInTurn(this._id, 'tray.destroy', { id: this._id }); }
}

function imageWire(image) {
  try {
    if (image && typeof image.toPNG === 'function' && !image.isEmpty()) return { png: image.toPNG().toString('base64'), template: image.isTemplateImage ? image.isTemplateImage() : false };
  } catch (_) {}
  return {};
}

function onTrayEvent(m) {
  const t = trays.get(String(m.id));
  if (t && m.e === 'click') t.emit('click', { preventDefault() {} }, { x: 0, y: 0, width: 0, height: 0 });
}

module.exports = { Menu, MenuItem, Tray, onMenuClick, onTrayEvent };
