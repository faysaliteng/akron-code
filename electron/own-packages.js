'use strict';
/**
 * What a person added to a Python or a Node of ours with `pip install` or `npm install -g`. It lies among the packages
 * that were shipped, and the next version replaces the whole folder. On a Mac keep() copies it out of the app before the
 * app is replaced (into <data folder>/parts/added). An Akron Code that has no Python and Node inside and fetches them when
 * they are needed (parts.js) puts it into those, and takes it along to every newer one.
 *
 * What was shipped is known from the app's seal (it names every file) or, in a fetched part, from .akron-shipped.
 * Windows and Linux: nothing is done here yet, their apps carry both as before.
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const IDS = ['python', 'node'];
const root = () => path.join(process.env.AKRON_PARTS_DIR || path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'parts'), 'added');
const names = async (dir) => { try { return await fsp.readdir(dir); } catch (_) { return []; } };
const plain = (info) => info.replace(/-[^-]+\.dist-info$/, '').toLowerCase().replace(/[-_.]+/g, '-');
const inIt = (rel) => Boolean(rel) && !path.isAbsolute(rel) && !/^\.\.([\\/]|$)/.test(rel);

/** 'lib/python3.12/site-packages' of the Python in `prefix`, or ''. */
async function siteOf(prefix) {
  const v = (await names(path.join(prefix, 'lib'))).find((n) => /^python3\.\d+$/.test(n));
  return v ? path.join('lib', v, 'site-packages') : '';
}

/** The packages of a Python or Node: [{ name, id }], id being what a new version of the same package changes. */
async function all(prefix, id) {
  if (id === 'python') {
    const site = await siteOf(prefix);
    return site ? (await names(path.join(prefix, site))).filter((n) => n.endsWith('.dist-info')).map((n) => ({ name: plain(n), id: n })) : [];
  }
  const dir = path.join(prefix, 'lib', 'node_modules');
  const list = [];
  for (const n of await names(dir)) for (const m of n.startsWith('@') ? (await names(path.join(dir, n))).map((x) => `${n}/${x}`) : [n]) list.push({ name: m, id: m });
  return list.filter((m) => !/^(npm|corepack|\..*)$/.test(m.name));
}

/** A fetched part: writes down what came with it. */
const note = async (prefix, id) => fsp.writeFile(path.join(prefix, '.akron-shipped'), JSON.stringify((await all(prefix, id)).map((p) => p.id)));
async function noted(prefix) { try { return new Set(JSON.parse(await fsp.readFile(path.join(prefix, '.akron-shipped'), 'utf8'))); } catch (_) { return null; } }

/** The files of a Python package, relative to `prefix`, as pip wrote them down. */
async function filesOf(prefix, site, info) {
  const text = await fsp.readFile(path.join(prefix, site, info, 'RECORD'), 'utf8').catch(() => '');
  return text.split(/\r?\n/).filter(Boolean).map((l) => (l[0] === '"' ? l.slice(1, l.indexOf('",')).replace(/""/g, '"') : l.split(',')[0]))
    .map((f) => path.normalize(path.join(site, f))).filter((f) => inIt(f) && !/(^|[\\/])__pycache__[\\/]/.test(f));
}

const one = async (from, to) => { await fsp.mkdir(path.dirname(to), { recursive: true }); await fsp.cp(from, to, { recursive: true, force: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE }); };

/** pip writes the address of its Python into the first lines of a command: it gets the new one. */
async function readdress(file, from, to) {
  const buf = await fsp.readFile(file).catch(() => null);
  if (!buf || buf[0] !== 35 || buf[1] !== 33) return;
  const end = Math.min(buf.length, 2048);
  const head = buf.subarray(0, end).toString('latin1');
  const old = Buffer.from(from).toString('latin1');
  if (head.includes(old)) await fsp.writeFile(file, Buffer.concat([Buffer.from(head.split(old).join(Buffer.from(to).toString('latin1')), 'latin1'), buf.subarray(end)]));
}

