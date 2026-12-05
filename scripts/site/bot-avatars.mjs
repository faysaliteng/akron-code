#!/usr/bin/env node
// Item 92 (owner, 4 Dec 18:3x: "on website, where is the teammates avatars on demos", "the demos must be
// same like the desktop app"): the site's teammate demos drew a coloured letter where the app draws each
// teammate's own bot. This draws the same bot from the app's own code (src/utils/botAvatar.js), with the
// same shapes as the Avatar in src/components/teammates/TeammateHome.jsx and the same colours
// (assets/teammates.css copies src/styles/workspace-tree.css). Run by sync-site.mjs; safe to run again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { botParts, HEADS } from '../../src/utils/botAvatar.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');

// Each demo teammate keeps one number, as in the app. Cass and Rhea are the demo copy's own (the ones in
// the site's recordings); Dot, Remy and Sol are what electron/teammates.js pickAvatar gives after them.
export const SITE_BOTS = { Cass: 2295, Rhea: 1986, Dot: 140, Remy: 1081, Sol: 53 };

/** The app's bot as SVG markup (TeammateHome.jsx Avatar, shape for shape). */
export function botSvg(seed) {
  const p = botParts(seed);
  const h = HEADS[p.head];
  const top = h.top;
  const s = [];
  s.push('<rect class="tmb-bg" x="0" y="0" width="40" height="40" rx="11"/>');
  if (p.antenna === 0) s.push(`<path class="tmb-line" d="M20 ${top} V${top - 4.5}"/><circle class="tmb-glow" cx="20" cy="${top - 6}" r="2.1"/>`);
  if (p.antenna === 1) s.push(`<path class="tmb-line" d="M16.5 ${top + 0.5} L13.5 ${top - 4} M23.5 ${top + 0.5} L26.5 ${top - 4}"/><circle class="tmb-glow" cx="13.2" cy="${top - 4.6}" r="1.6"/><circle class="tmb-glow" cx="26.8" cy="${top - 4.6}" r="1.6"/>`);
  if (p.antenna === 2) s.push(`<path class="tmb-line" d="M20 ${top} L18 ${top - 2.6} L22 ${top - 3.8} L20 ${top - 6.8}"/>`);
  if (p.antenna === 3) s.push(`<rect class="tmb-face" x="${20 - h.half - 3.2}" y="18.5" width="3.6" height="7" rx="1.6"/><rect class="tmb-face" x="${20 + h.half - 0.4}" y="18.5" width="3.6" height="7" rx="1.6"/>`);
  if (p.head === 0) s.push('<rect class="tmb-face" x="9" y="12" width="22" height="20.5" rx="6.5"/>');
  if (p.head === 1) s.push('<circle class="tmb-face" cx="20" cy="22" r="11"/>');
  if (p.head === 2) s.push('<rect class="tmb-face" x="7" y="14" width="26" height="17.5" rx="8.75"/>');
  if (p.head === 3) s.push('<path class="tmb-face" d="M20 10 L30 15.6 V27.6 L20 33.2 L10 27.6 V15.6 Z"/>');
  if (p.eyes === 0) s.push('<circle class="tmb-ink" cx="15.6" cy="21" r="2.3"/><circle class="tmb-ink" cx="24.4" cy="21" r="2.3"/><circle class="tmb-glow" cx="16.3" cy="20.3" r="0.75"/><circle class="tmb-glow" cx="25.1" cy="20.3" r="0.75"/>');
  if (p.eyes === 1) s.push('<rect class="tmb-ink" x="12.5" y="18.4" width="15" height="5.2" rx="2.6"/><rect class="tmb-glow" x="15" y="20.2" width="4.2" height="1.6" rx="0.8"/><rect class="tmb-glow" x="20.8" y="20.2" width="4.2" height="1.6" rx="0.8"/>');
  if (p.eyes === 2) s.push('<circle class="tmb-ink" cx="20" cy="21" r="4"/><circle class="tmb-glow" cx="20" cy="21" r="1.6"/>');
  if (p.eyes === 3) s.push('<rect class="tmb-ink" x="13.6" y="19.1" width="3.8" height="3.8" rx="0.9"/><rect class="tmb-ink" x="22.6" y="19.1" width="3.8" height="3.8" rx="0.9"/>');
  if (p.eyes === 4) s.push('<path class="tmb-stroke" d="M13.6 22 Q15.6 18.8 17.6 22 M22.4 22 Q24.4 18.8 26.4 22"/>');
  if (p.mouth === 0) s.push('<path class="tmb-stroke" d="M16.5 27.4 H23.5"/>');
  if (p.mouth === 1) s.push('<rect class="tmb-ink" x="15" y="25.9" width="10" height="3.2" rx="1"/><path class="tmb-face-line" d="M18.3 25.9 V29.1 M21.7 25.9 V29.1"/>');
  if (p.mouth === 2) s.push('<path class="tmb-stroke" d="M16.2 26.2 Q20 29.8 23.8 26.2"/>');
  if (p.mouth === 3) s.push('<circle class="tmb-ink" cx="17" cy="27.4" r="0.95"/><circle class="tmb-ink" cx="20" cy="27.4" r="0.95"/><circle class="tmb-ink" cx="23" cy="27.4" r="0.95"/>');
  return { hue: p.hue, bot: `${p.hueIndex}${p.head}${p.antenna}${p.eyes}${p.mouth}`, svg: `<svg viewBox="0 0 40 40" focusable="false">${s.join('')}</svg>` };
}

// A demo avatar: the old letter tile (<span class="tmd-av c" aria-hidden="true">C</span>) or one this
// script drew before. The name is its data-name, or the name shown just after it.
const AV_RE = /<span class="tmd-av[^"]*"[^>]*>(?:[A-Z]|<svg[\s\S]*?<\/svg>)<\/span>/g;
const NAME_AFTER_RE = /^[\s\S]{0,160}?(?:class="(?:nm|who)">|<h3>)([A-Z][a-z]+)/;

/** The page with every demo avatar drawn as the teammate's bot. Unknown names are left as they are. */
export function addBotAvatars(html) {
  return html.replace(AV_RE, (m, offset) => {
    const named = m.match(/data-name="([A-Za-z]+)"/);
    const after = html.slice(offset + m.length).match(NAME_AFTER_RE);
    const name = named ? named[1] : after && after[1];
    if (!name || !(name in SITE_BOTS)) return m;
    const b = botSvg(SITE_BOTS[name]);
    return `<span class="tmd-av tm-avatar" data-name="${name}" data-bot="${b.bot}" style="--tm-h: ${b.hue}" aria-hidden="true">${b.svg}</span>`;
  });
}

export const BOT_PAGES = ['teammates.html', 'index.html'];

/** Draw the bots on every page that shows the teammate demo. Returns the files changed. */
export function drawSiteBots() {
  const changed = [];
  for (const page of BOT_PAGES) {
    const f = path.join(PUB, page);
    const before = fs.readFileSync(f, 'utf8');
    const after = addBotAvatars(before);
    if (after !== before) { fs.writeFileSync(f, after); changed.push(path.relative(ROOT, f)); }
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changed = drawSiteBots();
  console.log(`bots: ${changed.length ? changed.join(', ') : 'all current'}`);
}
