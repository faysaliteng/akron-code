#!/usr/bin/env node
// Public documentation pages for akroncode.dev, generated from the private repository's
// Markdown (the source code itself is private; these pages are the public face):
//   (README.md → public/readme.html is built by scripts/site/build-readme.mjs, run by sync-site)
//   CHANGELOG.md         → public/changelog.html
//   docs/PUBLIC-ROADMAP.md → public/roadmap.html
//   LICENSE.md           → public/license.html
//   TRADEMARKS.md        → public/trademarks.html
// Pages reuse the site's own <head>, header and footer from public/index.html. Images the
// README uses are copied to public/readme-assets/. Run from the repository root:
//   node website/tools/gen-docs.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
// Links that pointed into the (now private) repository → public pages (shared with the readme page).
import { rewriteLinks } from '../../scripts/site/build-readme.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');
const require = createRequire(import.meta.url);
const { marked } = require(path.join(ROOT, 'node_modules', 'marked'));

const index = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
const pick = (re, label) => { const m = re.exec(index); if (!m) throw new Error(`index.html: ${label} not found`); return m[0]; };
const headerHtml = pick(/<header class="site-header"[\s\S]*?<\/header>/, 'site header');
const footerHtml = pick(/<footer class="site-footer"[\s\S]*?<\/footer>/, 'site footer');
const headInner = pick(/<head>[\s\S]*?<\/head>/, 'head')
  .replace(/^<head>|<\/head>$/g, '')
  .replace(/<title>[\s\S]*?<\/title>/, '')
  .replace(/<meta name="description"[^>]*>/, '')
  .replace(/<meta property="og:[^"]*"[^>]*>/g, '')
  .replace(/<meta name="twitter:[^"]*"[^>]*>/g, '')
  .replace(/<link rel="canonical"[^>]*>/, '')
  .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '');
const tailScripts = (index.match(/<script src="\/assets\/[^"]+" defer><\/script>/g) || []).join('\n');

const copied = new Set();
function rewriteImages(html) {
  return html.replace(/(src|href|srcset)="\.?\/?(docs\/(?:assets|screenshots)\/[^"#?]+)"/g, (m, attr, rel) => {
    const from = path.join(ROOT, rel);
    if (!fs.existsSync(from)) return m;
    const name = rel.replace(/^docs\//, '').replace(/\//g, '-');
    const to = path.join(PUB, 'readme-assets', name);
    if (!copied.has(name)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); copied.add(name); }
    return `${attr}="/readme-assets/${name}"`;
  });
}

function addAnchors(html) {
  // "## [1.7.5] - 2026-12-01" → id="v1.7.5" so /changelog#v1.7.5 works.
  return html.replace(/<h2>\[?(\d+\.\d+\.\d+)\]?([^<]*)<\/h2>/g, (m, v, rest) => `<h2 id="v${v}">${v}${rest}</h2>`);
}

function page({ file, title, description, srcPath, transform = (s) => s, intro = '', html: rawHtml = null, wrapClass = 'docs-wrap', articleClass = 'docs-body' }) {
  let body;
  if (rawHtml != null) body = rawHtml;
  else {
    let md = fs.readFileSync(path.join(ROOT, srcPath), 'utf8');
    md = transform(md);
    body = addAnchors(rewriteImages(rewriteLinks(marked.parse(md, { gfm: true }))));
  }
  const html = `<!doctype html>
<html lang="en">
<head>
<title>${title} — Akron Code</title>
<meta name="description" content="${description}">
<link rel="canonical" href="https://akroncode.dev/${file.replace(/\.html$/, '')}">
${headInner.trim()}
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
${headerHtml}
<main id="main">
  <section class="section docs-page">
    <div class="container ${wrapClass}">
${intro}
      <article class="${articleClass}">
${body}
      </article>
    </div>
  </section>
</main>
${footerHtml}
${tailScripts}
</body>
</html>
`;
  fs.writeFileSync(path.join(PUB, file), html);
  return file;
}


// /download — your recommended build first, then every build for every OS. Works without
// JavaScript (links go to /download/<platform>); site.js fills exact file names and sizes
// from /api/releases/latest and links each file through /download/f/<name> (counted).
const row = (re, label, note, slug) => `
          <li class="dl-row" data-asset="${re}">
            <div><b>${label}</b><span class="dl-note">${note}</span><span class="dl-name"></span></div>
            <span class="dl-size"></span>
            <a class="btn btn-secondary btn-sm dl-file" href="${slug.startsWith('/') ? slug : '/download/' + slug}">Download</a>
          </li>`;
