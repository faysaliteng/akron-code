#!/usr/bin/env node
// Builds website/public/cost-report.html from evals/results/cost-report-2026-12-02.json,
// using showcase.html's head, header and footer so the page matches the site.
//
//   node scripts/site/build-cost-report.mjs
//
// The data file holds only measured numbers and their sources (see
// docs/teardown/COST-COMPARISON.md for the method).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = path.join(ROOT, 'website', 'public');
const DATA = path.join(ROOT, 'evals', 'results', 'cost-report-2026-12-02.json');

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const fmt = (n) => Number(n).toLocaleString('en-US');
export const millions = (n) => `${(Number(n) / 1e6).toFixed(2)}M`;
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '0');

export function frame(showcaseHtml, { title, description, url }) {
  const start = showcaseHtml.indexOf('<main id="main">');
  const end = showcaseHtml.indexOf('</main>');
  if (start < 0 || end < 0) throw new Error('showcase.html has no <main id="main"> … </main>');
  let head = showcaseHtml.slice(0, start);
  const tail = showcaseHtml.slice(end + '</main>'.length);
  head = head
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(")/, `$1${esc(description)}$2`)
    .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${esc(title)}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${esc(description)}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${esc(title)}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${esc(description)}$2`)
    .replace(' aria-current="page"', '');
  return { head, tail };
}

export function body(d) {
  const benchRows = d.bench.map((r) => `<tr${r.akron ? ' class="cr-us"' : ''}><th scope="row">${esc(r.tool)}</th><td class="num">${millions(r.tokens)}</td><td>${esc(r.how)}</td></tr>`).join('');
  const callRows = d.perCall.map((r) => `<tr><th scope="row">${esc(r.setup)}</th><td class="num">${fmt(r.prompt)}</td><td class="num">${signed(r.added)}</td><td>${esc(r.note || '')}</td></tr>`).join('');
  const sideRows = d.sideCalls.map((r) => `<tr><th scope="row">${esc(r.tool)}</th><td>${esc(r.calls)}</td></tr>`).join('');
  const winRows = d.akronChanges.map((r) => `<tr><th scope="row">${esc(r.change)}</th><td>${esc(r.measured)}</td></tr>`).join('');
  return `<main id="main">
<section class="doc-hero">
  <div class="container">
    <p class="label">Cost report · ${esc(d.date)}</p>
    <h1>What agent apps cost per task</h1>
    <p class="lead">${esc(d.lead)}</p>
  </div>
</section>
<div class="container">
  <section class="section-tight" aria-labelledby="t-bench">
    <h2 id="t-bench">Thirty coding tasks, the same model</h2>
    <p class="muted">${esc(d.benchIntro)}</p>
    <div class="table-wrap"><table class="compare"><thead><tr><th scope="col">Tool</th><th scope="col">Tokens for 30 tasks</th><th scope="col">How we know</th></tr></thead><tbody>${benchRows}</tbody></table></div>
  </section>
  <section class="section-tight" aria-labelledby="t-call">
    <h2 id="t-call">What each app adds to every model call</h2>
    <p class="muted">${esc(d.perCallIntro)}</p>
    <div class="table-wrap"><table class="compare"><thead><tr><th scope="col">Setup</th><th scope="col">Prompt tokens of one call</th><th scope="col">Added per call</th><th scope="col">What it is</th></tr></thead><tbody>${callRows}</tbody></table></div>
  </section>
  <section class="section-tight" aria-labelledby="t-side">
    <h2 id="t-side">Calls you do not see</h2>
    <p class="muted">${esc(d.sideIntro)}</p>
    <div class="table-wrap"><table class="compare"><thead><tr><th scope="col">App</th><th scope="col">Extra model calls</th></tr></thead><tbody>${sideRows}</tbody></table></div>
  </section>
  <section class="section-tight" aria-labelledby="t-akron">
    <h2 id="t-akron">What Akron changed after reading them</h2>
    <p class="muted">${esc(d.akronIntro)}</p>
    <div class="table-wrap"><table class="compare"><thead><tr><th scope="col">Change in Akron ${esc(d.akronVersion)}</th><th scope="col">Measured</th></tr></thead><tbody>${winRows}</tbody></table></div>
  </section>
  <section class="section-tight prose" aria-labelledby="t-method">
    <h2 id="t-method">How we measured</h2>
    <ul>${d.method.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
  </section>
</div>
</main>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const d = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const { head, tail } = frame(fs.readFileSync(path.join(PUB, 'showcase.html'), 'utf8'), {
    title: 'What agent apps cost — Akron Code',
    description: d.description,
    url: 'https://akroncode.dev/cost-report.html',
  });
  const style = '<style>.cr-us th,.cr-us td{font-weight:600}.compare td.num{font-variant-numeric:tabular-nums;white-space:nowrap}</style>\n';
  fs.writeFileSync(path.join(PUB, 'cost-report.html'), head.replace('</head>', style + '</head>') + body(d) + tail);
  console.log('wrote website/public/cost-report.html');
}
