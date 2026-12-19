'use strict';
// The configuration CI packages with (electron-builder --config build/electron-builder.signed.cjs ...):
// package.json "build" plus whatever signing the present secrets allow (scripts/release/signing.js,
// docs/SIGNING.md). With no signing secrets it is exactly package.json "build", so the ad-hoc macOS,
// unsigned Windows and unsigned Linux packages are built as before. AKRON_BUILD_COMPRESSION=normal
// replaces the old --config.compression=normal (electron-builder cannot mix a config file with
// --config.* overrides without package.json overriding the file).
const { buildConfig } = require('../scripts/release/signing');

module.exports = buildConfig(require('../package.json').build, process.env);
