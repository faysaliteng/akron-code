'use strict';

// Each listener is stored as its own entry, so removing one never touches
// another (even the same function added twice).
class Emitter {
  constructor() {
    this.listeners = new Map();
  }

  _add(event, fn, once) {
    if (typeof fn !== 'function') throw new TypeError('listener must be a function');
    const entry = { fn, once };
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(entry);
    return () => {
      this._remove(event, entry);
    };
  }

  _remove(event, entry) {
    const list = this.listeners.get(event);
    const i = list ? list.indexOf(entry) : -1;
    if (i === -1) return false;
    list.splice(i, 1);
    if (list.length === 0) this.listeners.delete(event);
    return true;
  }

  // Returns a function that removes this listener again.
  on(event, fn) {
    return this._add(event, fn, false);
  }

  once(event, fn) {
    return this._add(event, fn, true);
  }

  off(event, fn) {
    const list = this.listeners.get(event);
    const entry = list && list.find((e) => e.fn === fn);
    if (entry) this._remove(event, entry);
  }

  // Returns true when the event had listeners.
  emit(event, ...args) {
    const list = this.listeners.get(event);
    if (!list) return false;
    for (const entry of [...list]) {
      // A once listener leaves before it runs; skip it if something else already removed it.
      if (entry.once && !this._remove(event, entry)) continue;
      entry.fn.apply(this, args);
    }
    return true;
  }

  listenerCount(event) {
    const list = this.listeners.get(event);
    return list ? list.length : 0;
  }

  eventNames() {
    return [...this.listeners.keys()];
  }
}

module.exports = { Emitter };