/**
 * Copies what a person added in `from` to `to`; shipped is a Set of what they did not add. address: where `to` will lie
 * when it is in use. A package that `to` has in another version is replaced. Returns the names. A Python of another
 * 3.x takes nothing: a compiled package fits only the one it was made for.
 */
async function carry(from, to, id, shipped, address) {
  const real = await fsp.realpath(from).catch(() => '');
  if (!real) return [];
  const added = (await all(from, id)).filter((p) => !shipped.has(p.id));
  if (!added.length) return [];
  if (id === 'node') {
    for (const p of added) {
      const rel = path.join('lib', 'node_modules', p.name);
      await fsp.rm(path.join(to, rel), { recursive: true, force: true });
      await one(path.join(from, rel), path.join(to, rel));
      for (const b of await names(path.join(from, 'bin'))) {
        const link = await fsp.readlink(path.join(from, 'bin', b)).catch(() => '');
        if (!link || !path.join('bin', link).startsWith(rel + path.sep)) continue;
        await fsp.mkdir(path.join(to, 'bin'), { recursive: true });
        await fsp.rm(path.join(to, 'bin', b), { force: true });
        await fsp.symlink(link, path.join(to, 'bin', b));
      }
    }
    return added.map((p) => p.name);
  }
  const site = await siteOf(from);
  const there = await siteOf(to);
  if (there && there !== site) return [];
  const have = await all(to, id);
  for (const p of added) {
    for (const h of have.filter((x) => x.name === p.name)) {
      for (const f of await filesOf(to, there, h.id)) await fsp.rm(path.join(to, f), { force: true });
      await fsp.rm(path.join(to, there, h.id), { recursive: true, force: true });
    }
    for (const f of await filesOf(from, site, p.id)) {
      if (!fs.existsSync(path.join(from, f))) continue;
      await one(path.join(from, f), path.join(to, f));
      if (path.dirname(f) === 'bin') for (const a of new Set([from, real])) await readdress(path.join(to, f), a, address);
    }
  }
  return added.map((p) => p.name);
}

/** What the seal of a Mac app names of a Python or Node inside it. */
async function sealed(contents) {
  const text = await fsp.readFile(path.join(contents, '_CodeSignature', 'CodeResources'), 'utf8').catch(() => '');
  const find = (re) => new Set([...text.matchAll(re)].map((m) => m[1]));
  return { python: find(/runtimes\/python\/lib\/python3\.\d+\/site-packages\/([^/<]+\.dist-info)\/RECORD</g), node: find(/runtimes\/node\/lib\/node_modules\/((?:@[^/<]+\/)?[^/<]+)\/package\.json</g) };
}

/** Before the app is replaced (an update), and once after a start (a Mac app can be replaced by hand). Never throws. */
async function keep(resources = process.resourcesPath) {
  const kept = {};
  if (WIN || process.platform !== 'darwin' || !resources) return kept;
  let seal = null;
  for (const id of IDS) {
    const from = path.join(resources, 'runtimes', id);
    try {
      if (!(await all(from, id)).length) continue;
      seal = seal || await sealed(path.dirname(resources));
      if (id === 'python' && !seal.python.size) continue; // no seal to compare with: nothing can be told apart
      const fresh = path.join(root(), `.new-${process.pid}-${id}`);
      await fsp.rm(fresh, { recursive: true, force: true });
      const address = path.join(path.dirname(root()), id, 'current');
      await carry(path.join(root(), id), fresh, id, new Set(), address); // kept earlier, and not in use yet
      const done = await carry(from, fresh, id, seal[id], address);
      if (!done.length) { await fsp.rm(fresh, { recursive: true, force: true }); continue; }
      await fsp.rm(path.join(root(), id), { recursive: true, force: true });
      await fsp.rename(fresh, path.join(root(), id));
      kept[id] = done;
    } catch (e) { console.error(`own packages (${id}) were not kept:`, String(e && e.message).slice(0, 200)); }
  }
  return kept;
}

module.exports = { IDS, keep, carry, note, noted, all, root };
