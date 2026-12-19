require('./helpers/seal-home');
// Terminal re-hunt 14: release only on a committed navigation, nonce never exported under allexport,
// file-link regex bounded and UNC-strict.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

test('ipc releases on did-navigate, not on did-start-navigation', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron/ide/ipc.js'), 'utf8');
  assert.ok(/wc\.on\('did-navigate', bump\)/.test(src));
  assert.ok(!/wc\.on\('did-start-navigation'/.test(src));
  assert.ok(/wc\.on\('render-process-gone', bump\)/.test(src));
});

for (const [kind, bin] of [['bash', '/bin/bash'], ['zsh', '/bin/zsh']]) {
  test(`real ${kind}: set -a in the rc file does not export the nonce`, { skip: !fs.existsSync(bin) }, () => {
    const si = require('../electron/ide/shell-integration');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r14-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r14h-'));
    const rc = kind === 'bash' ? 'set -a\n' : 'setopt allexport\n';
    fs.writeFileSync(path.join(home, kind === 'bash' ? '.bashrc' : '.zshrc'), rc);
    const prep = si.prepareShellIntegration({ shellBin: bin, env: { HOME: home, PATH: process.env.PATH, TERM: 'dumb' }, baseDir: base });
    assert.equal(prep.enabled, true);
    const r = spawnSync(bin, prep.args, { env: prep.env, input: 'env | grep -c "' + prep.nonce + '"; exit\n', encoding: 'utf8', timeout: 15000 });
    const outText = String(r.stdout || '').replace(/\x1b\][^\x07]*\x07/g, '');
    assert.ok(!outText.includes(prep.nonce), 'nonce not visible as plain text');
    assert.match(outText, /(^|\n)0\s*(\r?\n|$)/, 'no exported variable holds the nonce: ' + outText);
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
}

test('file links: bounded scan, strict UNC, escaped newline before a path', async () => {
  const { findFileLinks } = await import(pathToFileURL(path.join(__dirname, '..', 'src/ide/terminalFileLinks.js')).href);
  const long = 'a/'.repeat(5000) + 'b'.repeat(20000);
  const t0 = Date.now();
  findFileLinks(long);
  assert.ok(Date.now() - t0 < 500, 'long line scanned in bounded time');
  assert.equal(findFileLinks('see src/app.ts:12:5 now')[0].path, 'src/app.ts');
  const esc = findFileLinks('"out\\nsrc/a.js:3"');
  assert.equal(esc.length, 1);
  assert.equal(esc[0].path, 'src/a.js');
  assert.equal(esc[0].line, 3);
  const unc = findFileLinks('at \\\\srv\\share\\a.js:10');
  assert.equal(unc[0].path, '\\\\srv\\share\\a.js');
  assert.equal(unc[0].line, 10);
  const fake = findFileLinks('"x \\\\n/foo.js"');
  assert.ok(fake.every((l) => !l.path.startsWith('\\\\')));
});
