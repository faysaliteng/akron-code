'use strict';
// macOS: shows that nothing of an unseen test run can be seen, before any other start of a test build (src-tauri/src/unseen.rs).
// Every window stays transparent in the first two runs, so nothing shows even if this fails.
//   node scripts/tauri/unseen-proof.js <program built with "drive">
const { execFileSync } = require('child_process');
const { launch, sleep } = require('./drive');

/** Every window of these processes as the window server has them. */
function windowsOf(pid) {
  const js = `ObjC.import('CoreGraphics'); ObjC.import('Foundation'); const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0))); JSON.stringify(l.filter((w) => w.kCGWindowOwnerPID === ${pid}).map((w) => ({ x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height, alpha: w.kCGWindowAlpha, on: Boolean(w.kCGWindowIsOnscreen) })))`;
  return JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', timeout: 10000 }));
}
const big = (l) => l.filter((w) => w.on && w.w > 100 && w.h > 100);

async function main(bin) {
  let bad = 0; const say = (ok, what, more) => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${more ? `  ${more}` : ''}`); return ok; };
  // 1. A transparent window on the screen, on purpose: the guard ends the run.
  let end = '';
  try { const a = await launch({ bin, env: { AKRON_UNSEEN_CLEAR: 'near' } }); for (let i = 0; i < 40; i += 1) { await sleep(200); await a.windows(); } end = 'it went on'; await a.quit(); } catch (e) { end = e.message; }
  if (!say(/ended \(86\)/.test(end), 'a window on the screen ends the run with 86', end.split('\n')[0])) return bad;
  // 2. All windows transparent, transparent ones count too: nothing stands on the screen, from the start to the end.
  const look = async (name, env, alpha) => {
    const app = await launch({ bin, env });
    try {
      await app.until("document.readyState === 'complete'", { ms: 30000 });
      for (let i = 0; i < 20; i += 1) await sleep(250);
      const l = big(windowsOf(app.pid));
      say(l.length > 0 && l.every((w) => w.x < -15000 && Math.abs(w.alpha - alpha) < 0.002), `${name}: every window stands outside the screens`, JSON.stringify(l));
      if (alpha) { // macOS draws nothing for a page that is transparent as a whole
      const n = await app.page('new Promise((r) => { let n = 0; const end = performance.now() + 1000; const f = () => { n += 1; if (performance.now() < end) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); })', { ms: 5000 }).catch(() => 0);
      say(n > 10, `${name}: the page is drawn`, `${n} pictures in a second`);
      }
    } catch (e) { say(false, name, e.message.split('\n')[0]); }
    say(await app.quit(), `${name}: it ends when asked`);
  };
  await look('transparent', { AKRON_UNSEEN_CLEAR: '1' }, 0);
  // 3. As every test run is: drawn, outside the screens, and a hundredth as solid as it could be. Only after the first two.
  if (!bad) await look('as tests run', {}, 0.01);
  return bad;
}

if (require.main === module) {
  if (process.platform !== 'darwin' || !process.argv[2]) { console.error('macOS only: node scripts/tauri/unseen-proof.js <program>'); process.exit(2); }
  main(process.argv[2]).then((bad) => process.exit(bad ? 1 : 0), (e) => { console.error(e); process.exit(1); });
}
