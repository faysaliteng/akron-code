'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The compiled back end that ships with the Rust version (src-tauri/sidecar/code-cache.js): the same modules, only sooner.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CACHE = path.join(__dirname, '..', 'src-tauri', 'sidecar', 'code-cache.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cc-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const file = path.join(root, 'code.cache');
const node = (code) => { const r = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').pop()); };
const APP = `const m = require('./electron/main.js'); (async () => { const out = { ...(await m.all()) };`;

put('package.json', '{"name":"made-up","version":"1.0.0"}');
put('electron/main.js', `'use strict';
const other = require('./lib/other'); const license = require('./license');
exports.all = async () => {
  let where = ''; try { other.fails(); } catch (e) { where = e.stack.split('\\n')[1].trim().replace(/^.*electron/, 'electron').replace(/\\\\/g, '/').replace(')', ''); }
  return { sum: other.sum(2, 3), again: require('./lib/other') === other, resolved: require('path').basename(require.resolve('./lib/other')), cached: Boolean(require.cache[__filename]), main: typeof require.main, self: module.exports === exports && module.id !== '', dir: require('path').basename(__dirname), where, late: (await import('./late.mjs')).default, license: license(), esm: require('./esm.js').named, json: require('../package.json').name };
};`);
put('electron/lib/other.js', `exports.sum = (a, b) => a + b;\nexports.fails = () => {\n  throw new Error('made up');\n};`);
put('electron/license.js', `module.exports = () => 'checked';`);
put('electron/late.mjs', `export default 'late';`);
put('electron/esm.js', `export const named = 'an ES module in a .js file';`);
const WANT = { sum: 5, again: true, resolved: 'other.js', cached: true, main: 'undefined', self: true, dir: 'electron', where: 'electron/lib/other.js:3:9', late: 'late', license: 'checked', esm: 'an ES module in a .js file', json: 'made-up' };

test('modules from the cache do what they do without it, and the licence files are never in it', () => {
  assert.deepEqual(node(`${APP} console.log(JSON.stringify(out)); })()`), WANT);
  const made = node(`const done = require(${JSON.stringify(CACHE)}).record(${JSON.stringify(root)}); ${APP} console.log(JSON.stringify({ out, made: done() })); })()`);
  assert.deepEqual(made.out, WANT); assert.equal(made.made.files, 2);
  const all = fs.readFileSync(file); const names = Object.keys(JSON.parse(all.toString('utf8', 4, 4 + all.readUInt32LE(0))).files);
  assert.deepEqual(names, ['electron/lib/other.js', 'electron/main.js']);
  const got = node(`const seen = require(${JSON.stringify(CACHE)}).use(${JSON.stringify(root)}); ${APP} console.log(JSON.stringify({ out, seen })); })()`);
  assert.deepEqual(got, { out: WANT, seen: { used: 2, refused: 0 } });
  assert.deepEqual(fs.readFileSync(file), all, 'nothing is written to it');
});

test('a changed file, a cache of another Node, a broken one or none: the source is used', () => {
  const again = () => node(`const seen = require(${JSON.stringify(CACHE)}).use(${JSON.stringify(root)}); ${APP} console.log(JSON.stringify({ sum: out.sum, seen })); })()`);
  const whole = fs.readFileSync(file);
  put('electron/lib/other.js', `exports.sum = (a, b) => a * b + 100;\nexports.fails = () => {\n  throw new Error('made up');\n};`);
  assert.deepEqual(again(), { sum: 106, seen: { used: 1, refused: 0 } });
  const other = Buffer.from(whole); other.write('"made":"9', other.indexOf('"made":"')); fs.writeFileSync(file, other);
  assert.deepEqual(again(), { sum: 106, seen: { used: 0, refused: 0 } });
  const cut = whole.subarray(0, whole.length - 200); fs.writeFileSync(file, cut); assert.equal(again().sum, 106);
  fs.writeFileSync(file, 'x'); assert.deepEqual(again().seen, { used: 0, refused: 0 });
  fs.rmSync(file); assert.deepEqual(again().seen, { used: 0, refused: 0 });
});

test('a back end that is ended hard, as Windows ends a program, does not take the build with it', () => {
  // A connection that is reset reaches the stand-in for the shell as an error; without somebody who hears it, Node ends the whole build.
  const helper = JSON.stringify(path.join(__dirname, 'helpers', 'fake-shell'));
  assert.deepEqual(node(`require(${helper}).fakeShell().then((shell) => { const s = require('net').connect(shell.port, '127.0.0.1', () => { s.write(shell.token + '\\n'); s.once('data', () => { s.resetAndDestroy(); setTimeout(() => { console.log('{"still":"here"}'); shell.close(); }, 150); }); }); });`), { still: 'here' });
});
