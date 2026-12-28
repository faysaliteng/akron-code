'use strict';
// Electron's Notification: the system shows it, and what the person does with it comes back as events. Rust side:
// src-tauri/src/ops/system/notify.rs. electron/notifications.js, unchanged, turns a click into "open this chat".
const path = require('path');
const { randomInt } = require('crypto');
const { EventEmitter } = require('events');

const MOST = 100; // shown and not yet put away; a system that never says "closed" must not fill the memory
const ours = new Map(); // number -> Notification
const event = () => ({ preventDefault() {} });

function make(area) {
  class Notification extends EventEmitter {
    constructor(o = {}) {
      super();
      this.id = randomInt(1, 2 ** 31 - 1);
      this.title = String(o.title || ''); this.subtitle = String(o.subtitle || ''); this.body = String(o.body || '');
      this.silent = Boolean(o.silent);
      this.icon = typeof o.icon === 'string' ? o.icon : '';
      this.toastXml = String(o.toastXml || '');
      this.actions = [];
    }
    static isSupported() { return true; }
    show() {
      const { id, title, subtitle, body, silent, icon } = this;
      ours.delete(id); ours.set(id, this);
      if (ours.size > MOST) ours.delete(ours.keys().next().value);
      // Windows wants a whole toast; callers that give only a title and a text get one with the app's own words for it.
      const xml = process.platform !== 'win32' ? '' : (this.toastXml || require(path.join('..', '..', '..', '..', '..', 'electron', 'notifications')).buildWindowsToastXml({ title, subtitle, body, iconPath: icon || null, sound: !silent }));
      area.call('notify', { id, title, subtitle, body, silent, icon, xml }).catch((e) => happened({ id, what: 'failed', why: e.message }));
    }
    close() {
      if (!ours.delete(this.id)) return;
      area.quiet('unnotify', { id: this.id });
      this.emit('close', event());
    }
  }
  return Notification;
}

function happened(m) {
  const n = m && ours.get(m.id);
  if (!n) return;
  if (m.what !== 'show') ours.delete(m.id);
  if (m.what === 'failed') n.emit('failed', event(), String(m.why || ''));
  else if (['show', 'click', 'close'].includes(m.what)) n.emit(m.what, event());
}

module.exports = { make, happened, _ours: ours };
