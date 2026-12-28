'use strict';
// What one picture of the window costs, and which part of the page makes it dear.
//   node scripts/perf/frame-cost.js <test build> [--unseen]
// A small spot changes its color for every picture; the time between two pictures is what the web view needs for one. Then
// kinds of decoration are switched off one after the other, and then the parts of the page, always one at a time.
const { launch, sleep } = require('../tauri/drive');

const NO = (what) => `*,*::before,*::after{${what}}`;
const KINDS = {
  'as it is': '', 'without blurred backgrounds': NO('backdrop-filter:none!important;-webkit-backdrop-filter:none!important'), 'without shadows': NO('box-shadow:none!important;text-shadow:none!important'),
  'without filters and masks': NO('filter:none!important;-webkit-mask-image:none!important;mask-image:none!important'), 'without movement': NO('animation:none!important;transition:none!important'),
  'without gradients and pictures': NO('background-image:none!important'), 'without half transparent parts': NO('opacity:1!important;mix-blend-mode:normal!important'), 'without layers of their own': NO('will-change:auto!important;isolation:auto!important;contain:none!important'),
  'without rounded, cut edges': NO('border-radius:0!important;clip-path:none!important'), 'an empty page': '#root{display:none!important}',
};
/** Runs in the page: the middle time between pictures while a spot changes, in ms. */
const PICTURES = `(async () => { let d = document.getElementById('frame-cost-spot'); if (!d) { d = document.createElement('div'); d.id = 'frame-cost-spot'; d.style.cssText = 'position:fixed;left:2px;bottom:2px;width:8px;height:8px;z-index:99999'; document.body.append(d); }
  const next = () => new Promise((r) => requestAnimationFrame(r)); await next(); await next(); await next(); const all = []; let last = performance.now(); for (let i = 0; i < 24; i++) { d.style.background = i % 2 ? '#111' : '#eee'; await next(); const t = performance.now(); all.push(t - last); last = t; } return all.sort((a, b) => a - b)[12]; })()`;

async function main(argv = process.argv.slice(2)) {
  const app = await launch({ bin: require('path').resolve(argv[0]), unseen: argv.includes('--unseen') }); const say = (n, ms) => console.log(`${n.padEnd(58)} ${ms.toFixed(1)} ms`);
  try {
    await app.until("document.querySelector('#root').children.length > 0", { ms: 60000 }); await app.page("localStorage.setItem('autobot:firstRun', '{\"version\":1,\"done\":true}'); setTimeout(() => location.reload(), 50); true"); await sleep(6000);
    console.log(await app.page("navigator.userAgent + ' ' + innerWidth + 'x' + innerHeight + ' x' + devicePixelRatio + ', ' + document.querySelectorAll('*').length + ' elements'"));
    for (const [name, css] of Object.entries(KINDS)) {
      await app.page(`(() => { let s = document.getElementById('frame-cost-style'); if (!s) { s = document.createElement('style'); s.id = 'frame-cost-style'; document.head.append(s); } s.textContent = ${JSON.stringify(css)}; return 1; })()`); await sleep(400); say(name, await app.page(PICTURES, { ms: 60000 }));
    }
    await app.page("document.getElementById('frame-cost-style').textContent = ''; 1"); console.log('One part of the page hidden at a time:');
    const parts = await app.page(`(() => { const out = []; const go = (e, d) => { for (const k of e.children) { const r = k.getBoundingClientRect(); if (r.width * r.height < 20000) continue; k.dataset.fc = out.length; out.push(' '.repeat(d) + k.tagName.toLowerCase() + '.' + String(k.className && k.className.baseVal === undefined ? k.className : '').trim().split(/\\s+/).slice(0, 2).join('.') + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); if (d < 5) go(k, d + 1); } }; go(document.getElementById('root'), 0); return out.slice(0, 40); })()`);
    for (let i = 0; i < parts.length; i++) {
      await app.page(`(() => { const e = document.querySelector('[data-fc="${i}"]'); if (e) { e.dataset.v = e.style.visibility; e.style.setProperty('display', 'none', 'important'); } return 1; })()`); await sleep(150); const ms = await app.page(PICTURES, { ms: 60000 });
      await app.page(`(() => { const e = document.querySelector('[data-fc="${i}"]'); if (e) e.style.removeProperty('display'); return 1; })()`); say(parts[i], ms);
    }
  } finally { await app.quit(); }
}
if (require.main === module) main().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
