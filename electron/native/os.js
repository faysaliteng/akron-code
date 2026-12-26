'use strict';
// How long nobody touched the computer, and which permissions the app has (src-tauri/native/src/areas/os.rs).
// Synchronous, as Electron's powerMonitor and systemPreferences are; null where the library or the system does not say.
// `entries` is Windows' registry, the part of the person who is signed in: start at login, links, the name above toasts.
const area = () => require('./index').area('os');
const ask = (op, args, key) => { const a = area(); if (!a) return null; try { return a.callSync(op, args)[key]; } catch (_) { return null; } };

module.exports = {
  idleSeconds: () => { const s = ask('idle', {}, 'seconds'); return s === null ? null : Math.max(0, Math.floor(s)); },
  accessibility: (prompt = false) => ask('accessibility', { ask: Boolean(prompt) }, 'trusted'),
  screen: (prompt = false) => ask('screen', { ask: Boolean(prompt) }, 'granted'),
  /** Its functions throw when Windows refuses; null on the other systems. */
  entries() {
    const a = area();
    if (!a || !a.ops.has('setLogin')) return null;
    return {
      login: (name) => a.callSync('login', { name }), // { command, allowed }
      setLogin: (name, command) => a.callSync('setLogin', { name, ...(command ? { command } : {}) }),
      claimLink: (scheme, exe) => a.callSync('claimLink', { scheme, exe }).command,
      nameApp: (id, name, icon) => a.callSync('nameApp', { id, name, ...(icon ? { icon } : {}) }).name,
      forget: (what) => a.callSync('forget', what).gone, // { scheme } or { id }
    };
  },
};
