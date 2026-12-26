'use strict';
/**
 * The speech engine (sherpa-onnx, Apache 2.0) is a native part of its own beside the app, not in app.asar: one Mac builds
 * the app for two processors, and a native part cannot be loaded out of an archive. scripts/speech-engine.js puts it there,
 * or it is fetched together with the first speech model (../parts.js, "speech"). Looked for only when voice is wanted; where
 * it cannot be had, a recording is written down afterwards instead of live.
 */
const fs = require('fs');
const path = require('path');

const NAME = 'speech-engine';
const PART = 'speech';
const nameFor = (platform = process.platform, arch = process.arch) => `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`;
const isEngine = (dir, platform, arch) => !!dir && fs.existsSync(path.join(dir, 'sherpa-onnx-node', 'package.json')) && fs.existsSync(path.join(dir, nameFor(platform, arch), 'sherpa-onnx.node'));

/** The folder with the engine for this computer, or ''. `packaged`: only what came with the app, or what the app fetched and checked, counts. */
function engineDir({ packaged = false, resources = process.resourcesPath, env = process.env, platform = process.platform, arch = process.arch } = {}) {
  const places = packaged ? [path.join(resources || '', NAME)] : [env.AKRON_SPEECH_ENGINE, path.join(__dirname, '..', '..', 'vendor', NAME, `${platform}-${arch}`)];
  const fetched = () => { try { return require('../parts').dirOf(PART); } catch (_) { return ''; } };
  return places.find((d) => isEngine(d, platform, arch)) || [fetched()].find((d) => isEngine(d, platform, arch)) || '';
}
/** Fetches it: { size() → bytes to load, 0 when it is here or cannot be had; get(step, signal) → { ok, error, part }; want(): fetch it, nobody waits }. step gets 0 to 1, `part` is the line for the window (src/utils/partLine.js). */
function fetcher() {
  const parts = require('../parts');
  return {
    size: () => (parts.missing(PART) ? parts.entry(PART).size : 0),
    async get(step = () => {}, signal) {
      const show = (e) => { if (e.id === PART && e.size && (e.state === 'fetching' || e.state === 'unpacking')) step(e.received / e.size); };
      parts.events.on('part', show);
      try {
        const r = await parts.need(PART, { signal });
        return r.ok ? r : { ...r, part: { type: 'part', id: PART, name: parts.nameOf(PART), state: 'failed', code: r.code, size: parts.entry(PART).size } };
      } finally { parts.events.off('part', show); }
    },
    want: () => parts.want(PART),
  };
}
/** In the speech process: the engine itself. */
const loadEngine = (dir) => require(path.join(dir, 'sherpa-onnx-node'));

module.exports = { engineDir, fetcher, loadEngine, nameFor, NAME };
