require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 107: the app showed /Users/Shared/video-tip as "~/video-tip" because its shorteners turned any
// /Users/<name> or /home/<name> into "~". Now "~" means the real home folder (autobot.homeDir from the preload).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const out = esbuild.buildSync({ entryPoints: [path.join(root, 'src/utils/homePath.js')], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent' });
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { tildePath, remoteTildePath } = mod.exports;

test('only the real home folder becomes ~', () => {
  const home = '/Users/alex';
  assert.equal(tildePath('/Users/alex/code/app', home), '~/code/app');
  assert.equal(tildePath('/Users/alex', home), '~');
  assert.equal(tildePath('/Users/alex/', home + '/'), '~/');
  assert.equal(tildePath('/Users/Shared/video-tip', home), '/Users/Shared/video-tip');
  assert.equal(tildePath('/Users/alexandra/app', home), '/Users/alexandra/app', 'a longer name is not the same folder');
  assert.equal(tildePath('/home/sam/app', '/home/sam'), '~/app');
  assert.equal(tildePath('/home/other/app', '/home/sam'), '/home/other/app');
  assert.equal(tildePath('/opt/app', home), '/opt/app');
});

test('Windows paths compare without case and with either slash', () => {
  assert.equal(tildePath('C:\\Users\\Alex\\code', 'C:\\Users\\alex'), '~\\code');
  assert.equal(tildePath('C:\\Users\\Public\\x', 'C:\\Users\\alex'), 'C:\\Users\\Public\\x');
});

test('with no known home folder the path is shown in full', () => {
  assert.equal(tildePath('/Users/alex/app', ''), '/Users/alex/app');
  assert.equal(tildePath('', '/Users/alex'), '');
});

test('remote paths keep the old guess, since the other computer\'s home is unknown', () => {
  assert.equal(remoteTildePath('/home/ubuntu/app'), '~/app');
  assert.equal(remoteTildePath('/Users/ci/x'), '~/x');
  assert.equal(remoteTildePath('/srv/app'), '/srv/app');
});

test('the preload passes the home folder and no screen guesses it from the path any more', () => {
  const preload = fs.readFileSync(path.join(root, 'electron/preload.js'), 'utf8');
  assert.match(preload, /homeDir: String\(process\.env\.HOME \|\| process\.env\.USERPROFILE \|\| ''\)/);
  const files = ['src/components/projects/ProjectsPage.jsx', 'src/components/chat/EnvPanelView.jsx', 'src/components/MediaStudioView.jsx',
    'src/components/chat/InputBarView.jsx', 'src/components/teammates/TeammatesPage.jsx', 'src/components/chat/AgentTerminal.jsx'];
  for (const f of files) {
    const s = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(s.includes("from '../../utils/homePath.js'") || s.includes("from '../utils/homePath.js'"), f + ' imports the helper');
    assert.ok(!/replace\(\/\^\\\/(\(\?:)?Users/.test(s), f + ' has no /Users/<name> guess');
  }
});
