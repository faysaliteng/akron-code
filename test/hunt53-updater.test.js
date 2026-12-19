'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 53: the web fallback learns the latest tag from the redirect chain. akroncode.dev answers
// /releases/latest → /releases/tag/vX → /changelog#vX; the safe fetch follows every hop, so the final URL
// has no /releases/tag/ and the tag was always empty (the fallback then depended on the yml alone).
const test = require('node:test');
const assert = require('node:assert');
const updater = require('../electron/updater');

const HOST = 'https://akroncode.dev';
function fakeFetch(routes) {
  return async (url, init) => {
    const u = String(url).split('?')[0];
    const r = routes[u];
    if (!r) return { ok: false, status: 404, headers: { get: () => null }, url: String(url), text: async () => '' };
    if (r.location) return { ok: false, status: 302, headers: { get: (k) => (k.toLowerCase() === 'location' ? r.location : null) }, url: String(url), text: async () => '' };
    return { ok: true, status: 200, headers: { get: () => null }, url: String(url), text: async () => r.body || '' };
  };
}

test('the tag is read from the /releases/tag/ hop of the chain even when the chain ends on the changelog anchor', async () => {
  const fetchImpl = fakeFetch({
    [`${HOST}/releases/latest`]: { location: '/releases/tag/v1.8.48' },
    [`${HOST}/releases/tag/v1.8.48`]: { location: '/changelog#v1.8.48' },
    [`${HOST}/changelog`]: { body: '<html>' },
  });
  const r = await updater.checkViaWebFallback({ currentVersion: '1.8.47', platform: 'darwin', arch: 'arm64', channel: 'stable', feedUrl: `${HOST}/api/releases/latest`, preferZip: true, fetchImpl });
  assert.ok(r, 'the fallback found a release without any yml');
  assert.strictEqual(r.latestVersion, "1.8.48"); assert.strictEqual(r.updateAvailable, true);
});

test('a chain that ends straight on /changelog#vX (no tag hop) still yields the tag; a hop to another host is refused', async () => {
  const fetchImpl = fakeFetch({
    [`${HOST}/releases/latest`]: { location: '/changelog#v1.9.0' },
    [`${HOST}/changelog`]: { body: '<html>' },
  });
  const r = await updater.checkViaWebFallback({ currentVersion: '1.8.47', platform: 'win32', arch: 'x64', channel: 'stable', feedUrl: `${HOST}/api/releases/latest`, preferZip: false, fetchImpl });
  assert.ok(r && r.latestVersion === "1.9.0" && r.updateAvailable === true);
  const safe = updater.makeSafeFetch(fakeFetch({ [`${HOST}/releases/latest`]: { location: 'https://evil.example/releases/tag/v9.9.9' } }), [HOST]);
  await assert.rejects(() => safe(`${HOST}/releases/latest`), /not allowed/);
});

test('makeSafeFetch exposes the hops it followed, in order, and the final URL', async () => {
  const safe = updater.makeSafeFetch(fakeFetch({
    [`${HOST}/a`]: { location: '/b' },
    [`${HOST}/b`]: { location: '/c#frag' },
    [`${HOST}/c`]: { body: 'ok' },
  }), [HOST]);
  const r = await safe(`${HOST}/a`);
  assert.deepStrictEqual(r.redirects, [`${HOST}/a`, `${HOST}/b`]);
  assert.strictEqual(r.url, `${HOST}/c#frag`);
});
