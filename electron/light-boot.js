'use strict';
// Item 79c/79d: the light build's start-up, called first thing from main.js. Does nothing in the full build.
//   - installs the protected-core require() hook, so the shell starts without the core,
//   - points the runtime lookups (paths.js AKRON_BUNDLED_*_ROOT) at the Node / Git / Python packages that
//     "Setting up Akron" installed, when the user has not set them.
const { isLightBuild } = require('./light-build');

function boot(env = process.env) {
  if (!isLightBuild(env)) return { light: false };
  const core = require('./protected-core');
  core.install(require('./core-modules.json').modules);
  const setup = require('./light-setup').createLightSetup();
  for (const [id, key] of [['node', 'AKRON_BUNDLED_NODE_ROOT'], ['git', 'AKRON_BUNDLED_GIT_ROOT'], ['python', 'AKRON_BUNDLED_PYTHON_ROOT']]) {
    const dir = setup.currentDir('runtime', id);
    if (dir && !env[key]) env[key] = dir;
  }
  return { light: true };
}

module.exports = { boot };
