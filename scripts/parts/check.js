#!/usr/bin/env node
'use strict';
/**
 * Are the parts that pack.js made good? A web server on 127.0.0.1 stands for the GitHub release: the same address below
 * its host, and like GitHub it sends every request on to another address. electron/parts.js fetches each one into an
 * empty folder as on a new computer, the signature of every Mac program in it is checked, and then it is really used: a
 * repository with a commit, a worktree and a clone, the Python packages of the Office skills, npm, a small film, an
 * answer of every server.
 *
 *   node scripts/parts/check.js [--out release/parts] [--only git,python] [--online: Git asks github.com over https]
 *   node scripts/parts/check.js --app <Resources folder of a built app> [--platform darwin --arch arm64]
 *       before a release: every part is inside that app, or the release named in electron/parts.json has its file.
 *       With --out <folder>: a dry run before the upload, that folder stands for the release
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync, spawn, spawnSync } = require('child_process');

const arg = (name, def = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const OUT = path.resolve(arg('out', path.join(__dirname, '..', '..', 'release', 'parts')));
const WIN = process.platform === 'win32';

/** The environment of a computer without developer tools, with these folders on PATH. */
const bare = (home, ...dirs) => ({ HOME: home, USERPROFILE: home, LANG: 'en_US.UTF-8', ...(WIN ? { SystemRoot: process.env.SystemRoot } : {}), PATH: [...dirs, ...(WIN ? [path.join(process.env.SystemRoot || '', 'System32')] : ['/usr/bin', '/bin'])].join(path.delimiter) });
const run = (cmd, args, opts) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: WIN && /\.cmd$/.test(cmd), ...opts }).trim();

