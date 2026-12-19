'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Settings sync between machines (electron/settings-sync.js): end-to-end encryption (the fake
// akroncode.dev below only ever receives base64 ciphertext), the settings whitelist and secret
// scrub, last-writer-wins with a conflict note, skills and commands merged without deleting
// anything, and the Network & Privacy switch. No network: every call goes to an in-memory fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sync = require('../electron/settings-sync');

const PASS = 'correct horse battery staple';
const SECRET = 'sk-live-SECRET-0123456789';

function fakeServer() {
  const srv = { salt: null, sections: {}, received: [], device: 'Machine A' };
  const err = (code, status) => Object.assign(new Error(code), { code, status });
  srv.call = async (method, p, body) => {
    srv.received.push({ method, p, body: body ? JSON.parse(JSON.stringify(body)) : null });
    if (method === 'GET' && p === '/api/app/sync') {
      const sections = {};
      for (const [k, v] of Object.entries(srv.sections)) sections[k] = { version: v.version, updated_at: v.updated_at, device_name: v.device_name, size: v.ciphertext.length };
      return { salt: srv.salt, sections };
    }
    if (method === 'DELETE' && p === '/api/app/sync') { const n = Object.keys(srv.sections).length; srv.sections = {}; srv.salt = null; return { ok: true, deleted: n }; }
    const m = /^\/api\/app\/sync\/(settings|keybindings|skills|commands)$/.exec(p);
    if (!m) throw err('not_found', 404);
    const cur = srv.sections[m[1]];
    if (method === 'GET') { if (!cur) throw err('not_found', 404); return { section: m[1], ...cur, salt: srv.salt }; }
    if (method === 'PUT') {
      assert.match(body.ciphertext, /^[A-Za-z0-9+/]+={0,2}$/, 'only base64 is sent');
      if (srv.salt && srv.salt !== body.salt) throw err('salt_mismatch', 409);
      const v = cur ? cur.version : 0;
      if (body.base_version != null && body.base_version !== v) throw err('conflict', 409);
      srv.salt = body.salt;
      srv.sections[m[1]] = { ciphertext: body.ciphertext, version: v + 1, updated_at: new Date().toISOString(), device_name: srv.device };
      return { ok: true, version: v + 1 };
    }
    throw err('bad', 400);
  };
  return srv;
}

/** One computer: its own Akron home, secret store and settings store. */
function machine(name, srv, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `sync-${name}-`));
  const secrets = new Map();
  const settingsFile = path.join(home, 'settings.json');
  const m = {
    name, home,
    secrets: { get: (k) => secrets.get(k) || null, set: (k, v) => { secrets.set(k, v); return true; }, del: (k) => secrets.delete(k) },
    store: { setSettings: (patch) => { const cur = JSON.parse(fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : '{}'); fs.writeFileSync(settingsFile, JSON.stringify({ ...cur, ...patch })); } },
    use() {
      process.env.AUTOBOT_HOME = home;
      srv.device = name;
      sync.configure({ call: srv.call, signedIn: () => true, allowed: () => true, secrets: m.secrets, store: m.store, keybindings: null, now: () => 1000, deviceName: () => name, onApplied: null, ...extra });
      return m;
    },
    write(rel, text, mtimeMs) {
      const f = path.join(home, ...rel.split('/'));
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text));
      if (mtimeMs) fs.utimesSync(f, mtimeMs / 1000, mtimeMs / 1000);
    },
    read(rel) { try { return fs.readFileSync(path.join(home, ...rel.split('/')), 'utf8'); } catch (_) { return null; } },
    settings() { return JSON.parse(m.read('settings.json') || '{}'); },
  };
  return m;
}

const T0 = Date.now();
const savedHome = process.env.AUTOBOT_HOME;
test.after(() => { process.env.AUTOBOT_HOME = savedHome; });

