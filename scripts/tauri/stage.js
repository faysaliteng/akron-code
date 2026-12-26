'use strict';
// What the Tauri build packs, taken from the same place as the Electron build: package.json "build" ("files",
// "extraResources" and the platform's own "extraResources"). A file added there for one build is in the other one too;
// nothing is listed here a second time. The rules of electron-builder that decide what of a folder is taken
// (app-builder-lib/out/fileMatcher.js and util/NodeModuleCopyHelper.js) are repeated below.
//
// Layout (docs/RUST-PORT.md): <stage>/app  -> <Resources>/app   what app.asar holds
//                             <stage>/res  -> <Resources>       what lies beside app.asar (process.resourcesPath)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Minimatch } = require('minimatch');

const NAMES = '.git,.hg,.svn,CVS,RCS,SCCS,__pycache__,.DS_Store,thumbs.db,.gitignore,.gitkeep,.gitattributes,.npmignore,.idea,.vs,.flowconfig,.jshintrc,.eslintrc,.circleci,.yarn-integrity,.yarn-metadata.json,yarn-error.log,yarn.lock,package-lock.json,npm-debug.log,pnpm-lock.yaml,bun.lock,bun.lockb,appveyor.yml,.travis.yml,circle.yml,.nyc_output,.husky,.github,electron-builder.env';
const EXTS = 'iml,hprof,orig,pyc,pyo,rbc,swp,csproj,sln,suo,xproj,cc,d.ts,mk,a,o,obj,forge-meta,pdb';
const DEFAULTS = [`!**/*.{${EXTS}}`, '!**/._*', `!**/{${NAMES}}`];
// Left out of the top folder of every npm package.
const MODULE_TOP = new Set(['CHANGELOG.md', 'ChangeLog', 'changelog.md', 'Changelog.md', 'Changelog', 'binding.gyp', '.npmignore', '.jshintrc', 'karma.conf.js', '.coveralls.yml', 'README.md', 'readme.markdown', 'README', 'readme.md', 'Readme.md', 'Readme', 'readme', 'test', 'tests', '__tests__', 'powered-test', 'example', 'examples', '.bin']);

// Left out at every depth of an npm package, folders with all that is in them.
const MODULE_ANY = new Set(['CHANGELOG.md', 'ChangeLog', 'changelog.md', 'Changelog.md', 'Changelog', 'binding.gyp', 'node_gyp_bins', ...NAMES.split(',')]);
/** npm brings a package for musl beside the one for glibc; the Node that ships is made for glibc and never loads it. */
const forMusl = (dir, platform) => platform === 'linux' && /-(linux)?musl/.test(path.basename(dir));
/** What building a native package leaves behind, and programs for Windows elsewhere (NodeModuleCopyHelper.js, appFileCopier.js). */
function leftover(rel, platform) {
  const [name, dir = ''] = rel.split('/').reverse();
  if (platform !== 'win32' && /\.(exe|dll)$/.test(name)) return true;
  if (dir === 'build' && (/^(gyp-mac-tool|Makefile)$/.test(name) || /\.(mk|gypi|Makefile)$/.test(name))) return true;
  return dir === 'Release' && (name === '.deps' || name === 'obj.target');
}

const posix = (p) => p.split(path.sep).join('/');

/** The last pattern that fits decides, as in electron-builder. `whole` = nothing named means everything. Pure. */
function matcher(patterns, whole = false) {
  const list = [];
  for (const raw of patterns) {
    const no = raw.startsWith('!');
    const p = (no ? raw.slice(1) : raw).replace(/^\.\//, '');
    list.push({ no, m: new Minimatch(p, { dot: true }) });
    if (!/[*?{]/.test(p)) list.push({ no, m: new Minimatch(`${p}/**`, { dot: true }) }); // a folder by name means all that is in it
  }
  const start = whole && !list.some((x) => !x.no);
  return (rel) => { let yes = start; for (const x of list) if (x.m.match(rel)) yes = !x.no; return yes; };
}

function walk(dir, visit, rel = '') {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, r);
    const st = e.isSymbolicLink() ? (() => { try { return fs.statSync(full); } catch (_) { return null; } })() : e;
    if (!st) continue;
    if (visit(r, full, st.isDirectory(), e.isSymbolicLink()) !== false && st.isDirectory() && !e.isSymbolicLink()) walk(dir, visit, r);
  }
}

