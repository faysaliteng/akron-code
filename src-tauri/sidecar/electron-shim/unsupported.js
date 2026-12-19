'use strict';
// Electron has hundreds of API methods; the Tauri build implements the ones the back end uses. A method that is
// not implemented must not crash a handler that merely tweaks a window, so method-looking names that are missing
// resolve to a no-op that is logged once (AKRON_TAURI_TRACE=1 logs every call). Property names that are not
// method-like (and `then`, symbols, private `_x`) are left alone, so feature checks still see `undefined`.
const VERB = /^(set|get|is|has|show|hide|open|close|toggle|enable|disable|start|stop|remove|add|clear|flush|focus|blur|move|select|merge|preview|capture|print|invalidate|begin|end|insert|replace|attach|detach|request|release|register|unregister|cancel|bounce|download|resolve|create|update|configure|run|allow|import|export|load|query)[A-Z]?/;
const logged = new Set();

function noop(owner, name) {
  return function unsupportedNoop() {
    const key = `${owner}.${name}`;
    if (process.env.AKRON_TAURI_TRACE === '1' || !logged.has(key)) {
      logged.add(key);
      console.warn(`[tauri-bridge] ${key}() is not available in the Tauri build yet (ignored)`);
    }
    return undefined;
  };
}

function wrapInstance(obj, owner) {
  return new Proxy(obj, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol' || prop in target) return Reflect.get(target, prop, receiver);
      if (prop === 'then' || prop.startsWith('_') || !VERB.test(prop)) return undefined;
      return noop(owner, prop);
    },
  });
}

/** A class whose instances are wrapped (the constructor returns the wrapped instance, so identity holds). */
function wrapClass(Cls, owner) {
  return new Proxy(Cls, {
    construct(target, args, newTarget) { return wrapInstance(Reflect.construct(target, args, newTarget), owner); },
  });
}

module.exports = { wrapInstance, wrapClass, noop };
