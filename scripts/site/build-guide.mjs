#!/usr/bin/env node
// Builds website/public/guide.html from docs/KNOWLEDGE-BASE.md, so the guide has
// one source. Header and footer come from website/public/research.html (as the
// showcase page does), the body uses the site's document layout (side contents,
// .prose). Run: node scripts/site/build-guide.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { addTocFold } from './toc-fold.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');
const md = fs.readFileSync(path.join(ROOT, 'docs', 'KNOWLEDGE-BASE.md'), 'utf8');

// Title line and intro paragraph become the page hero; the rest is the body.
const lines = md.split('\n');
const titleAt = lines.findIndex((l) => /^# /.test(l));
const title = lines[titleAt].replace(/^# /, '').trim();
const bodyStart = lines.findIndex((l, i) => i > titleAt && /^## /.test(l));
const intro = lines.slice(titleAt + 1, bodyStart).join('\n').trim();
const bodyMd = lines.slice(bodyStart).join('\n');

const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '').replace(/^\d+\.\s*/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const toc = [];
let html = marked.parse(bodyMd, { gfm: true });
html = html.replace(/<h2>([\s\S]*?)<\/h2>/g, (m, inner) => {
  const id = slug(inner);
  toc.push({ id, text: inner.replace(/<[^>]+>/g, '') });
  return `<h2 id="${id}">${inner}</h2>`;
});
html = html.replace(/<table>/g, '<div class="tbl"><table>').replace(/<\/table>/g, '</table></div>');
// Absolute site links stay on the site; the showcase link reads as a link.
html = html.replace(/akroncode\.dev\/showcase\.html(#[\w-]+)?/g, (m, h) => `<a href="/showcase.html${h || ''}">akroncode.dev/showcase.html${h || ''}</a>`)
  .replace(/akroncode\.dev\/download(?![\w.])/g, '<a href="/download.html">akroncode.dev/download</a>');

const research = fs.readFileSync(path.join(PUB, 'research.html'), 'utf8');
let head = research.slice(0, research.indexOf('<main id="main">') + '<main id="main">'.length);
const foot = research.slice(research.indexOf('<footer class="site-footer">'));
const desc = 'How to use Akron Code: a first-hour tutorial, how it picks a model or a team, everyday prompts with real time and token figures, the Environment panel, teams, maths, the IDE, the Browser Bot, settings, shortcuts, what things cost, and questions and answers.';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
head = head.replace(/<title>[\s\S]*?<\/title>/, '<title>Playbook — Akron Code</title>');
for (const [re, val] of [
  [/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`],
  [/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="The Akron Code playbook: a tutorial, every feature, and answers">'],
  [/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(desc)}">`],
  [/<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="The Akron Code playbook: a tutorial, every feature, and answers">'],
  [/<meta name="twitter:description" content="[^"]*">/, `<meta name="twitter:description" content="${esc(desc)}">`],
]) head = head.replace(re, val);
head = head.split('https://akroncode.dev/research.html').join('https://akroncode.dev/guide.html');
head = head.replace('<li><a href="/research.html" aria-current="page">Research</a></li>', '<li><a href="/research.html">Research</a></li>');
head = head.replace('<li><a href="/guide.html">Guide</a></li>', '<li><a href="/guide.html" aria-current="page">Guide</a></li>');

const introHtml = marked.parseInline(intro);
const body = `
<section class="doc-hero">
  <div class="container">
    <p class="label">Guide</p>
    <!-- Item 112 (owner, 5 Dec: "complete tutorial and Q&A … full playbook"): the guide is the playbook. -->
    <h1>The Akron Code playbook</h1>
    <p class="meta">${introHtml}</p>
  </div>
</section>
<div class="container doc-layout">
  <nav class="toc-side" aria-label="On this page">
    <h2>On this page</h2>
    <ol>
${toc.map((t) => `      <li><a href="#${t.id}">${t.text}</a></li>`).join('\n')}
    </ol>
  </nav>
<div class="prose">
${html}
</div>
</div>
</main>
`;
// The folded "On this page" list for phones is added here too, so a guide build alone
// leaves the page complete (sync-site adds it again with no change).
fs.writeFileSync(path.join(PUB, 'guide.html'), addTocFold(head + body + foot));
console.log('guide.html written:', toc.length, 'sections');
