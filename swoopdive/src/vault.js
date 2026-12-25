'use strict';
/**
 * Passwords that SwoopDive makes when the user has it open an account. Each is kept in the login Keychain of the Mac, sealed
 * for this Windows user (DPAPI), or in the keyring of the Linux desktop (Secret Service), under the site or app it was made for, and is typed only there. The AI asks for "new" or
 * "saved"; it never gets to see one. The list beside them names sites and accounts, nothing secret.
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFile } = require('child_process'); const { randomInt } = require('crypto');

const SERVICE = 'SwoopDive'; const OLD_NAME = 'Deepdive'; // under which it was kept up to version 0.7
const SAFE = /^[^\s"'\\\p{C}]{1,120}$/u;
const SETS = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_!'];

/** 20 characters with a small and a large letter, a digit and a sign, none that look alike. */
function makePassword(length = 20) {
  const all = SETS.join(''); const pick = (s) => s[randomInt(s.length)];
  for (;;) { const p = pick(SETS[0]) + Array.from({ length: length - 1 }, () => pick(all)).join(''); if (SETS.every((s) => [...p].some((c) => s.includes(c)))) return p; }
}

/** What a password belongs to: the host of the page (its port too, when it has one of its own), without "www.". '' when it may not be typed there. */
function siteOf(url) {
  let u; try { u = new URL(String(url || '')); } catch (_) { return ''; }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$|\.(localhost|test)$/.test(u.hostname);
  return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.host.toLowerCase().replace(/^www\./, '') : '';
}

/** Run a program with `input` on its standard input, so that nothing secret ever stands on a command line. */
const pipe = (file, args, input, timeout = 20000) => new Promise((res, rej) => {
  const c = execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => (e ? rej(Object.assign(new Error('the password store of this computer did not answer'), { code: e.code })) : res(String(out))));
  c.stdin.on('error', () => {}); c.stdin.end(input);
});

/** The Mac's login Keychain, by the tool that macOS brings. `at`: another keychain file, for tests; without it the login Keychain. */
const keychain = (run, at = '') => ({
  put: async (e, secret) => { await run('/usr/bin/security', ['-i'], `add-generic-password -U -s "${SERVICE}: ${e.site}" -a "${e.user}" -w "${secret}"${at ? ` "${at}"` : ''}\n`); },
  get: async (e) => {
    const of = async (name) => (await run('/usr/bin/security', ['find-generic-password', '-s', `${name}: ${e.site}`, '-a', e.user, '-w', ...(at ? [at] : [])], '')).replace(/\r?\n$/, '');
    try { return await of(SERVICE); } catch (err) { try { return await of(OLD_NAME); } catch (_) { throw err; } }
  },
  drop: async (e) => { await run('/usr/bin/security', ['delete-generic-password', '-s', `${SERVICE}: ${e.site}`, '-a', e.user, ...(at ? [at] : [])], ''); },
});
/** Windows: sealed for this user by the system; what is kept is of no use to anybody else. */
const PS = (verb) => `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd().Trim(); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${verb}([Convert]::FromBase64String($t),$null,'CurrentUser')))`;
const sealed = (run) => {
  const ps = (verb, b64) => run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', PS(verb)], b64);
  return {
    put: async (e, secret) => { e.sealed = (await ps('Protect', Buffer.from(secret, 'utf8').toString('base64'))).trim(); },
    get: async (e) => Buffer.from((await ps('Unprotect', e.sealed || '')).trim(), 'base64').toString('utf8'),
    drop: async () => {},
  };
};

/** Linux: the keyring of the desktop, over the helper. Without a keyring nothing is kept, and it says why. */
const keyring = (run) => {
  const ask = async (o) => {
    const bin = require('./linux-helper').locate(); if (!bin) throw new Error('the helper of SwoopDive that speaks with the keyring is missing on this computer');
    const r = JSON.parse(await run(bin, ['--secret'], `${JSON.stringify(o)}\n`, 110000)); if (!r.ok) throw new Error(r.error || 'the keyring did not answer'); return r;
  };
  const at = (e) => ({ service: `${SERVICE}: ${e.site}`, account: e.user });
  return { put: async (e, secret) => { await ask({ do: 'put', ...at(e), secret }); }, get: async (e) => Buffer.from((await ask({ do: 'get', ...at(e) })).secret, 'base64').toString('utf8'), drop: async (e) => { await ask({ do: 'drop', ...at(e) }); } };
};