test('seal and unseal: round trip, wrong passphrase, tampering', () => {
  const salt = sync.newSalt();
  const key = sync.deriveKey(PASS, salt);
  const blob = sync.seal(key, { section: 'settings', data: { theme: 'light' } });
  assert.match(blob, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.ok(!Buffer.from(blob, 'base64').toString('latin1').includes('light'), 'no plaintext in the blob');
  assert.deepEqual(sync.unseal(key, blob), { section: 'settings', data: { theme: 'light' } });
  assert.notEqual(sync.seal(key, { a: 1 }), sync.seal(key, { a: 1 }), 'a fresh IV each time');
  assert.throws(() => sync.unseal(sync.deriveKey('another passphrase', salt), blob), /Wrong sync passphrase/);
  assert.throws(() => sync.unseal(sync.deriveKey(PASS, sync.newSalt()), blob), (e) => e.code === 'wrong_passphrase');
  // The key-check marker tells a damaged blob (right key) apart from another key.
  const raw = Buffer.from(blob, 'base64');
  raw[raw.length - 1] ^= 1;
  assert.throws(() => sync.unseal(key, raw.toString('base64')), (e) => e.code === 'damaged' && /damaged/.test(e.message));
  assert.equal(sync.keyMatches(key, blob), true);
  assert.equal(sync.keyMatches(sync.deriveKey('another passphrase', salt), blob), false);
});

test('format 1 blobs from 1.8.0/1.8.1 still open; the marker leaks nothing about the key', () => {
  const crypto = require('crypto');
  const zlib = require('zlib');
  const salt = sync.newSalt();
  const key = sync.deriveKey(PASS, salt);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from('akron-settings-sync:v1'));
  const ct = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(JSON.stringify({ data: { theme: 'old' } })))), c.final()]);
  const v1 = Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), ct]).toString('base64');
  assert.deepEqual(sync.unseal(key, v1), { data: { theme: 'old' } });
  assert.equal(sync.keyMatches(key, v1), null, 'format 1 has no marker');
  assert.throws(() => sync.unseal(sync.deriveKey('another passphrase', salt), v1), (e) => e.code === 'wrong_passphrase');
  const b1 = Buffer.from(sync.seal(key, { a: 1 }), 'base64');
  const b2 = Buffer.from(sync.seal(key, { a: 1 }), 'base64');
  assert.equal(b1[0], 2);
  assert.deepEqual(b1.subarray(1, 9), b2.subarray(1, 9), 'one marker per key');
  assert.notDeepEqual(b1.subarray(1, 9), key.subarray(0, 8));
});

test('settings: only whitelisted keys, every secret-looking key scrubbed', () => {
  const out = sync.pickSettings({
    theme: 'dark',
    provider: { baseURL: 'https://api.example.com', apiKey: SECRET },
    providerKeys: { 'https://api.example.com': SECRET },
    autoRouter: { keyHint: 'xx' },
    launchAtLogin: true,
    typography: { monoPreset: 'custom', monoCustomFont: 'JetBrains Mono', monoSize: 14 },
    uiSettings: { accentColor: 'green', nested: { githubToken: SECRET, list: [{ password: SECRET, ok: 1 }] } },
    modelPicker: { pinnedModels: ['a'], authHeader: SECRET },
    editorPrefs: { cursorStyle: 'block' },
  });
  assert.deepEqual(Object.keys(out).sort(), ['editorPrefs', 'modelPicker', 'theme', 'typography', 'uiSettings']);
  assert.equal(out.typography.monoCustomFont, 'JetBrains Mono');
  assert.deepEqual(out.uiSettings, { accentColor: 'green', nested: { list: [{ ok: 1 }] } });
  assert.deepEqual(out.modelPicker, { pinnedModels: ['a'] });
  assert.ok(!JSON.stringify(out).includes(SECRET));
});

