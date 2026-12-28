'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A Mac that holds the builder's own signing key signs an update before it is put in place, so macOS keeps the app's
// permissions. Every other Mac, and every trouble with the key, must end with the app exactly as it was downloaded.
// The real script lines run in the real /bin/zsh; `security` and `codesign` are stand-ins, no keychain is touched.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { LOCAL_SIGN_LINES } = require('../electron/updater');

const KEY = '  1) CE0B "Akron Code Local Signing" (CSSMERR_TP_NOT_TRUSTED)';
const SIGNS = 'case "$*" in *--verify*) grep -q signed "$last/bin" ;; *--entitlements*--xml*) echo "<plist/>" > "$3" ;; *--sign*) echo signed >> "$last/bin" ;; esac';

function run(keys, codesign, patience = 300) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own sign '));
  try {
    const bin = path.join(dir, 'tools'); const app = path.join(dir, 'x', 'Akron Code.app');
    fs.mkdirSync(bin); fs.mkdirSync(app, { recursive: true }); fs.writeFileSync(path.join(app, 'bin'), 'as downloaded\n');
    const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\nfor last; do :; done\n${body}\n`, { mode: 0o755 });
    tool('security', `cat <<'K'\n${keys}\nK`); tool('codesign', codesign);
    const lines = LOCAL_SIGN_LINES.join('\n').replace('-lt 300', `-lt ${patience}`);
    const r = spawnSync('/bin/zsh', ['-c', `set -e\nAPP_SRC="$2"\n${lines}\nprintf %s "$APP_SRC"`, 'akron-update', path.join(dir, 'x'), app],
      { encoding: 'utf8', timeout: 20000, env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } });
    return { code: r.status, own: r.stdout !== app, chosen: fs.readFileSync(path.join(r.stdout, 'bin'), 'utf8'), original: fs.readFileSync(path.join(app, 'bin'), 'utf8') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const mac = { skip: process.platform !== 'darwin' };
const untouched = { code: 0, own: false, chosen: 'as downloaded\n', original: 'as downloaded\n' };

test('with the key: the signed copy is put in place, the download stays as it was', mac, () => {
  assert.deepEqual(run(KEY, SIGNS), { code: 0, own: true, chosen: 'as downloaded\nsigned\n', original: 'as downloaded\n' });
});
test('without the key nothing is signed, also when another key has a similar name', mac, () => {
  assert.deepEqual(run('     0 identities found', SIGNS), untouched);
  assert.deepEqual(run('  1) AB "Akron Code Local Signing 2"', SIGNS), untouched);
});
test('a key that fails, a signature that does not verify, an app without entitlements: the download goes in', mac, () => {
  assert.deepEqual(run(KEY, SIGNS.replace('echo signed >> "$last/bin"', 'echo broken >> "$last/bin"; exit 1')), untouched);
  assert.deepEqual(run(KEY, SIGNS.replace('grep -q signed "$last/bin"', 'exit 3')), untouched);
  assert.deepEqual(run(KEY, SIGNS.replace('echo "<plist/>" > "$3"', ':')), untouched);
});
test('a release with Apple\'s signature is never signed over, also on a Mac with the key', mac, () => {
  const apple = SIGNS.replace('case "$*" in', 'case "$*" in -dvv*) echo "Authority=Developer ID Application: A Made-up Name (TEAM123456)" >&2 ;;');
  assert.deepEqual(run(KEY, apple), untouched);
  const other = SIGNS.replace('case "$*" in', 'case "$*" in -dvv*) echo "Authority=Akron Code Local Signing" >&2 ;;');
  assert.equal(run(KEY, other).own, true, 'only Apple\'s kind of certificate counts');
});
test('a keychain question that nobody answers does not hold the update up', mac, () => {
  const t0 = Date.now();
  assert.deepEqual(run(KEY, SIGNS.replace('echo signed >> "$last/bin"', 'exec sleep 15'), 5), untouched);
  assert.ok(Date.now() - t0 < 8000);
});
test('the updater runs these lines after it has found the new app and before the old one is moved', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'updater.js'), 'utf8');
  const at = (s) => { const i = src.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('if [ -z "$APP_SRC" ]; then exit 1; fi') < at('...LOCAL_SIGN_LINES') && at('...LOCAL_SIGN_LINES') < at('mv "$3" "$3.bak"'));
});
