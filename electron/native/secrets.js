'use strict';
// Electron's safeStorage without Electron (src-tauri/native/src/areas/secrets.rs): the same keys and the same format, so
// both versions open what the other one sealed. Synchronous, as Electron's is.
const none = (what) => { throw new Error(`Error while ${what} the text provided to safeStorage: not available here`); };

/** `who()` gives { name, dir, mock } at the time of the call: the app may still set its data folder. */
function safeStorage(who) {
  const area = () => require('./index').area('secrets');
  const state = () => { const a = area(); if (!a) return { available: false, store: 'unknown' }; try { return a.callSync('state', who()); } catch (_) { return { available: false, store: 'unknown' }; } };
  const self = {
    isEncryptionAvailable: () => state().available,
    isAsyncEncryptionAvailable: () => Promise.resolve(state().available),
    getSelectedStorageBackend: () => state().store,
    setUsePlainTextEncryption() {},
    encryptString(text) {
      if (typeof text !== 'string') throw new TypeError('Error processing argument at index 0, conversion failure from ' + typeof text);
      const a = area(); return a ? a.callSync('seal', who(), Buffer.from(text, 'utf8')) : none('encrypting');
    },
    decryptString(sealed) {
      if (!Buffer.isBuffer(sealed)) throw new TypeError('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
      const a = area(); return a ? a.callSync('open', who(), sealed).toString('utf8') : none('decrypting');
    },
  };
  return self;
}

module.exports = { safeStorage };
