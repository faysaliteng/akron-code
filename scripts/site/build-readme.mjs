#!/usr/bin/env node
// Builds the article of website/public/readme.html (akroncode.dev/readme, linked from every page's header
// and footer) from README.md, so the page follows the README and the live release.
//
// Item 86 F9 (hand test 4 Dec, 14:56, 320 px): the page still showed "Release v1.7.13" while 1.7.45 was
// live, with text from an old README: it was made once by website/tools/gen-docs.mjs and never again.
// Its links to "Quickstart", "What's new" and the other sections went nowhere (the headings had no ids),
// "Build from source" pointed at a section the page replaces, and two links led to files that are only
// in the private repository (VERIFICATION.md, docs/FREELLMAPI-GUIDE.md).
//
//   node scripts/site/build-readme.mjs            (asks akroncode.dev which version is live)
//   node scripts/site/build-readme.mjs 1.7.45     (or say it)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');
const REPO = '(?:akronlogic-labs\\/akron-code|faysaliteng\\/akron-code-source|faysaliteng\\/akron-code)(?:-releases)?';

/** Links that pointed into the (now private) repository → public pages on akroncode.dev. */
export function rewriteLinks(html) {
  return html
    .replace(new RegExp(`https:\\/\\/github\\.com\\/${REPO}\\/releases\\/latest`, 'g'), '/download')
    .replace(new RegExp(`https:\\/\\/github\\.com\\/${REPO}\\/releases(?:\\/tag\\/(v[\\w.-]+))?`, 'g'), (m, tag) => (tag ? `/changelog#${tag}` : '/changelog'))
    .replace(new RegExp(`https:\\/\\/github\\.com\\/${REPO}\\/issues[^"]*`, 'g'), '/contact')
    .replace(new RegExp(`https:\\/\\/github\\.com\\/${REPO}\\/security[^"]*`, 'g'), '/security')
    .replace(new RegExp(`https:\\/\\/github\\.com\\/${REPO}(?:#readme)?`, 'g'), '/readme')
    .replace(/href="\.?\/?CHANGELOG\.md"/g, 'href="/changelog"')
    .replace(/href="\.?\/?LICENSE\.md"/g, 'href="/license"')
    .replace(/href="\.?\/?TRADEMARKS\.md"/g, 'href="/trademarks"')
    .replace(/href="\.?\/?SECURITY\.md"/g, 'href="/security"')
    .replace(/href="\.?\/?CONTRIBUTORS\.md"/g, 'href="/about"')
    .replace(/href="\.?\/?docs\/(?:PUBLIC-)?ROADMAP[^"]*\.md"/g, 'href="/roadmap"');
}

