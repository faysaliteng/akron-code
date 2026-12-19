'use strict';
// The Microsoft Store build (electron-builder --win --config build/electron-builder.store.cjs, `npm run dist:store`):
// package.json "build" with AppX targets, unsigned, and the Partner Center identity from the environment
// (scripts/release/store.js, docs/SIGNING.md "Microsoft Store"). The Store signs the package after certification.
const { storeBuildConfig, describeStorePlan } = require('../scripts/release/store');

for (const line of describeStorePlan(process.env)) console.log('[store] ' + line);
module.exports = storeBuildConfig(require('../package.json').build, process.env);
