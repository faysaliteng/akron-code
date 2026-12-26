#!/usr/bin/env node
'use strict';
/**
 * Are the parts that pack.js made good? A web server on 127.0.0.1 stands for the GitHub release, electron/parts.js
 * fetches each one into an empty folder as on a new computer, and then it is really used: a repository with a commit,
 * a worktree and a clone, the Python packages of the Office skills, npm, a small film, an answer of every server.
 *
 *   node scripts/parts/check.js [--out release/parts] [--only git,python] [--online: Git asks github.com over https]
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const arg = (name, def = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const OUT = path.resolve(arg('out', path.join(__dirname, '..', '..', 'release', 'parts')));
const WIN = process.platform === 'win32';

/** The environment of a computer without developer tools, with these folders on PATH. */
const bare = (home, ...dirs) => ({ HOME: home, USERPROFILE: home, LANG: 'en_US.UTF-8', ...(WIN ? { SystemRoot: process.env.SystemRoot } : {}), PATH: [...dirs, ...(WIN ? [path.join(process.env.SystemRoot || '', 'System32')] : ['/usr/bin', '/bin'])].join(path.delimiter) });
const run = (cmd, args, opts) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: WIN && /\.cmd$/.test(cmd), ...opts }).trim();

function initialize(cmd, args, env) {
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, { env, shell: WIN });
    const msg = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: null, rootUri: null, capabilities: {}, initializationOptions: {} } });
    p.stdin.on('error', () => {});
    p.stdin.write(`Content-Length: ${Buffer.byteLength(msg)}\r\n\r\n${msg}`);
    let out = '';
    const end = (fn, v) => { clearTimeout(t); try { p.kill(); } catch (_) {} fn(v); };
    const t = setTimeout(() => end(no, new Error('no answer in 40 s')), 40000);
    p.stdout.on('data', (d) => { out += d; if (/"capabilities"/.test(out)) end(ok, 'answers'); });
    p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => end(no, e));
    p.on('exit', (c) => end(no, new Error(`ended with ${c}: ${out.slice(0, 300)}`)));
  });
}

const USE = {
  git: (d, t) => {
    const env = require('../../electron/paths').bundledGitEnv(d, bare(t));
    const git = (args, cwd = t) => run(path.join(d, WIN ? 'cmd/git.exe' : 'bin/git'), ['-c', 'user.name=alice', '-c', 'user.email=alice@example.invalid', ...args], { cwd, env });
    git(['init', '-q', 'r']);
    fs.writeFileSync(path.join(t, 'r', 'a.txt'), 'hi\n');
    git(['add', '.'], path.join(t, 'r')); git(['commit', '-qm', 'first'], path.join(t, 'r'));
    git(['worktree', 'add', '-q', '../lane'], path.join(t, 'r')); git(['clone', '-q', 'r', 'c']);
    if (!fs.existsSync(path.join(t, 'lane', 'a.txt')) || !fs.existsSync(path.join(t, 'c', 'a.txt'))) throw new Error('no worktree or clone');
    return `${git(['--version'])}, ${git(['lfs', 'version']).split(' ')[0]}${process.argv.includes('--online') ? `, https: ${git(['ls-remote', 'https://github.com/git/git.git', 'refs/tags/v2.0.0']).slice(0, 7)}` : ''}`;
  },
  python: (d, t) => {
    const bin = WIN ? path.join(d, 'python.exe') : path.join(d, 'bin', 'python3');
    const env = bare(t, path.dirname(bin));
    const said = run(bin, ['-c', 'import sys,ssl,sqlite3,PIL.Image,defusedxml,lxml.etree,openpyxl,pdfplumber,pptx,pypdf,pypdfium2,reportlab,pandas; print(sys.version.split()[0], "pandas", pandas.__version__, int(pandas.Series([1,2]).sum()))'], { env, cwd: t });
    run(bin, ['-m', 'venv', '--without-pip', path.join(t, 'v')], { env, cwd: t });
    if (!WIN) run(path.join(d, 'bin', 'pdfplumber'), ['--help'], { env, cwd: t });
    return `${said}, ${run(WIN ? path.join(d, 'Scripts', 'pip3.exe') : path.join(d, 'bin', 'pip3'), ['--version'], { env, cwd: t }).split(' ').slice(0, 2).join(' ')}`;
  },
  node: (d, t) => {
    const bin = WIN ? d : path.join(d, 'bin');
    const env = bare(t, bin);
    return `node ${run(path.join(bin, WIN ? 'node.exe' : 'node'), ['-p', 'process.version'], { env, cwd: t })}, npm ${run(path.join(bin, WIN ? 'npm.cmd' : 'npm'), ['--version'], { env, cwd: t })}, npx ${run(path.join(bin, WIN ? 'npx.cmd' : 'npx'), ['--version'], { env, cwd: t })}`;
  },
  ffmpeg: (d, t) => {
    const x = WIN ? '.exe' : '';
    run(path.join(d, `ffmpeg${x}`), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=1', '-pix_fmt', 'yuv420p', path.join(t, 'a.mp4')], { env: bare(t) });
    return `a film of ${run(path.join(d, `ffprobe${x}`), ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', path.join(t, 'a.mp4')], { env: bare(t) })}`;
  },
};

async function server(d, t, id, parts) {
  const reg = require('../../electron/ide/lsp-registry');
  const node = parts.dirOf('node');
  const said = [];
  for (const sid of parts.KINDS[id].servers) {
    const s = reg.findServerById(sid);
    said.push(`${sid} ${await initialize(path.join(d, 'node_modules', '.bin', s.bin + (WIN ? '.cmd' : '')), s.args, bare(t, WIN ? node : path.join(node, 'bin')))}`);
  }
  return said.join(', ');
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-parts-check-'));
  const web = http.createServer((req, res) => { const f = path.join(OUT, path.basename(decodeURIComponent(req.url))); if (!fs.existsSync(f)) { res.writeHead(404).end(); return; } res.writeHead(200, { 'content-length': fs.statSync(f).size }); fs.createReadStream(f).pipe(res); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { AUTOBOT_HOME: home, AKRON_PARTS_DIR: path.join(home, 'parts'), AKRON_PARTS_URL: `http://127.0.0.1:${web.address().port}/` });
  const parts = require('../../electron/parts');
  parts.configure({ netAllowed: () => '' });
  let bad = 0;
  try {
    const ids = arg('only') ? arg('only').split(',') : Object.keys(parts.KINDS);
    if (ids.some((id) => id.startsWith('lsp-')) && !(await parts.need('node')).ok) throw new Error('the servers need the node part');
    for (const id of ids) {
      const from = Date.now();
      const r = await parts.need(id);
      const ms = Date.now() - from;
      const t = path.join(home, `use-${id}`); fs.mkdirSync(t);
      try {
        if (!r.ok) throw new Error(r.error);
        console.log(`ok   ${id.padEnd(15)} there after ${ms} ms; ${await (USE[id] ? USE[id](r.dir, t) : server(r.dir, t, id, parts))}`);
      } catch (e) { bad++; console.log(`BAD  ${id.padEnd(15)} ${String(e.stderr || e.message).slice(0, 600)}`); }
    }
  } finally { web.closeAllConnections(); web.close(); fs.rmSync(home, { recursive: true, force: true }); }
  if (bad) process.exitCode = 1;
}
main().catch((e) => { console.error(e.message); process.exit(1); });
