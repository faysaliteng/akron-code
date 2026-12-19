'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Beta channel on the server (roadmap Phase 9): website/deploy/akron-release-receive kept only the newest
// release, so publishing v1.8.0-rc.1 deleted the stable release and stable users got nothing. It now keeps
// the newest stable release and the newest test release side by side. These run the receiver's own
// channel functions (between its ">>> release channels" markers) in bash against a throwaway folder.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const privatePart = require('./helpers/private-part');

const RX = path.join(__dirname, '..', 'website', 'deploy', 'akron-release-receive');
const skip = privatePart('website/deploy/akron-release-receive') || (process.platform === 'win32' ? 'bash script' : false);

function channelFns() {
  const src = fs.readFileSync(RX, 'utf8');
  const a = src.indexOf('# >>> release channels');
  const b = src.indexOf('# <<< release channels');
  assert.ok(a > 0 && b > a, 'the receiver marks its channel functions');
  return src.slice(a, b);
}

/** Runs `cmds` with the receiver's functions in a folder holding release folders `tags`. */
function run(tags, cmds) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rel-ch-'));
  try {
    for (const t of tags) fs.mkdirSync(path.join(root, t));
    const r = spawnSync('bash', ['-c', `set -euo pipefail\nexport LC_ALL=C\nROOT=${JSON.stringify(root)}\n${channelFns()}\n${cmds}`], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('version keys sort like semver: final > rc > beta > alpha, numbers by value', { skip }, () => {
  const order = ['v1.7.9', 'v1.7.85', 'v1.8.0-alpha', 'v1.8.0-alpha.1', 'v1.8.0-beta.2', 'v1.8.0-beta.11', 'v1.8.0-rc.1', 'v1.8.0', 'v1.8.1-rc.1', 'v1.10.0'];
  const r = run([], order.map((t) => `semkey ${t}`).join('\n'));
  assert.equal(r.status, 0, r.err);
  const keys = r.out.split('\n');
  for (let i = 1; i < keys.length; i++) assert.ok(keys[i] > keys[i - 1], `${order[i]} (${keys[i]}) > ${order[i - 1]} (${keys[i - 1]})`);
});

test('publishing a test release keeps the stable release (the bug: stable users got nothing)', { skip }, () => {
  const r = run(['v1.7.85', 'v1.8.0-rc.1'], 'check_order v1.8.0-rc.1\nkeep_list');
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.out.split('\n'), ['v1.7.85', 'v1.8.0-rc.1']);
});

test('a newer test release replaces the older one; the stable one stays', { skip }, () => {
  const r = run(['v1.7.85', 'v1.8.0-rc.1', 'v1.8.0-rc.2'], 'check_order v1.8.0-rc.2\nkeep_list');
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.out.split('\n'), ['v1.7.85', 'v1.8.0-rc.2']);
});

test('the final release replaces its test release; a test release of a later version stays', { skip }, () => {
  let r = run(['v1.7.85', 'v1.8.0-rc.2', 'v1.8.0'], 'check_order v1.8.0\nkeep_list');
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.out.split('\n'), ['v1.8.0']);
  r = run(['v1.8.0', 'v1.9.0-beta.1', 'v1.8.1'], 'check_order v1.8.1\nkeep_list');
  assert.deepEqual(r.out.split('\n'), ['v1.8.1', 'v1.9.0-beta.1']);
});

test('nothing goes backwards on either channel', { skip }, () => {
  let r = run(['v1.8.0'], 'check_order v1.8.0-rc.1');
  assert.equal(r.status, 5);
  assert.match(r.err, /the test release v1\.8\.0-rc\.1 is older than the live release v1\.8\.0/);
  r = run(['v1.7.85', 'v1.8.0-rc.2'], 'check_order v1.8.0-rc.1');
  assert.equal(r.status, 5);
  assert.match(r.err, /v1\.8\.0-rc\.1 is older than the live test release v1\.8\.0-rc\.2/);
  r = run(['v1.7.85', 'v1.8.0-rc.2'], 'check_order v1.7.80');
  assert.equal(r.status, 5);
  assert.match(r.err, /v1\.7\.80 is older than the live release v1\.7\.85/);
  r = run(['v1.7.85', 'v1.8.0-rc.2'], 'check_order v1.7.86 && check_order v1.7.85 && check_order v1.8.0-rc.2 && echo ok');
  assert.equal(r.out, 'ok', 'a newer stable, or the same version again, is fine');
  r = run([], 'check_order v1.8.0-rc.1 && keep_list');
  assert.equal(r.status, 0);
  assert.equal(r.out, '', 'an empty server takes anything (nothing to keep yet)');
});

test('only a test release is live: it is kept on its own', { skip }, () => {
  const r = run(['v1.8.0-rc.1', 'v1.8.0-rc.3'], 'keep_list');
  assert.equal(r.out, 'v1.8.0-rc.3');
});

test('the receiver uses the channel functions for the order check, the cleanup and release.json', { skip }, () => {
  const src = fs.readFileSync(RX, 'utf8');
  assert.match(src, /^check_order "\$tag" \|\| exit 5$/m);
  assert.match(src, /^keep=\$\(keep_list\)$/m);
  assert.match(src, /grep -Fxq -- "\$\(basename "\$d"\)" <<<"\$keep" && continue/);
  assert.match(src, /"prerelease":%s/);
  assert.doesNotMatch(src, /older releases removed/);
  assert.equal(spawnSync('bash', ['-n', RX]).status, 0, 'bash -n');
});