/** A link to a file that is only in the private repository keeps its words (or badge) and loses the link. */
export const unlinkPrivateFiles = (html) => html.replace(/<a href="(?!https?:|\/|#|mailto:)[^"]*\.md(?:#[^"]*)?">([\s\S]*?)<\/a>/g, '$1');

/** The README's "Build from source" section assumes a clone; the source is private. */
export function stripBuildFromSource(md) {
  const a = md.indexOf('## Build from source');
  if (a < 0) return md;
  const b = md.indexOf('\n## ', a + 5);
  return md.slice(0, a) + '## Getting Akron Code\n\nAkron Code is proprietary software by Akronlogic. The source code is private. Download the app for macOS, Windows or Linux at [akroncode.dev/download](/download); updates arrive inside the app.\n' + (b >= 0 ? md.slice(b) : '');
}

/** CI badges point at a private repository and would show "not found". */
export const stripCiBadges = (md) => md.replace(/<a href="https:\/\/github\.com\/[^"]*\/actions\/workflows\/[^"]*">\s*<img[^>]*\/>\s*<\/a>\s*/g, '');

/** README images (docs/assets, docs/screenshots) are served from /readme-assets/; `copy` puts them there. */
export function rewriteImages(html, copy = null) {
  return html.replace(/(src|href|srcset)="\.?\/?(docs\/(?:assets|screenshots)\/[^"#?]+)"/g, (m, attr, rel) => {
    const name = rel.replace(/^docs\//, '').replace(/\//g, '-');
    if (copy && !copy(rel, name)) return m;
    return `${attr}="/readme-assets/${name}"`;
  });
}

/** GitHub's heading anchors: "What's new in 1.7.0" → whats-new-in-170, "Security &amp; privacy" → security--privacy. */
export function slug(inner) {
  const text = inner.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

export function addHeadingIds(html) {
  const used = new Map();
  return html.replace(/<h([1-6])>([\s\S]*?)<\/h\1>/g, (m, n, inner) => {
    const base = slug(inner);
    const k = used.get(base) || 0;
    used.set(base, k + 1);
    return `<h${n} id="${k ? `${base}-${k}` : base}">${inner}</h${n}>`;
  });
}

/** The page's article: README.md as the site shows it, with the live version in the release badge and the file names. */
export function readmeArticle(md, live, copy = null) {
  let m = stripCiBadges(stripBuildFromSource(md));
  m = m.replace(/https:\/\/img\.shields\.io\/badge\/Release-[\w.]+-/g, `https://img.shields.io/badge/Release-v${live}-`)
    .replace(/alt="Latest release"/g, `alt="Release v${live}"`);
  let html = marked.parse(m, { gfm: true });
  html = html.replace(/&lt;version&gt;/g, live)
    .replace(/<a href="#build-from-source">Build from source<\/a>/g, '<a href="#getting-akron-code">Getting Akron Code</a>');
  return addHeadingIds(rewriteImages(unlinkPrivateFiles(rewriteLinks(html)), copy)).trim();
}

/** Badges from img.shields.io are blocked by the site's Content-Security-Policy (images from self only),
 *  so each is served from /readme-assets/ under a name made from its address. */
export const badgeName = (u) => 'badge-' + crypto.createHash('sha1').update(u).digest('hex').slice(0, 12) + '.svg';
export const badgeUrls = (html) => [...new Set([...html.matchAll(/src="(https:\/\/img\.shields\.io\/[^"]+)"/g)].map((x) => x[1]))];
export function localBadges(html) {
  let out = html;
  for (const u of badgeUrls(html)) out = out.split(`src="${u}"`).join(`src="/readme-assets/${badgeName(u)}"`);
  return out;
}

async function liveVersion(arg) {
  if (arg) return arg.replace(/^v/, '');
  const r = await fetch('https://akroncode.dev/api/releases/latest', { headers: { 'user-agent': 'akron-site-build' } });
  const j = await r.json();
  return String(j.tag_name || '').replace(/^v/, '');
}

async function main() {
  const live = await liveVersion(process.argv[2]);
  if (!/^\d+\.\d+\.\d+$/.test(live)) throw new Error(`no live version (${live})`);
  const copy = (rel, name) => {
    const from = path.join(ROOT, rel);
    if (!fs.existsSync(from)) return false;
    const to = path.join(PUB, 'readme-assets', name);
    if (!fs.existsSync(to) || !fs.readFileSync(to).equals(fs.readFileSync(from))) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); }
    return true;
  };
  const article = readmeArticle(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), live, copy);
  for (const u of badgeUrls(article)) {
    const to = path.join(PUB, 'readme-assets', badgeName(u));
    if (fs.existsSync(to)) continue;
    const r = await fetch(u.replace(/&amp;/g, '&'), { headers: { 'user-agent': 'akroncode.dev docs build' } });
    if (!r.ok) throw new Error(`badge ${r.status}: ${u}`);
    fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
  }
  const file = path.join(PUB, 'readme.html');
  const page = fs.readFileSync(file, 'utf8');
  const open = '<article class="docs-body">';
  const start = page.indexOf(open);
  const end = page.indexOf('</article>', start);
  if (start < 0 || end < 0) throw new Error('readme.html: article not found');
  fs.writeFileSync(file, page.slice(0, start + open.length) + '\n' + localBadges(article) + '\n      ' + page.slice(end));
  console.log(`readme: README.md with release v${live}, ${badgeUrls(article).length} badges`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
