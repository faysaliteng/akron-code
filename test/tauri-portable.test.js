'use strict';
require('./helpers/seal-home');
// The portable copy for Windows: one file, made from the same laid-out app as the Store package (scripts/tauri/portable.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const portable = require('../scripts/tauri/portable');
const release = require('../scripts/tauri/release');
const updater = require('../electron/updater');

const NSI = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'portable.nsi'), 'utf8');

test('the published names hold a portable copy, and it is the one the updater of a portable copy asks for', () => {
  const mine = release.names('9.8.7')['win32-x64']; assert.deepEqual(mine, ['AkronCode-9.8.7-win-setup-x64.exe', 'AkronCode-9.8.7-win-portable-x64.exe']);
  assert.match(fs.readFileSync(require.resolve('../electron/updater'), 'utf8'), /AkronCode-\$\{v\}-win-portable-x64\.exe/); assert.ok(updater);
});

test('latest.yml, which the installed app reads, does not name the portable file; the checksums do', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rel-'));
  try {
    for (const n of Object.values(release.names('9.8.7')).flat()) fs.writeFileSync(path.join(dir, n), n);
    release.finish(dir, { version: '9.8.7', changelog: '## [9.8.7]\nnew\n' });
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'), /portable/); assert.match(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'), /^path: AkronCode-9\.8\.7-win-setup-x64\.exe$/m);
    assert.match(fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8'), /AkronCode-9\.8\.7-win-portable-x64\.exe/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('what belongs to the Store stays out, and a folder without the app is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-one-'));
  try {
    fs.mkdirSync(path.join(dir, 'Assets')); fs.writeFileSync(path.join(dir, 'AppxManifest.xml'), ''); assert.throws(() => portable.clean(dir), /Akron Code\.exe/);
    fs.writeFileSync(path.join(dir, 'Akron Code.exe'), 'x'); fs.writeFileSync(path.join(dir, 'app.seal'), 'x'); portable.clean(dir); assert.deepEqual(fs.readdirSync(dir).sort(), ['Akron Code.exe', 'app.seal']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the launcher tells the app which file was started, unpacks once, and marks a whole unpacking last', () => {
  assert.match(NSI, /"PORTABLE_EXECUTABLE_FILE", w "\$EXEPATH"/); assert.match(NSI, /RequestExecutionLevel user/);
  assert.ok(NSI.indexOf('File /r') < NSI.indexOf('FileOpen $2 "$INSTDIR\\.whole"'));
  const a = portable.args({ version: '9.8.7', layout: 'L', out: 'O.exe' }, '/'); assert.ok(a.includes('/DVERSION=9.8.7') && a.includes('/DLAYOUT=L') && a.includes('/DOUT=O.exe')); assert.match(a.at(-1), /portable\.nsi$/);
  for (const k of a.filter((x) => x.startsWith('/D')).map((x) => x.slice(2).split('=')[0])) assert.ok(NSI.includes('${' + k + '}'), k);
});

test('the packing tool is found in whatever folder Tauri has put it, and a missing one says where was looked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-nsis-')); const env = { LOCALAPPDATA: dir, 'ProgramFiles(x86)': path.join(dir, 'x86'), ProgramFiles: path.join(dir, 'x64') };
  const put = (...p) => { const f = path.join(dir, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
  try {
    put('tauri', 'WixTools', 'light.exe'); assert.throws(() => portable.makensis(env), /no makensis\.exe in .*WixTools/s);
    const installed = put('x86', 'NSIS', 'makensis.exe'); assert.equal(portable.makensis(env), installed);
    const inner = put('tauri', 'nsis-3.13', 'Bin', 'makensis.exe'); assert.equal(portable.makensis(env), inner);
    const old = put('tauri', 'NSIS', 'makensis.exe'); assert.ok([old, inner].includes(portable.makensis(env)));
    assert.equal(portable.makensis({ ...env, NSIS_PATH: path.dirname(old) }), old);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
