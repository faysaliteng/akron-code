#!/usr/bin/env node
// Builds the entries of website/public/changelog.html from CHANGELOG.md, so the
// page cannot fall behind again (it stopped at 1.7.13 while 1.7.25 was live and
// the homepage linked to /changelog#v1.7.21). Only versions up to the release
// that is actually published are listed: a version still waiting to publish is
// not on the site. Also points the homepage's release badge at that version and makes its
// "Recent releases" list (86 F13: it was hand-written and stayed at 1.7.21 while 1.7.45 was live).
//
//   node scripts/site/build-changelog.mjs              (asks akroncode.dev which version is live)
//   node scripts/site/build-changelog.mjs 1.7.25       (or say it)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');

const cmp = (a, b) => {
  const pa = a.split('.').map(Number); const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};

export function changelogEntries(md, live) {
  const parts = md.split(/^## /m).slice(1);
  const entries = parts.map((p) => {
    const m = /^\[(\d+\.\d+\.\d+)\]\s*-\s*(\S+)/.exec(p);
    return m ? { version: m[1], date: m[2], body: p.slice(p.indexOf('\n') + 1).trim() } : null;
  }).filter((e) => e && cmp(e.version, live) <= 0);
  // 86 F14 (site round 4 Dec, 16:10, 320 px): a stray "## [1.7.0] - 2026-11-28" with nothing under it
  // made an empty section and a second id="v1.7.0" on the page. A heading with no changes is an error
  // in CHANGELOG.md, and so is a version written twice: the build stops and names it.
  const seen = new Set();
  for (const e of entries) {
    if (!e.body) throw new Error(`CHANGELOG.md: ${e.version} (${e.date}) has a heading and no changes`);
    if (seen.has(e.version)) throw new Error(`CHANGELOG.md: ${e.version} is written twice`);
    seen.add(e.version);
  }
  return entries;
}

export function entriesHtml(entries) {
  return entries.map((e) => `<h2 id="v${e.version}">${e.version} - ${e.date}</h2>\n${marked.parse(e.body, { gfm: true }).trim()}`).join('\n');
}

/** The first sentence-sized headline of an entry, for the homepage badge: a ### heading, else the
 *  bold lead of the first change ("- **Code is readable in the light theme.**"), else the first line,
 *  cut at a word (never "the bundl") with "…". */
export function headline(entry) {
  const h3 = /^### (.+)$/m.exec(entry.body);
  const lead = /^[-*] \*\*(.+?)\*\*/m.exec(entry.body);
  let t = (h3 ? h3[1] : lead ? lead[1] : entry.body.split('\n')[0]).replace(/^[-*]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim();
  if (t.length > 80) { const cut = t.slice(0, 79); t = cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[\s,;:.-]+$/, '') + '…'; }
  return t.replace(/\.$/, '');
}

/** Versions an entry says were tagged but never published ("1.7.44 was tagged but not published",
 *  "1.7.17 to 1.7.20 were tagged but never published"); their changes ship in the next release. */
export function unpublishedVersions(md) {
  const out = new Set();
  for (const m of md.matchAll(/^(\d+\.\d+\.\d+) was tagged but (?:not|never) published/gm)) out.add(m[1]);
  for (const m of md.matchAll(/^(\d+)\.(\d+)\.(\d+) to \1\.\2\.(\d+) were tagged but (?:not|never) published/gm)) {
    for (let p = Number(m[3]); p <= Number(m[4]); p += 1) out.add(`${m[1]}.${m[2]}.${p}`);
  }
  return out;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso) => { const [y, mo, d] = iso.split('-').map(Number); return `${d} ${MONTHS[mo - 1]} ${y}`; };
const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '').replace(/`/g, '').trim();
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The bold lead of each change ("- **Opening a chat shows its latest message.**"), as a sentence. */
const leads = (entry) => [...entry.body.matchAll(/^[-*] \*\*(.+?)\*\*/gm)].map((m) => plain(m[1]).replace(/[.:]+$/, '') + '.');

/** The homepage's "Recent releases": the newest `n` published versions, each with its headline (as on
 *  the badge) and the leads of its next changes. A version that never published on its own is not
 *  listed; the release that ships it names it ("With all of 1.7.44: …"). Made from CHANGELOG.md so the
 *  list cannot stop at an old release again (it stayed at 1.7.21 while 1.7.45 was live). */
export function homeReleases(entries, unpublished, n = 5) {
  const cards = [];
  for (let i = 0; i < entries.length && cards.length < n; i += 1) {
    const e = entries[i];
    if (unpublished.has(e.version)) continue;
    const carried = [];
    for (let j = i + 1; j < entries.length && unpublished.has(entries[j].version); j += 1) carried.push(entries[j]);
    const title = plain(headline(e));
    const own = leads(e).filter((l) => l.replace(/\.$/, '') !== title).slice(0, 2);
    let text = own.join(' ');
    for (const c of carried) {
      const more = leads(c).slice(0, 2);
      if (more.length) text += `${text ? ' ' : ''}With all of ${c.version}: ${more.join(' ')}`;
    }
    cards.push({ version: e.version, date: longDate(e.date), title, text });
  }
  return cards;
}

export function homeReleasesHtml(cards) {
  return cards.map((c) => [
    '      <li>',
    `        <p class="when"><a href="/changelog#v${c.version}" rel="noopener">${c.version}</a>${c.date}</p>`,
    `        <div><h3>${html(c.title)}</h3>${c.text ? `<p>${html(c.text)}</p>` : ''}</div>`,
    '      </li>',
  ].join('\n')).join('\n');
}

/** index.html with its "Recent releases" list made from the changelog. */
export function withHomeReleases(home, cards) {
  const start = home.indexOf('<ol class="releases">');
  const end = home.indexOf('</ol>', start);
  if (start < 0 || end < 0) throw new Error('index.html: the releases list was not found');
  const open = '<ol class="releases">'.length;
  return home.slice(0, start + open) + '\n' + homeReleasesHtml(cards) + '\n    ' + home.slice(end)
    .replace(/(<p class="more"><a class="text-link" href="\/changelog" rel="noopener">)All releases on GitHub(<\/a>)/, '$1All releases$2');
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
  const md = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const entries = changelogEntries(md, live);
  const file = path.join(PUB, 'changelog.html');
  const page = fs.readFileSync(file, 'utf8');
  const start = page.indexOf('<h2 id="v');
  const end = page.indexOf('</article>', start);
  if (start < 0 || end < 0) throw new Error('changelog.html: entries not found');
  fs.writeFileSync(file, page.slice(0, start) + entriesHtml(entries) + '\n      ' + page.slice(end));
  // The homepage badge names the newest published version and its headline.
  const idx = path.join(PUB, 'index.html');
  const home = fs.readFileSync(idx, 'utf8');
  const top = entries[0];
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const badged = home.replace(/<a class="release-tag" href="\/changelog#v[\d.]+" rel="noopener"><span class="v">v[\d.]+<\/span><span>[^<]*<\/span>/,
    `<a class="release-tag" href="/changelog#v${top.version}" rel="noopener"><span class="v">v${top.version}</span><span>${esc(headline(top))}</span>`);
  const cards = homeReleases(entries, unpublishedVersions(md));
  fs.writeFileSync(idx, withHomeReleases(badged, cards));
  console.log(`changelog: ${entries.length} versions up to ${live}; homepage badge v${top.version} "${headline(top)}"; recent releases ${cards.map((c) => c.version).join(', ')}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
