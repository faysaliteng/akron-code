#!/usr/bin/env node
'use strict';
// Start time and memory at rest of finished apps, side by side (job "measure" of .github/workflows/rust-builds.yml).
//   node scripts/perf/packaged-start.js small="release-small/mac-arm64/Akron Code.app" full="…" [--runs 3] [--rest 60] [--out file]
// Every start gets an empty throwaway home, so what opens is the sign-in screen; nobody signs in. The app measures itself
// (electron/perf-probe.js) and quits:
//   first content  from the start of the program to the first real content of its window on the screen. (The app also
//            says when the window is "ready"; that is not shown, because Electron means that it can be shown and the
//            Rust version that its page has finished loading.)
//   memory   what the system charges to all processes of the app together, `rest` seconds after that: on a Mac the
//            "footprint", the column Memory in Activity Monitor. Resident memory stands beside it; pages that processes
//            share are in it once for each of them.
// On a Mac both are counted from outside (scripts/tauri/measure.js), the same way for every app: the pages of the Rust
// version (docs/RUST-PORT.md) are drawn by processes of the system, which the app itself does not list. Where one of an
// app's processes is not found or cannot be read, that start is an error and has no number.
// The apps take turns, so that a slower minute of the computer meets both. A server on 127.0.0.1 stands for the parts
// (electron/parts.js) and counts what is asked for: nothing should be.
// The app's window comes to the front. On a computer somebody sits at it refuses to run unless it is told --here.
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const B = require('./budgets');
const { sealedForApp } = require('../../test/helpers/sealed-env');

const WINDOW = 8; // seconds the first window may take before the rest begins; the app stays open twice as long

function parseArgs(argv) {
  const o = { apps: [], runs: 3, rest: 60, out: '', here: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--here') o.here = true;
    else if (a === '--runs' || a === '--rest') { o[a.slice(2)] = Number(argv[++i]); if (!(o[a.slice(2)] > 0)) throw new Error(`${a} needs a number`); }
    else if (a === '--out') o.out = path.resolve(argv[++i] || '');
    else if (/^[a-z0-9-]+=./i.test(a)) o.apps.push({ name: a.slice(0, a.indexOf('=')), file: path.resolve(a.slice(a.indexOf('=') + 1)) });
    else throw new Error(`Not understood: ${a}`);
  }
  if (!o.apps.length) throw new Error('Name at least one app: small="…/Akron Code.app"');
  return o;
}

/** The program inside an .app; any other path is the program itself. */
function programOf(file) {
  if (!/\.app$/.test(file)) return file;
  const dir = path.join(file, 'Contents', 'MacOS');
  const [name] = fs.readdirSync(dir).filter((n) => n !== 'akron-node').sort(); // the Rust version has its Node beside it
  return path.join(dir, name);
}

