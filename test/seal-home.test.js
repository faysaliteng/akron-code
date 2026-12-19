'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 5 Dec 13:22: test/limit-wait.test.js and test/workspace-tree.test.js, run directly with
// `node --test` instead of `npm test`, wrote their plan-usage figures into the owner's real
// ~/.autobot/plan-usage.json and read the real ~/.codex: only scripts/run-tests.js sealed the home.
// Now every test file loads test/helpers/seal-home.js first, which seals the home itself when the
// runner has not. This keeps it that way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const LOAD = /^(?:require\('\.\/helpers\/seal-home'\);|import '\.\/helpers\/seal-home\.js';)/;

/** The first statement of a file, after comments, blank lines and 'use strict'. */
function firstStatement(src) {
  let inBlock = false;
  for (const raw of src.split('\n')) {
    const l = raw.trim();
    if (inBlock) { if (l.includes('*/')) inBlock = false; continue; }
    if (!l || l.startsWith('//') || l.startsWith('#!')) continue;
    if (l.startsWith('/*')) { if (!l.includes('*/')) inBlock = true; continue; }
    if (l === "'use strict';" || l === '"use strict";') continue;
    return l;
  }
  return '';
}

test('every test file seals its home first', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.test.js'));
  assert.ok(files.length > 400, 'the test folder was read');
  const missing = files.filter((f) => !LOAD.test(firstStatement(fs.readFileSync(path.join(DIR, f), 'utf8'))));
  assert.deepEqual(missing, [], `these test files must load ./helpers/seal-home first: ${missing.join(', ')}`);
});

test('a test file run directly gets a temp home, never the real one', () => {
  const env = { ...process.env };
  delete env.AKRON_TEST; // as if run with `node --test test/x.test.js`, not through npm test
  const fakeReal = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-seal-')));
  try {
    Object.assign(env, { HOME: fakeReal, USERPROFILE: fakeReal, AUTOBOT_HOME: '', CODEX_HOME: path.join(fakeReal, '.codex') });
    delete env.AUTOBOT_HOME;
    const probe = "require('./test/helpers/seal-home'); const os = require('os'); console.log(JSON.stringify({ home: os.homedir(), data: process.env.AUTOBOT_HOME, codex: process.env.CODEX_HOME, claude: process.env.CLAUDE_CONFIG_DIR, test: process.env.AKRON_TEST, real: process.env.AKRON_REAL_HOME }))";
    const r = spawnSync(process.execPath, ['-e', probe], { cwd: path.join(DIR, '..'), env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout.trim());
    for (const k of ['home', 'data', 'codex', 'claude']) {
      assert.ok(got[k] && !path.resolve(got[k]).startsWith(fakeReal), `${k} is sealed (${got[k]})`);
      assert.ok(path.resolve(got[k]).includes('akron-test-direct-'), `${k} is in the temp home (${got[k]})`);
    }
    assert.equal(got.test, '1');
    assert.equal(got.real, fakeReal);
    assert.equal(fs.existsSync(path.dirname(got.home)), false, 'the temp home is removed when the process ends');
  } finally { fs.rmSync(fakeReal, { recursive: true, force: true }); }
});

test('through npm test the helper leaves the runner\'s sealed home alone', () => {
  // Hunt 53: the runner proves the seal with its marker file (AKRON_TEST_SEAL); AKRON_TEST=1 alone is not trusted.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-seal-runner-')));
  try {
    const marker = path.join(root, 'akron-test-sealed.json');
    fs.writeFileSync(marker, '{}');
    const home = path.join(root, 'home');
    fs.mkdirSync(path.join(home, '.autobot'), { recursive: true });
    const env = { ...process.env, AKRON_TEST: '1', AKRON_TEST_SEAL: marker, HOME: home, USERPROFILE: home, AUTOBOT_HOME: path.join(home, '.autobot') };
    const r = spawnSync(process.execPath, ['-e', "require('./test/helpers/seal-home'); console.log(require('os').homedir() + '|' + process.env.AUTOBOT_HOME)"], { cwd: path.join(DIR, '..'), env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `${home}|${path.join(home, '.autobot')}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