/** The production dependency tree as npm resolves it (Electron and the build tools stay out). */
function prodModules(root) {
  // With a link in place of node_modules npm takes everything behind it for wanted: the build tools would be packed too.
  if (fs.lstatSync(path.join(root, 'node_modules')).isSymbolicLink()) throw new Error('node_modules is a link here: run "npm ci" in this folder before packing');
  const args = ['ls', '--omit=dev', '--all', '--parseable'];
  let out;
  try { out = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' }); } catch (e) { out = String(e.stdout || ''); }
  // A folder node_modules inside node_modules is a stray copy (npm calls it extraneous, Node never looks there).
  const at = `${path.sep}node_modules${path.sep}`;
  return [...new Set(out.split(/\r?\n/).filter((l) => l && l !== root && l.includes(at) && !`${l}${path.sep}`.includes(`${at}node_modules${path.sep}`)))];
}

/** Every file of the app part: [{ from, to }], `to` relative to <stage>/app. */
function appFiles(root, build, platform = process.platform) {
  const out = new Map();
  const files = build.files || [];
  const patterns = [...files.filter((f) => typeof f === 'string'), ...DEFAULTS];
  const take = matcher(patterns);
  const tops = new Set(files.filter((f) => typeof f === 'string' && !f.startsWith('!')).map((f) => f.split('/')[0]));
  for (const top of tops) {
    const full = path.join(root, top);
    if (!fs.existsSync(full)) continue;
    if (!fs.statSync(full).isDirectory()) { if (take(top)) out.set(top, full); continue; }
    walk(root, (rel, f, dir) => { if (dir) return !/(^|\/)node_modules$/.test(rel); if (take(rel)) out.set(rel, f); return true; }, top);
  }
  // node_modules: everything of a production package that no "!" pattern takes out.
  const bans = matcher([...files.filter((f) => typeof f === 'string' && f.startsWith('!')), ...DEFAULTS], true);
  const modules = prodModules(root);
  if (!modules.length) throw new Error('npm names no production packages: run `npm ci` first');
  for (const dir of modules) {
    if (!fs.existsSync(dir) || forMusl(dir, platform)) continue; // an optional package of another platform
    const base = posix(path.relative(root, dir));
    walk(dir, (rel, f, isDir) => {
      const name = rel.split('/').pop();
      if (!rel.includes('/') && MODULE_TOP.has(name)) return false;
      if (MODULE_ANY.has(name) || leftover(rel, platform)) return false;
      if (isDir) return name !== 'node_modules'; // nested packages are entries of their own
      if (bans(`${base}/${rel}`)) out.set(`${base}/${rel}`, f);
      return true;
    });
  }
  for (const f of files.filter((x) => x && typeof x === 'object')) for (const x of folder(root, f)) out.set(x.to, x.from);
  return [...out].map(([to, from]) => ({ from, to }));
}

/** { from, to, filter } of electron-builder: a file, or the files of a folder that the filter takes. */
function folder(root, { from, to = '', filter }) {
  const src = path.join(root, from);
  if (!fs.existsSync(src)) return [];
  if (!fs.statSync(src).isDirectory()) return [{ from: src, to: posix(to || path.basename(from)) }];
  const take = matcher([...[].concat(filter || []), ...DEFAULTS], true);
  const out = [];
  walk(src, (rel, f, dir, link) => { if ((!dir || link) && take(rel)) out.push({ from: f, to: posix(path.posix.join(to || '.', rel)), link }); return true; });
  return out;
}

const NAMED = { darwin: 'mac', win32: 'win', linux: 'linux' };
/** Every file that lies beside the app part: [{ from, to }], `to` relative to the resources folder. */
function resourceFiles(root, build, platform = process.platform) {
  const own = build[NAMED[platform]] || {};
  return [...(build.extraResources || []), ...(own.extraResources || [])].flatMap((r) => folder(root, typeof r === 'string' ? { from: r, to: r } : r));
}

function put(list, dest) {
  let bytes = 0;
  const made = new Set();
  for (const { from, to, link } of list) {
    const target = path.join(dest, to);
    const dir = path.dirname(target);
    if (!made.has(dir)) { fs.mkdirSync(dir, { recursive: true }); made.add(dir); }
    if (link) { try { fs.unlinkSync(target); } catch (_) {} fs.symlinkSync(fs.readlinkSync(from), target); continue; }
    fs.copyFileSync(from, target, fs.constants.COPYFILE_FICLONE);
    const st = fs.statSync(from);
    fs.chmodSync(target, st.mode & 0o100 ? 0o755 : 0o644); // an installed package belongs to root: what its owner may read and run, everyone must (ffprobe comes as 0744)
    bytes += st.size;
  }
  return bytes;
}

/**
 * The "build" of package.json without the parts that are fetched when needed: electron-builder's own beforePack hook
 * decides that (scripts/parts/before-pack.js, `without()`), so both builds leave out the same things.
 * AKRON_PARTS_INSIDE=1 packs everything, here as there.
 * The pages (dist/) stay out as well: Tauri builds them into the program (frontendDist in tauri.conf.json) and serves
 * them only from there, the speech engine for the window too. Beside the program they would be a second copy.
 */
async function withoutParts(root, build, platform = process.platform, arch = process.arch) {
  const config = JSON.parse(JSON.stringify(build));
  const own = config[NAMED[platform]] || {};
  const at = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'].indexOf(arch); // electron-builder's numbers
  await require('../parts/before-pack')({ packager: { config, platformSpecificBuildOptions: own }, electronPlatformName: platform, arch: at }, { root });
  config.files.push('!dist/**');
  return config;
}

module.exports = { matcher, folder, appFiles, resourceFiles, prodModules, put, walk, withoutParts };
