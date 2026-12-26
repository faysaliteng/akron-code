'use strict';
// How long nobody touched the computer, and which permissions the app has (src-tauri/native/src/areas/os.rs).
// Synchronous, as Electron's powerMonitor and systemPreferences are; null where the library or the system does not say.
const area = () => require('./index').area('os');
const ask = (op, args, key) => { const a = area(); if (!a) return null; try { return a.callSync(op, args)[key]; } catch (_) { return null; } };

module.exports = {
  idleSeconds: () => { const s = ask('idle', {}, 'seconds'); return s === null ? null : Math.max(0, Math.floor(s)); },
  accessibility: (prompt = false) => ask('accessibility', { ask: Boolean(prompt) }, 'trusted'),
  screen: () => ask('screen', {}, 'granted'),
};
