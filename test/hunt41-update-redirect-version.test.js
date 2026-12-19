'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// hunt 42: the updater follows redirects itself (allowed hosts only, caller headers dropped on another origin) and
// only puts a strict semver version into a URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const updater = require('../electron/updater');

const res = (status, headers = {}, extra = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[String(k).toLowerCase()] || null }, ...extra });

test('safe fetch follows same-origin redirects with headers and reports the final url', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push({ url, init }); return url.endsWith('/a') ? res(302, { location: '/b' }) : res(200, {}, { url }); };
  const sf = updater.makeSafeFetch(f, ['https://akroncode.dev']);
  const r = await sf('https://akroncode.dev/a', { headers: { Authorization: 'Bearer t' }, redirect: 'follow' });
  assert.equal(r.status, 200);
  assert.equal(r.url, 'https://akroncode.dev/b');
  assert.ok(seen.every((s) => s.init.redirect === 'manual'));
  assert.equal(seen[1].init.headers.Authorization, 'Bearer t');
});

test('safe fetch refuses a redirect to a host that is not allowed', async () => {
  const f = async () => res(302, { location: 'https://evil.example/x' });
  await assert.rejects(() => updater.makeSafeFetch(f, ['https://akroncode.dev'])('https://akroncode.dev/a', { headers: { Authorization: 'x' } }), /not allowed/);
});

test('safe fetch strips caller headers when a redirect changes to another allowed origin', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push({ url, init }); return seen.length === 1 ? res(302, { location: 'https://cdn.akroncode.dev/f' }) : res(200); };
  await updater.makeSafeFetch(f, ['https://akroncode.dev', 'https://cdn.akroncode.dev'])('https://akroncode.dev/a', { headers: { Authorization: 'Bearer t', 'User-Agent': 'u', Range: 'bytes=0-1' } });
  assert.deepEqual(Object.keys(seen[1].init.headers).sort(), ['Range', 'User-Agent']);
});

test('safe fetch stops after too many redirects', async () => {
  await assert.rejects(() => updater.makeSafeFetch(async () => res(302, { location: '/loop' }), ['https://akroncode.dev'])('https://akroncode.dev/loop'), /too many/);
});

test('strict semver only', () => {
  for (const ok of ['1.8.0', '1.8.0-rc.1', '10.20.30-beta.2']) assert.equal(updater.isStrictSemver(ok), true, ok);
  for (const bad of ['1.8', '../1.8.0', '1.8.0/../../x', '1.8.0?x=1', '1.8.0#a', '1.8.0-', '', 'v1.8.0', '1.8.0 ']) assert.equal(updater.isStrictSemver(bad), false, bad);
});

test('a yml whose version is not plain semver is not put into URLs', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (/latest-mac\.yml/.test(url)) return { ...res(200, {}), url, text: async () => 'version: "../../evil"\npath: AkronCode-1.9.0-arm64.dmg\n' };
    return { ...res(200, {}), url };
  };
  const r = await updater.checkForUpdates({ currentVersion: '1.0.0', platform: 'darwin', arch: 'arm64', feedUrl: 'https://akroncode.dev/api/releases/latest', fetchImpl: async (u, i) => (/api\/releases\/latest/.test(u) ? res(500) : fetchImpl(u, i)) });
  assert.ok(urls.every((u) => !/evil/.test(u)), urls.join('\n'));
  assert.ok(!r || r.ok === false || !/evil/.test(JSON.stringify(r)));
});
