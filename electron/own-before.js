'use strict';
/**
 * Packages a person added (pip install, npm install -g) to the Python or Node inside an Akron Code up to 1.8.70. That
 * version did not keep them when it was replaced (own-packages.js does since 1.8.71), and this one has no such folder.
 * So the first start reads their names out of the old app, where there still is one, and the settings card offers to
 * install them again. Nothing is loaded before somebody presses the button.
 *
 * Windows: the old app stays in its own folder. Mac: one that lies beside this one is copied from (own-packages.js). The
 * updater of 1.8.70 starts the new app and deletes the old one in the same moment, so first() runs before anything else
 * and takes what is still there; when the app was replaced by hand there is nothing to read, and the card says that.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const NAME = 'Akron Code';
const FILE = 'before.json';
const dir = () => require('./own-packages').root();
const file = () => path.join(dir(), FILE);
const names = (d) => { try { return fs.readdirSync(d); } catch (_) { return []; } };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const plain = (n) => n.toLowerCase().replace(/[-_.]+/g, '-');

// What every version up to 1.8.70 brought (scripts/python-requirements.txt), and what came along with it.
const SHIPPED = { pillow: '13.0.0', defusedxml: '0.7.1', lxml: '6.1.3', openpyxl: '3.1.5', pdfplumber: '0.11.10', 'python-pptx': '1.0.2', pypdf: '7.1.1', pypdfium2: '5.15.2', reportlab: '5.1.0', pandas: '3.1.1' };
const ALONG = /^(pip|setuptools|wheel|cffi|charset-normalizer|cryptography|et-xmlfile|numpy|pdfminer-six|pycparser|python-dateutil|six|typing-extensions|tzdata|xlsxwriter)$/;
const newer = (a, b) => { const n = (v) => v.split(/\D+/).map(Number); const [x, y] = [n(a), n(b)]; for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

/** Added Python packages: pip marks what somebody asked for (REQUESTED); in a folder that is being deleted the mark may be gone. */
function python(site) {
  const out = [];
  for (const n of names(site)) {
    const m = /^([\w.-]+?)-([^-]+)\.dist-info$/.exec(n);
    if (!m) continue;
    const name = plain(m[1]); const has = new Set(names(path.join(site, n)));
    if (SHIPPED[name] ? !newer(m[2], SHIPPED[name]) : ALONG.test(name)) continue;
    if (!has.has('REQUESTED') && has.has('METADATA') && has.has('RECORD')) continue;
    out.push({ name, version: m[2], ...(has.has('direct_url.json') ? { own: true } : {}) });
  }
  return out;
}
function node(modules) {
  const out = [];
  for (const n of names(modules)) for (const m of n.startsWith('@') ? names(path.join(modules, n)).map((x) => `${n}/${x}`) : [n]) {
    if (/^(npm|corepack|\..*)$/.test(m)) continue;
    const p = json(path.join(modules, m, 'package.json')) || {};
    let link = false; try { link = fs.lstatSync(path.join(modules, m)).isSymbolicLink(); } catch (_) {}
    out.push({ name: m, version: String(p.version || ''), ...(link || p.private ? { own: true } : {}) });
  }
  return out;
}
/** What was added to the Python and Node in an old app's "runtimes" folder. */
function look(runtimes) {
  const lib = path.join(runtimes, 'python', 'lib'); const v = names(lib).find((n) => /^python3\.\d+$/.test(n));
  return { python: python(v ? path.join(lib, v, 'site-packages') : path.join(runtimes, 'python', 'Lib', 'site-packages')), node: node(names(path.join(runtimes, 'node', 'lib')).length ? path.join(runtimes, 'node', 'lib', 'node_modules') : path.join(runtimes, 'node', 'node_modules')) };
}

/** Where an old app may lie: [{ runtimes, going: it is being deleted }]. `resources` is this app's own folder. */
function places({ resources = process.resourcesPath || '', platform = process.platform, env = process.env, home = os.homedir(), apps = ['/Applications', path.join(home, 'Applications')] } = {}) {
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles].filter(Boolean);
    return roots.map((r) => ({ runtimes: path.join(r, NAME, 'resources', 'runtimes'), going: false })).filter((p) => path.dirname(p.runtimes).toLowerCase() !== resources.toLowerCase());
  }
  const bundle = path.dirname(path.dirname(resources));
  if (platform !== 'darwin' || !bundle.endsWith('.app')) return [];
  const inside = (app, going) => ({ runtimes: path.join(app, 'Contents', 'Resources', 'runtimes'), going });
  return [inside(`${bundle}.bak`, true), ...apps.map((d) => path.join(d, `${NAME}.app`)).filter((a) => a !== bundle).map((a) => inside(a, false))];
}

