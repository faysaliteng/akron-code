#!/usr/bin/env node
'use strict';
// Start time and memory at rest of finished apps, side by side (.github/workflows/measure-mac.yml, started by hand).
//   node scripts/perf/packaged-start.js small="release-small/mac-arm64/Akron Code.app" full="…" [--runs 3] [--rest 60] [--out file]
// Every start gets an empty throwaway home, so what opens is the sign-in screen; nobody signs in. The app measures itself
// (electron/perf-probe.js) and quits:
//   window   from the start of the program to the first window being ready, and to its first real content on the screen;
//   memory   resident memory of all the app's processes together, `rest` seconds after that. Pages that processes share
//            are counted once for each of them, so the sum is higher than what the computer gives up.
// The apps take turns, so that a slower minute of the computer meets both. A server on 127.0.0.1 stands for the parts
// (electron/parts.js) and counts what is asked for: nothing should be.
// The app's window comes to the front. On a computer somebody sits at it refuses to run unless it is told --here.
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const B = require('./budgets');
const { sealedEnv } = require('../../test/helpers/sealed-env');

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
  const [name] = fs.readdirSync(dir);
  return path.join(dir, name);
}

const mb = (n) => (Number.isFinite(n) ? Math.round(n) : null);
/** One start: { ready, paint, memory, processes, load } or { error }. It always ends: the app quits, or it is ended. */
async function startOnce(file, { rest, server = '', limitMs = 120000 }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-start-')));
  const env = sealedEnv(process.env, { root, realHome: os.homedir() });
  for (const k of ['AKRON_TEST', 'AKRON_PARTS_LIST', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[k];
  Object.assign(env, { AKRON_NO_DIALOG: '1', AKRON_PERF_SEALED: '1', AKRON_PERF_PROBE: '1', AKRON_PERF_USERDATA: path.join(root, 'profile'), AKRON_PERF_SETTLE_MS: String(rest * 1000), AKRON_PERF_TIMEOUT_MS: String(rest * 1000 + limitMs), ...(server ? { AKRON_PARTS_URL: server } : {}) });
  const load = os.loadavg()[0];
  const at = Date.now();
  const child = spawn(programOf(file), [], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = ''; let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  const end = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} };
  const timer = setTimeout(end, rest * 1000 + limitMs + 15000);
  const code = await new Promise((r) => { child.on('exit', (c, s) => r(s || c)); child.on('error', (e) => { err += e.message; r('not started'); }); });
  clearTimeout(timer);
  await new Promise((r) => setTimeout(r, 300));
  if (child.pid) end();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const probe = B.parseProbeOutput(out);
  if (!probe || probe.error) return { error: (probe && probe.error) || `no answer (${code})`, tail: err.split('\n').slice(-8).join('\n') };
  const m = B.metricsFromProbe(probe, { spawnedAt: at });
  const rested = (probe.memory && probe.memory.afterStart) || {};
  const others = ((probe.memory && probe.memory.afterStartDetail) || {}).children || [];
  return { ready: m['coldStart.readyToShowMs'], paint: m['coldStart.firstPaintMs'], memory: mb((rested.totalMb || 0) + others.reduce((n, c) => n + (c.mb || 0), 0)), processes: (rested.processes || []).length + others.length, load: Math.round(load * 10) / 10 };
}

/** The table for people: every start and the middle one of each app. */
function table(rows, { rest }) {
  const sec = (ms) => (ms == null ? '?' : (ms / 1000).toFixed(2));
  const line = (r) => `| ${r.app} | ${r.run} | ${r.error ? `${r.error} | | | |` : `${sec(r.ready)} | ${sec(r.paint)} | ${r.memory} | ${r.processes} | ${r.load == null ? '' : r.load}`} |`;
  const apps = [...new Set(rows.map((r) => r.app))];
  const middle = apps.map((app) => { const ok = rows.filter((r) => r.app === app && !r.error); return ok.length ? { app: `**${app}**`, run: `**middle of ${ok.length}**`, ...Object.fromEntries(['ready', 'paint', 'memory', 'processes'].map((k) => [k, B.median(ok.map((r) => r[k]).filter((v) => v != null))])), load: null } : null; }).filter(Boolean);
  return [`| app | start | window ready, s | first content, s | memory after ${rest} s, MB | processes | load before |`, '| --- | --- | --- | --- | --- | --- | --- |', ...rows.map(line), ...middle.map(line)].join('\n');
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const o = parseArgs(argv);
  if (!env.GITHUB_ACTIONS && !o.here) throw new Error('The window of the app comes to the front. Run this on GitHub (measure-mac.yml), or add --here on a computer nobody is working at.');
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
  const text = `${table(rows, o)}\n\nParts asked for during all starts: ${asked.length}${asked.length ? ` (${[...new Set(asked)].join(', ')})` : ''}. Computer: ${cpu}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 1073741824)} GB, ${os.type()} ${os.release()}.\n`;
  console.log(`\n${text}`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (o.out) { fs.mkdirSync(path.dirname(o.out), { recursive: true }); fs.writeFileSync(o.out, JSON.stringify({ rows, asked, cpu, rest: o.rest }, null, 2)); }
  return rows.some((r) => r.error) || asked.length ? 1 : 0;
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
module.exports = { parseArgs, startOnce, table, main };
