'use strict';
/**
 * The password for job files (.akron) that the user has set in the settings, of SwoopDive or of Akron Code: both use this same one. It lies in the secret store of the computer, where the wallet and
 * the passwords lie (vault.js), and nowhere else; the file beside it says only that there is one, and whether it is taken without asking. No page and no AI ever gets it back: `take` is for the engine.
 */
const fs = require('fs'); const path = require('path'); const { storeFor } = require('./vault'); const MOST = 200;
/** @param {object} o `{ dir?, platform?, run?, keychain? }` as for the wallet; `keychain`: another keychain file, for tests */
function createAkronLock({ dir = require('./home').folder(), platform = process.platform, run, keychain = '' } = {}) {
  const file = path.join(dir, 'job-files.json'); const store = storeFor({ platform, ...(run ? { run } : {}), keychain }); const ENTRY = { site: 'job files', user: 'password' };
  const read = () => { try { const x = JSON.parse(fs.readFileSync(file, 'utf8')); return x && typeof x === 'object' && x.set === true ? { set: true, never: x.never === true, ...(typeof x.sealed === 'string' ? { sealed: x.sealed } : {}) } : { set: false, never: false }; } catch (_) { return { set: false, never: false }; } };
  const write = (x) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${process.pid}`; fs.writeFileSync(tmp, JSON.stringify(x), { mode: 0o600 }); fs.renameSync(tmp, file); }; const code = (t) => Buffer.from(t, 'utf8').toString('base64url'); const back = (t) => Buffer.from(String(t), 'base64url').toString('utf8');
  const bad = (error) => ({ ok: false, error }); const state = () => { const { set, never } = read(); return { set, never }; };
  /** Set or changed. `again`: typed a second time. Files that exist already keep the password they were made with. */
  async function set(password, again) {
    const p = String(password || ''); if (!p) return bad('Write a password.'); if ([...p].length > MOST) return bad(`At most ${MOST} characters.`); if (p !== String(again || '')) return bad('The two are not the same. Write it twice.'); const was = read(); const e = { ...ENTRY, ...(was.sealed ? { sealed: was.sealed } : {}) };
    try { await store.put(e, code(p)); if (back(await store.get(e)) !== p) return bad('The secret store of this computer did not keep it.'); } catch (_) { return bad('The secret store of this computer did not answer. Nothing was changed.'); } write({ set: true, never: was.set && was.never, ...(e.sealed ? { sealed: e.sealed } : {}) }); return { ok: true, ...state(), short: require('./akron-file').weak(p) };
  }
  async function remove() { const was = read(); if (!was.set) return { ok: true, ...state() }; try { await store.drop({ ...ENTRY, sealed: was.sealed }); } catch (_) { try { await store.get({ ...ENTRY, sealed: was.sealed }); return bad('The secret store of this computer did not answer. It is still there.'); } catch (_e) { /* it was gone already */ } } fs.rmSync(file, { force: true }); return { ok: true, ...state() }; }
  /** "Never ask for the password on this computer". */
  function never(on) { const was = read(); if (!was.set) return on ? bad('Set a password first.') : { ok: true, ...state() }; write({ ...was, never: !!on }); return { ok: true, ...state() }; }
  /** Only for the engine, when a file is made or opened. '' when there is none, or when it must be asked for each time. */
  async function take({ asked = false } = {}) { const was = read(); if (!was.set || !(was.never || asked)) return ''; try { return back(await store.get({ ...ENTRY, sealed: was.sealed })); } catch (_) { return ''; } }
  return { state, set, change: set, remove, never, take };
}
module.exports = { createAkronLock };
