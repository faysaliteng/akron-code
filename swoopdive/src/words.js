'use strict';
/** The texts for the model are written for a Mac; elsewhere the same shortcuts and apps have other names. */
function forPlatform(text, platform = process.platform) {
  if (platform === 'darwin') return text;
  return String(text).replace(/\bcmd\+/g, 'ctrl+').replace(/\bthis Mac\b/g, platform === 'win32' ? 'this PC' : 'this computer').replace(/\bSafari\b/g, platform === 'win32' ? 'Edge' : 'Firefox');
}
/** The same for every string inside a tool definition. */
function deep(v, platform) {
  if (typeof v === 'string') return forPlatform(v, platform);
  if (Array.isArray(v)) return v.map((x) => deep(x, platform));
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, platform)])) : v;
}
module.exports = { forPlatform, deep };