test('two computers: push, pull with the passphrase, merge skills and commands, never delete', async () => {
  const srv = fakeServer();
  const a = machine('Machine A', srv).use();
  a.write('settings.json', { theme: 'light', typography: { monoCustomFont: 'Fira Code' }, provider: { apiKey: SECRET }, providerKeys: { x: SECRET } }, T0 - 60000);
  a.write('keybindings.json', { version: 1, bindings: { 'ide.quickOpen': 'Mod+Shift+P' } }, T0 - 60000);
  a.write('skills/deploy-notes/SKILL.md', '---\nname: deploy-notes\n---\nDeploy with care.');
  a.write('commands/db/migrate.md', 'Run the migrations.');

  let r = await sync.enable({ passphrase: PASS });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.sections, { settings: 'pushed', keybindings: 'pushed', skills: 'pushed', commands: 'pushed' });
  const sent = JSON.stringify(srv.received);
  for (const plain of [SECRET, 'Fira Code', 'Deploy with care', 'Run the migrations', 'ide.quickOpen', 'light', PASS]) assert.ok(!sent.includes(plain), `${plain} never reaches the server`);
  for (const x of srv.received.filter((q) => q.method === 'PUT')) assert.deepEqual(Object.keys(x.body).sort(), ['base_version', 'ciphertext', 'salt']);
  assert.ok(!(a.read('settings-sync.json') || '').includes(PASS), 'the passphrase is not in the state file');
  assert.equal(a.secrets.get(sync.PASSPHRASE_SECRET), PASS, 'it is in the secret store');

  // A second computer with its own default settings and one skill of its own.
  const b = machine('Machine B', srv).use();
  b.write('settings.json', { theme: 'dark', provider: { apiKey: 'sk-b-own' } });
  b.write('skills/local-only/SKILL.md', 'Only on B.');
  r = await sync.enable({ passphrase: 'wrong passphrase!' });
  assert.equal(r.ok, false);
  assert.equal(r.needsPassphrase, true);
  assert.match(r.error, /Wrong sync passphrase/);
  assert.equal(b.secrets.get(sync.PASSPHRASE_SECRET), null, 'a wrong passphrase is not kept');

  r = await sync.enable({ passphrase: PASS });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sections.settings, 'pulled', "a fresh computer takes the account's copy");
  assert.deepEqual(r.changed.sort(), ['commands', 'keybindings', 'settings', 'skills']);
  const bs = b.settings();
  assert.equal(bs.theme, 'light');
  assert.equal(bs.typography.monoCustomFont, 'Fira Code');
  assert.equal(bs.provider.apiKey, 'sk-b-own', "B's own provider is untouched");
  assert.equal(JSON.parse(b.read('keybindings.json')).bindings['ide.quickOpen'], 'Mod+Shift+P');
  assert.equal(b.read('skills/deploy-notes/SKILL.md'), '---\nname: deploy-notes\n---\nDeploy with care.');
  assert.equal(b.read('skills/local-only/SKILL.md'), 'Only on B.', 'a skill only B has is kept');
  assert.deepEqual(r.keptLocal.skills, ['local-only']);
  assert.equal(r.sections.skills, 'merged', "B's own skill goes up too");
  assert.equal(b.read('commands/db/migrate.md'), 'Run the migrations.');

  // Back on A: B's skill arrives, nothing of A's is deleted.
  a.use();
  r = await sync.syncNow();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(a.read('skills/local-only/SKILL.md'), 'Only on B.');
  assert.equal(a.read('skills/deploy-notes/SKILL.md'), '---\nname: deploy-notes\n---\nDeploy with care.');
  r = await sync.syncNow();
  assert.ok(Object.values(r.sections).every((v) => v === 'same'), JSON.stringify(r.sections));
});

test('last writer wins per section, with a conflict note', async () => {
  const srv = fakeServer();
  const a = machine('Machine A', srv).use();
  a.write('settings.json', { theme: 'dark' }, T0 - 600000);
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  const b = machine('Machine B', srv).use();
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);

  // Both change the theme before syncing; B's change is the newer one.
  a.use();
  a.write('settings.json', { theme: 'light' }, T0 + 100000);
  b.write('settings.json', { theme: 'midnight' }, T0 + 200000);
  let r = await sync.syncNow();
  assert.equal(r.sections.settings, 'pushed');
  b.use();
  r = await sync.syncNow();
  assert.equal(r.sections.settings, 'pushed');
  assert.deepEqual(r.conflicts.map((c) => [c.section, c.kept]), [['settings', 'this computer']]);
  a.use();
  r = await sync.syncNow();
  assert.equal(r.sections.settings, 'pulled');
  assert.equal(a.settings().theme, 'midnight');

  // Now A's change is the newer: B keeps A's and the note names Machine A.
  a.write('settings.json', { theme: 'solar' }, T0 + 400000);
  b.write('settings.json', { theme: 'paper' }, T0 + 300000);
  r = await sync.syncNow();
  assert.equal(r.sections.settings, 'pushed');
  b.use();
  r = await sync.syncNow();
  assert.equal(r.sections.settings, 'pulled');
  assert.deepEqual(r.conflicts.map((c) => [c.section, c.kept]), [['settings', 'Machine A']]);
  assert.equal(b.settings().theme, 'solar');
  assert.equal(sync.status().lastResult.conflicts.length, 1, 'the note is kept for the Settings card');
});