const save = (r) => { fs.mkdirSync(dir(), { recursive: true }); const t = `${file()}.${process.pid}`; fs.writeFileSync(t, JSON.stringify(r)); fs.renameSync(t, file()); return r; };

/** Once in the life of a data folder, as early as possible (src-tauri/sidecar/boot.js). */
function first(o) {
  if (fs.existsSync(file())) return null;
  const r = { at: new Date().toISOString(), python: [], node: [], read: false, from: [] };
  for (const p of places(o)) {
    if (!names(path.join(p.runtimes, 'python')).length && !names(path.join(p.runtimes, 'node')).length) continue;
    const l = look(p.runtimes);
    for (const id of ['python', 'node']) for (const x of l[id]) if (!r[id].some((y) => y.name === x.name)) r[id].push(x);
    if (!p.going) { r.read = true; r.from.push(p.runtimes); }
  }
  return save(r);
}

/** An old Mac app that is whole: its packages are copied as they are, and need no second download. */
async function carry() {
  const r = json(file());
  if (!r || !r.from || !r.from.length || process.platform !== 'darwin') return;
  const own = require('./own-packages');
  for (const f of r.from) { const kept = await own.keep(path.dirname(f)); for (const id of own.IDS) if (kept[id]) r[id] = r[id].filter((x) => !kept[id].includes(x.name)); }
  save({ ...r, from: [] });
}

/**
 * For the card: { names, failed, more }, or null when there is nothing to say. `old`: this computer had the version with a
 * Python and Node inside. more: what was added to them could not be read, or not all of it.
 */
function offer({ old = false } = {}) {
  const r = json(file());
  if (!r || r.done) return null;
  const all = [...r.python, ...r.node].map((x) => x.name);
  const more = old && process.platform !== 'linux' && !r.read && !names(dir()).some((n) => n === 'python' || n === 'node');
  return all.length || more ? { names: all, failed: r.failed || [], more } : null;
}
/** One line in the status bar, the first time there is something to say and never again. */
function tellOnce(o, tell) { const r = json(file()); if (o && o.names.length && r && !r.told) { save({ ...r, told: true }); tell({ type: 'part', id: 'before', name: '', state: 'before' }); } }
function forget() { const r = json(file()); if (r) save({ at: r.at, python: [], node: [], read: true, from: [], done: true }); return { ok: true }; }

const run = (cmd, args, env) => new Promise((ok) => { cp.execFile(cmd, args, { env, cwd: path.dirname(cmd), windowsHide: true, timeout: 15 * 60000, maxBuffer: 64e6 }, (e) => ok(!e)); });
const NAMES = { python: /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, node: /^(@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i };
const VERSION = /^\d[\w.+!-]*$/;
/** Installs them again, each on its own: one that is no longer there does not stop the rest. What failed stays named in the card. */
let busy = null;
function again({ exec = run } = {}) {
  if (!busy) {
    busy = (async () => {
      const parts = require('./parts'); const win = process.platform === 'win32'; const r = json(file()); const failed = [];
      if (!r) return { ok: true, failed };
      const off = parts.off(); if (off) return { ok: false, error: off };
      for (const id of ['python', 'node']) {
        if (!r[id].length) continue;
        if (!parts.dirOf(id) && !parts.missing(id)) { failed.push(...r[id].map((x) => x.name)); continue; } // a Python of the computer's own is in use now: that one is not ours to fill
        const got = await parts.need(id); if (!got.ok) return { ok: false, error: got.error };
        const bin = win ? got.dir : path.join(got.dir, 'bin');
        const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH || ''}` };
        const npm = win ? path.join(got.dir, 'node_modules', 'npm', 'bin', 'npm-cli.js') : path.join(got.dir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
        for (const x of [...r[id]]) {
          const good = !x.own && NAMES[id].test(x.name) && (!x.version || VERSION.test(x.version));
          const done = good && (id === 'python'
            ? await exec(path.join(bin, win ? 'python.exe' : 'python3'), ['-I', '-m', 'pip', 'install', '--no-input', '--disable-pip-version-check', x.version ? `${x.name}==${x.version}` : x.name], env)
            : await exec(path.join(bin, win ? 'node.exe' : 'node'), [npm, 'install', '-g', '--no-fund', '--no-audit', ...(win ? [] : ['--prefix', got.dir]), x.version ? `${x.name}@${x.version}` : x.name], env));
          if (done) { r[id] = r[id].filter((y) => y !== x); save(r); } else failed.push(x.name);
        }
      }
      save({ ...r, failed, ...(failed.length ? {} : { done: true, read: true }) });
      return { ok: true, failed };
    })().finally(() => { busy = null; });
  }
  return busy;
}

module.exports = { first, look, places, carry, offer, tellOnce, forget, again, installing: () => Boolean(busy), SHIPPED };
