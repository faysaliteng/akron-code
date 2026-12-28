'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
process.env.AKRON_VENDOR_DIR = require('node:path').join(process.env.HOME, 'no-vendor'); // tools somebody fetched into this checkout do not count
// Settings › Runtimes & Updates: the card about the tools fetched when needed. One place for the button, the second click
// for removing, and nothing at all on a computer that needs none of it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** The component, drawn by React without a browser, with the state it has after its first question. */
async function draw(state, more = {}) {
  const out = path.join(process.env.HOME, `card-${Math.random().toString(36).slice(2)}.cjs`);
  await require('esbuild').build({ stdin: { contents: `import { PartsSection } from './src/components/settings/PartsSection.jsx'; import { renderToStaticMarkup } from 'react-dom/server'; import React from 'react'; export const html = () => renderToStaticMarkup(<PartsSection />);`, resolveDir: ROOT, loader: 'jsx' }, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', outfile: out, logLevel: 'error', plugins: [{ name: 'first-state', setup(b) { b.onLoad({ filter: /PartsSection\.jsx$/ }, () => { let s = read('src/components/settings/PartsSection.jsx'); for (const [k, v] of Object.entries({ now: state, ...more })) s = s.replace(new RegExp(`(const \\[${k}, \\w+\\] = useState\\()[^)]*\\)`), (_, a) => `${a}${JSON.stringify(v)})`); return { contents: s, loader: 'jsx' }; }); } }] });
  return require(out).html().replace(/<svg[^]*?<\/svg>/g, '');
}
const base = { ok: true, here: 0, missing: 10, toFetch: 155695153, taken: 9000, getting: false };

test('the card says how much there is to get and what is taken', async () => {
  const none = await draw(base);
  assert.match(none, /Nothing has been fetched yet\..*data-testid="parts-get"[^>]*>Get everything now \(156 MB\)</);
  assert.doesNotMatch(none, /parts-empty/, 'nothing to remove');
  const all = await draw({ ...base, here: 10, missing: 0, toFetch: 0, taken: 820e6 });
  assert.match(all, /They take 820 MB on this computer\..*Everything is here\..*Remove fetched tools/);
  assert.doesNotMatch(all, /parts-get/);
  assert.match(await draw({ ...base, here: 10, missing: 0, taken: 820e6 }, { sure: true }), /class="btn-mini danger"[^>]*>Click again to remove them/);
  assert.match(await draw({ ...base, getting: true }), /<button[^>]*disabled=""[^>]*>Fetching…/, 'opened while it runs');
});

test('no card where everything is inside the app or on the computer already', async () => {
  assert.equal(await draw({ ...base, missing: 0, toFetch: 0 }), '');
  assert.equal(await draw(null), '');
});

test('there is one place for it, and the window reaches it', () => {
  const uses = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).filter((f) => /\.jsx$/.test(f) && /<PartsSection\b/.test(read(path.join('src', f))));
  assert.deepEqual(uses, [path.join('components', 'settings', 'SettingsModalBody.jsx')]);
  assert.match(read('electron/preload.js'), /parts: \(action\) => ipcRenderer\.invoke\('autobot:parts', action \|\| 'status'\)/);
  assert.match(read('electron/ipc/ipc-runtimes.js'), /ipcMain\.handle\('autobot:parts'/);
});

test('taking the app off leaves the data folder, the tools in it too, and asks nothing about it', () => {
  const { nsis } = JSON.parse(read('package.json')).build;
  assert.ok(!nsis.deleteAppDataOnUninstall && !nsis.include && !nsis.script, JSON.stringify(nsis));
  assert.ok(!fs.readdirSync(path.join(ROOT, 'build')).some((f) => /\.nsh$/.test(f)));
});
