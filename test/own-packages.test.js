'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Packages a person installed with pip or npm -g into the Python and Node inside the Mac app: an update replaces the
// whole app, so they are copied to the data folder first (electron/own-packages.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const own = require('../electron/own-packages');
const onlyMac = { skip: process.platform !== 'darwin' && 'only the Mac app' };
const SITE = 'lib/python3.12/site-packages';
const dirs = [];
const temp = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `akron-${n}-`)); dirs.push(d); return d; };
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const wheel = (name, version, address) => ({
  [`${SITE}/${name}/__init__.py`]: version,
  [`bin/${name}`]: `#!/bin/sh\n'''exec' "${address}/bin/python3.12" "$0" "$@"\n' '''\n`,
  [`${SITE}/${name}-${version}.dist-info/RECORD`]: `${name}/__init__.py,sha256=x,1\n../../../bin/${name},,\n"${name}-${version}.dist-info/RECORD",,\n`,
});

test.beforeEach(() => { process.env.AKRON_PARTS_DIR = path.join(temp('data'), 'parts'); });
test.after(() => { delete process.env.AKRON_PARTS_DIR; for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function app() {
  const contents = path.join(temp('app'), 'Akron Code.app', 'Contents');
  const res = path.join(contents, 'Resources');
  const py = path.join(res, 'runtimes', 'python');
  write(py, wheel('pandas', '3', py));
  write(path.join(res, 'runtimes', 'node'), { 'lib/node_modules/npm/package.json': '{}', 'bin/node': '' });
  write(contents, { '_CodeSignature/CodeResources': `<key>Resources/runtimes/python/${SITE}/pandas-3.dist-info/RECORD</key>\n<key>Resources/runtimes/node/lib/node_modules/npm/package.json</key>` });
  return { res, py, node: path.join(res, 'runtimes', 'node'), kept: (...p) => path.join(process.env.AKRON_PARTS_DIR, 'added', ...p) };
}

test('what a person added is kept, what was shipped is not', onlyMac, async () => {
  const a = app();
  assert.deepEqual(await own.keep(a.res), {}, 'an app as it was shipped');
  assert.ok(!fs.existsSync(a.kept()));
  write(a.py, wheel('mytool', '1', a.py));
  write(a.node, { 'lib/node_modules/@bob/say/package.json': '{}', 'lib/node_modules/@bob/say/x.js': '' });
  fs.symlinkSync('../lib/node_modules/@bob/say/x.js', path.join(a.node, 'bin', 'say'));
  assert.deepEqual(await own.keep(a.res), { python: ['mytool'], node: ['@bob/say'] });
  assert.deepEqual(fs.readdirSync(a.kept('python', SITE)).sort(), ['mytool', 'mytool-1.dist-info']);
  assert.ok(fs.readFileSync(a.kept('python', 'bin', 'mytool'), 'utf8').includes(`"${path.join(process.env.AKRON_PARTS_DIR, 'python', 'current')}/bin/python3.12"`));
  assert.equal(fs.realpathSync(a.kept('node', 'bin', 'say')), fs.realpathSync(a.kept('node', 'lib/node_modules/@bob/say/x.js')));
});

test('the packages of two versions of the app add up, and a newer one of the same name wins', onlyMac, async () => {
  const a = app(); write(a.py, { ...wheel('mytool', '1', a.py), ...wheel('other', '5', a.py) }); await own.keep(a.res);
  const b = app(); write(b.py, wheel('mytool', '2', b.py)); await own.keep(b.res);
  assert.deepEqual(fs.readdirSync(b.kept('python', SITE)).sort(), ['mytool', 'mytool-2.dist-info', 'other', 'other-5.dist-info']);
  assert.deepEqual(fs.readdirSync(b.kept()), ['python'], 'no half-made folder is left');
});

test('without the seal nothing can be told apart, and an app without a Python has nothing to keep', onlyMac, async () => {
  const a = app(); write(a.py, wheel('mytool', '1', a.py));
  fs.rmSync(path.join(a.res, '..', '_CodeSignature'), { recursive: true });
  assert.deepEqual(await own.keep(a.res), {});
  assert.deepEqual(await own.keep(temp('small-app')), {});
});

test('an update from inside the app keeps them before the app ends', onlyMac, async () => {
  const cp = require('child_process'); const real = cp.spawn; const file = require.resolve('../electron/updater');
  const a = app(); write(a.py, wheel('mytool', '1', a.py));
  const zip = path.join(temp('update'), 'AkronCode-9.9.9-arm64.zip'); fs.writeFileSync(zip, 'zip');
  const started = [];
  cp.spawn = (cmd, args) => { started.push(cmd); return { unref() {}, on() { return this; }, args }; };
  delete require.cache[file];
  let there = null;
  try {
    await new Promise((done) => {
      const r = require(file).applyUpdate(zip, { platform: 'darwin', storeInstall: false, appBundlePath: path.resolve(a.res, '..', '..'), quitApp: () => { there = fs.existsSync(a.kept('python', 'bin', 'mytool')); done(); } });
      assert.equal(r.strategy, 'mac-zip-swap', JSON.stringify(r));
    });
  } finally { cp.spawn = real; delete require.cache[file]; }
  assert.deepEqual([started, there], [['/bin/zsh'], true]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli', 'index.js'), 'utf8'), /own-packages'\)\.keep\(/, 'and so does `akron update --apply`');
});
