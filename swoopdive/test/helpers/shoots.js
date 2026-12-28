'use strict';
/**
 * A picture and a film for the user, on the real screen of a test machine: taken over a page of a real browser, with a drawing on top, and then
 * put into that page with the keyboard. The page sends back what it got. For windows-live.js, linux-live.js and mac-shoot-live.js; `browse(url)` opens the page.
 */
const fs = require('fs'); const path = require('path'); const zlib = require('zlib'); const http = require('http');
const { createBadge } = require('../../src/badge'); const { createShots } = require('../../src/shots'); const { readDraw } = require('../../src/drawing');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** The points of a PNG with 8 bits a color: { w, h, at(x, y) → [r, g, b] }. */
function points(b) {
  let o = 8; let w = 0; let h = 0; let kind = 0; const parts = []; while (o < b.length) { const n = b.readUInt32BE(o); const t = b.toString('latin1', o + 4, o + 8); const d = b.subarray(o + 8, o + 8 + n); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); kind = d[9]; } else if (t === 'IDAT') parts.push(d); o += 12 + n; }
  const k = kind === 6 ? 4 : 3; const raw = zlib.inflateSync(Buffer.concat(parts)); const row = w * k; const px = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) { const f = raw[y * (row + 1)]; for (let i = 0; i < row; i++) { const a = i >= k ? px[y * row + i - k] : 0; const u = y ? px[(y - 1) * row + i] : 0; const c = y && i >= k ? px[(y - 1) * row + i - k] : 0; const p = a + u - c; const near = Math.abs(p - a) <= Math.abs(p - u) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - u) <= Math.abs(p - c) ? u : c; px[y * row + i] = raw[y * (row + 1) + 1 + i] + [0, a, u, (a + u) >> 1, near][f]; } }
  return { w, h, at: (x, y) => [...px.subarray(y * row + x * k, y * row + x * k + 3)] };
}
/** How long an MP4 or a GIF runs, in seconds, and how many pictures a GIF has. */
function runs(b) {
  if (b.toString('latin1', 0, 3) === 'GIF') { let t = 0; let n = 0; for (let i = 0; i + 7 < b.length; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0) { t += b.readUInt16LE(i + 4); n++; } return { kind: 'gif', s: t / 100, n }; }
  const i = b.indexOf('mvhd'); return { kind: b.toString('latin1', 4, 8) === 'ftyp' ? 'mp4' : 'unknown', s: i < 0 ? 0 : b[i + 4] === 1 ? Number(b.readBigUInt64BE(i + 28)) / b.readUInt32BE(i + 24) : b.readUInt32BE(i + 20) / b.readUInt32BE(i + 16) };
}
const PAGE = `<!doctype html><meta charset=utf-8><title>Garden post</title><body style="margin:0;background:#fff;font:22px sans-serif"><div id=t contenteditable style="min-height:640px;padding:40px;outline:0">Hello Ines, here is the picture: </div>
<script>const t=document.getElementById('t');t.focus();fetch('/here',{method:'POST',body:JSON.stringify([screenX,screenY,outerWidth,outerHeight,innerWidth,innerHeight,devicePixelRatio])});
addEventListener('paste',async(e)=>{const l=[...e.clipboardData.files];const kinds=[...e.clipboardData.types].join(', ');if(!l.length)return fetch('/got',{method:'POST',headers:{'x-kind':'none','x-types':kinds},body:'-'});e.preventDefault();for(const f of l)await fetch('/got',{method:'POST',headers:{'x-kind':f.type,'x-types':kinds,'x-name':encodeURIComponent(f.name)},body:f})});</script>`;

