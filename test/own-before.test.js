'use strict';
require('./helpers/seal-home');
// Packages somebody had added with pip or npm to the Python or Node inside an Akron Code up to 1.8.70: the first start of
// the version without that folder reads their names, and the settings card offers them (electron/own-before.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const before = require('../electron/own-before');
const parts = require('../electron/parts');
const dirs = [];
const temp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-before-'))); dirs.push(d); return d; };
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const pip = (name, more = { REQUESTED: '' }) => Object.fromEntries(Object.entries({ METADATA: 'x', RECORD: 'x', ...more }).map(([f, t]) => [`${name}.dist-info/${f}`, t]));
const under = (dir, files) => Object.fromEntries(Object.entries(files).map(([f, t]) => [`${dir}/${f}`, t]));
const PACKAGES = { ...pip('pandas-3.1.1'), ...pip('numpy-2.5.5', {}), ...pip('pip-26.3', { REQUESTED: '', 'direct_url.json': '{}' }), ...pip('rich-14.0.0'), ...pip('pygments-2.19.1', {}), ...pip('Flask_Cors-5.0.0'), ...pip('reportlab-5.2.0'), ...pip('mine-0.1', { REQUESTED: '', 'direct_url.json': '{}' }) };
const MODULES = { 'npm/package.json': '{"version":"10.9.4"}', 'corepack/package.json': '{"version":"0.34.0"}', 'serve/package.json': '{"version":"14.2.5"}', '@alice/tool/package.json': '{"version":"1.0.0"}', 'secret/package.json': '{"version":"1.0.0","private":true}' };
const MAC = { ...under('python/lib/python3.12/site-packages', PACKAGES), ...under('node/lib/node_modules', MODULES) };
const WINDOWS = { ...under('python/Lib/site-packages', PACKAGES), ...under('node/node_modules', MODULES) };
const WANT = { python: ['flask-cors 5.0.0', 'mine 0.1 own', 'reportlab 5.2.0', 'rich 14.0.0'], node: ['@alice/tool 1.0.0', 'secret 1.0.0 own', 'serve 14.2.5'] };
const flat = (l) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, v.map((x) => [x.name, x.version, ...(x.own ? ['own'] : [])].join(' ')).sort()]));
const kept = () => JSON.parse(fs.readFileSync(path.join(process.env.AKRON_PARTS_DIR, 'added', 'before.json'), 'utf8'));

