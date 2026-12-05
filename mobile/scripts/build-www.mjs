#!/usr/bin/env node
// Builds mobile/www from the web app at website/public/remote (one codebase for the
// browser, Android and iPhone; plan item 9b). The page keeps its markup and code; only
// paths become relative (the app serves its own files), the site's icon comes along,
// and native.js (bundled from src/native.js) loads before remote.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '..');
const SRC = path.resolve(MOBILE, '..', 'website', 'public', 'remote');
const PUB = path.resolve(MOBILE, '..', 'website', 'public');
const WWW = path.join(MOBILE, 'www');

export function rewriteIndex(html) {
  let out = html
    .replace(/(href|src)="\/remote\/([^"?]+)(\?v=[0-9a-f]+)?"/g, '$1="$2"')
    .replace(/(href|src)="\/assets\/([^"]+)"/g, '$1="assets/$2"')
    .replace(/<link rel="manifest"[^>]*>\n?/, '')
    .replace(/<meta name="robots"[^>]*>\n?/, '');
  // native.js first, then the page's own module (it reads window.AkronNative at start).
  out = out.replace(/(<script type="module" src="remote\.js"><\/script>)/, '<script src="native.js"></script>\n$1');
  if (!out.includes('src="native.js"')) throw new Error('remote.js script tag not found in index.html');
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

export async function buildWww() {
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
    minify: true,
    logLevel: 'warning',
  });
  return fs.readdirSync(WWW);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildWww().then((files) => console.log('www:', files.join(', '))).catch((e) => { console.error(e); process.exit(1); });
}
