'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 64 (owner, 2 Dec 20:09: "Orca has OpenCode… I will also add"): OpenCode as a
// runtime Akron installs on demand from its official GitHub releases. Facts checked
// 2 Dec 21:04: v2.4.3's opencode-darwin-arm64.zip holds one file, `opencode`, and
// SHA256SUMS lists "<hex>  opencode-darwin-arm64.zip"; the release marked latest is
// the 1.x line (1.19.6), so the newest stable version must win.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rt = require('../electron/runtimes.js');

const oc = rt.DESCRIPTORS.find((d) => d.id === 'opencode');
const rel = (tag, extra = {}) => ({ tag_name: tag, draft: false, prerelease: false, assets: [{ name: 'opencode-darwin-arm64.zip', browser_download_url: `https://github.com/anomalyco/opencode/releases/download/${tag}/opencode-darwin-arm64.zip` }, { name: 'SHA256SUMS', browser_download_url: `https://github.com/anomalyco/opencode/releases/download/${tag}/SHA256SUMS` }], ...extra });

test('OpenCode is on demand (never in the installer) and runs as `opencode`', () => {
  assert.ok(oc, 'descriptor exists');
  assert.strictEqual(oc.onDemand, true);
  assert.strictEqual(oc.bin, 'opencode');
  assert.strictEqual(oc.binPath('/x', 'darwin'), path.join('/x', 'bin', 'opencode'));
  assert.strictEqual(oc.binPath('/x', 'win32'), path.join('/x', 'bin', 'opencode.exe'));
});

test('meta: newest stable by version, not the release marked latest; checksum file and asset name', async () => {
  let asked = '';
  const list = [rel('v1.19.6'), rel('v2.4.3'), rel('v2.5.0-beta.1'), rel('v2.4.2'), rel('v2.9.9', { prerelease: true }), rel('v3.0.0', { draft: true })];
  const m = await oc.meta({ platform: 'darwin', arch: 'arm64', githubApi: 'https://api.github.com', json: async (u) => { asked = u; return list; } });
  assert.strictEqual(asked, 'https://api.github.com/repos/anomalyco/opencode/releases?per_page=20');
  assert.strictEqual(m.version, '2.4.3');
  assert.strictEqual(m.kind, 'zip');
  assert.strictEqual(m.url, 'https://github.com/anomalyco/opencode/releases/download/v2.4.3/opencode-darwin-arm64.zip');
  assert.strictEqual(m.sha256Url, 'https://github.com/anomalyco/opencode/releases/download/v2.4.3/SHA256SUMS');
  assert.strictEqual(m.sha256AssetName, 'opencode-darwin-arm64.zip');
  const linux = await oc.meta({ platform: 'linux', arch: 'x64', json: async () => [{ tag_name: 'v2.4.3', assets: [{ name: 'opencode-linux-x64.tar.gz' }] }] });
  assert.strictEqual(linux.kind, 'tgz');
  assert.strictEqual(linux.url, 'https://github.com/anomalyco/opencode/releases/download/v2.4.3/opencode-linux-x64.tar.gz');
  await assert.rejects(() => oc.meta({ platform: 'sunos', arch: 'x64', json: async () => [] }), /unsupported platform/);
  await assert.rejects(() => oc.meta({ platform: 'darwin', arch: 'arm64', json: async () => [rel('v2.4.3', { prerelease: true })] }), /no stable release/);
});

test('stage: the single `opencode` file at the top of the zip becomes bin/opencode', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-oc-'));
  try {
    const pkg = path.join(base, 'unpacked'); fs.mkdirSync(pkg);
    fs.writeFileSync(path.join(pkg, 'opencode'), '#!/bin/sh\necho 2.4.3\n');
    const dest = path.join(base, 'stage');
    await oc.stage(pkg, dest, { platform: 'linux' });
    const bin = oc.binPath(dest, 'linux');
    assert.ok(fs.existsSync(bin));
    assert.ok(fs.statSync(bin).mode & 0o100, 'executable');
    const empty = path.join(base, 'empty'); fs.mkdirSync(empty);
    await assert.rejects(() => oc.stage(empty, path.join(base, 's2'), { platform: 'linux' }), /does not contain the opencode binary/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
