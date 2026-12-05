'use strict';

class Emitter {
  constructor() {
    this.listeners = {};
  }

  // Returns a function that removes this listener again.
  on(event, fn) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(fn);
    const index = this.listeners[event].length - 1;
    return () => {
      this.listeners[event].splice(index, 1);
    };
  }

  once(event, fn) {
    const wrapper = (...args) => {
      fn.apply(this, args);
      this.off(event, wrapper);
    };
    return this.on(event, wrapper);
  }

  off(event, fn) {
    const list = this.listeners[event];
    if (!list) return;
    const i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
  }

  // Returns true when the event had listeners.
  emit(event, ...args) {
    const list = this.listeners[event];
    if (!list) return false;
    for (let i = 0; i < list.length; i++) list[i].apply(this, args);
    return list.length > 0;
  }

  listenerCount(event) {
    return (this.listeners[event] || []).length;
  }

  eventNames() {
    return Object.keys(this.listeners);
  }
}

module.exports = { Emitter };
