#!/usr/bin/env node
// Content-hash versions for the phone app's files (website/public/remote), so
// Cloudflare's 4-hour cache never serves an old copy after a deploy.
// Run after editing remote.css, remote.js, e2e.js, signin.js or invite.js: node scripts/site/version-remote.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'website', 'public', 'remote');
const h = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(DIR, f))).digest('hex').slice(0, 10);
// invite.js imports e2e.js (item 87); remote.js imports e2e.js, signin.js and invite.js: version
// those imports first (innermost first), then hash remote.js itself.
let inv = fs.readFileSync(path.join(DIR, 'invite.js'), 'utf8');
inv = inv.replace(/from '\.\/e2e\.js(\?v=[0-9a-f]+)?'/, `from './e2e.js?v=${h('e2e.js')}'`);
fs.writeFileSync(path.join(DIR, 'invite.js'), inv);
let js = fs.readFileSync(path.join(DIR, 'remote.js'), 'utf8');
js = js.replace(/from '\.\/e2e\.js(\?v=[0-9a-f]+)?'/, `from './e2e.js?v=${h('e2e.js')}'`)
  .replace(/from '\.\/signin\.js(\?v=[0-9a-f]+)?'/, `from './signin.js?v=${h('signin.js')}'`)
  .replace(/from '\.\/invite\.js(\?v=[0-9a-f]+)?'/, `from './invite.js?v=${h('invite.js')}'`);
fs.writeFileSync(path.join(DIR, 'remote.js'), js);
let html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
html = html.replace(/\/remote\/remote\.css(\?v=[0-9a-f]+)?"/, `/remote/remote.css?v=${h('remote.css')}"`)
  .replace(/\/remote\/remote\.js(\?v=[0-9a-f]+)?"/, `/remote/remote.js?v=${h('remote.js')}"`);
fs.writeFileSync(path.join(DIR, 'index.html'), html);
console.log('remote versions:', h('e2e.js'), h('signin.js'), h('invite.js'), h('remote.css'), h('remote.js'));