const mb = (n) => (Number.isFinite(n) ? Math.round(n) : null);
/** One start: { ready, paint, memory, processes, load } or { error }. It always ends: the app quits, or it is ended. */
async function startOnce(file, { rest, server = '', limitMs = 120000, start: START = WINDOW }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-start-')));
  const env = sealedForApp(process.env, { root, realHome: os.homedir() });
  for (const k of ['AKRON_TEST', 'AKRON_PARTS_LIST', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[k];
  Object.assign(env, { AKRON_NO_DIALOG: '1', AKRON_PERF_SEALED: '1', AKRON_PERF_PROBE: '1', AKRON_START_TRACE: '1', AKRON_PERF_USERDATA: path.join(root, 'profile'), AKRON_PERF_SETTLE_MS: String((rest + 2 * START) * 1000), AKRON_PERF_TIMEOUT_MS: String((rest + 2 * START) * 1000 + limitMs), ...(server ? { AKRON_PARTS_URL: server } : {}) });
  const load = os.loadavg()[0];
  const M = process.platform === 'darwin' ? require('../tauri/measure') : null;
  const inWebView = fs.existsSync(path.join(path.dirname(programOf(file)), 'akron-node')); // the Rust version: the system draws its pages
  const [program, args] = M ? M.standalone(programOf(file), [], env) : [programOf(file), []];
  let at = Date.now();
  const child = spawn(program, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = ''; let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  const end = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} };
  const timer = setTimeout(end, (rest + 2 * START) * 1000 + limitMs + 15000);
  let outside = null; let countedAt = 0;
  let uncounted = '';
  const count = M ? setTimeout(() => {
    countedAt = Date.now();
    try { outside = M.measure(child.pid); } catch (e) { uncounted = e.message; }
    if (outside && outside.footprint == null) uncounted = `the system gives no number for ${outside.processes.filter((p) => p.footprint == null).map((p) => p.name).join(', ')}`;
    if (outside && inWebView && !outside.processes.some(M.isWebKit)) uncounted = 'the processes that draw its page were not found';
  }, (rest + START) * 1000) : null;
  const code = await new Promise((r) => { child.on('exit', (c, s) => r(s || c)); child.on('error', (e) => { err += e.message; r('not started'); }); });
  clearTimeout(timer); clearTimeout(count);
  await new Promise((r) => setTimeout(r, 300));
  if (child.pid) end();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  at = Number((/^AKRON_STARTED (\d+)$/m.exec(out) || [])[1]) || at;
  const probe = B.parseProbeOutput(out);
  if (!probe || probe.error) return { error: (probe && probe.error) || `no answer (${code})`, tail: err.split('\n').slice(-8).join('\n') };
  if (uncounted) return { error: `memory not counted: ${uncounted}` };
  const m = B.metricsFromProbe(probe, { spawnedAt: at });
  const rested = (probe.memory && probe.memory.afterStart) || {};
  const others = ((probe.memory && probe.memory.afterStartDetail) || {}).children || [];
  const start = { ready: m['coldStart.readyToShowMs'], paint: m['coldStart.firstPaintMs'], steps: steps(out, probe, at) };
  if (outside && outside.processes.length) return { ...start, memory: mb(outside.footprint / 1048576), resident: mb(outside.rss / 1048576), processes: outside.processes.length, rested: Math.round((countedAt - at - start.paint) / 1000), load: Math.round(load * 10) / 10 };
  return { ...start, memory: null, resident: mb((rested.totalMb || 0) + others.reduce((n, c) => n + (c.mb || 0), 0)), processes: (rested.processes || []).length + others.length, load: Math.round(load * 10) / 10 };
}

/** The steps of the start with the milliseconds since it began, in their order. */
function steps(out, probe, at) {
  const found = [...out.matchAll(/^AKRON_MARK (\d+) (.*)$/gm)].map((m) => [m[2], Number(m[1]) - at]);
  const page = (probe.times && probe.times.page) || {}; const names = { from: 'page: begins', html: 'page: its HTML is there', scriptsLoaded: 'page: its files are loaded', read: 'page: read', run: 'page: its scripts have run' };
  for (const [k, n] of Object.entries(names)) if (page[k]) found.push([n, page[k] - at]);
  if (probe.times && probe.times.firstPaintAt) found.push([`first content (${page.files || 0} files, ${page.calls || 0} calls to the shell before it)`, probe.times.firstPaintAt - at]);
  return found.sort((a, b) => a[1] - b[1]);
}

/** Where the time goes, for each app its first start and the last one. */
function stepTable(rows) {
  const out = [];
  for (const app of new Set(rows.map((r) => r.app))) {
    const ok = rows.filter((r) => r.app === app && !r.error && (r.steps || []).length); if (!ok.length) continue;
    const [a, b] = [ok[0], ok[ok.length - 1]]; const later = new Map(b.steps.map(([n, ms]) => [n, ms]));
    out.push(`| ${app}: step | start ${a.run}, ms | start ${b.run}, ms |`, '| --- | --- | --- |', ...a.steps.map(([n, ms]) => `| ${n} | ${ms} | ${later.has(n) ? later.get(n) : ''} |`), '');
  }
  return out.join('\n');
}

/** The table for people: every start and the middle one of each app. */
function table(rows, { rest }) {
  const sec = (ms) => (ms == null ? '?' : (ms / 1000).toFixed(2));
  const line = (r) => `| ${r.app} | ${r.run} | ${r.error ? `${r.error} | | | |` : `${sec(r.paint)} | ${r.memory == null ? '' : r.memory} | ${r.resident} | ${r.processes} | ${r.load == null ? '' : r.load}`} |`;
  const apps = [...new Set(rows.map((r) => r.app))];
  const middle = apps.map((app) => { const ok = rows.filter((r) => r.app === app && !r.error); return ok.length ? { app: `**${app}**`, run: `**middle of ${ok.length}**`, ...Object.fromEntries(['paint', 'memory', 'resident', 'processes'].map((k) => { const v = ok.map((r) => r[k]).filter((x) => x != null); return [k, v.length ? B.median(v) : null]; })), load: null } : null; }).filter(Boolean);
  return [`| app | start | first content, s | memory after ${rest} s, MB | resident, MB | processes | load before |`, '| --- | --- | --- | --- | --- | --- | --- |', ...rows.map(line), ...middle.map(line)].join('\n');
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const o = parseArgs(argv);
  if (!env.GITHUB_ACTIONS && !o.here) throw new Error('The window of the app comes to the front. Run this on GitHub (rust-builds.yml, "measure"), or add --here on a computer nobody is working at.');
  for (const a of o.apps) if (!fs.existsSync(programOf(a.file))) throw new Error(`Not there: ${a.file}`);
  const asked = [];
  const server = http.createServer((req, res) => { asked.push(req.url); res.writeHead(404).end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const rows = [];
  for (let run = 1; run <= o.runs; run++) {
    for (const a of run % 2 ? o.apps : [...o.apps].reverse()) {
      const r = await startOnce(a.file, { rest: o.rest, server: `http://127.0.0.1:${server.address().port}/` });
      rows.push({ app: a.name, run, ...r });
      console.log(JSON.stringify(rows[rows.length - 1]));
    }
  }
  await new Promise((r) => { server.closeAllConnections(); server.close(r); });
  const cpu = (os.cpus()[0] || {}).model || '';
  const text = `${table(rows, o)}\n\n${stepTable(rows)}\nParts asked for during all starts: ${asked.length}${asked.length ? ` (${[...new Set(asked)].join(', ')})` : ''}. Computer: ${cpu}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 1073741824)} GB, ${os.type()} ${os.release()}.\n`;
  console.log(`\n${text}`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (o.out) { fs.mkdirSync(path.dirname(o.out), { recursive: true }); fs.writeFileSync(o.out, JSON.stringify({ rows, asked, cpu, rest: o.rest }, null, 2)); }
  return rows.some((r) => r.error) || asked.length ? 1 : 0;
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
module.exports = { parseArgs, startOnce, table, stepTable, main };
