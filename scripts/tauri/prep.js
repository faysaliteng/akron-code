#!/usr/bin/env node
'use strict';
// Prepares the Tauri build (docs/RUST-PORT.md):
//  1. bundles electron/preload.js with the WebView half of the bridge into src-tauri/gen/preload.js;
//  2. puts the Node that runs the back end where Tauri expects its sidecar (src-tauri/binaries/akron-node-<triple>);
//  3. with --release: stages what package.json "build" lists (scripts/tauri/stage.js) in .tauri-stage, with the protected
//     licence files in place of the plain ones, adds the licences of all open-source parts (scripts/licenses.js), and seals
//     the app part (scripts/tauri/seal.js).
// Usage: node scripts/tauri/prep.js [--release] [--node <path>]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const TAURI = path.join(ROOT, 'src-tauri');
const args = process.argv.slice(2);
const release = args.includes('--release');
const nodeArg = (() => { const i = args.indexOf('--node'); return i >= 0 ? args[i + 1] : ''; })();

function targetTriple() {
  if (process.env.TAURI_ENV_TARGET_TRIPLE) return process.env.TAURI_ENV_TARGET_TRIPLE;
  try { return execFileSync('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' }).trim(); } catch (_) {}
  const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  return (out.match(/host:\s*(\S+)/) || [])[1];
}

function bundlePreload() {
  const outfile = path.join(TAURI, 'gen', 'preload.js');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  require('./page-bundle').bundle(outfile, { minify: release });
  console.log('preload bundle:', path.relative(ROOT, outfile), fs.statSync(outfile).size, 'bytes');
}

// The sidecar Node: --node, else AKRON_SIDECAR_NODE, else the vendored runtime (scripts/vendor-node.js), else this Node.
function placeNode() {
  const triple = targetTriple();
  const ext = triple.includes('windows') ? '.exe' : '';
  const dest = path.join(TAURI, 'binaries', `akron-node-${triple}${ext}`);
  const vendored = path.join(ROOT, 'vendor', 'runtimes', 'node', ...(ext ? ['node.exe'] : ['bin', 'node']));
  const src = nodeArg || process.env.AKRON_SIDECAR_NODE || (fs.existsSync(vendored) ? vendored : process.execPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.rmSync(dest, { force: true }); } catch (_) {}
  if (release) fs.copyFileSync(src, dest); else fs.symlinkSync(src, dest);
  fs.chmodSync(dest, 0o755);
  // Node's own list of internal names (22 MB) is of no use in the app. The system's `strip -x` keeps the names that native
  // modules look for; the changed program needs a new signature, and it has to start before it goes on.
  if (release && process.platform === 'darwin') {
    execFileSync('/usr/bin/strip', ['-x', dest], { stdio: 'ignore' });
    execFileSync('/usr/bin/codesign', ['-f', '-s', '-', '--options', 'runtime', '--entitlements', path.join(TAURI, 'entitlements.mac.plist'), dest], { stdio: 'ignore' });
    const probe = "const fs=require('fs');process.dlopen({exports:{}},process.argv[1]);console.log('loads')";
    const addon = path.join(ROOT, 'node_modules', 'node-pty', 'prebuilds', `darwin-${process.arch}`, 'pty.node');
    const runsHere = triple.startsWith(process.arch === 'arm64' ? 'aarch64' : 'x86_64');
    if (runsHere && fs.existsSync(addon) && execFileSync(dest, ['-e', probe, addon], { encoding: 'utf8' }).trim() !== 'loads') throw new Error('Node does not load native modules after strip');
  }
  console.log(`sidecar node (${release ? 'copy' : 'link'}):`, path.relative(ROOT, dest), '<-', src, execFileSync(src, ['-v'], { encoding: 'utf8' }).trim());
}

const RUNTIMES = { node: ['node.exe', 'bin/node'], git: ['cmd/git.exe', 'bin/git'], python: ['python.exe', 'bin/python3'] };

