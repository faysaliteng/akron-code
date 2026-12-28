'use strict';
// URLs as the back end knows them under Electron (file://<app>/dist/index.html) and as the WebView has them
// under Tauri (tauri://localhost/index.html, http://tauri.localhost/… on Windows). Sender checks in
// electron/window-security.js keep working because every URL the back end sees is the Electron form.
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const channel = require('../channel');

const appRoot = () => process.env.AKRON_APP_ROOT || path.resolve(__dirname, '..', '..', '..');
const isWin = process.platform === 'win32';
const appBase = () => {
  const dev = (channel.hello() && channel.hello().devUrl) || '';
  if (dev) return dev.replace(/\/?$/, '/');
  return isWin ? 'http://tauri.localhost/' : 'tauri://localhost/';
};
const fileBase = () => (isWin ? 'http://akronfile.localhost/' : 'akronfile://localhost/');

function splitSuffix(u) {
  const m = String(u).match(/^([^?#]*)(.*)$/);
  return [m[1], m[2]];
}

/** WebView URL -> the URL the back end would have seen under Electron. */
function toElectronUrl(u) {
  const s = String(u || '');
  if (!s) return s;
  const [head, tail] = splitSuffix(s);
  const dev = (channel.hello() && channel.hello().devUrl) || '';
  if (dev && s.startsWith(dev)) return s; // the Vite dev server: same URL in both builds
  let m = head.match(/^(?:tauri:\/\/localhost|https?:\/\/tauri\.localhost)\/?(.*)$/i);
  if (m) return pathToFileURL(path.join(appRoot(), 'dist', decodeURIComponent(m[1] || 'index.html'))).href + tail;
  m = head.match(/^(?:akronfile:\/\/localhost|https?:\/\/akronfile\.localhost)\/?(.*)$/i);
  if (m) return pathToFileURL(path.join(appRoot(), decodeURIComponent(m[1] || ''))).href + tail;
  return s;
}

/** A URL or file path the back end loads -> the URL the WebView should open. */
function toWebviewUrl(u) {
  const s = String(u || '');
  if (/^file:/i.test(s)) return fileToWebview(fileURLToPath(splitSuffix(s)[0]), splitSuffix(s)[1]);
  return s;
}

function fileToWebview(file, tail = '') {
  const abs = path.resolve(file);
  const dist = path.join(appRoot(), 'dist');
  const enc = (rel) => rel.split(path.sep).map(encodeURIComponent).join('/');
  if (abs === dist || abs.startsWith(dist + path.sep)) return appBase() + enc(path.relative(dist, abs)) + tail;
  if (abs.startsWith(appRoot() + path.sep)) return fileBase() + enc(path.relative(appRoot(), abs)) + tail;
  throw new Error(`The Tauri build only opens the app's own files in a window (asked for ${abs})`);
}

module.exports = { toElectronUrl, toWebviewUrl, fileToWebview, appRoot };
