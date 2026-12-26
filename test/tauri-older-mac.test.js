'use strict';
require('./helpers/seal-home');
// Macs that are too old for the app's pages (src-tauri/src/older.rs): one number everywhere, and the updater offers them nothing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkForUpdates, parseLatestYml } = require('../electron/updater');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const OLDEST = /OLDEST: \(u32, u32\) = \((\d+), (\d+)\)/.exec(read('src-tauri', 'src', 'older.rs')).slice(1).join('.');

test('the page is built for the WebKit of the oldest macOS the app opens on', () => {
  const safari = { 'safari16.4': '13.3', 'safari16.6': '13.5', safari17: '14.0', 'safari17.4': '14.4', safari18: '15.0' };
  const target = /target: \[([^\]]+)\]/.exec(read('vite.config.mjs'))[1].match(/safari[\d.]+/)[0];
  assert.strictEqual(safari[target], OLDEST);
  // Higher, and macOS would refuse to start the app: nobody could say why, and the old version would be gone.
  assert.strictEqual(JSON.parse(read('src-tauri', 'tauri.conf.json')).bundle.macOS.minimumSystemVersion, '11.0');
});

test('the list of a release names it, for the Mac alone', () => {
  const release = require('../scripts/tauri/release'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-older-'));
  try {
    const v = '9.9.9'; for (const n of Object.values(release.names(v)).flat()) fs.writeFileSync(path.join(dir, n), n);
    release.finish(dir, { version: v, changelog: '' });
    assert.strictEqual(parseLatestYml(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8')).minimumMacOS, OLDEST);
    for (const n of ['latest.yml', 'latest-linux.yml']) assert.strictEqual(parseLatestYml(fs.readFileSync(path.join(dir, n), 'utf8')).minimumMacOS, '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const list = (needs) => `version: 9.9.9\npath: AkronCode-9.9.9-mac-arm64.zip\nfiles:\n  - url: AkronCode-9.9.9-mac-arm64.zip\n${needs ? `minimumMacOS: '${needs}'\n` : ''}`;
const server = ({ api = true, needs = '13.3', asked = [] } = {}) => async (url, o = {}) => {
  asked.push(url); const answer = (body, more = {}) => ({ ok: true, status: 200, url, headers: new Map(), json: async () => JSON.parse(body), text: async () => body, ...more });
  if (/\/api\/releases\/latest/.test(url)) return api ? answer(JSON.stringify({ tag_name: 'v9.9.9', assets: [{ name: 'AkronCode-9.9.9-mac-arm64.zip', browser_download_url: 'https://akroncode.dev/x.zip' }] })) : answer('', { ok: false, status: 503 });
  if (/latest-mac\.yml/.test(url)) return needs === null ? answer('', { ok: false, status: 404 }) : answer(list(needs));
  return answer('', { ok: o.method === 'HEAD' });
};
const ask = (macOS, how, platform = 'darwin') => checkForUpdates({ currentVersion: '1.9.0', platform, arch: 'arm64', preferZip: true, storeInstall: false, macOS, fetchImpl: server(how) });

test('an update that this Mac cannot run is not offered, and the answer says why', async () => {
  for (const api of [true, false]) for (const old of ['12.7.6', '13.0', '13.2.1']) {
    const r = await ask(old, { api }); assert.deepStrictEqual([r.ok, r.updateAvailable, r.asset, r.needsMacOS], [true, false, null, '13.3'], `${api} ${old}`); assert.match(r.message, /needs macOS 13\.3 or later\. This Mac has macOS /);
  }
  for (const api of [true, false]) for (const good of ['13.3', '13.3.1', '14.0', '27.2']) { const r = await ask(good, { api }); assert.strictEqual(r.updateAvailable, true, `${api} ${good}`); assert.ok(r.asset); }
});

test('a release that names none, or a list that cannot be read, is offered as before; other systems are not asked', async () => {
  for (const needs of ['', null]) assert.strictEqual((await ask('12.7.6', { needs })).updateAvailable, true);
  const asked = []; await ask('', { asked }, 'win32'); assert.ok(!asked.some((u) => /latest-mac/.test(u)));
});
