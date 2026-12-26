'use strict';
/**
 * electron-builder beforePack: what electron/parts.json has a download of for this platform and processor stays out of
 * the package; electron/parts.js fetches it when something needs it. What it has none of is packed as before, so a
 * platform whose parts were not made yet loses nothing. AKRON_PARTS_INSIDE=1 packs everything (for a computer without
 * internet): the app then finds it inside itself and fetches nothing.
 */
const fs = require('fs');
const path = require('path');

const ARCH = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];
const SERVERS = ['lsp-typescript', 'lsp-python', 'lsp-web', 'lsp-bash', 'lsp-yaml', 'lsp-php'];

/** The two lists of what is packed, without the parts that can be fetched. Pure. */
function without({ files = [], extra = [] }, covered, nativeServers = false) {
  const has = (id) => covered.includes(id);
  const noServers = SERVERS.every(has) && !nativeServers;
  return {
    files: has('ffmpeg') ? [...files, '!**/node_modules/@ffmpeg-installer/*-*/**', '!**/node_modules/@ffprobe-installer/*-*/**'] : [...files],
    extra: extra.filter((r) => !(noServers && /^vendor\/lsp-servers(\/|$)/.test(String(r && r.from))))
      .map((r) => (r && r.from === 'vendor/runtimes' && Array.isArray(r.filter) ? { ...r, filter: r.filter.filter((f) => !has(f.split('/')[0])) } : r))
      .filter((r) => !(r && r.from === 'vendor/runtimes' && r.filter && !r.filter.length)),
  };
}

const first = new WeakMap();
/** The list as package.json has it, whatever an earlier processor's turn took out of it. */
const asWritten = (list) => { if (!first.has(list)) first.set(list, [...list]); return first.get(list); };
const put = (list, items) => list.splice(0, list.length, ...items);

module.exports = async function beforePack(context, { list, root = path.join(__dirname, '..', '..'), env = process.env } = {}) {
  if (context.packager.config.extraMetadata && context.packager.config.extraMetadata.akronLightBuild) return;
  const key = `${context.electronPlatformName}-${ARCH[context.arch] || context.arch}`;
  const { parts } = list || JSON.parse(fs.readFileSync(path.join(root, 'electron', 'parts.json'), 'utf8'));
  const covered = env.AKRON_PARTS_INSIDE === '1' ? [] : Object.keys(parts || {}).filter((id) => parts[id][key]);
  const native = fs.existsSync(path.join(root, 'vendor', 'lsp-servers', 'manifest-installed.json'));
  const { config } = context.packager;
  const own = context.packager.platformSpecificBuildOptions || {};
  for (const o of [config, own]) {
    if (Array.isArray(o.extraResources)) put(o.extraResources, without({ extra: asWritten(o.extraResources) }, covered, native).extra);
  }
  if (Array.isArray(config.files)) put(config.files, without({ files: asWritten(config.files) }, covered, native).files);
  console.log(covered.length ? `  • ${key}: fetched when needed, not packed: ${covered.join(', ')}` : `  • ${key}: everything is packed`);
};
module.exports.without = without;
