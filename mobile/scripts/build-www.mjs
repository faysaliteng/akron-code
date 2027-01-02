#!/usr/bin/env node
// Builds mobile/www from the web app at mobile/web (one codebase for the
// browser, Android and iPhone; plan item 9b). The page keeps its markup and code; only
// paths become relative (the app serves its own files), the site's icon comes along,
// and native.js (bundled from src/native.js) loads before remote.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { syncNativeVersions } from './version-native.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '..');
const SRC = path.join(MOBILE, 'web'); // the phone screens (also served by akroncode.dev at /remote)
const PUB = SRC; // its own copies of the logo and touch icon (web/assets)
const WWW = path.join(MOBILE, 'www');

// Hunt 46: the app's page had no Content-Security-Policy at all (the website sends one as a header, which the app's
// own files never get). This is the website's policy for /remote (website/app/app.js), cut to what the page uses:
// its own files, inline SVG and data: images, and the relay at akroncode.dev. frame-ancestors has no effect in a
// <meta>, and the app is never framed. The app's origin is named too ('self' with a custom scheme is unevenly supported).
const APP_SELF = "'self' capacitor://localhost https://localhost";
export const APP_CSP = [
  `default-src ${APP_SELF}`,
  `script-src ${APP_SELF}`,
  `style-src ${APP_SELF} 'unsafe-inline'`,
  `img-src ${APP_SELF} data: blob:`,
  `font-src ${APP_SELF}`,
  `connect-src ${APP_SELF} wss://akroncode.dev`,
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

// The app pairs by code only: the website's sign-in card, a link to a page the app does not have, stays out of it,
// and so do the words about it. Each text must be there, so a change of the page cannot bring one back unseen.
const APP_TEXT = [
  [/<!--[\s\S]*?-->\n?/g, ''],
  [/(<div id="signinBox"[^>]*>)[\s\S]*?(<\/div>)/, '$1$2'],
  [/<details id="codeWays" class="other-ways">/, '<details id="codeWays" class="other-ways" open>'],
  ['<summary>Pair with a code instead</summary>', '<summary>Pair with a code</summary>'],
  ['stop and approve, from this browser or phone.', 'stop and approve, from this device.'],
  ['cannot read them, also when you connect by signing in.', 'cannot read them.'],
];

export function rewriteIndex(html) {
  for (const [from, to] of APP_TEXT) {
    const next = html.replace(from, to);
    if (next === html) throw new Error(`not found in index.html: ${from}`);
    html = next;
  }
  let out = html
    .replace(/(href|src)="\/remote\/([^"?]+)(\?v=[0-9a-f]+)?"/g, '$1="$2"')
    .replace(/(href|src)="\/assets\/([^"]+)"/g, '$1="assets/$2"')
    .replace(/<link rel="manifest"[^>]*>\n?/, '')
    .replace(/<meta name="robots"[^>]*>\n?/, '');
  // native.js first, then the page's own module (it reads window.AkronNative at start).
  out = out.replace(/(<script type="module" src="remote\.js"><\/script>)/, '<script src="native.js"></script>\n$1');
  if (!out.includes('src="native.js"')) throw new Error('remote.js script tag not found in index.html');
  out = out.replace(/(<meta charset="utf-8">\n?)/, `$1<meta http-equiv="Content-Security-Policy" content="${APP_CSP}">\n`);
  if (!out.includes('http-equiv="Content-Security-Policy"')) throw new Error('charset meta not found in index.html');
  return out;
}

export function rewriteModule(js) {
  // ?v=… is the browser cache-buster on every module import (e2e.js, signin.js, invite.js); the app
  // ships its files.
  return js.replace(/from '(\.\/[\w.-]+\.js)\?v=[0-9a-f]+'/g, "from '$1'");
}
/** Every module the page loads (remote.js imports the rest); the app must ship each one. */
export function pageModules(dir = SRC) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
}

/** True when the owner's Firebase file for Android is in place (it is never committed). */
export function fcmReady(dir = MOBILE) {
  return fs.existsSync(path.join(dir, 'android', 'app', 'google-services.json'));
}

/** AKRON_TEST_RELAY (only for the walks in mobile/e2e): a build that talks to a stand-in relay on this very computer instead
 *  of akroncode.dev. Nothing but 127.0.0.1 is taken, so a build made with it is of no use to anybody else. */
export function testRelay(value = process.env.AKRON_TEST_RELAY) {
  if (!value) return '';
  if (!/^ws:\/\/127\.0\.0\.1:\d{2,5}$/.test(value)) throw new Error('AKRON_TEST_RELAY: only ws://127.0.0.1:<port>');
  return value;
}

export async function buildWww({ out = WWW, relay = testRelay() } = {}) {
  // `out` lets two test files build at the same time without deleting each other's files (1.8.2 CI race).
  const WWW = out;
  fs.rmSync(WWW, { recursive: true, force: true });
  fs.mkdirSync(path.join(WWW, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(WWW, 'index.html'), rewriteIndex(fs.readFileSync(path.join(SRC, 'index.html'), 'utf8')));
  // Item 87 F1: only remote.js and e2e.js were copied, so the app's page failed to load once remote.js
  // also imported signin.js (item 82). Every module goes now, each without its cache-buster.
  for (const f of pageModules()) fs.writeFileSync(path.join(WWW, f), rewriteModule(fs.readFileSync(path.join(SRC, f), 'utf8')));
  fs.copyFileSync(path.join(SRC, 'remote.css'), path.join(WWW, 'remote.css'));
  fs.appendFileSync(path.join(WWW, 'remote.css'), '\n/* App only: hidden while Face ID / fingerprint is asked again. */\nbody.locked main, body.locked .bar { visibility: hidden; }\nhtml, body { overscroll-behavior: none; }\n');
  // The model logos (brands/, MIT) the model list and reply footers draw.
  fs.cpSync(path.join(SRC, 'brands'), path.join(WWW, 'brands'), { recursive: true });
  for (const f of ['logo-mark.svg', 'apple-touch-icon.png']) {
    const from = path.join(PUB, 'assets', f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(WWW, 'assets', f));
  }
  await build({
    entryPoints: [path.join(MOBILE, 'src', 'native.js')],
    bundle: true,
    format: 'iife',
    target: ['es2020', 'safari15'],
    outfile: path.join(WWW, 'native.js'),
    legalComments: 'none',
    // Android asks for a push token only when the Firebase file is in the build (mobile/README.md).
    define: { __AKRON_FCM_READY__: JSON.stringify(fcmReady()) },
    minify: true,
    logLevel: 'warning',
  });
  if (relay) {
    for (const f of ['index.html', 'native.js']) {
      const at = path.join(WWW, f); const was = fs.readFileSync(at, 'utf8'); if (!was.includes('wss://akroncode.dev')) throw new Error(`no relay address in ${f}`);
      fs.writeFileSync(at, was.replaceAll('wss://akroncode.dev', relay));
    }
    console.warn(`A TEST BUILD: it talks to ${relay} and never to akroncode.dev.`);
  }
  return fs.readdirSync(WWW);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Hunt 57 (16): the native shells take their version from mobile/package.json on every build.
  try { const v = syncNativeVersions(); console.log(`phone app ${v.version} (build ${v.versionCode})`); } catch (e) { console.error(e); process.exit(1); }
  buildWww().then((files) => console.log('www:', files.join(', '))).catch((e) => { console.error(e); process.exit(1); });
}