test('another machine changing the passphrase is reported, not overwritten', async () => {
  const srv = fakeServer();
  const a = machine('Machine A', srv).use();
  a.write('settings.json', { theme: 'dark' });
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  const b = machine('Machine B', srv).use();
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  const r1 = await sync.changePassphrase({ passphrase: 'a brand new passphrase' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  a.use();
  const r = await sync.syncNow();
  assert.equal(r.ok, false);
  assert.equal(r.needsPassphrase, true);
  assert.equal(r.code, 'passphrase_changed');
  assert.match(r.error, /changed on another computer\. Enter the new passphrase/);
  assert.equal(sync.status().passphraseChanged, true, 'Settings shows the "enter the new passphrase" box');
  assert.equal(a.settings().theme, 'dark', 'nothing applied');
});

test('passphrase changed elsewhere: told once, auto sync waits, the new passphrase resumes (account copy wins)', async () => {
  const srv = fakeServer();
  const problems = [];
  const a = machine('Machine A', srv, { onProblem: (p) => problems.push(p) }).use();
  a.write('settings.json', { theme: 'dark' });
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  const b = machine('Machine B', srv).use();
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  b.write('settings.json', { theme: 'from-b' }, T0 + 60_000);
  assert.equal((await sync.changePassphrase({ passphrase: 'a brand new passphrase' })).ok, true);

  // Same salt, new key (a server that kept the salt): the marker still tells it apart from damage.
  a.use();
  a.write('settings.json', { theme: 'a-unsynced' }, T0 - 60_000);
  let r = await sync.syncNow();
  assert.equal(r.code, 'passphrase_changed');
  assert.equal(problems.length, 1);
  assert.equal(problems[0].code, 'passphrase_changed');
  // Automatic sync does not hammer the server while it waits for the passphrase.
  const before = srv.received.length;
  sync.startAuto({ firstDelayMs: 5, everyMs: 100000 });
  await new Promise((res) => setTimeout(res, 60));
  sync.stopAuto();
  assert.equal(srv.received.length, before, 'no request while waiting for the new passphrase');

  r = await sync.updatePassphrase({ passphrase: PASS });
  assert.equal(r.ok, false);
  assert.equal(r.needsPassphrase, true, 'the old passphrase is refused');
  r = await sync.updatePassphrase({ passphrase: 'a brand new passphrase' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.status.passphraseChanged, false);
  assert.equal(a.settings().theme, 'from-b', "the account's copy wins over what was not synced here");
});

test('same salt, another key: reported as a changed passphrase, not as damage', async () => {
  const srv = fakeServer();
  const a = machine('Machine A', srv).use();
  a.write('settings.json', { theme: 'dark' });
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  // Another computer re-sealed the section under the same salt with another passphrase.
  const other = sync.deriveKey('some other passphrase', srv.salt);
  srv.sections.settings = { ...srv.sections.settings, ciphertext: sync.seal(other, { section: 'settings', data: { theme: 'x' }, updatedAt: T0 + 1 }), version: srv.sections.settings.version + 1 };
  let r = await sync.syncNow();
  assert.equal(r.code, 'passphrase_changed');
  assert.equal(r.needsPassphrase, true);
  // A damaged copy (right key) is a different problem and does not ask for a passphrase.
  const key = sync.deriveKey(PASS, srv.salt);
  const bad = Buffer.from(sync.seal(key, { section: 'settings', data: { theme: 'y' }, updatedAt: T0 + 2 }), 'base64');
  bad[bad.length - 2] ^= 0xff;
  srv.sections.settings = { ...srv.sections.settings, ciphertext: bad.toString('base64'), version: srv.sections.settings.version + 1 };
  r = await sync.updatePassphrase({ passphrase: PASS });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'damaged');
  assert.notEqual(r.needsPassphrase, true);
  assert.equal(a.settings().theme, 'dark');
});

test('"Delete synced data" on one computer stops the others; nothing deleted comes back', async () => {
  const srv = fakeServer();
  const problems = [];
  const a = machine('Machine A', srv).use();
  a.write('settings.json', { theme: 'dark' });
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  const b = machine('Machine B', srv, { onProblem: (p) => problems.push(p) }).use();
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  a.use();
  assert.equal((await sync.wipeRemote()).ok, true);
  b.use();
  b.write('settings.json', { theme: 'changed-after-wipe' }, T0 + 120_000);
  const puts = () => srv.received.filter((x) => x.method === 'PUT').length;
  const putsBefore = puts();
  const r = await sync.syncNow();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'remote_wiped');
  assert.match(r.error, /deleted from akroncode\.dev on another computer/);
  assert.deepEqual(srv.sections, {}, 'nothing uploaded again');
  assert.equal(puts(), putsBefore, 'no write after the wipe');
  assert.equal(sync.status().enabled, false);
  assert.equal(b.secrets.get(sync.PASSPHRASE_SECRET), null);
  assert.equal(problems[0].code, 'remote_wiped');
  assert.equal(b.settings().theme, 'changed-after-wipe', 'nothing on this computer is touched');
});

test('off unless turned on; the Network & Privacy switch and sign-in stop every call', async () => {
  const srv = fakeServer();
  const m = machine('Machine A', srv).use();
  m.write('settings.json', { theme: 'dark' });
  let r = await sync.syncNow();
  assert.equal(r.ok, false);
  assert.match(r.error, /Turn it on first/);
  assert.equal(srv.received.length, 0);

  sync.configure({ allowed: () => false });
  for (const fn of [() => sync.enable({ passphrase: PASS }), () => sync.syncNow({ force: true }), () => sync.wipeRemote(), () => sync.changePassphrase({ passphrase: PASS })]) {
    r = await fn();
    assert.equal(r.ok, false);
    assert.equal(r.off, true);
    assert.match(r.error, /Settings sync is turned off/);
  }
  assert.equal(srv.received.length, 0, 'switched off: no call to akroncode.dev');

  sync.configure({ allowed: () => true, signedIn: () => false });
  r = await sync.enable({ passphrase: PASS });
  assert.equal(r.needsSignIn, true);
  assert.equal(srv.received.length, 0);

  sync.configure({ signedIn: () => true });
  r = await sync.enable({ passphrase: 'short' });
  assert.match(r.error, /at least 8 characters/);
  assert.equal(srv.received.length, 0);
  assert.equal(sync.status().enabled, false);
});

test('turn off forgets the passphrase; delete wipes the account copy', async () => {
  const srv = fakeServer();
  const m = machine('Machine A', srv).use();
  m.write('settings.json', { theme: 'dark' });
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  assert.ok(Object.keys(srv.sections).length > 0);
  let r = sync.disable();
  assert.equal(r.status.enabled, false);
  assert.equal(m.secrets.get(sync.PASSPHRASE_SECRET), null);
  assert.ok(Object.keys(srv.sections).length > 0, 'turning off here keeps the account copy');
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  r = await sync.wipeRemote();
  assert.equal(r.ok, true);
  assert.deepEqual(srv.sections, {});
  assert.equal(r.status.enabled, false);
  assert.equal(m.settings().theme, 'dark', 'nothing on this computer is deleted');
});

test('skills and commands: symlinks, odd names and path tricks are left out', () => {
  const srv = fakeServer();
  const m = machine('Machine A', srv).use();
  m.write('skills/good/SKILL.md', 'ok');
  m.write('outside/SKILL.md', 'outside');
  fs.symlinkSync(path.join(m.home, 'outside'), path.join(m.home, 'skills', 'linked'));
  m.write('commands/a.md', 'a');
  m.write('commands/notes.txt', 'not a command');
  assert.deepEqual(Object.keys(sync.collect('skills').data.files), ['good']);
  assert.deepEqual(Object.keys(sync.collect('commands').data.files), ['a.md']);
  const r = sync.apply('commands', { files: { '../escape.md': 'x', 'ok/b.md': 'b', '.hidden.md': 'h' } });
  assert.equal(r.changed, true);
  assert.equal(m.read('commands/ok/b.md'), 'b');
  assert.equal(m.read('escape.md'), null);
  assert.equal(m.read('commands/.hidden.md'), null);
  sync.apply('skills', { files: { linked: 'overwrite?' } });
  assert.equal(m.read('outside/SKILL.md'), 'outside', 'a linked skill folder is never written through');
});

test('turning sync off while a sync is running stays off; the running sync does not write its old state back (hunt, 12 Dec 2026)', async () => {
  const srv = fakeServer();
  let gate = null;
  const slowCall = async (method, p, body) => { if (gate && method === 'PUT') await gate.promise; return srv.call(method, p, body); };
  const m = machine('race', srv, { call: slowCall }).use();
  m.write('settings.json', { theme: 'dark' });
  assert.equal((await sync.enable({ passphrase: PASS })).ok, true);
  m.write('settings.json', { theme: 'light' }, T0 + 60000);
  let release; gate = { promise: new Promise((r) => { release = r; }) };
  const running = sync.syncNow();
  await new Promise((r) => setTimeout(r, 30));
  sync.disable();
  release();
  await running;
  assert.equal(sync.status().enabled, false, 'still off');
  assert.equal(m.secrets.get('settings-sync:passphrase'), null);
});