/** The app and its resources as package.json "build" lists them (scripts/tauri/stage.js), then the seal over the app. */
async function stage() {
  console.log(`SwoopDive's helper: ${require('./helper-ready')(ROOT) || 'made where the app runs'}`);
  const { appFiles, resourceFiles, put, withoutParts } = require('./stage');
  const STAGE = path.join(ROOT, '.tauri-stage');
  const triple = targetTriple();
  const arch = /^(aarch64|arm64)/.test(triple) ? 'arm64' : 'x64';
  const build = await withoutParts(ROOT, require('../../package.json').build, process.platform, arch);
  fs.rmSync(STAGE, { recursive: true, force: true });
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first');
  // The licence gate ships protected, exactly as in the Electron build.
  for (const f of ['license.js', 'license-guard.js']) if (!fs.existsSync(path.join(ROOT, 'build', 'protected', 'electron', f))) throw new Error(`build/protected/electron/${f} is missing: run \`npm run build\` (scripts/protect-license.js)`);
  // Files of the browser extension that git does not keep; without them its speech recognition is silently missing.
  if (!fs.existsSync(path.join(ROOT, 'resources', 'akron-browser-bot', 'offscreen', 'transformers.min.js'))) execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-ext-wasm.js')], { stdio: 'inherit' });
  if (!fs.existsSync(path.join(ROOT, 'resources', 'akron-browser-bot', 'offscreen', 'transformers.min.js'))) throw new Error('resources/akron-browser-bot/offscreen/transformers.min.js is missing (scripts/sync-ext-wasm.js)');
  const app = path.join(STAGE, 'app'), res = path.join(STAGE, 'res');
  const list = appFiles(ROOT, build);
  // sidecar/drive.js lets a script run the app, and ran.js writes down what ran: only in test builds (--drive, with the cargo feature of that name).
  const drive = process.argv.includes('--drive');
  for (const d of ['sidecar', 'bridge']) list.push(...require('./stage').folder(ROOT, { from: `src-tauri/${d}`, to: `src-tauri/${d}` }).filter((f) => drive || !/sidecar\/(?:drive|ran)\.js$/.test(f.to)));
  // The back end's Rust parts (scripts/tauri/native.js). package.json keeps them out of the Electron package.
  const native = require('../../electron/native').FILE;
  if (!fs.existsSync(native)) require('./native').build();
  list.push({ from: native, to: 'electron/native/akron-native.node' });
  const bytes = put(list, app);
  const beside = resourceFiles(ROOT, build);
  const more = put(beside, res);
  // A package carries tools for its own platform only (scripts/harden-fuses.js has the same check for Electron).
  for (const [id, rel] of Object.entries(RUNTIMES)) {
    const dir = path.join(res, 'runtimes', id);
    if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, rel[process.platform === 'win32' ? 0 : 1]))) throw new Error(`vendor/runtimes/${id} was made for another platform`);
  }
  const speech = require('../speech-engine');
  if (!require('../parts/before-pack').coveredFor(`${process.platform}-${arch}`).includes('speech')) await speech.put({ to: path.join(res, 'speech-engine'), platform: process.platform, arch });
  require('../licenses').write({ to: path.join(res, 'licenses'), stage: STAGE }); // for the files as they lie here now
  if (process.platform === 'darwin') {
    // Every program and library in the package runs on the oldest macOS we promise (src-tauri/src/older.rs).
    const late = [STAGE, path.join(TAURI, 'binaries')].flatMap((d) => require('../vendor-python').tooNew(d, '13.3'));
    if (late.length) throw new Error(`${late.length} files need a newer macOS than 13.3: ${late.slice(0, 5).map((x) => x.join(' ')).join(', ')}`);
    execFileSync('codesign', ['--force', '--options', 'runtime', '--timestamp=none', '--sign', process.env.APPLE_SIGNING_IDENTITY || '-', path.join(app, 'electron', 'native', 'akron-native.node')], { stdio: 'ignore' });
    // Tauri signs the bundle; plain program files in Resources are signed one by one before, as harden-fuses.js does.
    const sign = process.env.APPLE_SIGNING_IDENTITY || '-';
    speech.sign(res, sign);
    const helper = path.join(res, 'computer-helper', 'akron-computer-helper');
    if (fs.existsSync(helper)) execFileSync('codesign', ['--force', '--sign', sign, helper], { stdio: 'ignore' });
  }
  require('./native').loads(path.join(app, 'electron', 'native', 'akron-native.node')); // the packed copy, with its last signature
  // The back end as V8 has compiled it; before the seal, which covers it. Only where the Node that ships runs on this computer.
  const node = path.join(TAURI, 'binaries', `akron-node-${triple}${process.platform === 'win32' ? '.exe' : ''}`);
  if (arch === process.arch) {
    const before = require('./seal').list(app);
    const made = await require('./code-cache').make(app, node);
    const other = require('./seal').list(app).split('\n').filter((l) => l && !l.endsWith('  code.cache') && !before.includes(`${l}\n`));
    if (other.length) throw new Error(`starting the back end once changed the app: ${other.map((l) => l.slice(66)).join(', ').slice(0, 500)}`);
    console.log(`code cache: ${made.files} files, ${(made.bytes / 1e6).toFixed(1)} MB`);
  } else console.log(`code cache: none (${arch} on ${process.arch})`);
  const seal = require('./seal').write(app, path.join(res, 'app.seal'), path.join(TAURI, 'gen', 'seal.txt'));
  const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
  console.log(`staged: app ${list.length} files ${mb(bytes)}, beside it ${beside.length} files ${mb(more)}, seal ${seal.digest.slice(0, 12)} over ${seal.files} files`);
}

bundlePreload();
placeNode();
if (release) stage().catch((e) => { console.error(`[tauri:prep] ${e.stack || e}`); process.exit(1); });
