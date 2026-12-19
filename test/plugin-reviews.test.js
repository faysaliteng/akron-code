'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 11: plugin ratings and reviews in the desktop app. electron/plugin-reviews.js talks to
// akroncode.dev through injected calls (no network here); the marketplace UI draws stars, counts and
// reviews, and every review is drawn as text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const reviews = require('../electron/plugin-reviews');
function load(rel) {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

function fakeServer({ signedIn = true, allowed = true } = {}) {
  const calls = [];
  const call = async (method, url, body) => {
    calls.push({ method, url, body, authed: false });
    if (url.startsWith('/api/app/reviews/summary')) return { kind: 'plugin', items: { 'github.com/acme/market#lint': { average: 4.5, count: 2 } } };
    return { kind: 'plugin', key: 'github.com/acme/market#lint', average: 4.5, count: 2, reviews: [], mine: null, signed_in: signedIn };
  };
  const authedCall = async (method, url, body) => { calls.push({ method, url, body, authed: true }); return method === 'DELETE' ? { ok: true, deleted: true } : { ok: true, review: { rating: body.rating, body: body.body } }; };
  reviews.configure({ call, authedCall, signedIn: () => signedIn, allowed: () => allowed });
  return calls;
}

test('review keys: one per marketplace repository and plugin, the same in the main process and the window', () => {
  const { reviewKey } = load('src/utils/reviewKey.js');
  const cases = [
    ['https://github.com/Anthropics/Claude-Plugins-Official.git', 'Code-Review', 'github.com/anthropics/claude-plugins-official#code-review'],
    ['https://github.com/acme/market', 'lint', 'github.com/acme/market#lint'],
    ['git@github.com:acme/market.git', 'lint', 'github.com/acme/market#lint'],
    ['https://gitlab.example.com:8443/team/market.git/', 'x-tool', 'gitlab.example.com:8443/team/market#x-tool'],
    ['', 'lint', ''],
    ['https://github.com/acme/market', '', ''],
    ['https://github.com/acme/market', 'has space', ''],
  ];
  for (const [url, name, want] of cases) {
    assert.equal(reviews.reviewKey(url, name), want, `${url} ${name}`);
    assert.equal(reviewKey(url, name), want, `window: ${url} ${name}`);
  }
});

test('reading needs no account; writing needs one; bad input never leaves the computer', async () => {
  let calls = fakeServer({ signedIn: false });
  const s = await reviews.summary('plugin', ['github.com/acme/market#lint', 'bad key', 'github.com/acme/market#lint']);
  assert.deepEqual(s, { ok: true, items: { 'github.com/acme/market#lint': { average: 4.5, count: 2 } } });
  assert.equal(calls[0].url, `/api/app/reviews/summary?kind=plugin&keys=${encodeURIComponent('github.com/acme/market#lint')}`);
  const l = await reviews.list('plugin', 'github.com/acme/market#lint');
  assert.equal(l.ok, true); assert.equal(l.signedIn, false);
  const w = await reviews.save('plugin', 'github.com/acme/market#lint', 5, 'great');
  assert.equal(w.needsSignIn, true);
  assert.ok(!calls.some((c) => c.authed), 'nothing written signed out');

  calls = fakeServer({ signedIn: true });
  assert.equal((await reviews.save('plugin', 'github.com/acme/market#lint', 6, '')).ok, false);
  assert.equal((await reviews.save('plugin', 'github.com/acme/market#lint', 4, 'x'.repeat(1001))).ok, false);
  assert.equal((await reviews.save('plugin', 'not a key', 4, '')).ok, false);
  assert.equal(calls.length, 0, 'refused before any call');
  const ok = await reviews.save('skill', 'github.com/acme/market#lint', 4, '  Solid. ');
  assert.equal(ok.ok, true);
  assert.deepEqual(calls[0], { method: 'PUT', url: '/api/app/reviews', body: { kind: 'skill', key: 'github.com/acme/market#lint', rating: 4, body: 'Solid.' }, authed: true });
  const del = await reviews.remove('plugin', 'github.com/acme/market#lint');
  assert.deepEqual(del, { ok: true, deleted: true });
  assert.equal(calls[1].url, `/api/app/reviews?kind=plugin&key=${encodeURIComponent('github.com/acme/market#lint')}`);
});

test('"Plugin ratings and reviews" off in Network & Privacy: no call at all', async () => {
  const calls = fakeServer({ allowed: false });
  for (const r of [await reviews.summary('plugin', ['github.com/acme/market#lint']), await reviews.list('plugin', 'github.com/acme/market#lint'), await reviews.save('plugin', 'github.com/acme/market#lint', 5, ''), await reviews.remove('plugin', 'github.com/acme/market#lint')]) {
    assert.equal(r.off, true);
  }
  assert.equal(calls.length, 0);
  const np = require('../electron/net-policy');
  const c = np.list({}).optional.find((x) => x.id === 'pluginReviews');
  assert.ok(c && c.on === true && c.hosts.includes('akroncode.dev'));
  assert.equal(np.allowed('pluginReviews', { localOnly: true }), false, 'Local-only turns it off');
});

test('the window: stars and count on a card, reviews drawn as text, the form only when signed in', () => {
  const { ratingLabel, starFill, RatingBadge, PluginReviews } = load('src/components/customizations/PluginReviews.jsx');
  assert.deepEqual(ratingLabel({ average: 4.25, count: 12 }), { short: '4.3', long: '4.3 out of 5 from 12 ratings' });
  assert.deepEqual(ratingLabel({ average: null, count: 0 }), { short: '', long: 'No ratings yet' });
  assert.deepEqual(starFill(3.6), ['full', 'full', 'full', 'half', 'empty']);
  assert.deepEqual(starFill(9), ['full', 'full', 'full', 'full', 'full']);
  const badge = renderToStaticMarkup(React.createElement(RatingBadge, { summary: { average: 4.5, count: 2 }, open: false, onOpen() {} }));
  assert.match(badge, /data-testid="mkt-rating"/);
  assert.match(badge, /4\.5<\/span><em>\(2\)<\/em>/);
  assert.match(badge, /title="4\.5 out of 5 from 2 ratings\. Show reviews"/);
  assert.match(renderToStaticMarkup(React.createElement(RatingBadge, { summary: undefined })), /No ratings yet/);
  // The panel loads after mounting; its first frame says so and has no form yet.
  const panel = renderToStaticMarkup(React.createElement(PluginReviews, { api: { reviewsList: async () => ({ ok: true }) }, itemKey: 'github.com/acme/market#lint' }));
  assert.match(panel, /Loading reviews…/);
  const src = fs.readFileSync(path.join(ROOT, 'src/components/customizations/PluginReviews.jsx'), 'utf8');
  assert.ok(!src.includes('dangerouslySetInnerHTML'), 'a review is never drawn as markup');
  assert.match(src, /Sign in to your Akron account in Settings › Account to rate/);
  assert.match(src, /maxLength=\{MAX_REVIEW\}/);
});

test('the marketplace shows each plugin\'s stars and opens its reviews; the bridge and handlers exist', () => {
  const mk = fs.readFileSync(path.join(ROOT, 'src/components/customizations/ClaudeMarketplaces.jsx'), 'utf8');
  assert.match(mk, /api\.reviewsSummary\('plugin', keys\)/);
  assert.match(mk, /<RatingBadge summary=\{ratings\[keyOf\(p\)\]\}/);
  assert.match(mk, /<PluginReviews api=\{api\} kind="plugin" itemKey=\{openReviews\}/);
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipc/ipc-features-2.js'), 'utf8');
  for (const ch of ['reviews:summary', 'reviews:list', 'reviews:save', 'reviews:remove']) {
    assert.ok(preload.includes(`ipcRenderer.invoke('${ch}'`), ch);
    assert.ok(ipc.includes(`ipcMain.handle('${ch}'`), ch);
  }
});
