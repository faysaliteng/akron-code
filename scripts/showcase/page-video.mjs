// Short video of a page: a headless Chrome started for this capture only
// streams frames (CDP screencast) while the page slowly scrolls top to bottom;
// ffmpeg turns the timestamped frames into a constant-rate MP4.
// Usage: node page-video.mjs <url> <out.mp4> [seconds=10] [width=1440] [height=900]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeChrome, guardChrome } from './chrome-close.mjs';

const [url, out, secArg = '10', w = '1440', h = '900'] = process.argv.slice(2);
const seconds = Number(secArg);
const FF = path.join(os.homedir(), '.autobot', 'bin', 'ffmpeg');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-video-'));
const frames = path.join(dir, 'f'); fs.mkdirSync(frames);
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = guardChrome(spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(dir, 'p')}`, '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let list;
for (let i = 0; i < 50; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await sleep(200); } }
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const shots = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
  if (d.method === 'Page.screencastFrame') {
    const { data, metadata, sessionId } = d.params;
    const file = path.join(frames, `${String(shots.length).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    shots.push({ file, t: metadata.timestamp });
    ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId } }));
  }
};
await new Promise((r) => { ws.onopen = r; });
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await call('Emulation.setDeviceMetricsOverride', { width: Number(w), height: Number(h), deviceScaleFactor: 1, mobile: false });
await call('Page.enable');
await call('Page.navigate', { url });
await sleep(5000); // let the scene load and settle
await call('Page.startScreencast', { format: 'jpeg', quality: 85, maxWidth: Number(w), maxHeight: Number(h), everyNthFrame: 1 });
// Hold on the first screen, then scroll smoothly to the bottom over the rest.
await call('Runtime.evaluate', { expression: `(() => { const hold = 2000, total = ${seconds * 1000}, t0 = performance.now();
  const max = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const ease = (x) => x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  const step = (now) => { const p = Math.min(1, Math.max(0, (now - t0 - hold) / (total - hold - 600)));
    window.scrollTo(0, ease(p) * max()); if (now - t0 < total) requestAnimationFrame(step); };
  requestAnimationFrame(step); })()` });
await sleep(seconds * 1000 + 300);
await call('Page.stopScreencast');
await sleep(300);
await closeChrome({ call, ws, chrome, dir: null }); // frames stay until the video is made
if (shots.length < 2) { console.error('no frames'); fs.rmSync(dir, { recursive: true, force: true }); process.exit(1); }
const lines = [];
for (let i = 0; i < shots.length; i++) {
  const dur = i + 1 < shots.length ? Math.max(0.001, shots[i + 1].t - shots[i].t) : 0.1;
  lines.push(`file '${shots[i].file}'`, `duration ${dur.toFixed(4)}`);
}
lines.push(`file '${shots[shots.length - 1].file}'`);
fs.writeFileSync(path.join(dir, 'list.txt'), lines.join('\n'));
execFileSync(FF, ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'fps=30,scale=1280:-2:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-movflags', '+faststart', '-an', out]);
const span = shots[shots.length - 1].t - shots[0].t;
console.log(path.basename(out), `${shots.length} frames in ${span.toFixed(1)} s = ${(shots.length / span).toFixed(1)} fps`, `${fs.statSync(out).size} B`);
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