test.beforeEach(() => { process.env.AKRON_PARTS_DIR = path.join(temp(), 'parts'); parts.configure({ netAllowed: () => '' }); });
test.after(() => { delete process.env.AKRON_PARTS_DIR; parts.configure({ netAllowed: null }); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test('what a person added is found, on a Mac and on Windows; what was shipped and what came along is not', () => {
  for (const files of [MAC, WINDOWS]) { const d = temp(); put(d, files); assert.deepEqual(flat(before.look(d)), WANT); }
});

test('the names of what was shipped are those of the requirements', () => {
  const now = Object.fromEntries(read('scripts/python-requirements.txt').split('\n').filter((l) => l && l[0] !== '#').map((l) => l.trim().split('==')));
  for (const [n, v] of Object.entries(before.SHIPPED)) assert.equal(now[n], v, 'a newer one shipped now is no reason to change the list of 1.8.70: then drop this line');
});

test('the old app that is being deleted: what is still there counts, with its mark gone too', () => {
  const home = temp(); const apps = path.join(home, 'apps'); const res = path.join(apps, 'Akron Code.app', 'Contents', 'Resources');
  put(path.join(apps, 'Akron Code.app.bak', 'Contents', 'Resources', 'runtimes'), { ...under('python/lib/python3.12/site-packages', { ...pip('numpy-2.5.5', {}), 'numpy-2.5.5.dist-info/WHEEL': 'x' }), 'python/lib/python3.12/site-packages/httpx-0.28.1.dist-info/WHEEL': 'x', 'python/lib/python3.12/site-packages/cffi-2.1.1.dist-info/WHEEL': 'x' });
  before.first({ resources: res, platform: 'darwin', home, apps: [apps] });
  assert.deepEqual(flat({ python: kept().python, node: kept().node }), { python: ['httpx 0.28.1'], node: [] });
  assert.deepEqual(before.offer({ old: true }), process.platform === 'linux' ? { names: ['httpx'], failed: [], more: false } : { names: ['httpx'], failed: [], more: true });
  fs.rmSync(path.join(apps, 'Akron Code.app.bak'), { recursive: true });
  assert.equal(before.first({ resources: res, platform: 'darwin', home, apps: [apps] }), null, 'only the first start looks'); assert.equal(kept().python.length, 1);
});

test('the old folder on Windows and an old app beside the new one are read whole', () => {
  const home = temp(); const env = { LOCALAPPDATA: path.join(home, 'Local') };
  put(path.join(env.LOCALAPPDATA, 'Programs', 'Akron Code', 'resources', 'runtimes'), WINDOWS);
  before.first({ resources: path.join(env.LOCALAPPDATA, 'Akron Code'), platform: 'win32', env, home });
  assert.equal(kept().read, true); assert.deepEqual(before.offer({ old: true }).names.sort(), ['@alice/tool', 'flask-cors', 'mine', 'reportlab', 'rich', 'secret', 'serve']); assert.equal(before.offer({ old: true }).more, false);
  assert.deepEqual(before.places({ resources: path.join(env.LOCALAPPDATA, 'Programs', 'Akron Code', 'resources'), platform: 'win32', env, home }), [], 'its own folder is no old app');
  assert.deepEqual(before.places({ resources: '/tmp/.mount_x/resources', platform: 'linux', env, home }), [], 'nothing could be added there');
  const mac = before.places({ resources: '/Applications/Akron Code.app/Contents/Resources', platform: 'darwin', home: '/Users/alice' });
  assert.deepEqual(mac.map((p) => [p.runtimes, p.going]), [['/Applications/Akron Code.app.bak/Contents/Resources/runtimes', true], ['/Users/alice/Applications/Akron Code.app/Contents/Resources/runtimes', false]]);
});

test('nothing could be read: said once to those who had the old version, and to nobody else', () => {
  before.first({ resources: '/nowhere/Akron Code.app/Contents/Resources', platform: 'darwin', home: temp(), apps: [temp()] });
  assert.equal(before.offer({ old: false }), null);
  if (process.platform !== 'linux') assert.deepEqual(before.offer({ old: true }), { names: [], failed: [], more: true });
  const said = []; before.tellOnce(before.offer({ old: true }), (e) => said.push(e)); assert.equal(said.length, 0, 'no line in the status bar without a name');
  before.forget(); assert.equal(before.offer({ old: true }), null);
  fs.rmSync(path.join(process.env.AKRON_PARTS_DIR, 'added', 'before.json')); assert.equal(before.offer({ old: true }), null);
});

test('the line in the status bar comes once', () => {
  put(path.join(process.env.AKRON_PARTS_DIR, 'added'), { 'before.json': JSON.stringify({ python: [{ name: 'rich', version: '14.0.0' }], node: [], read: true, from: [] }) });
  const said = []; for (let i = 0; i < 2; i++) before.tellOnce(before.offer(), (e) => said.push(e.state)); assert.deepEqual(said, ['before']);
});

test('installing again: each by name and version, without a shell; what fails stays named', { skip: process.platform === 'win32' && 'the paths here are those of a Mac or Linux' }, async (t) => {
  const have = { python: path.join(process.env.AKRON_PARTS_DIR, 'python', 'current'), node: path.join(process.env.AKRON_PARTS_DIR, 'node', 'current') };
  t.mock.method(parts, 'dirOf', (id) => have[id]); t.mock.method(parts, 'need', async (id) => ({ ok: true, dir: have[id] }));
  put(path.join(process.env.AKRON_PARTS_DIR, 'added'), { 'before.json': JSON.stringify({ python: [{ name: 'rich', version: '14.0.0' }, { name: 'gone', version: '1' }, { name: '--index-url', version: '1' }, { name: 'mine', version: '0.1', own: true }], node: [{ name: '@alice/tool', version: '1.0.0' }, { name: 'serve', version: '14; x' }], read: true, from: [] }) });
  const ran = []; const exec = async (cmd, args) => { ran.push([path.relative(process.env.AKRON_PARTS_DIR, cmd), args.at(-1)]); return args.at(-1) !== 'gone==1'; };
  assert.deepEqual(await before.again({ exec }), { ok: true, failed: ['gone', '--index-url', 'mine', 'serve'] });
  assert.deepEqual(ran, [['python/current/bin/python3', 'rich==14.0.0'], ['python/current/bin/python3', 'gone==1'], ['node/current/bin/node', '@alice/tool@1.0.0']]);
  assert.deepEqual(before.offer(), { names: ['gone', '--index-url', 'mine', 'serve'], failed: ['gone', '--index-url', 'mine', 'serve'], more: false });
  parts.configure({ netAllowed: () => 'off here' }); assert.deepEqual(await before.again({ exec }), { ok: false, error: 'off here' }); assert.equal(ran.length, 3);
  parts.configure({ netAllowed: () => '' }); put(path.join(process.env.AKRON_PARTS_DIR, 'added'), { 'before.json': JSON.stringify({ python: [{ name: 'rich', version: '14.0.0' }], node: [], read: false, from: [] }) });
  await before.again({ exec }); assert.equal(before.offer({ old: true }), null, 'all are here: nothing more to say');
  t.mock.restoreAll(); t.mock.method(parts, 'dirOf', () => ''); t.mock.method(parts, 'missing', () => false);
  put(path.join(process.env.AKRON_PARTS_DIR, 'added'), { 'before.json': JSON.stringify({ python: [{ name: 'rich', version: '14.0.0' }], node: [], read: true, from: [] }) });
  assert.deepEqual(await before.again({ exec }), { ok: true, failed: ['rich'] }, 'the computer has a Python of its own by now, and that one is left alone'); assert.equal(ran.length, 4);
});

test('an old Mac app that is whole gives the packages themselves', { skip: process.platform !== 'darwin' && 'only a Mac app has a seal' }, async () => {
  const app = path.join(temp(), 'Akron Code.app', 'Contents'); const site = 'python/lib/python3.12/site-packages';
  put(path.join(app, 'Resources', 'runtimes'), { ...under(site, { ...pip('pandas-3.1.1'), ...pip('rich-14.0.0', { REQUESTED: '', RECORD: 'rich/__init__.py,,\nrich-14.0.0.dist-info/METADATA,,\nrich-14.0.0.dist-info/RECORD,,\n' }), 'rich/__init__.py': 'x' }) });
  put(app, { '_CodeSignature/CodeResources': `<key>Resources/runtimes/${site}/pandas-3.1.1.dist-info/RECORD</key>` });
  put(path.join(process.env.AKRON_PARTS_DIR, 'added'), { 'before.json': JSON.stringify({ python: [{ name: 'rich', version: '14.0.0' }], node: [], read: true, from: [path.join(app, 'Resources', 'runtimes')] }) });
  await before.carry();
  assert.ok(fs.existsSync(path.join(process.env.AKRON_PARTS_DIR, 'added', site, 'rich', '__init__.py')));
  assert.equal(before.offer({ old: true }), null, 'nothing to install again');
});

test('it is read before anything else, in the installed app only, and the card has the button', async () => {
  const boot = read('src-tauri/sidecar/boot.js'); const at = boot.indexOf("own-before.js')).first()");
  assert.ok(at > 0 && at < boot.indexOf("require('./channel')")); assert.match(boot, /if \(process\.env\.AKRON_IS_PACKAGED === '1' && !drive\) \{ try \{ require\([^\n]*own-before/);
  const out = path.join(process.env.HOME, 'before-card.cjs');
  const draw = async (state) => { await require('esbuild').build({ stdin: { contents: `import { PartsSection } from './src/components/settings/PartsSection.jsx'; import { renderToStaticMarkup } from 'react-dom/server'; import React from 'react'; let n = 0; const real = React.useState; export const html = () => { React.useState = (v) => (n++ === 0 ? [${JSON.stringify(state)}, () => {}] : real(v)); return renderToStaticMarkup(React.createElement(PartsSection)); };`, resolveDir: ROOT, loader: 'jsx' }, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', outfile: out, logLevel: 'silent' }); delete require.cache[out]; return require(out).html(); };
  const base = { ok: true, here: 0, missing: 0, toFetch: 0, taken: 0, getting: false };
  const html = await draw({ ...base, before: { names: ['rich', 'serve'], failed: ['serve'], more: true } });
  assert.match(html, /are not in this one: rich, serve\. There may have been more\. Could not be installed: serve\./); assert.match(html, /data-testid="parts-again">Install them again</);
  const lost = await draw({ ...base, before: { names: [], failed: [], more: true } }); assert.match(lost, /Install the ones you need again\./); assert.doesNotMatch(lost, /parts-again/);
  assert.doesNotMatch(await draw({ ...base, missing: 3, before: null }), /parts-before/);
});
