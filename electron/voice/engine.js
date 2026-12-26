'use strict';
/**
 * The speech engine (sherpa-onnx, Apache 2.0) is a native part of its own beside the app, not in app.asar: one Mac builds
 * the app for two processors, and a native part cannot be loaded out of an archive. scripts/speech-engine.js puts it there.
 * Looked for only when voice is wanted; an app without it writes down a recording afterwards instead of live.
 */
const fs = require('fs');
const path = require('path');

const NAME = 'speech-engine';
const nameFor = (platform = process.platform, arch = process.arch) => `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`;
const isEngine = (dir, platform, arch) => !!dir && fs.existsSync(path.join(dir, 'sherpa-onnx-node', 'package.json')) && fs.existsSync(path.join(dir, nameFor(platform, arch), 'sherpa-onnx.node'));

/** The folder with the engine for this computer, or ''. `packaged`: only what came with the app counts. */
function engineDir({ packaged = false, resources = process.resourcesPath, env = process.env, platform = process.platform, arch = process.arch } = {}) {
  const places = packaged ? [path.join(resources || '', NAME)] : [env.AKRON_SPEECH_ENGINE, path.join(__dirname, '..', '..', 'vendor', NAME, `${platform}-${arch}`)];
  return places.find((d) => isEngine(d, platform, arch)) || '';
}
/** In the speech process: the engine itself. */
const loadEngine = (dir) => require(path.join(dir, 'sherpa-onnx-node'));

module.exports = { engineDir, loadEngine, nameFor, NAME };
