'use strict';
/**
 * electron-builder beforePack: what electron/parts.json has a download of for this platform and processor stays out of
 * the package; electron/parts.js fetches it when something needs it. What it has none of is packed as before, so a
 * platform whose parts were not made yet loses nothing. AKRON_PARTS_INSIDE=1 packs everything (for a computer without
 * internet): the app then finds it inside itself and fetches nothing. The terminal's files for other platforms stay out too,
 * and the speech engine is packed once: with the Browser Bot extension, where src/voice.js looks for it.
 */
const fs = require('fs');
const path = require('path');

const ARCH = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];
const SERVERS = ['lsp-typescript', 'lsp-python', 'lsp-web', 'lsp-bash', 'lsp-yaml', 'lsp-php'];

/**
 * More patterns at the end of the files list. electron-builder has turned the strings of package.json into sets
 * ({ filter: [...] }) before it calls this hook, and a set of its own that only leaves out would pack all the rest of
 * the folder: they go into the last set that has no folder of its own.
 */
function andNot(files, more) {
  if (!more.length) return [...files];
  const at = files.findLastIndex((f) => f && typeof f === 'object' && !f.from && !f.to && Array.isArray(f.filter));
  if (at < 0) return [...files, ...more];
  return files.map((f, i) => (i === at ? { ...f, filter: [...f.filter, ...more] } : f));
}

/** The two lists of what is packed, without the parts that can be fetched. Pure. */
function without({ files = [], extra = [] }, covered, nativeServers = false, key = '', speechOnce = false) {
  const has = (id) => covered.includes(id);
  const noServers = SERVERS.every(has) && !nativeServers;
  return {
    files: andNot(files, [...(key ? [`!**/node_modules/node-pty/prebuilds/!(${key})/**`] : []), ...(speechOnce ? ['!dist/whisper/**'] : []), ...(has('ffmpeg') ? ['!**/node_modules/@ffmpeg-installer/*-*/**', '!**/node_modules/@ffprobe-installer/*-*/**'] : [])]),
    extra: extra.filter((r) => !(noServers && /^vendor\/lsp-servers(\/|$)/.test(String(r && r.from))))
      .map((r) => (r && r.from === 'vendor/runtimes' && Array.isArray(r.filter) ? { ...r, filter: r.filter.filter((f) => !has(f.split('/')[0])) } : r))
      .filter((r) => !(r && r.from === 'vendor/runtimes' && r.filter && !r.filter.length)),
  };
}

const first = new WeakMap();
/** The list as package.json has it, whatever an earlier processor's turn took out of it. */
const asWritten = (list) => { if (!first.has(list)) first.set(list, [...list]); return first.get(list); };
const put = (list, items) => list.splice(0, list.length, ...items);

/** The parts that have a download for this kind of computer ("darwin-arm64"): they are not packed. */
function coveredFor(key, { list, root = path.join(__dirname, '..', '..'), env = process.env } = {}) {
  const { parts } = list || JSON.parse(fs.readFileSync(path.join(root, 'electron', 'parts.json'), 'utf8'));
  return env.AKRON_PARTS_INSIDE === '1' ? [] : Object.keys(parts || {}).filter((id) => parts[id][key]);
}

module.exports = async function beforePack(context, { list, root = path.join(__dirname, '..', '..'), env = process.env } = {}) {
  if (context.packager.config.extraMetadata && context.packager.config.extraMetadata.akronLightBuild) return;
  const key = `${context.electronPlatformName}-${ARCH[context.arch] || context.arch}`;
  const covered = coveredFor(key, { list, root, env });
  let native = false; // servers packed with vendor-lsp.js --with-native have no download here
  try { native = JSON.parse(fs.readFileSync(path.join(root, 'vendor', 'lsp-servers', 'manifest-installed.json'), 'utf8')).native.length > 0; } catch (_) {}
  const { config } = context.packager;
  const speech = require('../sync-ext-wasm').FILES.every(([, to]) => fs.existsSync(path.join(root, 'resources', 'akron-browser-bot', 'offscreen', to)));
  const own = context.packager.platformSpecificBuildOptions || {};
  for (const o of [config, own]) {
    if (Array.isArray(o.extraResources)) put(o.extraResources, without({ extra: asWritten(o.extraResources) }, covered, native).extra);
  }
  if (Array.isArray(config.files)) put(config.files, without({ files: asWritten(config.files) }, covered, native, key, speech).files);
  console.log(covered.length ? `  • ${key}: fetched when needed, not packed: ${covered.join(', ')}` : `  • ${key}: everything is packed`);
};
module.exports.without = without;
module.exports.coveredFor = coveredFor;
