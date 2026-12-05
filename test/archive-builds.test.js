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
