#!/usr/bin/env node
// Brings akroncode.dev in line with the app in one step (owner, 3 Dec 00:50: "ship the website with the
// new design, then keep updating it according to any change to our Akron Code app"). Run it after every
// change that ships, then check the pages and deploy (bash website/deploy/deploy.sh):
//   1. the changelog page and the homepage's release badge from CHANGELOG.md (only the live release),
//      and the readme page from README.md with that release (item 86 F9: it had stopped at v1.7.13),
//   2. the guide from docs/KNOWLEDGE-BASE.md,
//   3. the cost report from its measured data,
//   4. the phone app's file versions,
//   5. every page with a side "On this page" list gets it folded above the text for phones (item 86 F12),
//   6. the teammate demos' avatars, drawn as each teammate's bot from the app's own code (item 92),
//   7. every page's ?v= stamp for the site's own CSS, JS, videos and pictures (the first 10 hex of the file's MD5), so
//      Cloudflare's cache never serves an old file after a deploy.
// `--stamps-only` does only steps 5, 6 and 7 (no network). test/site-sync.test.js fails when a stamp is stale.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { addTocFold } from './toc-fold.mjs';
import { drawSiteBots } from './bot-avatars.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');
const stampsOnly = process.argv.includes('--stamps-only');

export function assetHash(file) { return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 10); }

function htmlFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/^(showcase|remote|node_modules)$/.test(e.name) || e.name === 'showcase') out.push(...htmlFiles(p)); }
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

/** Give every page with a side "On this page" list its folded copy for narrow screens. Returns the files changed. */
export function foldTocs() {
  const changed = [];
  for (const f of htmlFiles(PUB)) {
    const before = fs.readFileSync(f, 'utf8');
    const after = addTocFold(before);
    if (after !== before) { fs.writeFileSync(f, after); changed.push(path.relative(ROOT, f)); }
  }
  return changed;
}

// A link to a site video or picture, stamped or not: /assets/video/x.mp4, /assets/img/y.webp?v=0123456789.
export const MEDIA_REF = /\/assets\/((?:video|img)\/[\w.-]+\.(?:mp4|webm|gif|jpe?g|png|webp|svg))(?:\?v=[0-9a-f]+)?(?=["'\s,)])/g;

/** Rewrite every /assets/<name>.(css|js)?v=<hash>, and every site video and picture, to the file's current hash. Returns the files changed. */
export function restamp() {
  const changed = [];
  for (const f of htmlFiles(PUB)) {
    const before = fs.readFileSync(f, 'utf8');
    const after = before.replace(/\/assets\/([\w.-]+\.(?:css|js))\?v=[0-9a-f]+/g, (m, name) => {
      const file = path.join(PUB, 'assets', name);
      return fs.existsSync(file) ? `/assets/${name}?v=${assetHash(file)}` : m;
    }).replace(MEDIA_REF, (m, rel) => {
      // Videos, posters and pictures too (item 92, 5 Dec: re-recorded clips were live but Cloudflare
      // kept serving the old copies, because their links never changed).
      const file = path.join(PUB, 'assets', rel);
      return fs.existsSync(file) ? `/assets/${rel}?v=${assetHash(file)}` : m;
    });
    if (after !== before) { fs.writeFileSync(f, after); changed.push(path.relative(ROOT, f)); }
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const run = (script, args = []) => {
    try { execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'site', script), ...args], { stdio: 'inherit', cwd: ROOT }); }
    catch (e) { console.error(`${script} failed: ${e.message}`); process.exitCode = 1; }
  };
  if (!stampsOnly) {
    run('build-changelog.mjs');
    run('build-readme.mjs');
    run('build-guide.mjs');
    run('build-cost-report.mjs');
    run('version-remote.mjs');
  }
  const bots = drawSiteBots();
  if (bots.length) console.log(`bots: ${bots.join(', ')}`);
  const folded = foldTocs();
  if (folded.length) console.log(`folded lists: ${folded.join(', ')}`);
  const changed = restamp();
  console.log(`stamps: ${changed.length ? changed.length + ' page(s) updated' : 'all current'}`);
}
