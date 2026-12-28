import { tf } from '../i18n-dom.js';

const NAMES = { ffmpeg: 'Video tools', speech: 'Speech engine' };

/** What a part ({ id, name, lang }) is called in the chosen language. */
export const partName = (p) => (p.lang ? tf('Language server ({lang})', { lang: p.lang }) : NAMES[p.id] ? tf(NAMES[p.id]) : p.name);

/** The one line about a part that is being fetched (electron/parts.js); '' when there is nothing to say. */
export function partLine(evt) {
  if (!evt || evt.type !== 'part') return '';
  const name = partName(evt);
  const mb = (n) => Math.round((Number(n) || 0) / 1e6);
  if (evt.state === 'fetching') return tf('{name}: fetching {done} of {size} MB', { name, done: mb(evt.received), size: Math.max(1, mb(evt.size)) });
  if (evt.state === 'unpacking') return tf('{name}: unpacking', { name });
  if (evt.state === 'before') return tf('Packages you added to the old version can be installed again in Settings › Runtimes & Updates.');
  if (evt.state !== 'failed') return '';
  if (evt.code === 'offline') return tf('{name} is missing, and there is no internet connection to fetch it ({size} MB).', { name, size: Math.max(1, mb(evt.size)) });
  if (evt.code === 'off') return tf('{name} is missing, and fetching it is turned off in Settings › Permissions & Privacy.', { name });
  return tf('{name} could not be fetched. Akron Code tries again when it is needed.', { name });
}
