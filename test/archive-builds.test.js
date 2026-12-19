'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 3 Dec 01:05: builds go to MacSSD. Older versions' installers move off the Mac after each build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

test('only older versions move; the one just built and other files stay', async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'archive-builds.mjs')).href);
  const names = ['AkronCode-1.7.39-arm64.dmg', 'AkronCode-1.7.39-arm64.zip', 'AkronCode-1.7.40-arm64.dmg', 'AkronCode-1.7.40-arm64.zip.blockmap', 'AkronCode-1.7.4-arm64.dmg', 'latest-mac.yml', 'mac-arm64', 'AkronBrowserBot-1.6.14.zip'];
  assert.deepStrictEqual(m.oldBuilds(names, '1.7.40'), ['AkronCode-1.7.39-arm64.dmg', 'AkronCode-1.7.39-arm64.zip', 'AkronCode-1.7.4-arm64.dmg']);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  for (const k of ['postdist', 'postdist:mac', 'postdist:win', 'postdist:linux']) assert.match(pkg.scripts[k], /node scripts\/archive-builds\.mjs/, k);
  assert.strictEqual(pkg.author.name || pkg.author, pkg.author.name ? 'AkronLogic' : pkg.author, 'author untouched');
});

test('a fresh Mac build moves into release/<dir>.noindex (out of Spotlight) with a link at the old path', async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'archive-builds.mjs')).href);
  const rel = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-rel-'));
  const app = path.join(rel, 'mac-arm64', 'Akron Code.app');
  fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), 'v1');
  assert.strictEqual(m.hideMacBuilds(rel), 1);
  assert.ok(fs.lstatSync(app).isSymbolicLink(), 'the old path is a link');
  assert.strictEqual(fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8'), 'v1', 'and still opens the build');
  assert.ok(fs.statSync(path.join(rel, 'mac-arm64.noindex', 'Akron Code.app')).isDirectory());
  assert.strictEqual(m.hideMacBuilds(rel), 0, 'a link is left alone');
  // the next build replaces the link with a fresh app; the hidden copy is replaced by it
  fs.unlinkSync(app); fs.mkdirSync(path.join(app, 'Contents'), { recursive: true }); fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), 'v2');
  assert.strictEqual(m.hideMacBuilds(rel), 1);
  assert.strictEqual(fs.readFileSync(path.join(rel, 'mac-arm64.noindex', 'Akron Code.app', 'Contents', 'Info.plist'), 'utf8'), 'v2');
});
