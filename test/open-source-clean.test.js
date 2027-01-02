'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46o (open-source preparation): before the repository can go public, no tracked file may hold
//   - a public IPv4 address (the website server's direct address lets anyone bypass Cloudflare). Private,
//     loopback, link-local, CGNAT, multicast, documentation (192.0.2/24, 198.51.100/24, 203.0.113/24) and
//     benchmark ranges are fine, and so are Cloudflare's ranges and a few well-known public ones;
//   - a private key block with real key material (a marker named in prose or a fixture with a dummy body is fine);
//   - an e-mail address other than a placeholder (example.*, .test, .invalid, .local, fixture domains), a
//     no-reply address, or one of the project's public role addresses on akroncode.dev / akronlogic.com.
// Values are never printed, only file:line and kind. Binary files, package-lock.json and the third-party themes
// in resources/ide-extensions are skipped (test/helpers/open-source-rules.js). The deploy scripts read the
// server's address from the untracked website/deploy/.deploy.env and CI from the AKRONCODE_RELEASE_HOST secret.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { trackedFiles, readText, lineOf, badEmails, badIps, privateKeys, apiKeys, packageKeys } = require('./helpers/open-source-rules');

const ROOT = path.join(__dirname, '..');
const tracked = trackedFiles(ROOT);

test('46o: the rules catch what they should (fixtures built at run time)', () => {
  const at = '@';
  // e-mail
  assert.strictEqual(badEmails(`a.person${at}gmail.com`).length, 1);
  assert.strictEqual(badEmails(`first.last${at}akronlogic.com`).length, 1, 'a personal address on the project domain');
  assert.deepStrictEqual(badEmails([
    `dev${at}example.com`, `hello${at}akroncode.dev`, `security${at}akronlogic.com`, `x${at}acme.test`,
    `y${at}example.invalid`, `icon${at}2x.png`, `1+x${at}users.noreply.github.com`, `noreply${at}anthropic.com`, `posix-rename${at}openssh.com`,
  ].join(' ')), []);
  // IPv4
  const pub = ['187', '0', '2', '31'].join('.');
  assert.deepStrictEqual(badIps('ssh root@' + pub), [pub]);
  assert.deepStrictEqual(badIps('127.0.0.1 10.1.2.3 192.168.1.4 203.0.113.7 198.51.100.2 192.0.2.9 104.16.0.1 v1.2.3.4.5 Chromium 152.0.7977.169'), []);
  // private keys
  const begin = '-----BEGIN ', end = '-----END ';
  const body = 'MC4CAQAwBQYDK2VwBCIEI' + 'A'.repeat(43); // the shape of an Ed25519 PKCS#8 key, 64 characters
  assert.strictEqual(privateKeys(`${begin}PRIVATE KEY-----\n${body}\n${end}PRIVATE KEY-----\n`).length, 1);
  assert.strictEqual(privateKeys(`'${begin}OPENSSH PRIVATE KEY-----\\n' + '${body}\\n' + '${end}OPENSSH PRIVATE KEY-----'`).length, 1);
  assert.strictEqual(privateKeys(`${begin}RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n${body}\n`).length, 1);
  assert.deepStrictEqual(privateKeys(`'${begin}PRIVATE KEY-----\\nMIIEvQIBADANBg\\n${end}PRIVATE KEY-----\\n'`), []);
  assert.deepStrictEqual(privateKeys(`a \`${begin}PRIVATE KEY-----\` with a dummy body`), []);
  // provider API keys: a real-looking one is caught, fixtures are not (built at run time, never a real key)
  const mix = 'Qw3rTy7UiOp9AsDfGh2JkLzXcVbNm4QpWoEiRuTy5Lk8JhGfDsAzXcVbNmQwErTy';
  assert.strictEqual(apiKeys("apiKey: '" + 'nvapi' + '-' + mix + "'").length, 1);
  assert.strictEqual(apiKeys('AK' + 'IA' + 'QW3RTY7UIOP9ASDF').length, 1);
  assert.deepStrictEqual(apiKeys(['sk-test-' + mix, 'nvapi' + '-' + 'a'.repeat(60), 'AK' + 'IAABCDEFGHIJKLMNOP', 'fllm_test_key'].join(' ')), []);
  // item 79b: package keys in the server's or the build's environment names
  const b64 = require('crypto').randomBytes(48).toString('base64');
  for (const name of ['PACKAGE_SIGNING_KEY', 'PACKAGE_MASTER_KEY', 'AKRON_PACKAGE_SIGNING_KEY', 'AKRON_PACKAGE_MASTER_KEY', 'AKRON_PACKAGE_SIGNING_PUBKEY']) {
    assert.strictEqual(packageKeys(`${name}=${b64}`).length, 1, name);
    assert.strictEqual(packageKeys(`export ${name}: '${b64}'`).length, 1, name);
    assert.deepStrictEqual(packageKeys(`${name}=`), [], `${name} empty`);
  }
  assert.deepStrictEqual(packageKeys('PACKAGE_SIGNING_KEY=' + 'A'.repeat(60)), [], 'placeholder');
  assert.deepStrictEqual(packageKeys('config.packages.signingKey || process.env.PACKAGE_SIGNING_KEY'), []);
});

test('46o: tracked files carry no public IPv4, private key or personal e-mail', { skip: tracked ? false : 'not a git checkout' }, () => {
  const hits = [];
  for (const rel of tracked) {
    const text = readText(ROOT, rel);
    if (text == null) continue;
    const found = [];
    // SVG path data is full of dotted numbers; it holds no addresses.
    // Nor do the versions in the list of what our ffmpeg is made of (second column): one of them has four numbers.
    const versions = rel === 'scripts/ffmpeg/sources.txt' ? new Set(text.split('\n').map((l) => l.split('|')[1])) : new Set();
    if (!/\.svg$/i.test(rel)) for (const v of badIps(text)) if (!versions.has(v)) found.push(['IPv4', v]);
    for (const v of privateKeys(text)) found.push(['private key', v]);
    for (const v of apiKeys(text)) found.push(['API key', v]);
    for (const v of packageKeys(text)) found.push(['package key', v]);
    for (const v of badEmails(text)) found.push(['e-mail', v]);
    for (const [kind, v] of found) hits.push(`${rel}:${lineOf(text, v)} ${kind}`); // the value is not printed
  }
  assert.deepStrictEqual(hits, [], 'Server addresses, private keys, API keys or personal e-mail in tracked files (values not shown):\n' + hits.join('\n'));
});