/** The one door to the secret store of this computer, for the passwords here and for the wallet (wallet.js): `put(e, secret)`, `get(e)`, `drop(e)` for an entry `{ site, user }`. A store of another system is added here, and both have it. */
const storeFor = ({ platform = process.platform, run = pipe, keychain: at = '' } = {}) => (platform === 'win32' ? sealed(run) : platform === 'linux' ? keyring(run) : keychain(run, at));

/** @param {object} o `{ dir?, platform?, run?, now? }`: `run(file, args, input)` → what it printed */
function createVault({ dir = require('./home').folder(), platform = process.platform, run = pipe, now = Date.now } = {}) {
  const file = path.join(dir, 'logins.json'); const store = storeFor({ platform, run }); const fresh = new Map();
  const read = () => { try { const l = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(l) ? l.filter((e) => e && e.site && e.user) : []; } catch (_) { return []; } };
  const write = (list) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${process.pid}`; fs.writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  const find = (site, user) => { const l = read().filter((e) => e.site === site && !e.old); return user ? l.find((e) => e.user.toLowerCase() === String(user).toLowerCase()) || null : l.length === 1 ? l[0] : null; };
  const fits = (site, user) => { if (!SAFE.test(site.replace(/ /g, '_')) || !SAFE.test(user)) throw new Error('that is not the name of an account'); };
  /** Kept before anybody types it, and read back. One from an earlier job may still be the right one: it stays beside the new one. */
  const save = async (site, name, secret) => {
    let list = read(); const before = find(site, name);
    if (before) {
      const kept = { ...before, user: `${before.user}.before-${new Date(now()).toISOString().slice(0, 19).replace(/[:T]/g, '-')}`, old: true }; await store.put(kept, await store.get(before));
      list = list.filter((e) => !(e.site === before.site && e.user === before.user)); list.push(kept);
    }
    const e = { site, user: name, at: now() }; await store.put(e, secret);
    if ((await store.get(e)) !== secret) throw new Error('the password could not be saved, so none was typed');
    write([...list, e]);
  };
  return {
    /** The accounts kept for a site: names only. */
    accounts: (site) => read().filter((e) => e.site === site && !e.old).map((e) => e.user),
    list: () => read().map(({ site, user, at, old }) => ({ site, user, at, old: !!old })),
    /** The password of an account, or null when none is kept (or several are and it was not said which). */
    get: async (site, user = '') => { const e = find(site, user); return e ? { user: e.user, secret: await store.get(e) } : null; },
    /** A new password, kept before anybody types it. The same job gets the same one again: forms ask twice. */
    make: async (site, user, job = '') => {
      const name = String(user || '').trim(); fits(site, name); const key = `${job}|${site}|${name.toLowerCase()}`;
      if (fresh.has(key)) return { user: name, secret: fresh.get(key), again: true };
      const secret = makePassword(); await save(site, name, secret); fresh.set(key, secret); return { user: name, secret };
    },
    /** One that the AI thought up itself for a new account: kept like the others, so that the user does not lose it. */
    keep: async (site, user, secret) => {
      const name = String(user || '').trim(); fits(site, name); if (!SAFE.test(secret)) throw new Error('this password cannot be saved here');
      const before = find(site, name); if (!before || (await store.get(before)) !== secret) await save(site, name, secret); return { user: name };
    },
    /** For the user themselves, in the app: to read one, or to take it out. */
    reveal: async (site, user) => { const e = read().find((x) => x.site === site && x.user === user); return e ? store.get(e) : null; },
    remove: async (site, user) => { const l = read(); const e = l.find((x) => x.site === site && x.user === user); if (!e) return false; try { await store.drop(e); } catch (_) {} write(l.filter((x) => x !== e)); return true; },
  };
}

module.exports = { createVault, makePassword, siteOf, storeFor };
