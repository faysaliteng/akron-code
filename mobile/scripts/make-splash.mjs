// Akron Remote's launch screens (replacing Capacitor's stock logo, seen on the iPhone simulator
// 3 Dec): Akron's mark centred on the app's dark background, at every size Android and iOS use.
// Needs rsvg-convert (Homebrew librsvg). Run: node scripts/make-splash.mjs
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const logo = readFileSync(join(root, '..', 'website', 'public', 'assets', 'logo-mark.svg'), 'utf8');
const inner = logo.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const BG = '#0b0c0b';

function render(out, w, h) {
  const side = Math.round(Math.min(w, h) * 0.28);
  const x = Math.round((w - side) / 2); const y = Math.round((h - side) / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${BG}"/><svg x="${x}" y="${y}" width="${side}" height="${side}" viewBox="0 0 400 400">${inner}</svg></svg>`;
  const tmp = join(tmpdir(), `akron-splash-${process.pid}.svg`);
  writeFileSync(tmp, svg);
  execFileSync('rsvg-convert', ['-w', String(w), '-h', String(h), '-o', out, tmp]);
}

// Android: every drawable*/splash.png keeps its size.
const res = join(root, 'android', 'app', 'src', 'main', 'res');
for (const d of readdirSync(res)) {
  const f = join(res, d, 'splash.png');
  try { statSync(f); } catch (_) { continue; }
  const dims = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', f], { encoding: 'utf8' });
  const w = Number(/pixelWidth: (\d+)/.exec(dims)[1]); const h = Number(/pixelHeight: (\d+)/.exec(dims)[1]);
  render(f, w, h);
  console.log('android', d, w, h);
}
// iOS: the Splash image set (2732 x 2732, three copies).
const ios = join(root, 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');
for (const f of readdirSync(ios).filter((n) => n.endsWith('.png'))) { render(join(ios, f), 2732, 2732); console.log('ios', f); }
