'use strict';
require('./helpers/seal-home');
// hunt 42: the release receiver's swap, cleanup and file-version rules, run in bash against a throwaway folder
// (its channel functions are between the ">>> release channels" markers; nothing here touches a server).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const privatePart = require('./helpers/private-part');

const RX = path.join(__dirname, '..', 'website', 'deploy', 'akron-release-receive');
const skip = privatePart('website/deploy/akron-release-receive') || (process.platform === 'win32' ? 'bash script' : false);
const src = skip ? '' : fs.readFileSync(RX, 'utf8');
const fns = () => src.slice(src.indexOf('# >>> release channels'), src.indexOf('# <<< release channels'));

function run(setup, cmds) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt41-rx-')));
  try {
    setup(root);
    const r = spawnSync('bash', ['-c', `set -euo pipefail\nshopt -s nullglob dotglob\nexport LC_ALL=C\nROOT=${JSON.stringify(root)}\n${fns()}\n${cmds}`], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim(), root, ls: fs.readdirSync(root).sort() };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
const mk = (root, rel, content = 'x') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), content); };

test('cleanup keeps another publish\'s in-progress staging folder', { skip }, () => {
  const r = run((root) => { mk(root, 'v1.7.0/a'); mk(root, 'v1.8.0/a'); mk(root, '.staging-v1.8.1-999/part'); mk(root, '.old-v1.7.0/a'); },
    'prune_releases v1.8.0 "$(printf "v1.8.0\\n")"');
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.ls, ['.staging-v1.8.1-999', 'v1.8.0'], 'older release and .old-* removed, foreign staging kept');
});

test('a failed swap puts the live release back instead of losing it', { skip }, () => {
  const r = run((root) => { mk(root, 'v1.8.0/live', 'LIVE'); mk(root, '.staging-v1.8.0-1/new', 'NEW'); },
    // the second mv (stage -> live) fails
    'mv() { if [ "$1" = "$ROOT/.staging-v1.8.0-1" ]; then return 1; fi; command mv "$@"; }\nset +e; swap_release v1.8.0 "$ROOT/.staging-v1.8.0-1"; echo "rc=$?"; set -e\ncat "$ROOT/v1.8.0/live"');
  assert.match(r.out, /rc=8/);
  assert.match(r.out, /LIVE/);
  assert.ok(!r.ls.some((n) => n.startsWith('.old-')), 'no .old left');
  assert.ok(r.ls.includes('v1.8.0'));
});

test('a good swap replaces the live release', { skip }, () => {
  const r = run((root) => { mk(root, 'v1.8.0/live', 'LIVE'); mk(root, '.staging-v1.8.0-1/new', 'NEW'); },
    'swap_release v1.8.0 "$ROOT/.staging-v1.8.0-1"; ls "$ROOT/v1.8.0"');
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, 'new');
});

test('the order is checked again at the swap: a newer release that went live meanwhile refuses it', { skip }, () => {
  const r = run((root) => { mk(root, 'v1.9.0/x'); mk(root, '.staging-v1.8.0-1/new'); },
    'set +e; swap_release v1.8.0 "$ROOT/.staging-v1.8.0-1"; echo "rc=$?"');
  assert.match(r.out, /rc=5/);
  assert.ok(!r.ls.includes('v1.8.0'));
});

test('file version must equal the tag version exactly (rc files do not pass under the final tag)', { skip }, () => {
  const names = {
    'AkronCode-1.8.0-arm64.dmg': '1.8.0', 'AkronCode-1.8.0.dmg': '1.8.0', 'AkronCode-1.8.0-x64.exe': '1.8.0',
    'AkronCode-1.8.0-rc.1-arm64.dmg': '1.8.0-rc.1', 'AkronCode-1.8.0-rc.1.exe': '1.8.0-rc.1', 'AkronCode-1.8.0-arm64.dmg.blockmap': '1.8.0',
    'AkronCode-1.8.0-mac.zip': '1.8.0', 'AkronCode-1.8.0-beta.2-x64.AppImage': '1.8.0-beta.2',
  };
  const r = run(() => {}, Object.keys(names).map((n) => `echo "$(file_version ${n})"`).join('\n'));
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.out.split('\n'), Object.values(names));
});

test('the main script locks the whole publish before staging and checks versions with file_version', { skip }, () => {
  assert.ok(src.indexOf('flock -w') > 0 && src.indexOf('flock -w') < src.indexOf('stage="$ROOT/.staging-'), 'flock before the staging folder is made');
  assert.match(src, /\[ "\$\(file_version "\$n"\)" = "\$\{tag#v\}" \]/);
  assert.doesNotMatch(src, /\.staging-\*"?; do/, 'no loop deletes every staging folder');
  assert.equal(spawnSync('bash', ['-n', RX]).status, 0);
});
