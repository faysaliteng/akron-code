'use strict';
// Item 79d: is this the light build? Only a package made with build/light/electron-builder.light.cjs
// carries "akronLightBuild": true in its package.json (electron-builder extraMetadata). From source,
// AKRON_LIGHT_BUILD=1 turns it on for development and tests. The normal full build never sees it, so
// everything for the light installer (setup screen, protected core, package downloads) stays off there.
const os = require('os');
const path = require('path');

function packageFlag() { try { return require('../package.json').akronLightBuild === true; } catch (_) { return false; } }

/** Pure (tested): the packaged flag wins; from source the env var decides. */
function isLightBuild(env = process.env, flag = packageFlag()) {
  if (flag) return true;
  return env.AKRON_LIGHT_BUILD === '1';
}

const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
/** Where the light build keeps downloaded packages: ~/.autobot/packages. */
const packagesRoot = () => path.join(home(), 'packages');

module.exports = { isLightBuild, packagesRoot, home };
