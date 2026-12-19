#!/usr/bin/env node
'use strict';
// Ships an official Node.js runtime (with npm) inside the app, at
// resources/runtimes/node — where paths.resolveNodeBinary() already looks.
//
// A new Mac or Windows PC has no Node. Without it the bundled Gemini, Kimi and
// Copilot CLIs (Node scripts), the language servers, npm installs, custom tools
// and the agent's own `npm run dev` all failed there. Akron puts this folder at
// the END of PATH for those, so a Node the user installed still wins.
//
// Download: https://nodejs.org/dist only, the archive checked against the
// release's SHASUMS256.txt. Version pinned (at least two weeks old when chosen).
//   node scripts/vendor-node.js            # host platform/arch
//   node scripts/vendor-node.js --check    # verify only
//   AKRON_NODE_TARGET=win32-x64 node scripts/vendor-node.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const VERSION = 'v22.23.5';
const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'vendor', 'runtimes', 'node');

function target() {
  const t = String(process.env.AKRON_NODE_TARGET || `${process.platform}-${process.arch}`);
  const [platform, arch] = t.split('-');
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('unsupported target ' + t);
  return { platform, arch };
}

function archiveName({ platform, arch }) {
  if (platform === 'win32') return `node-${VERSION}-win-${arch}.zip`;
  return `node-${VERSION}-${platform}-${arch}.tar.gz`;
}

function nodeBinIn(dir, platform) { return platform === 'win32' ? path.join(dir, 'node.exe') : path.join(dir, 'bin', 'node'); }
function npmCliIn(dir, platform) { return platform === 'win32' ? path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js') : path.join(dir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'); }

function ready(t = target()) {
  try {
    return fs.readFileSync(path.join(DEST, 'VERSION'), 'utf8').trim() === `${VERSION} ${t.platform}-${t.arch}`
      && fs.existsSync(nodeBinIn(DEST, t.platform)) && fs.existsSync(npmCliIn(DEST, t.platform));
  } catch (_) { return false; }
}

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'nodejs.org') return reject(new Error('refusing ' + url));
    https.get(u, { headers: { 'user-agent': 'akron-code-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).href, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function main() {
  const t = target();
  if (process.argv.includes('--check')) {
    if (!ready(t)) { console.error(`vendor/runtimes/node is not ${VERSION} ${t.platform}-${t.arch}`); process.exit(1); }
    console.log(`vendor/runtimes/node ready: ${VERSION} ${t.platform}-${t.arch}`);
    return;
  }
  if (ready(t)) { console.log(`vendor/runtimes/node already ${VERSION} ${t.platform}-${t.arch}`); return; }
  const name = archiveName(t);
  const base = `https://nodejs.org/dist/${VERSION}/`;
  console.log('Downloading ' + base + name);
  const sums = (await get(base + 'SHASUMS256.txt')).toString('utf8');
  const line = sums.split('\n').find((l) => l.trim().endsWith('  ' + name));
  if (!line) throw new Error('no checksum for ' + name);
  const want = line.trim().split(/\s+/)[0];
  const buf = await get(base + name);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== want) throw new Error(`checksum mismatch for ${name}: ${got} != ${want}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-node-'));
  try {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, buf);
    // bsdtar (macOS, Windows 10+) and GNU tar both read these archives.
    execFileSync(require('./lib/tar-bin').tarBin(), ['-xf', file, '-C', tmp], { stdio: 'inherit' });
    const top = path.join(tmp, name.replace(/\.(tar\.gz|zip)$/, ''));
    const stage = DEST + '.staging';
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    // Keep the runtime and npm; drop headers, docs and corepack.
    const keep = t.platform === 'win32'
      ? ['node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd', path.join('node_modules', 'npm'), 'LICENSE']
      : [path.join('bin', 'node'), path.join('bin', 'npm'), path.join('bin', 'npx'), path.join('lib', 'node_modules', 'npm'), 'LICENSE'];
    for (const rel of keep) {
      const from = path.join(top, rel);
      if (!fs.existsSync(from) && !isLink(from)) continue;
      fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true });
      fs.cpSync(from, path.join(stage, rel), { recursive: true, verbatimSymlinks: true });
    }
    fs.writeFileSync(path.join(stage, 'VERSION'), `${VERSION} ${t.platform}-${t.arch}\n`);
    if (!fs.existsSync(nodeBinIn(stage, t.platform)) || !fs.existsSync(npmCliIn(stage, t.platform))) throw new Error('archive did not contain node and npm');
    fs.rmSync(DEST, { recursive: true, force: true });
    fs.renameSync(stage, DEST);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (`${process.platform}-${process.arch}` === `${t.platform}-${t.arch}`) {
    const v = execFileSync(nodeBinIn(DEST, t.platform), ['--version']).toString().trim();
    if (v !== VERSION) throw new Error(`bundled node says ${v}, expected ${VERSION}`);
  }
  console.log(`vendor/runtimes/node ready: ${VERSION} ${t.platform}-${t.arch}`);
}

function isLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; } }

if (require.main === module) main().catch((e) => { console.error('vendor-node: ' + (e && e.message || e)); process.exit(1); });
module.exports = { VERSION, archiveName, target, ready, DEST };