module.exports = async ({ native, must, out, browse, front, platform = process.platform }) => {
  const got = []; let here = null; const server = http.createServer((q, s) => { const l = []; q.on('data', (d) => l.push(d)); q.on('end', () => { const body = Buffer.concat(l); if (q.url === '/here') here = JSON.parse(body); if (q.url === '/got') got.push({ kind: q.headers['x-kind'], types: q.headers['x-types'], name: decodeURIComponent(q.headers['x-name'] || ''), body }); s.setHeader('content-type', 'text/html'); s.end(q.url === '/' ? PAGE : ''); }); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); }); let close = async () => {}; const badge = createBadge(); const mod = platform === 'darwin' ? 'cmd' : 'ctrl'; const dir = path.join(out, 'shots'); const news = async (n, ms) => { for (const t = Date.now(); got.length < n && Date.now() - t < ms;) await sleep(50); return got[n - 1]; };
  try {
    close = await browse(`http://127.0.0.1:${server.address().port}/`); for (const t = Date.now(); !here && Date.now() - t < 40000;) await sleep(100); must(here, 'the page did not come'); await sleep(1500); if (front) await front();
    const [sx, sy, ow, oh, iw, ih, dots] = here; const unit = platform === 'darwin' ? 1 : dots; const left = Math.round((sx + (ow - iw) / 2) * unit); const top = Math.round((sy + (oh - ih)) * unit); const area = { x: left + 60, y: top + 130, w: 520, h: 300 };
    badge.show('Press Esc twice to stop'); must(await badge.ready(), 'the sign did not come'); badge.click(area.x + 400, area.y + 60); const box = (n) => { const d = readDraw(`blue box ${area.x + 40 + n * 20} ${area.y + 60} > ${area.x + 200 + n * 20} ${area.y + 200}`); must(badge.draw(d, d.points), 'not drawn'); };
    const size = async () => (await native.frame({ quality: 0.95, region: area })).jpeg.length; await native.watchStart({ excludePid: await badge.pid() }); await sleep(600); const before = await size(); box(0); await sleep(900);
    const shots = createShots({ shoot: async (a, o) => (native.shoot ? native.shoot({ ...a, badge: await badge.pid() }, o) : badge.shoot(a, o)), dir }); const t0 = Date.now(); const p = await shots.take({ area, title: 'Plan for the garden' }); const took = Date.now() - t0; must(p.ok, `no picture: ${JSON.stringify(p)}`); must(p.clip, 'it is not in the clipboard');
    const pic = points(fs.readFileSync(p.file)); const k = pic.w / area.w; must(Math.abs(pic.h - area.h * k) <= 2 && k >= 1, `its size: ${pic.w} × ${pic.h}`); const blue = (c) => c[2] > 200 && c[0] < 90; let line = 0; for (let y = 58; y <= 62; y++) if (blue(pic.at(Math.round(120 * k), Math.round(y * k)))) line++; must(line > 0, `the drawing is not in it: ${JSON.stringify([56, 58, 60, 62, 64].map((y) => pic.at(Math.round(120 * k), Math.round(y * k))))}`);
    let spots = 0; for (let y = 20; y < 100; y += 2) for (let x = 340; x < 460; x += 2) { const c = pic.at(Math.round(x * k), Math.round(y * k)); if (Math.min(...c) < 235) spots++; } must(spots === 0, `SwoopDive's pointer is in it: ${spots} points`);
    await native.clickAt({ x: left + 300, y: top + 80 }); await sleep(400); await native.key({ combo: `${mod}+v` }); const one = await news(1, 8000); must(one, 'the page got nothing'); must(one.kind === 'image/png', `the page got ${one.kind} (${one.types})`); const back = points(one.body); must(back.w === pic.w && back.h === pic.h && blue(back.at(Math.round(120 * k), Math.round((58 + 2) * k))) , `the picture that arrived: ${back.w} × ${back.h}`);
    const t1 = Date.now(); let first = 0; const going = shots.take({ area, film: true, ms: 2500, title: 'Boat' }, { onGoing: () => { first = Date.now() - t1; } }); for (let i = 1; i <= 8; i++) { await sleep(280); badge.draw(null); box(i); } const f = await going; must(f.ok, `no film: ${JSON.stringify(f)}`); must(f.clip, 'the film is not in the clipboard');
    const bytes = fs.readFileSync(f.file); const r = runs(bytes); must(r.kind === path.extname(f.file).slice(1) && Math.abs(r.s - 2.5) < 0.25 && (r.kind !== 'gif' || r.n >= 6), `the film: ${JSON.stringify(r)}`); await native.key({ combo: `${mod}+v` }); const two = await news(2, 8000); must(two, 'the page got no film'); must(two.body.equals(bytes), `the page got ${two.kind} (${two.types}), ${two.body.length} bytes of ${bytes.length}`);
    const cut = shots.take({ area, film: true, title: 'Boat' }, { onGoing: () => setTimeout(() => (native.shootCut ? native.shootCut() : badge.cut()), 800) }); const c = await cut; must(c.ok && c.seconds > 0.5 && c.seconds < 3 && /Boat 2\./.test(c.file), `the film that was ended by hand: ${JSON.stringify(c)}`);
    await sleep(500); const after = await size(); must(Math.abs(after - before) < before * 0.1 + 400, `the drawing is in the AI's own picture afterwards: ${before} and ${after}`);
    return `picture ${pic.w} × ${pic.h}, ${p.bytes} bytes after ${took} ms; film ${f.width} × ${f.height} ${r.kind}, ${f.bytes} bytes, ${r.s} s${r.n ? `, ${r.n} pictures` : ''}, begun after ${first} ms; the page got ${one.name || 'the picture'} and ${two.name}`;
  } finally { badge.hide(); await close().catch(() => {}); server.close(); if (server.closeAllConnections) server.closeAllConnections(); }
};
module.exports.points = points; module.exports.runs = runs;