const downloadHtml = `
        <header class="dl-head">
          <h1>Download Akron Code</h1>
          <p class="dl-sub">Latest version <b id="dl-version">—</b>. Updates install from inside the app. New accounts get 30 days free.</p>
        </header>
        <div class="dl-rec" id="dl-rec">
          <p class="dl-rec-k">Recommended for your computer</p>
          <a class="btn btn-primary btn-lg" href="/download"><span data-os-label>Download Akron Code</span></a>
          <p class="dl-rec-n">Not your computer? Every build is listed below.</p>
        </div>
        <section class="dl-os" data-os="mac" aria-labelledby="dl-mac">
          <h2 id="dl-mac"><span class="bi bi-apple" aria-hidden="true"></span>macOS</h2>
          <p class="dl-req">Apple silicon (M1 or later), macOS 11 or later. Intel Macs are not supported yet.</p>
          <ul class="dl-list">${row('-arm64\\.dmg$', 'Installer (.dmg)', 'Open it and drag Akron Code to Applications.', 'mac')}${row('^AkronCode-[\\d.]+-arm64\\.zip$', 'App archive (.zip)', 'For manual installs and automation.', 'mac')}
          </ul>
        </section>
        <section class="dl-os" data-os="windows" aria-labelledby="dl-win">
          <h2 id="dl-win"><span class="bi bi-windows" aria-hidden="true"></span>Windows</h2>
          <p class="dl-req">Windows 10 or 11, 64-bit. Pick ARM64 for Snapdragon / Copilot+ PCs.</p>
          <ul class="dl-list">${row('-win-setup-x64\\.exe$', 'Installer — x64 (Intel / AMD)', 'Most PCs.', 'windows')}${row('-win-setup-arm64\\.exe$', 'Installer — ARM64', 'Snapdragon and other ARM PCs.', 'windows-arm')}${row('-win-portable-x64\\.exe$', 'Portable — x64', 'Runs without installing; no automatic updates.', 'windows')}
          </ul>
        </section>
        <section class="dl-os" data-os="linux" aria-labelledby="dl-linux">
          <h2 id="dl-linux"><span class="bi bi-linux" aria-hidden="true"></span>Linux</h2>
          <p class="dl-req">64-bit glibc distributions (Ubuntu 22.04+, Debian 12+, Fedora 38+ and similar). Make the AppImage executable, then run it.</p>
          <ul class="dl-list">${row('-linux-x86_64\\.AppImage$', 'AppImage — x64', 'Updates automatically.', 'linux')}${row('-linux-arm64\\.AppImage$', 'AppImage — ARM64', 'Updates automatically.', 'linux-arm')}${row('-linux-x64\\.tar\\.gz$', 'Archive — x64 (.tar.gz)', 'Unpack anywhere; update by hand.', 'linux')}${row('-linux-arm64\\.tar\\.gz$', 'Archive — ARM64 (.tar.gz)', 'Unpack anywhere; update by hand.', 'linux-arm')}
          </ul>
        </section>
        <section class="dl-os" data-os="extra" aria-labelledby="dl-extra">
          <h2 id="dl-extra">Akron Browser Bot and checksums</h2>
          <p class="dl-req">The Browser Bot is installed and updated by Akron Code automatically; these files are for manual installs.</p>
          <ul class="dl-list">${row('^AkronBrowserBot-[\\d.]+\\.zip$', 'Akron Browser Bot (.zip)', 'Chrome, Brave and Edge.', '/changelog')}${row('^SHA256SUMS\\.txt$', 'SHA-256 checksums', 'Check any download: shasum -a 256 -c SHA256SUMS.txt', '/download/f/SHA256SUMS.txt')}
          </ul>
        </section>
        <p class="dl-foot">Release notes: <a href="/changelog">changelog</a>. Builds are not yet code-signed; your system may ask you to confirm the first launch (macOS: right-click → Open; Windows: More info → Run anyway).</p>`;

const downloadBox = `      <div class="docs-download">
        <b>Download Akron Code</b>
        <a href="/download/mac"><span class="bi bi-apple" aria-hidden="true"></span>macOS (Apple silicon)</a>
        <a href="/download/windows"><span class="bi bi-windows" aria-hidden="true"></span>Windows x64</a>
        <a href="/download/windows-arm"><span class="bi bi-windows" aria-hidden="true"></span>Windows ARM64</a>
        <a href="/download/linux"><span class="bi bi-linux" aria-hidden="true"></span>Linux x64</a>
        <a href="/download/linux-arm"><span class="bi bi-linux" aria-hidden="true"></span>Linux ARM64</a>
      </div>`;

// Badges from img.shields.io are blocked by the site's Content-Security-Policy (images from
// self only), so they are downloaded once here and served from /readme-assets/.
async function localizeBadges(file) {
  const f = path.join(PUB, file);
  let html = fs.readFileSync(f, 'utf8');
  const urls = [...new Set([...html.matchAll(/src="(https:\/\/img\.shields\.io\/[^"]+)"/g)].map((m) => m[1]))];
  for (const u of urls) {
    const name = 'badge-' + crypto.createHash('sha1').update(u).digest('hex').slice(0, 12) + '.svg';
    const to = path.join(PUB, 'readme-assets', name);
    if (!fs.existsSync(to)) {
      const r = await fetch(u.replace(/&amp;/g, '&'), { headers: { 'user-agent': 'akroncode.dev docs build' } });
      if (!r.ok) { console.warn('[gen-docs] badge failed', r.status, u); continue; }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
    }
    html = html.split(`src="${u}"`).join(`src="/readme-assets/${name}"`);
  }
  fs.writeFileSync(f, html);
  return urls.length;
}

const out = [
  page({ file: 'download.html', title: 'Download', description: 'Download Akron Code for macOS, Windows and Linux.', html: downloadHtml, wrapClass: 'dl-wrap', articleClass: 'dl-body' }),
  // readme.html: scripts/site/build-readme.mjs (item 86 F9: this tool made it once and it went stale).
  page({ file: 'changelog.html', title: 'Changelog', description: 'Every Akron Code release and what changed.', srcPath: 'CHANGELOG.md', intro: downloadBox }),
  page({ file: 'roadmap.html', title: 'Roadmap', description: 'What Akron Code is building next.', srcPath: 'docs/PUBLIC-ROADMAP.md' }),
  page({ file: 'license.html', title: 'Licence', description: 'The Akron Code software licence.', srcPath: 'LICENSE.md' }),
  page({ file: 'trademarks.html', title: 'Trademarks', description: 'Akron Code and Akronlogic trademarks.', srcPath: 'TRADEMARKS.md' }),
];
let badges = 0;
for (const f of out) badges += await localizeBadges(f);
console.log(`[gen-docs] ${out.join(', ')} · ${copied.size} images + ${badges} badges → public/readme-assets`);