/** The folder of files as the release it is going to be: https://github.com/<release>/<file> becomes http://127.0.0.1:<port>/<release>/<file>. */
async function release(folder) {
  const { base } = require('../../electron/parts.json');
  const at = new URL(base).pathname;
  const asked = [];
  const web = http.createServer((req, res) => {
    const f = path.join(folder, path.basename(req.url));
    if (path.dirname(req.url) + '/' === at && fs.existsSync(f)) { asked.push(`${req.method} ${req.url}`); res.writeHead(302, { location: `/release-assets/${path.basename(f)}` }).end(); return; }
    if (path.dirname(req.url) !== '/release-assets' || !fs.existsSync(f)) { res.writeHead(404).end(); return; }
    const { size } = fs.statSync(f);
    const from = Number((/^bytes=(\d+)-$/.exec(req.headers.range || '') || [])[1] || 0);
    res.writeHead(from ? 206 : 200, { 'content-length': size - from, ...(from ? { 'content-range': `bytes ${from}-${size - 1}/${size}` } : {}) });
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(f, { start: from }).on('error', () => res.destroy()).pipe(res);
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${web.address().port}${at}`, asked, end() { web.closeAllConnections(); web.close(); } };
}

/** Every program and library of a part on a Mac: its signature (Apple's, or the ad hoc one a Mac asks for) must fit. */
function signatures(dir) {
  if (process.platform !== 'darwin') return '';
  const programs = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).filter((f) => {
    const h = fs.openSync(f); const b = Buffer.alloc(8);
    try { fs.readSync(h, b, 0, 8, 0); } finally { fs.closeSync(h); }
    return b.toString('hex', 0, 4) === 'cffaedfe' || (b.toString('hex', 0, 4) === 'cafebabe' && b.readUInt32BE(4) < 20); // a Java class file begins like a universal program
  });
  const half = process.arch === 'arm64' ? 'arm64' : 'x86_64'; // the Intel half of a library may be unsigned: only an Apple silicon Mac asks for a signature
  for (let i = 0; i < programs.length; i += 100) {
    const r = spawnSync('/usr/bin/codesign', ['--verify', '--strict', '-a', half, ...programs.slice(i, i + 100)], { encoding: 'utf8' });
    const wrong = r.stderr.split('\n').filter((l) => l && !(half === 'x86_64' && /not signed at all/.test(l)) && !/^In (architecture|subcomponent)/.test(l));
    if (wrong.length) throw new Error(wrong.slice(0, 5).join('\n'));
  }
  return programs.length ? `, ${programs.length} signatures good` : '';
}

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

/** Where a part lies inside a built app, [] when it does not. */
function inside(res, id, kind, key) {
  const win = key.startsWith('win32');
  const of = { git: [win ? 'runtimes/git/cmd/git.exe' : 'runtimes/git/bin/git'], python: [win ? 'runtimes/python/python.exe' : 'runtimes/python/bin/python3'], node: [win ? 'runtimes/node/node.exe' : 'runtimes/node/bin/node'], ffmpeg: [`app.asar.unpacked/node_modules/@ffmpeg-installer/${key}/ffmpeg${win ? '.exe' : ''}`] };
  const reg = require('../../electron/ide/lsp-registry');
  const files = of[id] || kind.servers.map((s) => `lsp-servers/node_modules/.bin/${reg.findServerById(s).bin}`);
  return files.every((f) => fs.existsSync(path.join(res, f))) ? files : [];
}

async function checkApp(res, key) {
  const { base, parts: made } = require('../../electron/parts.json');
  let bad = 0;
  const dry = arg('out') ? await release(OUT) : null;
  for (const [id, kind] of Object.entries(require('../../electron/parts').KINDS)) {
    const files = inside(res, id, kind, key);
    const e = made[id] && made[id][key];
    let said = files.length ? 'inside the app' : '';
    if (files.length && /^(git|python|node)$/.test(id) && key === `${process.platform}-${process.arch}`) {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-app-check-'));
      try { said += `, ${run(path.join(res, files[0]), ['--version'], { env: bare(home), cwd: home })}`; } catch (x) { said = ''; } finally { fs.rmSync(home, { recursive: true, force: true }); }
    } else if (!files.length && e) {
      const r = await fetch((dry ? dry.base : base) + e.file, { method: 'HEAD' }).catch((x) => ({ status: x.message, headers: new Headers() }));
      const size = Number(r.headers.get('content-length'));
      if (r.status === 200 && size === e.size) said = `fetched when needed: ${e.file}`; else console.log(`     ${base}${e.file}: ${r.status}, ${size} of ${e.size} bytes`);
    }
    if (!said) bad++;
    console.log(`${said ? 'ok  ' : 'BAD '} ${id.padEnd(15)} ${said || 'neither inside the app nor in the release'}`);
  }
  if (dry) dry.end();
  if (bad) process.exitCode = 1;
}

async function main() {
  if (arg('app')) return checkApp(path.resolve(arg('app')), `${arg('platform', process.platform)}-${arg('arch', process.arch)}`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-parts-check-'));
  const web = await release(OUT);
  Object.assign(process.env, { AUTOBOT_HOME: home, AKRON_PARTS_DIR: path.join(home, 'parts'), AKRON_PARTS_URL: web.base });
  const parts = require('../../electron/parts');
  parts.configure({ netAllowed: () => '' });
  let bad = 0;
  try {
    const { parts: made } = require('../../electron/parts.json'); // a kind without a file for this computer lies inside the app (the speech engine)
    const ids = arg('only') ? arg('only').split(',') : Object.keys(parts.KINDS).filter((id) => made[id] && made[id][`${process.platform}-${process.arch}`]);
    if (ids.some((id) => id.startsWith('lsp-')) && !(await parts.need('node')).ok) throw new Error('the servers need the node part');
    for (const id of ids) {
      const from = Date.now();
      const r = await parts.need(id);
      const ms = Date.now() - from;
      const t = path.join(home, `use-${id}`); fs.mkdirSync(t);
      try {
        if (!r.ok) throw new Error(r.error);
        console.log(`ok   ${id.padEnd(15)} there after ${ms} ms${signatures(r.dir)}; ${await (USE[id] ? USE[id](r.dir, t) : server(r.dir, t, id, parts))}`);
      } catch (e) { bad++; console.log(`BAD  ${id.padEnd(15)} ${String(e.stderr || e.message).slice(0, 600)}`); }
    }
    console.log(`asked for:\n${web.asked.map((x) => `     ${x}`).join('\n')}`);
  } finally { web.end(); fs.rmSync(home, { recursive: true, force: true }); }
  if (bad) process.exitCode = 1;
}
main().catch((e) => { console.error(e.message); process.exit(1); });
