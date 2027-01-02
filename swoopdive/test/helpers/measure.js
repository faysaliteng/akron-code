'use strict';
/**
 * Between a test and the page that measures for it (…-page.js, an Electron app without a visible window). The result goes through a file: a pipe loses its end when the app goes before the pipe is empty, and a long list
 * is cut in the middle then. A share, "2/4", is the second of four parts of the same work, each in a test file of its own: a small machine in the cloud, without a graphics card, needs minutes for all of it.
 */
const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawn } = require('child_process'); const HERE = path.join(__dirname, '..');
let electron = ''; try { electron = require(path.join(HERE, '..', 'app', 'node_modules', 'electron')); } catch (_) {} const there = !!electron && fs.existsSync(electron) && (process.platform !== 'linux' || !!process.env.DISPLAY); const LIMIT = 200000;

/** In the page: gives the result to the test, or prints it for whoever has started the page by hand, and ends. */
function tell(app, value) { const to = process.env.MEASURED_TO; const text = JSON.stringify(value); if (!to) { process.stdout.write(`\nMEASURED ${text}\n`, () => app.exit(0)); return; } fs.writeFileSync(`${to}.part`, text); fs.renameSync(`${to}.part`, to); app.exit(0); }
const broke = (app, e) => { process.stdout.write(`\nBROKEN ${e} ${e.stack}\n`, () => app.exit(1)); };
/** In the page, when AS=linux: as on a plain Linux computer. Its letters are wider (Verdana is about as wide as DejaVu Sans, and is on every Mac), one point is one dot of the screen, so a line is a whole dot in every size, and scroll bars take room. */
const LINUX = process.env.AS === 'linux'; const worn = async (w) => { if (!LINUX) return; const d = w.webContents.debugger; if (!d.isAttached()) d.attach('1.3'); await d.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 1, mobile: false }); await w.webContents.insertCSS('* { font-family: Verdana, sans-serif !important; scrollbar-width: auto !important; scrollbar-color: auto !important; } ::-webkit-scrollbar { width: 11px; height: 11px; }', { cssOrigin: 'user' }); };
/** In the page: its share of a list. `always`: what is in every share, because a test looks at it. */
function mine(list, always = () => false) { const m = /^(\d+)\/(\d+)$/.exec(process.env.MEASURE_SHARE || ''); return m ? list.filter((x, i) => i % Number(m[2]) === Number(m[1]) - 1 || always(x)) : list; }

/** In the test: starts the page and gives what it has found. */
async function measured(page, { share = '', env: more = {}, limit = LIMIT } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-measure-')); const to = path.join(dir, 'measured.json'); const env = { ...process.env, MEASURED_TO: to }; for (const k of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'TONGUE', 'ONLY', 'LOOKS', 'LANGS', 'WIDE', 'AS', 'SHOTS', 'MEASURE_SHARE']) delete env[k]; /* here always all */ Object.assign(env, more, share ? { MEASURE_SHARE: share } : {});
  const p = spawn(electron, [path.join(HERE, page), `--user-data-dir=${path.join(dir, 'app')}`], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; const keep = (d) => { out = (out + d).slice(-3000); if (/Unhandled ?Promise ?Rejection/i.test(out)) p.kill('SIGKILL'); /* nobody waits minutes for a page that has broken off */ }; p.stdout.on('data', keep); p.stderr.on('data', keep); let late = false; const timer = setTimeout(() => { late = true; p.kill('SIGKILL'); }, limit); const code = await new Promise((r) => p.on('close', r)); clearTimeout(timer);
  try { if (!fs.existsSync(to)) throw new Error(late ? `${page} was not ready after ${limit / 1000} s: ${out}` : `${page} ended with ${code} and measured nothing: ${out}`); return JSON.parse(fs.readFileSync(to, 'utf8')); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** What a test says when a page cannot be measured here. */
const skip = !there && 'Electron is not installed here';
module.exports = { worn, tell, broke, mine, measured, skip, LIMIT };
